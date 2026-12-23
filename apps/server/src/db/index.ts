import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { config } from '../config.js';

const isLocal = /localhost|host=\/|127\.0\.0\.1/.test(config.databaseUrl);

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  // Supabase's free session pooler allows ~15 connections for the whole project.
  // With two servers and a worker, each process gets a small pool (set by launch.ts);
  // extra queries just wait their turn in the pool's queue.
  max: Number(process.env.DB_POOL_MAX ?? 10),
  // Keep connections open between requests. The default closes them after 10s idle,
  // and re-opening a TLS connection to the Supabase pooler costs ~100 ms each time,
  // which showed up as a slow first request when opening a board.
  idleTimeoutMillis: 10 * 60_000,
  ssl: isLocal ? undefined : { rejectUnauthorized: false },
});

export async function query<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
  const res = await pool.query<T>(text, params);
  return res.rows;
}

export async function one<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
  const rows = await query<T>(text, params);
  return rows[0] as T | undefined;
}

export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

export async function migrate() {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  // advisory lock so two instances booting together don't race on DDL
  await tx(async (c) => {
    await c.query('select pg_advisory_xact_lock(4242)');
    await c.query(sql);
  });
}

/** A dedicated connection for LISTEN, since pooled clients get recycled. */
export async function listen(channels: string[], onMessage: (channel: string, payload: string) => void) {
  const client = new pg.Client({ connectionString: config.databaseUrl, ssl: isLocal ? undefined : { rejectUnauthorized: false } });
  await client.connect();
  client.on('notification', (msg) => onMessage(msg.channel, msg.payload ?? ''));
  for (const ch of channels) await client.query(`listen ${ch}`);
  client.on('error', (err) => {
    console.error('listen connection dropped, exiting so the host restarts us', err);
    process.exit(1);
  });
  return client;
}

export const notify = (channel: string, payload: string) => query('select pg_notify($1, $2)', [channel, payload]);
