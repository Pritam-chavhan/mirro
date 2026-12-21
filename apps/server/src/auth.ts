import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import { config } from './config.js';
import { one } from './db/index.js';
import { unauthorized } from './lib/http.js';

export interface AuthUser {
  id: string;
  name: string;
  email: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export const hashPassword = (plain: string) => bcrypt.hash(plain, 10);
export const checkPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);

export function signToken(userId: string) {
  return jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: '30d' });
}

/** Returns the user for a bearer token, or null. Looks the user up so deleted users lose access. */
export async function userFromToken(token: string | undefined | null): Promise<AuthUser | null> {
  if (!token) return null;
  let sub: string;
  try {
    sub = (jwt.verify(token, config.jwtSecret) as jwt.JwtPayload).sub as string;
  } catch {
    return null;
  }
  const row = await one<AuthUser>('select id, name, email from users where id = $1', [sub]);
  return row ?? null;
}

export function bearer(req: Request) {
  const header = req.headers.authorization ?? '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
}

export async function requireUser(req: Request, _res: Response, next: NextFunction) {
  const user = await userFromToken(bearer(req));
  if (!user) return next(unauthorized());
  req.user = user;
  next();
}
