import { Router } from 'express';
import { z } from 'zod';
import { canComment, canView } from '@mirro/shared';
import { requireUser } from '../auth.js';
import { BOARD_PEOPLE, requireRole, roleOn } from '../access.js';
import { one, query, tx } from '../db/index.js';
import { newId } from '../lib/ids.js';
import { forbidden, notFound, parse } from '../lib/http.js';
import { emitEvent } from '../sync/room.js';

export const commentRoutes = Router();
commentRoutes.use(requireUser);

commentRoutes.get('/boards/:boardId/comments', async (req, res) => {
  await requireRole(req.params.boardId, req.user!.id, canView);
  const comments = await query(
    `select c.id, c.object_id, c.parent_id, c.body, c.mentions, c.resolved, c.created_at,
            u.id as author_id, u.name as author_name
       from comments c join users u on u.id = c.author_id
      where c.board_id = $1 order by c.created_at`,
    [req.params.boardId],
  );
  res.json({ comments });
});

commentRoutes.post('/boards/:boardId/comments', async (req, res) => {
  const { boardId } = req.params;
  await requireRole(boardId, req.user!.id, canComment);
  const body = parse(
    z.object({
      body: z.string().trim().min(1).max(4000),
      objectId: z.string().nullable().default(null),
      parentId: z.string().nullable().default(null),
      mentions: z.array(z.string()).max(20).default([]),
    }),
    req.body,
  );

  if (body.parentId) {
    const parent = await one('select 1 from comments where id = $1 and board_id = $2', [body.parentId, boardId]);
    if (!parent) throw notFound('Thread not found');
  }

  // Only notify people who can actually open the board. The client sends ids
  // it picked from the member list, but we don't trust that list.
  const mentions: string[] = [];
  const named = await namedInText(boardId, body.body);
  for (const userId of new Set([...body.mentions, ...named])) {
    if (userId !== req.user!.id && (await roleOn(boardId, userId))) mentions.push(userId);
  }

  const id = newId();
  const notified = [...mentions];
  await tx(async (c) => {
    await c.query(
      'insert into comments (id, board_id, object_id, parent_id, author_id, body, mentions) values ($1, $2, $3, $4, $5, $6, $7)',
      [id, boardId, body.objectId, body.parentId, req.user!.id, body.body, mentions],
    );
    for (const userId of mentions) {
      await c.query(`insert into notifications (id, user_id, board_id, comment_id, kind) values ($1, $2, $3, $4, 'mention')`, [newId(), userId, boardId, id]);
    }
    // replying to a thread notifies the person who started it
    if (body.parentId) {
      const root = await c.query('select author_id from comments where id = $1', [body.parentId]);
      const author = root.rows[0]?.author_id;
      if (author && author !== req.user!.id && !mentions.includes(author)) {
        await c.query(`insert into notifications (id, user_id, board_id, comment_id, kind) values ($1, $2, $3, $4, 'reply')`, [newId(), author, boardId, id]);
        notified.push(author);
      }
    }
  });

  emitEvent(boardId, { kind: 'comment', objectId: body.objectId, commentId: id });
  for (const userId of notified) {
    emitEvent(boardId, { kind: 'notification', userId, reason: mentions.includes(userId) ? 'mention' : 'reply' }, userId);
  }

  res.status(201).json({ id });
});

commentRoutes.patch('/boards/:boardId/comments/:id', async (req, res) => {
  const role = await requireRole(req.params.boardId, req.user!.id, canComment);
  const { resolved } = parse(z.object({ resolved: z.boolean() }), req.body);
  const c = await one('select author_id from comments where id = $1 and board_id = $2', [req.params.id, req.params.boardId]);
  if (!c) throw notFound('Comment not found');
  if (c.author_id !== req.user!.id && role !== 'owner' && role !== 'editor') throw forbidden();
  await query('update comments set resolved = $2 where id = $1', [req.params.id, resolved]);
  emitEvent(req.params.boardId, { kind: 'comment', objectId: null, commentId: req.params.id });
  res.json({ ok: true });
});

/**
 * "@Asha can you check this" counts as a mention even if the client sent no ids,
 * e.g. the name was typed by hand or the comment came straight from the API.
 */
async function namedInText(boardId: string, text: string) {
  if (!text.includes('@')) return [];
  const members = await query<{ id: string; name: string }>(
    `select u.id, u.name from users u where u.id in (${BOARD_PEOPLE})`,
    [boardId],
  );
  const lower = text.toLowerCase();
  return members.filter(({ name }) => {
    const at = lower.indexOf(`@${name.toLowerCase()}`);
    // the name must end there: "@Ann" is not a mention inside "@Anna"
    return at >= 0 && !/[\p{L}\p{N}]/u.test(lower[at + 1 + name.length] ?? '');
  }).map((m) => m.id);
}

commentRoutes.get('/notifications', async (req, res) => {
  const notifications = await query(
    `select n.id, n.kind, n.board_id, n.comment_id, n.read_at, n.created_at,
            b.title as board_title, c.body, c.object_id, u.name as from_name
       from notifications n
       join boards b on b.id = n.board_id
       left join comments c on c.id = n.comment_id
       left join users u on u.id = c.author_id
      where n.user_id = $1 order by n.created_at desc limit 50`,
    [req.user!.id],
  );
  res.json({ notifications, unread: notifications.filter((n) => !n.read_at).length });
});

commentRoutes.post('/notifications/read', async (req, res) => {
  await query('update notifications set read_at = now() where user_id = $1 and read_at is null', [req.user!.id]);
  res.json({ ok: true });
});
