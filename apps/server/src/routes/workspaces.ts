import { Router } from 'express';
import { z } from 'zod';
import { isRole, canManage, canView, type Role } from '@mirro/shared';
import { requireUser } from '../auth.js';
import { BOARD_PEOPLE, requireRole, roleOn } from '../access.js';
import { one, query, tx } from '../db/index.js';
import { newId, newToken } from '../lib/ids.js';
import { badRequest, forbidden, notFound, parse } from '../lib/http.js';
import { applyRole, getRoom } from '../sync/room.js';
import { applyTemplate } from '../templates.js';

export const workspaceRoutes = Router();
workspaceRoutes.use(requireUser);

workspaceRoutes.get('/workspaces', async (req, res) => {
  const workspaces = await query(
    `select w.id, w.name, wm.role from workspaces w
       join workspace_members wm on wm.workspace_id = w.id
      where wm.user_id = $1 order by w.created_at`,
    [req.user!.id],
  );
  res.json({ workspaces });
});

workspaceRoutes.post('/workspaces', async (req, res) => {
  const { name } = parse(z.object({ name: z.string().trim().min(1).max(60) }), req.body);
  const id = newId();
  await tx(async (c) => {
    await c.query('insert into workspaces (id, name, created_by) values ($1, $2, $3)', [id, name, req.user!.id]);
    await c.query(`insert into workspace_members values ($1, $2, 'owner')`, [id, req.user!.id]);
  });
  res.status(201).json({ id, name, role: 'owner' });
});

async function requireWorkspace(id: string, userId: string, ownerOnly = false) {
  const m = await one<{ role: string }>('select role from workspace_members where workspace_id = $1 and user_id = $2', [id, userId]);
  if (!m) throw notFound('Workspace not found');
  if (ownerOnly && m.role !== 'owner') throw forbidden('Only the workspace owner can do that');
}

workspaceRoutes.get('/workspaces/:id/members', async (req, res) => {
  await requireWorkspace(req.params.id, req.user!.id);
  const members = await query(
    `select u.id, u.name, wm.role from workspace_members wm join users u on u.id = wm.user_id
      where wm.workspace_id = $1 order by wm.role desc, u.name`,
    [req.params.id],
  );
  res.json({ members });
});

/** One reusable invite link per workspace. Members can edit every board in it. */
workspaceRoutes.post('/workspaces/:id/invites', async (req, res) => {
  await requireWorkspace(req.params.id, req.user!.id, true);
  const live = await one<{ token: string }>('select token from workspace_invites where workspace_id = $1 and revoked_at is null limit 1', [req.params.id]);
  const token = live?.token ?? newToken();
  if (!live) await query('insert into workspace_invites (token, workspace_id, created_by) values ($1, $2, $3)', [token, req.params.id, req.user!.id]);
  res.status(201).json({ token });
});

workspaceRoutes.post('/workspace-invites/:token/join', async (req, res) => {
  const invite = await one<{ workspace_id: string }>('select workspace_id from workspace_invites where token = $1 and revoked_at is null', [req.params.token]);
  if (!invite) throw forbidden('This invite was revoked or never existed');
  await query(`insert into workspace_members values ($1, $2, 'member') on conflict do nothing`, [invite.workspace_id, req.user!.id]);
  res.json({ workspaceId: invite.workspace_id });
});

/** Removing someone also revokes the invite link, or they could just walk back in. */
workspaceRoutes.delete('/workspaces/:id/members/:userId', async (req, res) => {
  const { id, userId } = req.params;
  await requireWorkspace(id, req.user!.id, userId !== req.user!.id);
  const gone = await one(`delete from workspace_members where workspace_id = $1 and user_id = $2 and role = 'member' returning user_id`, [id, userId]);
  if (!gone) throw badRequest('Only members can be removed, not the owner');
  await query('update workspace_invites set revoked_at = now() where workspace_id = $1 and revoked_at is null', [id]);
  const boards = await query<{ id: string }>('select id from boards where workspace_id = $1', [id]);
  for (const b of boards) applyRole(b.id, userId, await roleOn(b.id, userId));
  res.status(204).end();
});

/** Boards I can open: everything in my workspaces plus boards shared with me directly. */
workspaceRoutes.get('/boards', async (req, res) => {
  const boards = await query(
    `select b.id, b.title, b.workspace_id, b.updated_at, w.name as workspace_name,
            coalesce(bm.role, case wm.role when 'owner' then 'owner' when 'member' then 'editor' end) as role
       from boards b
       join workspaces w on w.id = b.workspace_id
       left join board_members bm on bm.board_id = b.id and bm.user_id = $1
       left join workspace_members wm on wm.workspace_id = b.workspace_id and wm.user_id = $1
      where bm.user_id is not null or wm.user_id is not null
      order by b.updated_at desc limit 200`,
    [req.user!.id],
  );
  res.json({ boards });
});

workspaceRoutes.post('/boards', async (req, res) => {
  const body = parse(
    z.object({
      workspaceId: z.string(),
      title: z.string().trim().min(1).max(80).default('Untitled board'),
      template: z.enum(['blank', 'retro', 'journey', 'design', 'tour']).default('blank'),
    }),
    req.body,
  );
  const member = await one(`select role from workspace_members where workspace_id = $1 and user_id = $2`, [body.workspaceId, req.user!.id]);
  if (!member) throw notFound('Workspace not found');
  const id = newId();
  await tx(async (c) => {
    await c.query('insert into boards (id, workspace_id, title, created_by) values ($1, $2, $3, $4)', [id, body.workspaceId, body.title, req.user!.id]);
    await c.query(`insert into board_members values ($1, $2, 'owner')`, [id, req.user!.id]);
  });
  const template = body.template;
  if (template !== 'blank') {
    const room = await getRoom(id);
    room.transactApi((doc) => applyTemplate(doc, template, req.user!.id));
  }
  res.status(201).json({ id, title: body.title });
});

