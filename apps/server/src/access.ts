import type { Role } from '@mirro/shared';
import { one } from './db/index.js';
import { forbidden, notFound } from './lib/http.js';

/**
 * The single place that answers "what can this user do on this board".
 * Every REST route and the websocket go through here, so the rules live
 * on the server only. The client hides buttons, but never decides.
 *
 * Precedence: explicit board role > workspace owner > workspace member (editor).
 */
export async function roleOn(boardId: string, userId: string): Promise<Role | null> {
  const row = await one<{ board_role: Role | null; ws_role: 'owner' | 'member' | null; exists: boolean }>(
    `select bm.role as board_role, wm.role as ws_role, true as exists
       from boards b
       left join board_members bm on bm.board_id = b.id and bm.user_id = $2
       left join workspace_members wm on wm.workspace_id = b.workspace_id and wm.user_id = $2
      where b.id = $1`,
    [boardId, userId],
  );
  if (!row) return null;
  if (row.board_role) return row.board_role;
  if (row.ws_role === 'owner') return 'owner';
  if (row.ws_role === 'member') return 'editor';
  return null;
}

export async function requireRole(boardId: string, userId: string, check: (r: Role) => boolean) {
  const exists = await one('select 1 from boards where id = $1', [boardId]);
  if (!exists) throw notFound('Board not found');
  const role = await roleOn(boardId, userId);
  // Same 404 for "no access" as for "missing", so board ids can't be probed.
  if (!role) throw notFound('Board not found');
  if (!check(role)) throw forbidden(`Your role on this board is ${role}`);
  return role;
}

/** SQL: ids of everyone who can open board $1, invited directly or through its workspace. */
export const BOARD_PEOPLE = `
  select user_id from board_members where board_id = $1
  union
  select wm.user_id from workspace_members wm join boards b on b.workspace_id = wm.workspace_id where b.id = $1`;
