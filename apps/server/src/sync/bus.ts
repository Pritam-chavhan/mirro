import { Redis } from 'ioredis';
import { config } from '../config.js';
import { newId } from '../lib/ids.js';

/**
 * Cross-instance fan-out. With one server instance this is a no-op. With REDIS_URL
 * set, every room publishes its updates, awareness and events on `mirro:board:<id>`
 * and applies what other instances publish, so two browsers on two different
 * instances still see each other live.
 */
export type BusMessage =
  | { t: 'update'; update: string; ai?: { jobId: string; requestedBy: string } }
  | { t: 'awareness'; update: string }
  | { t: 'event'; event: unknown; userId?: string }
  // role null = access removed
  | { t: 'role'; userId: string; role: string | null }
  // A room that just loaded asks peers for anything it might have missed between
  // its DB read and its subscription going live. Peers answer with a diff.
  | { t: 'hello'; stateVector: string; from: string }
  // a peer's answer to hello: whatever the new room is missing (may be empty)
  | { t: 'catchup'; update: string; to: string };

type Handler = (msg: BusMessage) => void;

export const instanceId = newId();

const HEARTBEAT_S = 15;
const aliveKey = (id: string) => `mirro:alive:${id}`;

class Bus {
  private pub?: Redis;
  private sub?: Redis;
  private handlers = new Map<string, Handler>();

  constructor(url?: string) {
    if (!url) return;
    this.pub = new Redis(url, { maxRetriesPerRequest: 2 });
    this.sub = new Redis(url, { maxRetriesPerRequest: 2 });
    this.sub.on('message', (channel, raw) => {
      const { from, msg } = JSON.parse(raw) as { from: string; msg: BusMessage };
      if (from === instanceId) return;
      this.handlers.get(channel)?.(msg);
    });
    void this.heartbeat();
    setInterval(() => void this.heartbeat(), HEARTBEAT_S * 1000).unref();
    console.log(`bus: redis pub/sub on, instance ${instanceId}`);
  }

  get enabled() {
    return Boolean(this.pub);
  }

  async subscribe(boardId: string, handler: Handler) {
    if (!this.sub) return;
    const channel = `mirro:board:${boardId}`;
    this.handlers.set(channel, handler);
    await this.sub.subscribe(channel);
  }

  async unsubscribe(boardId: string) {
    if (!this.sub) return;
    const channel = `mirro:board:${boardId}`;
    this.handlers.delete(channel);
    await this.sub.unsubscribe(channel);
  }

  /** "I'm alive", with an expiry. An instance that crashes stops renewing it. */
  private async heartbeat() {
    await this.pub?.set(aliveKey(instanceId), '1', 'EX', HEARTBEAT_S * 3).catch(() => {});
  }

  // Which instances currently hold a board in memory. A loading instance only waits
  // for a catch-up when someone actually has the board; otherwise it serves at once.
  async addHolder(boardId: string) {
    await this.pub?.sadd(`mirro:holders:${boardId}`, instanceId).catch(() => {});
  }
  async removeHolder(boardId: string) {
    await this.pub?.srem(`mirro:holders:${boardId}`, instanceId).catch(() => {});
  }
  async otherHolders(boardId: string): Promise<string[]> {
    if (!this.pub) return [];
    const all = await this.pub.smembers(`mirro:holders:${boardId}`).catch(() => [] as string[]);
    const others = all.filter((id) => id !== instanceId);
    if (!others.length) return [];
    // An instance that was killed never took itself off the list. Without this check
    // every later load of its boards would wait 3 s for an answer that can't come.
    const alive = await this.pub.mget(others.map(aliveKey)).catch(() => others.map(() => '1'));
    const dead = others.filter((_, i) => !alive[i]);
    if (dead.length) await this.pub.srem(`mirro:holders:${boardId}`, ...dead).catch(() => {});
    return others.filter((_, i) => alive[i]);
  }

  publish(boardId: string, msg: BusMessage) {
    this.pub?.publish(`mirro:board:${boardId}`, JSON.stringify({ from: instanceId, msg })).catch((err) => {
      console.error('bus publish failed', err.message);
    });
  }
}

export const bus = new Bus(config.redisUrl);

export const toB64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
export const fromB64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
