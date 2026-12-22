import { pathToFileURL } from 'node:url';
import { listen, migrate, notify, one, query } from '../db/index.js';
import { clusterNotes } from '../ai/cluster.js';
import { textToDiagram } from '../ai/diagram.js';
import { summarizeBoard } from '../ai/summary.js';
import { critiqueDesign } from '../ai/critique.js';
import type { JobInput, Plan } from '../ai/types.js';

/**
 * The AI worker. A separate process from the sync server: it can be slow
 * (LLM calls take seconds) or crash without touching anyone's websocket.
 *
 * Queue = the ai_jobs table. Claiming uses FOR UPDATE SKIP LOCKED, so running
 * several workers is safe: each job is picked up by exactly one of them.
 * The worker never touches the live board. It writes a plan and notifies;
 * the sync server applies the plan as a CRDT transaction (see routes/ai.ts).
 */

const CONCURRENCY = 2; // free-tier Gemini allows only a handful of requests a minute
const STALE_MS = 3 * 60_000;
let active = 0;
let wake: () => void = () => {};

interface JobRow {
  id: string;
  board_id: string;
  requested_by: string;
  kind: JobInput['kind'];
  input: JobInput;
  attempts: number;
}

async function claim(): Promise<JobRow | undefined> {
  return one<JobRow>(
    `update ai_jobs set status = 'running', attempts = attempts + 1, progress = 5, updated_at = now()
      where id = (select id from ai_jobs where status = 'queued' order by created_at for update skip locked limit 1)
      returning id, board_id, requested_by, kind, input, attempts`,
  );
}

async function run(job: JobRow) {
  const progress = async (percent: number, message: string) => {
    await query('update ai_jobs set progress = $2, message = $3, updated_at = now() where id = $1', [job.id, percent, message]);
    await notify('ai_progress', job.id);
  };
  await progress(5, 'Starting');

  try {
    const plan = await execute(job.input, progress);
    await query(`update ai_jobs set status = 'ready', plan = $2, progress = 90, message = $3, updated_at = now() where id = $1`, [
      job.id, plan, plan.message,
    ]);
    await notify('ai_ready', job.id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`job ${job.id} failed (attempt ${job.attempts})`, message);
    const retry = job.attempts < 2;
    await query('update ai_jobs set status = $2, message = $3, updated_at = now() where id = $1', [
      job.id, retry ? 'queued' : 'failed', retry ? 'Retrying…' : friendly(message),
    ]);
    await notify('ai_progress', job.id);
  }
}

export function execute(input: JobInput, progress: (p: number, m: string) => Promise<void>): Promise<Plan> {
  switch (input.kind) {
    case 'cluster': return clusterNotes(input.notes, progress);
    case 'diagram': return textToDiagram(input.prompt, input.at, progress);
    case 'summary': return summarizeBoard(input.items, input.at, progress);
    case 'critique': return critiqueDesign(input, progress);
  }
}

function friendly(message: string) {
  if (/GEMINI_API_KEY/.test(message)) return 'AI review needs a Gemini key on the server';
  if (/429|quota/i.test(message)) return 'The AI is rate limited right now, try again in a minute';
  return 'The AI could not finish this one. Try again?';
}

async function pump() {
  while (active < CONCURRENCY) {
    const job = await claim();
    if (!job) return;
    active++;
    void run(job).finally(() => {
      active--;
      wake();
    });
  }
}

/** Jobs stuck in "running" belong to a worker that died mid-call. Put them back. */
async function requeueStale() {
  await query(
    `update ai_jobs set status = 'queued', message = 'Resuming after a restart'
      where status = 'running' and updated_at < now() - make_interval(secs => $1)`,
    [STALE_MS / 1000],
  );
}

export async function startWorker() {
  // The worker can boot before the server on a fresh database. Running the
  // (idempotent, advisory-locked) migration here too removes that race.
  await migrate();
  wake = () => void pump().catch((err) => console.error('pump failed', err));
  await listen(['ai_new'], () => wake());
  setInterval(() => void requeueStale().then(wake), 30_000);
  await requeueStale();
  wake();
  console.log('ai worker ready');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startWorker();
}
