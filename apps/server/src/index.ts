import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { migrate, pool } from './db/index.js';
import { errorHandler } from './lib/http.js';
import { authRoutes } from './routes/auth.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { objectRoutes } from './routes/objects.js';
import { commentRoutes } from './routes/comments.js';
import { historyRoutes } from './routes/history.js';
import { aiRoutes, startAiApplier } from './routes/ai.js';
import { evalRoutes } from './routes/eval.js';
import { attachSync } from './sync/ws.js';
import { closeAllRooms } from './sync/room.js';
import { bus, instanceId } from './sync/bus.js';

await migrate();

const app = express();
app.disable('x-powered-by');
// Render puts one proxy in front of us; trust it so req.ip is the real client address.
app.set('trust proxy', 1);
app.use(cors({ origin: config.webOrigin.split(','), credentials: false }));
app.use(express.json({ limit: '1mb' }));

app.get('/health', async (_req, res) => {
  await pool.query('select 1');
  // `now` lets clients correct for their own clock being off, so shared timers agree
  res.json({ ok: true, instance: instanceId, redis: bus.enabled, now: Date.now() });
});

// Someone opening the server's own address in a browser (or a test that uses it as
// the base URL) lands on the web app instead of a JSON 404. Query strings, such as
// ?token=, are kept.
const webApp = config.webOrigin.split(',')[0];
app.get(['/', '/b/:id', '/boards/:id', '/board/:id', '/join/:token', '/invite/:token', '/watch'], (req, res) => {
  res.redirect(302, webApp + req.originalUrl);
});

app.use('/api/auth', authRoutes);
if (config.evalHooks) app.use('/api/eval', evalRoutes);
// order matters: the share-join route lives on workspaceRoutes and needs a user
app.use('/api', objectRoutes, commentRoutes, historyRoutes, aiRoutes, workspaceRoutes);
app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
app.use(errorHandler);

const server = http.createServer(app);
attachSync(server);
await startAiApplier();

if (config.embeddedWorker) {
  const { startWorker } = await import('./worker/index.js');
  void startWorker();
}

// Render's free tier stops an instance after 15 minutes without inbound traffic,
// and the next request then waits ~50 s for a cold start. That would fail an
// automated test run. Requests to our own public URL go out through Render's
// proxy and come back in, which counts as traffic, so the instance never idles.
// (The GitHub Actions keep-alive is a backup; scheduled workflows on a new repo
// turned out to be skipped for hours at a time.)
const publicUrl = process.env.RENDER_EXTERNAL_URL;
if (publicUrl) {
  setInterval(() => {
    fetch(`${publicUrl}/health`, { signal: AbortSignal.timeout(20_000) }).catch((err) =>
      console.warn('self keep-alive ping failed', err.message),
    );
  }, 10 * 60_000).unref();
}

server.listen(config.port, () => {
  console.log(`mirro server on :${config.port}${config.evalHooks ? ' (eval hooks on)' : ''}`);
});

// Flush buffered updates before the host kills us, so a deploy never loses edits.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    console.log(`${sig}: flushing rooms`);
    server.close();
    await closeAllRooms(); // also takes this instance off every board's holder list
    process.exit(0);
  });
}
