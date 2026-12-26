import { Router } from 'express';
import { z } from 'zod';
import * as Y from 'yjs';
import {
  canEdit, canView, keyBetween, listObjects, objectsOf, patchObject, putObject, readObject, topKeyOf, voteTotals,
  type BoardEvent, type BoardObject,
} from '@mirro/shared';
import { requireUser } from '../auth.js';
import { requireRole } from '../access.js';
import { listen, notify, one, query } from '../db/index.js';
import { newId } from '../lib/ids.js';
import { HttpError, badRequest, notFound, parse } from '../lib/http.js';
import { getRoom, peekRoom, type AiOrigin } from '../sync/room.js';
import type { JobInput, Plan } from '../ai/types.js';
import { placeClear } from '../ai/place.js';

export const aiRoutes = Router();
aiRoutes.use(requireUser);

const request = z.discriminatedUnion('kind', [
  // no objectIds (or an empty list) means "every sticky on the board"
  z.object({ kind: z.literal('cluster'), objectIds: z.array(z.string()).max(300).optional() }),
  z.object({ kind: z.literal('diagram'), prompt: z.string().trim().min(3).max(2000), at: z.object({ x: z.number(), y: z.number() }) }),
  z.object({ kind: z.literal('summary') }),
  z.object({ kind: z.literal('critique'), objectIds: z.array(z.string()).max(300).optional() }),
]);

aiRoutes.post('/boards/:boardId/ai', async (req, res) => {
  const { boardId } = req.params;
  await requireRole(boardId, req.user!.id, canEdit);
  const body = parse(request, req.body);

  const busy = await one<{ n: number }>(
    `select count(*)::int as n from ai_jobs where requested_by = $1 and status in ('queued', 'running', 'ready', 'applying')`,
    [req.user!.id],
  );
  if ((busy?.n ?? 0) >= 3) throw new HttpError(429, 'You already have 3 AI jobs running, give them a moment');

  // Snapshot what the job needs *now*. The board keeps changing while the model thinks,
  // and the worker shouldn't need a live copy of the doc.
  const room = await getRoom(boardId);
  const input = buildInput(room.doc, body);

  const id = newId();
  await query('insert into ai_jobs (id, board_id, requested_by, kind, input) values ($1, $2, $3, $4, $5)', [
    id, boardId, req.user!.id, body.kind, input,
  ]);
  await notify('ai_new', id);
  await notify('ai_progress', id);
  res.status(202).json({ id, status: 'queued' });
});

aiRoutes.get('/boards/:boardId/ai/jobs', async (req, res) => {
  await requireRole(req.params.boardId, req.user!.id, canView);
  const jobs = await query(
    `select j.id, j.kind, j.status, j.progress, j.message, j.created_at, j.requested_by, u.name as requested_by_name
       from ai_jobs j join users u on u.id = j.requested_by
      where j.board_id = $1 order by j.created_at desc limit 20`,
    [req.params.boardId],
  );
  res.json({ jobs });
});

/**
 * "Undo for everyone". The person who asked can also just press Ctrl+Z (the AI
 * update is on their undo stack). This endpoint is for anyone else on the board,
 * or for later when that undo stack is gone. It replays the inverse we stored when
 * the job was applied, again as a normal CRDT edit.
 */
aiRoutes.post('/boards/:boardId/ai/jobs/:jobId/revert', async (req, res) => {
  const { boardId, jobId } = req.params;
  await requireRole(boardId, req.user!.id, canEdit);
  const job = await one<{ status: string; inverse: Inverse | null }>(
    'select status, inverse from ai_jobs where id = $1 and board_id = $2',
    [jobId, boardId],
  );
  if (!job) throw notFound('Job not found');
  if (job.status !== 'done' || !job.inverse) throw badRequest(`Can't revert a job that is ${job.status}`);
  // two people pressing revert at once: the one whose update matches does it, the other gets the 400
  const mine = await one(
    `update ai_jobs set status = 'reverted', message = $2, updated_at = now() where id = $1 and status = 'done' returning id`,
    [jobId, `Reverted by ${req.user!.name}`],
  );
  if (!mine) throw badRequest('Someone else just reverted this');

  const room = await getRoom(boardId);
  room.transactAi({ kind: 'ai', jobId, requestedBy: req.user!.id }, (doc) => applyInverse(doc, job.inverse!));
  if (job.inverse.commentIds?.length) {
    // a comment someone has replied to is a conversation now, so it stays
    await query(
      `delete from comments c where c.id = any($1) and not exists (select 1 from comments r where r.parent_id = c.id)`,
      [job.inverse.commentIds],
    );
    room.sendEvent({ kind: 'comment', objectId: null, commentId: '' });
  }
  await notify('ai_progress', jobId);
  res.json({ ok: true });
});

