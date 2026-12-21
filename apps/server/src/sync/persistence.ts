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
 * Folds the update log into the snapshot. We note the highest update id we are
 * folding in *before* encoding, write the snapshot, then delete only rows up to
 * that id. Anything appended meanwhile stays in the log and is replayed on load.
 */
export async function compact(boardId: string, doc: Y.Doc) {
  const head = await one<{ max: string | null }>('select max(id) as max from board_updates where board_id = $1', [boardId]);
  if (!head?.max) return;
  const state = Y.encodeStateAsUpdate(doc);
  await tx(async (c) => {
    await c.query(
      `insert into board_snapshots (board_id, data, upto_id) values ($1, $2, $3)
       on conflict (board_id) do update set data = excluded.data, upto_id = excluded.upto_id, updated_at = now()
       where board_snapshots.upto_id < excluded.upto_id`,
      [boardId, Buffer.from(state), head.max],
    );
    await c.query('delete from board_updates where board_id = $1 and id <= $2', [boardId, head.max]);
  });
}

export async function saveVersion(boardId: string, doc: Y.Doc, label: string, userId: string | null) {
  const id = newId();
  await query(
    'insert into board_versions (id, board_id, label, data, object_count, created_by) values ($1, $2, $3, $4, $5, $6)',
    [id, boardId, label, Buffer.from(Y.encodeStateAsUpdate(doc)), listObjects(doc).length, userId],
  );
  return id;
}

export async function loadVersion(boardId: string, versionId: string) {
  const row = await one<{ data: Buffer }>('select data from board_versions where id = $1 and board_id = $2', [versionId, boardId]);
  if (!row) return null;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(row.data));
  return doc;
}
