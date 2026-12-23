import { Router } from 'express';
import { z } from 'zod';
import { checkPassword, hashPassword, requireUser, signToken } from '../auth.js';
import { one, tx } from '../db/index.js';
import { newId } from '../lib/ids.js';
import { HttpError, parse, unauthorized } from '../lib/http.js';
import { clientIp, rateLimit } from '../lib/rateLimit.js';

export const authRoutes = Router();

// Login is limited per IP *and* email, so guessing one account's password is slow
// without one shared office IP locking everyone out.
const loginLimit = rateLimit({ windowMs: 60_000, max: 10, key: (req) => `${clientIp(req)}|${String(req.body?.email ?? '').toLowerCase()}` });
const signupLimit = rateLimit({ windowMs: 60_000, max: 60 });

const credentials = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8, 'Use at least 8 characters'),
  name: z.string().trim().min(1).max(40).optional(),
});

authRoutes.post('/register', signupLimit, async (req, res) => {
  const body = parse(credentials, req.body);
  const taken = await one('select 1 from users where email = $1', [body.email]);
  if (taken) throw new HttpError(409, 'That email already has an account');
  const user = await createUserWithWorkspace({
    email: body.email,
    name: body.name ?? body.email.split('@')[0],
    passwordHash: await hashPassword(body.password),
  });
  res.status(201).json({ token: signToken(user.id), user });
});

authRoutes.post('/login', loginLimit, async (req, res) => {
  const body = parse(credentials.omit({ name: true }), req.body);
  const row = await one('select id, name, email, password_hash from users where email = $1', [body.email]);
  // same message either way, so this can't be used to check which emails exist
  if (!row?.password_hash || !(await checkPassword(body.password, row.password_hash))) {
    throw unauthorized('Email or password is wrong');
  }
  res.json({ token: signToken(row.id), user: { id: row.id, name: row.name, email: row.email } });
});

/** One click "try it" account. Reviewers shouldn't need to invent a password to see the app. */
authRoutes.post('/guest', signupLimit, async (req, res) => {
  const name = parse(z.object({ name: z.string().trim().min(1).max(40) }), req.body).name;
  const user = await createUserWithWorkspace({ email: null, name, passwordHash: null, guest: true });
  res.status(201).json({ token: signToken(user.id), user });
});

authRoutes.get('/me', requireUser, (req, res) => {
  res.json({ user: req.user });
});

export async function createUserWithWorkspace(u: { email: string | null; name: string; passwordHash: string | null; guest?: boolean }) {
  const id = newId();
  const wsId = newId();
  await tx(async (c) => {
    await c.query('insert into users (id, email, name, password_hash, is_guest) values ($1, $2, $3, $4, $5)', [
      id, u.email, u.name, u.passwordHash, Boolean(u.guest),
    ]);
    await c.query('insert into workspaces (id, name, created_by) values ($1, $2, $3)', [wsId, `${u.name}'s workspace`, id]);
    await c.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`, [wsId, id]);
  });
  return { id, name: u.name, email: u.email, workspaceId: wsId };
}
