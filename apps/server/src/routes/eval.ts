import { Router } from 'express';
import { signToken } from '../auth.js';
import { tx } from '../db/index.js';
import { newId } from '../lib/ids.js';

/**
 * POST /api/eval/session -> a fresh board with one user per role.
 * Only mounted when EVAL_HOOKS=1. Users are guests (no password), so the
 * tokens returned here are the only way in.
 */
export const evalRoutes = Router();

evalRoutes.post('/session', async (_req, res) => {
  const roles = ['owner', 'editor', 'commenter', 'viewer'] as const;
  const users = roles.map((role) => ({ id: newId(), role, name: `Eval ${role}` }));
  const wsId = newId();
  const boardId = newId();
  const owner = users[0];

  await tx(async (c) => {
    for (const u of users) {
      await c.query('insert into users (id, name, is_guest) values ($1, $2, true)', [u.id, u.name]);
    }
    await c.query('insert into workspaces (id, name, created_by) values ($1, $2, $3)', [wsId, 'Eval workspace', owner.id]);
    await c.query(`insert into workspace_members values ($1, $2, 'owner')`, [wsId, owner.id]);
    await c.query('insert into boards (id, workspace_id, title, created_by) values ($1, $2, $3, $4)', [boardId, wsId, 'Eval board', owner.id]);
    for (const u of users) {
      await c.query('insert into board_members values ($1, $2, $3)', [boardId, u.id, u.role]);
    }
  });

  res.status(201).json({
    board_id: boardId,
    owner_token: signToken(users[0].id),
    editor_token: signToken(users[1].id),
    commenter_token: signToken(users[2].id),
    viewer_token: signToken(users[3].id),
  });
});
