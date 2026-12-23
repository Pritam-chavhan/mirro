import http from 'node:http';
import net from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Production entrypoint on a single free-tier container.
 *
 * Starts the AI worker plus SERVER_INSTANCES copies of the sync/API server, each a
 * separate OS process with its own memory, its own rooms and its own websockets,
 * and restarts any of them that dies. A slow or crashing LLM call can't block a
 * websocket, because the worker doesn't share an event loop with the servers.
 *
 * With more than one server, this process becomes a tiny round-robin load
 * balancer in front of them (HTTP and websocket upgrades). Two browsers on the
 * same board then usually land on *different* instances, and only Redis pub/sub
 * (src/sync/bus.ts) keeps them in sync. On paid hosting each instance would be
 * its own machine behind the platform's load balancer and this file would go away;
 * the server code doesn't change.
 */
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
// Built (dist/launch.js) runs plain JS siblings; from source we run the .ts files through tsx.
const compiled = import.meta.url.endsWith('.js');
const entry = (name: 'index' | 'worker') => here(compiled ? `./${name}.js` : name === 'index' ? './index.ts' : './worker/index.ts');
const PORT = Number(process.env.PORT ?? 4000);
const INSTANCES = Math.max(1, Number(process.env.SERVER_INSTANCES ?? 1));

if (INSTANCES > 1 && !process.env.REDIS_URL) {
  console.error('SERVER_INSTANCES > 1 needs REDIS_URL, otherwise instances cannot see each other. Running one.');
}
const count = process.env.REDIS_URL ? INSTANCES : 1;

const children = new Map<string, ChildProcess>();
let stopping = false;

function run(name: string, entry: string, env: NodeJS.ProcessEnv) {
  // Cap each heap so four processes can't together outgrow the 512 MB free instance;
  // a capped heap also makes V8 collect garbage sooner instead of growing.
  const heap = name === 'worker' ? 96 : 160;
  const args = compiled ? [`--max-old-space-size=${heap}`, '--enable-source-maps', entry] : ['--import', 'tsx', entry];
  const child = spawn(process.execPath, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  children.set(name, child);
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`${name} exited (${signal ?? code}), restarting in 1s`);
    setTimeout(() => run(name, entry, env), 1000);
  });
}

const ports = count === 1 ? [PORT] : Array.from({ length: count }, (_, i) => PORT + 1 + i);
// Postgres connections: each server = pool + 1 LISTEN, worker = pool + 1 LISTEN.
// Two servers at 4 and a worker at 2 is 13, under the free pooler's ~15.
const serverPool = count > 1 ? '4' : '8';
ports.forEach((port, i) => run(`server-${i + 1}`, entry('index'), { PORT: String(port), DB_POOL_MAX: serverPool }));
run('worker', entry('worker'), { DB_POOL_MAX: '2' });

if (count > 1) startBalancer(ports);

function startBalancer(targets: number[]) {
  let next = 0;
  const pick = () => targets[next++ % targets.length];

  /**
   * REST calls about a board always go to that board's "home" instance. Otherwise
   * "POST an object, then PATCH it" could hit two instances a few ms apart, and the
   * PATCH would arrive before Redis had relayed the create: a 404 for an object that
   * exists. (The test suite caught exactly that.) Live websockets are still spread
   * round-robin, so people on one board are on different instances and Redis
   * carries their edits, cursors and events between them.
   */
  const home = (url: string | undefined) => {
    const id = url?.match(/^\/api\/boards\/([a-z0-9]+)/)?.[1];
    if (!id) return pick();
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return targets[h % targets.length];
  };

  const server = http.createServer((req, res) => {
    const upstream = http.request(
      { host: '127.0.0.1', port: home(req.url), path: req.url, method: req.method, headers: req.headers },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('error', () => {
      // an instance is restarting; the client retries (and the next pick is the other one)
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
      res.end('{"error":"Instance unavailable, try again"}');
    });
    req.pipe(upstream);
  });

  // Websockets: replay the upgrade request to an instance, then just pipe bytes both ways.
  server.on('upgrade', (req, socket, head) => {
    const upstream = net.connect(pick(), '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      upstream.write(lines.join('\r\n') + '\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    const close = () => {
      socket.destroy();
      upstream.destroy();
    };
    upstream.on('error', close);
    socket.on('error', close);
  });

  server.listen(PORT, () => console.log(`balancer on :${PORT} -> ${targets.join(', ')}`));
}

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    stopping = true;
    for (const c of children.values()) c.kill(sig);
    // give the servers time to flush rooms to Postgres
    setTimeout(() => process.exit(0), 8000).unref();
    let left = children.size;
    for (const c of children.values()) c.on('exit', () => --left === 0 && process.exit(0));
  });
}
