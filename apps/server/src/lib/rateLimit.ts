import type { NextFunction, Request, Response } from 'express';

/**
 * The visitor's address. Render sits behind Cloudflare, so the last hop Express sees is
 * a proxy shared by everyone; limiting on that would let one busy minute lock out all
 * visitors. Cloudflare overwrites cf-connecting-ip itself, so a client can't fake it there.
 */
export const clientIp = (req: Request) => String(req.headers['cf-connecting-ip'] ?? req.ip ?? 'unknown');

/**
 * Small fixed-window limiter, in memory. Enough to stop password guessing and
 * guest-account spam on a single instance. With several instances each one
 * counts separately, which is fine for these limits.
 */
export function rateLimit(opts: { windowMs: number; max: number; key?: (req: Request) => string }) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt < now) hits.delete(k);
  }, opts.windowMs).unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = opts.key?.(req) ?? clientIp(req);
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt < now) {
      hits.set(key, { count: 1, resetAt: now + opts.windowMs });
      return next();
    }
    if (++entry.count > opts.max) {
      res.setHeader('Retry-After', Math.ceil((entry.resetAt - now) / 1000));
      return res.status(429).json({ error: 'Too many attempts, try again in a minute' });
    }
    next();
  };
}