workspaceRoutes.get('/boards/:id', async (req, res) => {
  const role = await requireRole(req.params.id, req.user!.id, canView);
  const board = await one('select id, title, workspace_id, created_at from boards where id = $1', [req.params.id]);
  res.json({ board: { ...board, role } });
});

workspaceRoutes.patch('/boards/:id', async (req, res) => {
  await requireRole(req.params.id, req.user!.id, (r) => r === 'owner' || r === 'editor');
  const { title } = parse(z.object({ title: z.string().trim().min(1).max(80) }), req.body);
  await query('update boards set title = $2 where id = $1', [req.params.id, title]);
  res.json({ ok: true });
});

// --- members & roles ---------------------------------------------------------

workspaceRoutes.get('/boards/:id/members', async (req, res) => {
  await requireRole(req.params.id, req.user!.id, canView);
  const members = await query(
    // includes people who get in through the workspace; `direct` says who can be removed here
    `select u.id, u.name, u.email, bm.user_id is not null as direct,
            coalesce(bm.role, case wm.role when 'owner' then 'owner' else 'editor' end) as role
       from boards b
       join users u on u.id in (${BOARD_PEOPLE})
       left join board_members bm on bm.board_id = b.id and bm.user_id = u.id
       left join workspace_members wm on wm.workspace_id = b.workspace_id and wm.user_id = u.id
      where b.id = $1 order by u.name`,
    [req.params.id],
  );
  res.json({ members });
});

workspaceRoutes.put('/boards/:id/members/:userId', async (req, res) => {
  await requireRole(req.params.id, req.user!.id, canManage);
  const { role } = parse(z.object({ role: z.string().refine(isRole, 'Unknown role') }), req.body);
  if (!(await one('select 1 from users where id = $1', [req.params.userId]))) throw notFound('No such user');
  const current = await one<{ role: Role }>('select role from board_members where board_id = $1 and user_id = $2', [req.params.id, req.params.userId]);
  if (current?.role === 'owner' && role !== 'owner') await assertAnotherOwner(req.params.id);
  await query(
    `insert into board_members values ($1, $2, $3) on conflict (board_id, user_id) do update set role = excluded.role`,
    [req.params.id, req.params.userId, role],
  );
  // live sockets pick up the new role immediately, no reconnect needed
  applyRole(req.params.id, req.params.userId, role as Role);
  res.json({ ok: true });
});

/** Remove someone (owners), or leave the board yourself. Their open tabs are disconnected at once. */
workspaceRoutes.delete('/boards/:id/members/:userId', async (req, res) => {
  const { id, userId } = req.params;
  await requireRole(id, req.user!.id, (r) => canManage(r) || userId === req.user!.id);
  const member = await one<{ role: Role }>('select role from board_members where board_id = $1 and user_id = $2', [id, userId]);
  if (!member) throw notFound('That person was not invited to this board directly');
  if (member.role === 'owner') await assertAnotherOwner(id);
  await query('delete from board_members where board_id = $1 and user_id = $2', [id, userId]);
  // a workspace member still gets in through the workspace, with that role
  applyRole(id, userId, await roleOn(id, userId));
  res.status(204).end();
});

async function assertAnotherOwner(boardId: string) {
  const owners = await one<{ n: number }>(`select count(*)::int as n from board_members where board_id = $1 and role = 'owner'`, [boardId]);
  if ((owners?.n ?? 0) <= 1) throw badRequest('A board needs at least one owner');
}

// --- share links -------------------------------------------------------------

workspaceRoutes.get('/boards/:id/share-links', async (req, res) => {
  await requireRole(req.params.id, req.user!.id, canManage);
  const links = await query(
    'select token, role, created_at from share_links where board_id = $1 and revoked_at is null order by created_at desc',
    [req.params.id],
  );
  res.json({ links });
});

workspaceRoutes.post('/boards/:id/share-links', async (req, res) => {
  await requireRole(req.params.id, req.user!.id, canManage);
  const { role } = parse(z.object({ role: z.enum(['editor', 'commenter', 'viewer']) }), req.body);
  const token = newToken();
  await query('insert into share_links (token, board_id, role, created_by) values ($1, $2, $3, $4)', [token, req.params.id, role, req.user!.id]);
  res.status(201).json({ token, role });
});

workspaceRoutes.delete('/boards/:id/share-links/:token', async (req, res) => {
  await requireRole(req.params.id, req.user!.id, canManage);
  await query('update share_links set revoked_at = now() where token = $1 and board_id = $2', [req.params.token, req.params.id]);
  res.json({ ok: true });
});

/** Accepting a link never downgrades someone who already has a better role. */
workspaceRoutes.post('/share/:token/join', async (req, res) => {
  const link = await one<{ board_id: string; role: Role }>(
    'select board_id, role from share_links where token = $1 and revoked_at is null',
    [req.params.token],
  );
  if (!link) throw forbidden('This link was revoked or never existed');
  await query(
    `insert into board_members values ($1, $2, $3)
     on conflict (board_id, user_id) do update set role = case
       when array_position(array['viewer','commenter','editor','owner'], board_members.role)
          >= array_position(array['viewer','commenter','editor','owner'], excluded.role)
       then board_members.role else excluded.role end`,
    [link.board_id, req.user!.id, link.role],
  );
  res.json({ boardId: link.board_id });
});
