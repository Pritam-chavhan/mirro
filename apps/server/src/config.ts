const env = process.env;

function required(name: string, devFallback?: string) {
  const value = env[name] ?? (env.NODE_ENV !== 'production' ? devFallback : undefined);
  if (!value) throw new Error(`Missing env var ${name}`);
  return value;
}

export const config = {
  port: Number(env.PORT ?? 4000),
  databaseUrl: required('DATABASE_URL', 'postgres://postgres@localhost/mirro?host=/tmp'),
  jwtSecret: required('JWT_SECRET', 'dev-only-secret-change-me'),
  webOrigin: env.WEB_ORIGIN ?? 'http://localhost:5173',
  /** test hooks under /api/eval, off unless explicitly enabled */
  evalHooks: env.EVAL_HOOKS === '1',
  redisUrl: env.REDIS_URL,
  geminiKey: env.GEMINI_API_KEY,
  /** tried in order until one answers; GEMINI_MODEL (comma-separated) overrides */
  geminiModels: (env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.5-flash').split(',').map((m) => m.trim()),
  /** run the AI worker inside the server process (handy on single-dyno free hosting) */
  embeddedWorker: env.EMBEDDED_WORKER === '1',

  // persistence tuning, see ARCHITECTURE.md "Storage"
  flushMs: 250,
  compactAfterUpdates: 300,
  autoVersionEveryMs: 10 * 60_000,
  // keep a board in memory for a while after the last person leaves, so reopening it
  // (or a test opening it right after the API filled it) doesn't reload from Postgres
  roomIdleMs: 10 * 60_000,
};
