import { describe, expect, it } from 'vitest';
import { objectsOf, putObject } from '@mirro/shared';
import { evalSession, TestClient, waitFor } from './helpers.js';

import { BASE } from './helpers.js';

// Clients on *different* server processes must see each other through Redis.
// Either point at the instances directly (MIRRO_INSTANCES=http://localhost:4001,http://localhost:4002)
// or, through the balancer, pin each client to an instance (MIRRO_PIN=1, works on the live site).
const direct = process.env.MIRRO_INSTANCES?.split(',');
const pinned = process.env.MIRRO_PIN === '1';
const on = (n: 1 | 2) => (direct ? { base: direct[n - 1], query: '' } : { base: BASE, query: `&instance=${n}` });

describe.skipIf(!direct && !pinned)('two server instances over Redis', () => {
  it('edits made on one instance reach a client on the other', async () => {
    const s = await evalSession();
    const a = new TestClient(s.board_id, s.editor_token, on(1).base, on(1).query);
    const b = new TestClient(s.board_id, s.owner_token, on(2).base, on(2).query);
    await Promise.all([a.connect(), b.connect()]);

    for (let i = 0; i < 50; i++) {
      a.doc.transact(() => putObject(a.doc, { id: `a${i}`, type: 'sticky', x: i, y: 0, w: 100, h: 80, text: 'from instance 1', z: 'i' }));
      b.doc.transact(() => putObject(b.doc, { id: `b${i}`, type: 'sticky', x: i, y: 200, w: 100, h: 80, text: 'from instance 2', z: 'i' }));
    }
    await waitFor(() => objectsOf(a.doc).size === 100 && objectsOf(b.doc).size === 100, 10_000);
    expect(JSON.stringify([...objectsOf(a.doc).keys()].sort())).toBe(JSON.stringify([...objectsOf(b.doc).keys()].sort()));
    a.disconnect();
    b.disconnect();
  });

  it('a board opened on the other instance right after a big write is complete on first sync', async () => {
    const s = await evalSession();
    const writer = new TestClient(s.board_id, s.owner_token, on(1).base, on(1).query);
    await writer.connect();
    writer.doc.transact(() => {
      for (let i = 0; i < 2000; i++) putObject(writer.doc, { id: `o${i}`, type: 'sticky', x: i, y: 0, w: 100, h: 80, text: `n${i}`, z: 'i' });
    });
    await new Promise((r) => setTimeout(r, 120)); // reached instance 1, but not yet flushed to Postgres (flush is every 250 ms)
    const reader = new TestClient(s.board_id, s.viewer_token, on(2).base, on(2).query);
    await reader.connect();
    expect(objectsOf(reader.doc).size).toBe(2000); // no waiting: complete on the very first sync
    writer.disconnect();
    reader.disconnect();
  });
});