// --- building inputs ------------------------------------------------------------

function buildInput(doc: Y.Doc, body: z.infer<typeof request>): JobInput {
  const all = listObjects(doc);
  const byId = new Map(all.map((o) => [o.id, o]));

  if (body.kind === 'cluster') {
    const picked = body.objectIds?.length ? body.objectIds.map((id) => byId.get(id)) : all.filter((o) => o.type === 'sticky');
    const notes = picked
      .filter((o): o is BoardObject => !!o && (o.type === 'sticky' || o.type === 'text') && o.text.trim() !== '');
    if (notes.length < 2) throw badRequest('Select at least two sticky notes with text');
    return { kind: 'cluster', notes: notes.map(({ id, text, x, y, w, h }) => ({ id, text, x, y, w, h })) };
  }

  if (body.kind === 'diagram') return { kind: 'diagram', prompt: body.prompt, at: body.at };

  if (body.kind === 'summary') {
    const frames = all.filter((o) => o.type === 'frame');
    const frameOf = (o: BoardObject) =>
      frames.find((f) => f.id !== o.id && inside(o, f))?.text || null;
    const votes = voteTotals(doc);
    const items = all
      .filter((o) => o.type !== 'connector' && o.type !== 'frame' && o.text.trim())
      .map((o) => ({ type: o.type, text: o.text, frame: frameOf(o), votes: votes.get(o.id) ?? 0 }));
    const right = all.length ? Math.max(...all.map((o) => o.x + o.w)) : 0;
    const top = all.length ? Math.min(...all.map((o) => o.y)) : 0;
    return { kind: 'summary', items, at: { x: right + 120, y: top } };
  }

  const scope = body.objectIds?.length ? body.objectIds.map((id) => byId.get(id)).filter(Boolean) as BoardObject[] : all;
  return {
    kind: 'critique',
    shapes: scope.filter((o) => o.type === 'rect' || o.type === 'ellipse' || o.type === 'sticky').map(({ id, type, text }) => ({ id, type, text })),
    edges: all.filter((o) => o.type === 'connector' && o.from && o.to).map((o) => ({ from: o.from!, to: o.to!, text: o.text })),
  };
}

const inside = (o: BoardObject, f: BoardObject) => {
  const cx = o.x + o.w / 2;
  const cy = o.y + o.h / 2;
  return cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h;
};

// --- applying results -------------------------------------------------------------

interface Inverse {
  deleteIds: string[];
  restore: { id: string; fields: Record<string, unknown> }[];
  /** objects the job removed, put back as they were on revert (missing on old jobs) */
  recreate?: BoardObject[];
  /** review comments the job left */
  commentIds?: string[];
}

/**
 * Turns a worker's plan into one CRDT transaction, tagged with the job and the
 * person who asked. Returns the inverse so the edit can be reverted later even
 * after the requester's undo stack is gone.
 */
export function applyPlan(doc: Y.Doc, jobId: string, plan: Plan): Inverse {
  const inverse: Inverse = { deleteIds: [], restore: [], recreate: [] };

  // Clustering the same notes again would leave the previous run's frames behind, empty,
  // under the new ones. Remove a frame only if an AI job made it and everything in it is moving out.
  if (plan.patch.length) {
    const moving = new Set(plan.patch.map((p) => p.id));
    const all = listObjects(doc);
    for (const f of all.filter((o) => o.type === 'frame' && o.aiJob)) {
      const contents = all.filter((o) => o.id !== f.id && o.type !== 'connector' && inside(o, f));
      if (!contents.length || !contents.every((o) => moving.has(o.id))) continue;
      inverse.recreate!.push(f);
      objectsOf(doc).delete(f.id);
    }
  }

  // A plan that only adds things (a diagram, a summary) must not land on top of the board.
  // Clustering moves notes into its own frames, so it's placed exactly as planned.
  const toCreate = plan.patch.length ? plan.create : placeClear(listObjects(doc), plan.create);

  // lift new objects above everything currently on the board, keeping their order
  let z: string | null = topKeyOf(doc);
  const created = [...toCreate].sort((a, b) => (a.z < b.z ? -1 : 1));
  for (const obj of created) {
    z = keyBetween(z, null);
    putObject(doc, { ...obj, z, aiJob: jobId });
    inverse.deleteIds.push(obj.id);
  }

  for (const { id, fields } of plan.patch) {
    const ymap = objectsOf(doc).get(id);
    if (!ymap) continue; // deleted while the model was thinking, skip it
    const before = readObject(id, ymap) as unknown as Record<string, unknown>;
    const prev: Record<string, unknown> = {};
    for (const key of Object.keys(fields)) prev[key] = before[key] ?? null;
    prev.aiJob = ymap.get('aiJob') ?? null;
    inverse.restore.push({ id, fields: prev });
    patchObject(doc, id, { ...fields, aiJob: jobId });
  }
  return inverse;
}

