import * as Y from 'yjs';
import { listObjects } from '@mirro/shared';
import { one, query, tx } from '../db/index.js';
import { newId } from '../lib/ids.js';

/**
 * Storage model (see ARCHITECTURE.md):
 *
 *   board_snapshots  one row per board, the full doc state up to `upto_id`
 *   board_updates    append-only log of incremental Yjs updates after that
 *
 * Loading = apply snapshot, then every update with id > upto_id. Yjs updates are
 * commutative and idempotent, so replaying one twice or out of order is harmless.
 * That is what makes compaction safe to run while new updates keep arriving.
 */

export async function loadDoc(boardId: string) {
  const doc = new Y.Doc();
  const snap = await one<{ data: Buffer; upto_id: string }>(
    'select data, upto_id from board_snapshots where board_id = $1',
    [boardId],
  );
  if (snap) Y.applyUpdate(doc, new Uint8Array(snap.data));
  const updates = await query<{ id: string; data: Buffer }>(
    'select id, data from board_updates where board_id = $1 and id > $2 order by id',
    [boardId, snap?.upto_id ?? 0],
  );
  if (updates.length) Y.applyUpdate(doc, Y.mergeUpdates(updates.map((u) => new Uint8Array(u.data))));
  return { doc, pendingUpdates: updates.length };
}

export async function appendUpdate(boardId: string, update: Uint8Array) {
  await query('insert into board_updates (board_id, data) values ($1, $2)', [boardId, Buffer.from(update)]);
  await query('update boards set updated_at = now() where id = $1', [boardId]);
}

/**
 * Folds the update log into the snapshot, using only what's in the database.
 *
 * An earlier version encoded the room's in-memory doc. That breaks with two
 * server instances: instance A could compact while an update that instance B
 * had already written was still on its way to A over Redis. A's snapshot would
 * miss it, and then A would delete that row. Building the snapshot from
 * "old snapshot + every row up to max(id)" can't miss anything, because those
 * rows are exactly what gets deleted. A per-board advisory lock keeps two
 * instances from compacting the same board at once.
 *
 * The merge goes through a fresh Y.Doc rather than Y.mergeUpdates so deleted
 * content gets garbage-collected and the snapshot doesn't grow forever.
 */
export async function compact(boardId: string) {
  await tx(async (c) => {
    await c.query('select pg_advisory_xact_lock(hashtext($1))', [boardId]);
    const head = await c.query<{ max: string | null }>('select max(id) as max from board_updates where board_id = $1', [boardId]);
    const max = head.rows[0]?.max;
    if (!max) return;
    const snap = await c.query<{ data: Buffer }>('select data from board_snapshots where board_id = $1', [boardId]);
    const rows = await c.query<{ data: Buffer }>('select data from board_updates where board_id = $1 and id <= $2 order by id', [boardId, max]);

    const doc = new Y.Doc();
    if (snap.rows[0]) Y.applyUpdate(doc, new Uint8Array(snap.rows[0].data));
    for (const r of rows.rows) Y.applyUpdate(doc, new Uint8Array(r.data));
    const state = Y.encodeStateAsUpdate(doc);
    doc.destroy();

    await c.query(
      `insert into board_snapshots (board_id, data, upto_id) values ($1, $2, $3)
       on conflict (board_id) do update set data = excluded.data, upto_id = excluded.upto_id, updated_at = now()`,
      [boardId, Buffer.from(state), max],
    );
    await c.query('delete from board_updates where board_id = $1 and id <= $2', [boardId, max]);
  });
}

export async function saveVersion(boardId: string, doc: Y.Doc, label: string, userId: string | null) {
  const id = newId();
  await query(
    'insert into board_versions (id, board_id, label, data, object_count, created_by) values ($1, $2, $3, $4, $5, $6)',
    [id, boardId, label, Buffer.from(Y.encodeStateAsUpdate(doc)), listObjects(doc).length, userId],
  );
  // Each version is a full copy of the board. Named ones are kept; autosaves only the
  // latest 30, so an active board can't fill the database.
  if (!userId) {
    await query(
      `delete from board_versions where id in (
         select id from board_versions where board_id = $1 and created_by is null order by created_at desc offset 30)`,
      [boardId],
    );
  }
  return id;
}

export async function loadVersion(boardId: string, versionId: string) {
  const row = await one<{ data: Buffer }>('select data from board_versions where id = $1 and board_id = $2', [versionId, boardId]);
  if (!row) return null;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(row.data));
  return doc;
}
