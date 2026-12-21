import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Production entrypoint on a single free-tier container.
 *
 * The sync/API server and the AI worker are separate services in the design
 * (see ARCHITECTURE.md). Free hosting gives us one container, so this starts
 * both as separate OS processes and restarts either if it dies. A slow or
 * crashing LLM call can't block a websocket, because they don't share an
 * event loop. On a paid plan you'd just run `npm start` and `npm run worker`
 * as two services and delete this file.
 */
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

const children = new Map<string, ChildProcess>();
let stopping = false;

function run(name: string, entry: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', entry], { stdio: 'inherit', env: process.env });
  children.set(name, child);
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`${name} exited (${signal ?? code}), restarting in 1s`);
    setTimeout(() => run(name, entry), 1000);
  });
}

run('server', here('./index.ts'));
run('worker', here('./worker/index.ts'));

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    stopping = true;
    for (const c of children.values()) c.kill(sig);
    // give the server time to flush rooms to Postgres
    setTimeout(() => process.exit(0), 8000).unref();
    let left = children.size;
    for (const c of children.values()) c.on('exit', () => --left === 0 && process.exit(0));
  });
}