export function applyInverse(doc: Y.Doc, inverse: Inverse) {
  for (const id of inverse.deleteIds) objectsOf(doc).delete(id);
  for (const obj of inverse.recreate ?? []) if (!objectsOf(doc).has(obj.id)) putObject(doc, obj);
  for (const { id, fields } of inverse.restore) patchObject(doc, id, fields as Partial<BoardObject>);
}

async function applyReadyJob(jobId: string) {
  // whichever instance wins this update applies the job; the others see 0 rows
  const job = await one<{ board_id: string; requested_by: string; plan: Plan }>(
    `update ai_jobs set status = 'applying', updated_at = now() where id = $1 and status = 'ready'
     returning board_id, requested_by, plan`,
    [jobId],
  );
  if (!job) return;
  try {
    const room = await getRoom(job.board_id);
    const origin: AiOrigin = { kind: 'ai', jobId, requestedBy: job.requested_by };
    let inverse: Inverse = { deleteIds: [], restore: [], recreate: [] };
    if (job.plan.create.length || job.plan.patch.length) {
      room.transactAi(origin, (doc) => {
        inverse = applyPlan(doc, jobId, job.plan);
      });
    }
    inverse.commentIds = [];
    for (const c of job.plan.comments) {
      const id = newId();
      inverse.commentIds.push(id);
      await query('insert into comments (id, board_id, object_id, author_id, body) values ($1, $2, $3, $4, $5)', [
        id, job.board_id, c.objectId, 'mirro-ai', c.body,
      ]);
    }
    if (job.plan.comments.length) room.sendEvent({ kind: 'comment', objectId: null, commentId: '' });
    await query(`update ai_jobs set status = 'done', progress = 100, inverse = $2, updated_at = now() where id = $1`, [jobId, inverse]);
  } catch (err) {
    console.error(`applying job ${jobId} failed`, err);
    await query(`update ai_jobs set status = 'failed', message = 'Could not apply the result' where id = $1`, [jobId]);
  }
  await notify('ai_progress', jobId);
}

/** Each server instance listens; progress goes to its own sockets, results are applied once. */
export async function startAiApplier() {
  await listen(['ai_ready', 'ai_progress'], (channel, jobId) => {
    if (channel === 'ai_ready') return void applyReadyJob(jobId);
    void relayProgress(jobId);
  });
  // A server that died halfway through applying a job leaves it in 'applying' forever,
  // and that also counts against the user's 3-job limit. Re-applying is safe: the plan
  // carries fixed object ids, so applying it twice writes the same objects again.
  await query(
    `update ai_jobs set status = 'ready' where status = 'applying' and updated_at < now() - interval '2 minutes'`,
  );
  // catch results that finished while no server was listening (e.g. during a deploy)
  const missed = await query<{ id: string }>(`select id from ai_jobs where status = 'ready'`);
  for (const j of missed) void applyReadyJob(j.id);
}

async function relayProgress(jobId: string) {
  const job = await one('select board_id, status, progress, message, requested_by from ai_jobs where id = $1', [jobId]);
  if (!job) return;
  const event: BoardEvent = {
    kind: 'ai_job', jobId, status: job.status === 'ready' || job.status === 'applying' ? 'running' : job.status,
    progress: job.progress, message: job.message ?? undefined, requestedBy: job.requested_by,
  };
  peekRoom(job.board_id)?.sendEvent(event, undefined, true);
}
