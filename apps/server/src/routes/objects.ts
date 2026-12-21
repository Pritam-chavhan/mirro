import { Router } from 'express';
import { z } from 'zod';
import {
  OBJECT_TYPES, DEFAULT_COLORS, canEdit, canView, listObjects, objectsOf, patchObject, putObject, readObject, topKey,
  type BoardObject,
} from '@mirro/shared';
import { requireUser } from '../auth.js';
import { requireRole } from '../access.js';
import { newId } from '../lib/ids.js';
import { notFound, parse } from '../lib/http.js';
import { getRoom } from '../sync/room.js';

/**
 * REST view of the board. These are the endpoints the automated tests hit,
 * but they're also just a normal API. Writes go into the same Y.Doc the canvas
 * uses, so every open browser sees them over the websocket in the same tick.
 */
export const objectRoutes = Router();
objectRoutes.use(requireUser);

const coord = z.number().finite();
const fields = z.object({
  type: z.enum(OBJECT_TYPES),
  x: coord,
  y: coord,
  w: coord.nonnegative(),
  h: coord.nonnegative(),
  text: z.string().max(10_000),
  color: z.string().max(32),
  from: z.string(),
  to: z.string(),
});
const createBody = fields.extend({
  w: fields.shape.w.default(160),
  h: fields.shape.h.default(100),
  text: fields.shape.text.default(''),
  color: fields.shape.color.optional(),
  from: fields.shape.from.optional(),
  to: fields.shape.to.optional(),
});
// No defaults here: a PATCH must only touch the fields it names.
const patchBody = fields.partial().strict();

objectRoutes.get('/boards/:boardId/objects', async (req, res) => {
  await requireRole(req.params.boardId, req.user!.id, canView);
  const room = await getRoom(req.params.boardId);
  res.json({ objects: listObjects(room.doc) });
});

objectRoutes.get('/boards/:boardId/objects/:id', async (req, res) => {
  await requireRole(req.params.boardId, req.user!.id, canView);
  const room = await getRoom(req.params.boardId);
  const ymap = objectsOf(room.doc).get(req.params.id);
  if (!ymap) throw notFound('Object not found');
  res.json(readObject(req.params.id, ymap));
});

objectRoutes.post('/boards/:boardId/objects', async (req, res) => {
  await requireRole(req.params.boardId, req.user!.id, canEdit);
  const body = parse(createBody, req.body);
  const room = await getRoom(req.params.boardId);
  const id = newId();
  room.transactApi((doc) => {
    const obj: BoardObject = {
      ...body,
      id,
      color: body.color ?? DEFAULT_COLORS[body.type],
      z: topKey(listObjects(doc)),
      createdBy: req.user!.id,
    };
    putObject(doc, obj);
  });
  res.status(201).json({ id });
});

objectRoutes.patch('/boards/:boardId/objects/:id', async (req, res) => {
  await requireRole(req.params.boardId, req.user!.id, canEdit);
  const fields = parse(patchBody, req.body);
  const room = await getRoom(req.params.boardId);
  let found = false;
  room.transactApi((doc) => {
    found = patchObject(doc, req.params.id, fields);
  });
  if (!found) throw notFound('Object not found');
  res.json({ id: req.params.id });
});

objectRoutes.delete('/boards/:boardId/objects/:id', async (req, res) => {
  await requireRole(req.params.boardId, req.user!.id, canEdit);
  const room = await getRoom(req.params.boardId);
  let found = false;
  room.transactApi((doc) => {
    found = objectsOf(doc).has(req.params.id);
    objectsOf(doc).delete(req.params.id);
  });
  if (!found) throw notFound('Object not found');
  res.status(204).end();
});
