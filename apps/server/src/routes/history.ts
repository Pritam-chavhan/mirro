import { Router } from 'express';
import { z } from 'zod';
import * as Y from 'yjs';
import { canEdit, canView, objectsOf, setText, textOf, textValue } from '@mirro/shared';
import { requireUser } from '../auth.js';
import { requireRole } from '../access.js';
import { query } from '../db/index.js';
import { notFound, parse } from '../lib/http.js';
import { getRoom } from '../sync/room.js';
import { loadVersion, saveVersion } from '../sync/persistence.js';

export const historyRoutes = Router();
historyRoutes.use(requireUser);

historyRoutes.get('/boards/:boardId/versions', async (req, res) => {
  await requireRole(req.params.boardId, req.user!.id, canView);
  const versions = await query(
    `select v.id, v.label, v.object_count, v.created_at, u.name as created_by
       from board_versions v left join users u on u.id = v.created_by
      where v.board_id = $1 order by v.created_at desc limit 100`,
    [req.params.boardId],
  );
  res.json({ versions });
});

historyRoutes.post('/boards/:boardId/versions', async (req, res) => {
  await requireRole(req.params.boardId, req.user!.id, canEdit);
  const { label } = parse(z.object({ label: z.string().trim().min(1).max(80).default('Saved version') }), req.body ?? {});
  const room = await getRoom(req.params.boardId);
  const id = await saveVersion(req.params.boardId, room.doc, label, req.user!.id);
  res.status(201).json({ id });
});

/**
 * Restore is a forward edit, not a rewind. We diff the old version against the
 * live doc and write the difference as a normal CRDT transaction. So:
 *  - everyone connected sees it live,
 *  - nobody's offline edits are thrown away (they merge on top),
 *  - and we save the current state first, so a restore can itself be undone.
 */
historyRoutes.post('/boards/:boardId/versions/:versionId/restore', async (req, res) => {
  const { boardId, versionId } = req.params;
  await requireRole(boardId, req.user!.id, canEdit);
  const old = await loadVersion(boardId, versionId);
  if (!old) throw notFound('Version not found');

  const room = await getRoom(boardId);
  await saveVersion(boardId, room.doc, 'Before restore', req.user!.id);
  room.transactApi((doc) => restoreInto(doc, old));
  room.sendEvent({ kind: 'restored', versionId, by: req.user!.name });
  res.json({ ok: true });
});

export function restoreInto(live: Y.Doc, old: Y.Doc) {
  const liveObjects = objectsOf(live);
  const oldObjects = objectsOf(old);
  for (const id of [...liveObjects.keys()]) if (!oldObjects.has(id)) liveObjects.delete(id);
  oldObjects.forEach((oldMap, id) => {
    let target = liveObjects.get(id);
    if (!target) {
      target = new Y.Map();
      liveObjects.set(id, target);
    }
    for (const key of [...target.keys()]) if (!oldMap.has(key)) target.delete(key);
    oldMap.forEach((value, key) => {
      // Y types belong to one doc and can't be moved into another, so text is copied as content
      if (key === 'text') setText(textOf(target!), textValue(value));
      else if (target!.get(key) !== value) target!.set(key, value);
    });
  });
}
