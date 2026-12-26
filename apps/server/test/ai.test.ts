import { describe, expect, it } from 'vitest';
import { keyBetween, objectsOf, type BoardObject } from '@mirro/shared';
import { layoutGraph, parseArrows } from '../src/ai/diagram.js';
import { keywordClusters, repairThemes } from '../src/ai/cluster.js';
import { summaryObjects } from '../src/ai/summary.js';
import { placeClear } from '../src/ai/place.js';
import { api, evalSession, sleep, TestClient, waitFor } from './helpers.js';

describe('pure pieces', () => {
  it('keyBetween always lands strictly between its neighbours', () => {
    let lo: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 200; i++) keys.push((lo = keyBetween(lo, null)));
    expect([...keys].sort()).toEqual(keys);
    // squeeze between two adjacent keys many times over
    let a = 'a', b = 'b';
    for (let i = 0; i < 50; i++) {
      const m = keyBetween(a, b);
      expect(a < m && m < b).toBe(true);
      b = m;
    }
  });

  it('repairs themes that drop or duplicate notes', () => {
    const notes = ['1', '2', '3'].map((id) => ({ id, text: id, x: 0, y: 0, w: 1, h: 1 }));
    const fixed = repairThemes({ themes: [{ label: 'A', noteIds: ['1', '1', 'ghost'] }, { label: 'B', noteIds: ['1', '2'] }] }, notes);
    const all = fixed.themes.flatMap((t) => t.noteIds);
    expect(all.sort()).toEqual(['1', '2', '3']);
  });

  it('offline clustering groups notes that share words', () => {
    const t = keywordClusters([
      { id: 'a', text: 'Deploys are slow', x: 0, y: 0, w: 1, h: 1 },
      { id: 'b', text: 'Slow deploys on Friday', x: 0, y: 0, w: 1, h: 1 },
      { id: 'c', text: 'Great team lunch', x: 0, y: 0, w: 1, h: 1 },
    ]);
    const withA = t.themes.find((th) => th.noteIds.includes('a'))!;
    expect(withA.noteIds).toContain('b');
    expect(withA.noteIds).not.toContain('c');
  });

  it('lays a graph out left to right and connects real objects', () => {
    const plan = layoutGraph(parseArrows('Client -> API -> DB\nAPI -> Cache'), { x: 0, y: 0 });
    const boxes = plan.create.filter((o) => o.type !== 'connector' && o.type !== 'frame');
    const byText = Object.fromEntries(boxes.map((o) => [o.text, o]));
    expect(byText.Client.x).toBeLessThan(byText.API.x);
    expect(byText.API.x).toBeLessThan(byText.DB.x);
    const ids = new Set(boxes.map((b) => b.id));
    for (const c of plan.create.filter((o) => o.type === 'connector')) {
      expect(ids.has(c.from!) && ids.has(c.to!)).toBe(true);
    }
  });

  it('a long summary pushes the action items down instead of running under them', () => {
    const summary = 'The team wants clearer payment errors before anything else. '.repeat(9).trim();
    const { create } = summaryObjects({ summary, actionItems: [{ text: 'Fix errors', owner: '' }] }, { x: 0, y: 0 });
    const by = (type: string) => create.find((o) => o.type === type)!;
    expect(by('text').h).toBeGreaterThan(300);
    expect(by('sticky').y).toBeGreaterThan(by('text').y + by('text').h);
    expect(by('frame').h).toBeGreaterThan(by('sticky').y + by('sticky').h);
  });

  it('moves a new diagram off the notes it would cover, keeping its shape', () => {
    const note = (id: string, x: number, y: number) => ({ id, type: 'sticky', x, y, w: 180, h: 140, text: id }) as BoardObject;
    const notes = [note('a', 0, 0), note('b', 300, 0), note('c', 0, 300)];
    const diagram = [
      { id: 'f', type: 'frame', x: -100, y: -50, w: 500, h: 300, text: 'Diagram' },
      { id: 'n1', type: 'rect', x: -60, y: 20, w: 140, h: 70, text: 'API' },
      { id: 'n2', type: 'rect', x: 200, y: 20, w: 140, h: 70, text: 'DB' },
    ] as BoardObject[];
    const placed = placeClear(notes, diagram);
    const hit = (a: BoardObject, b: BoardObject) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    expect(placed.some((d) => notes.some((n) => hit(d, n)))).toBe(false);
    // moved as one piece
    expect(placed[1].x - placed[0].x).toBe(40);
    expect(placed[2].y - placed[1].y).toBe(0);
    // on an empty spot nothing moves
    expect(placeClear([note('far', 5000, 5000)], diagram)).toEqual(diagram);
  });

  it('survives cycles in the graph', () => {
    const plan = layoutGraph(parseArrows('A -> B -> C -> A'), { x: 0, y: 0 });
    expect(plan.create.filter((o) => o.type === 'rect')).toHaveLength(3);
  });
});

// Locally these use the offline fallback (no key, ~100 ms). Against the live server they
// call Gemini, which takes several seconds, hence the long timeouts.
describe('AI facilitator end to end', () => {
  it('clusters notes as one synced edit and can be reverted for everyone', async () => {
    const s = await evalSession();
    const texts = ['Deploys are slow', 'Slow deploy pipeline', 'Great team lunch', 'Lunch was fun'];
    const ids: string[] = [];
    for (const [i, text] of texts.entries()) {
      ids.push((await api('POST', `/api/boards/${s.board_id}/objects`, s.editor_token, { type: 'sticky', x: i * 300, y: 0, text })).data.id);
    }
    const watcher = new TestClient(s.board_id, s.viewer_token);
    await watcher.connect();

    expect((await api('POST', `/api/boards/${s.board_id}/ai`, s.viewer_token, { kind: 'cluster', objectIds: ids })).status).toBe(403);
    const job = await api('POST', `/api/boards/${s.board_id}/ai`, s.editor_token, { kind: 'cluster', objectIds: ids });
    expect(job.status).toBe(202);

    // frames appear on a client that never asked for anything
    await waitFor(() => [...objectsOf(watcher.doc).values()].some((m) => m.get('type') === 'frame'), 60_000);
    const jobs = await api('GET', `/api/boards/${s.board_id}/ai/jobs`, s.viewer_token);
    expect(jobs.data.jobs[0].kind).toBe('cluster');

    let status = '';
    for (let i = 0; i < 100 && status !== 'done'; i++) {
      status = (await api('GET', `/api/boards/${s.board_id}/ai/jobs`, s.viewer_token)).data.jobs[0].status;
      await new Promise((r) => setTimeout(r, 300));
    }
    expect(status).toBe('done');

    expect((await api('POST', `/api/boards/${s.board_id}/ai/jobs/${job.data.id}/revert`, s.owner_token)).status).toBe(200);
    await waitFor(() => ![...objectsOf(watcher.doc).values()].some((m) => m.get('type') === 'frame'));
    // the notes went back where they were
    expect(objectsOf(watcher.doc).get(ids[2])!.get('x')).toBe(600);
    watcher.disconnect();
  }, 90_000);

  it('draws a diagram from text', async () => {
    const s = await evalSession();
    await api('POST', `/api/boards/${s.board_id}/ai`, s.editor_token, { kind: 'diagram', prompt: 'Browser -> API -> Postgres', at: { x: 0, y: 0 } });
    const c = new TestClient(s.board_id, s.viewer_token);
    await c.connect();
    await waitFor(() => [...objectsOf(c.doc).values()].filter((m) => m.get('type') === 'connector').length >= 2, 60_000);
    c.disconnect();
  }, 90_000);

  it('a diagram asked for over existing notes lands beside them, not on top', async () => {
    const s = await evalSession();
    for (let i = 0; i < 4; i++) {
      await api('POST', `/api/boards/${s.board_id}/objects`, s.editor_token, { type: 'sticky', x: (i % 2) * 220 - 200, y: Math.floor(i / 2) * 170 - 150, w: 180, h: 130, text: `note ${i}` });
    }
    await api('POST', `/api/boards/${s.board_id}/ai`, s.editor_token, { kind: 'diagram', prompt: 'Browser -> API -> Postgres', at: { x: 0, y: 0 } });
    const c = new TestClient(s.board_id, s.viewer_token);
    await c.connect();
    await waitFor(() => [...objectsOf(c.doc).values()].filter((m) => m.get('type') === 'connector').length >= 2, 60_000);
    const all = [...objectsOf(c.doc).values()].map((m) => ({
      type: m.get('type') as string, x: m.get('x') as number, y: m.get('y') as number, w: m.get('w') as number, h: m.get('h') as number,
    }));
    const notes = all.filter((o) => o.type === 'sticky');
    const shapes = all.filter((o) => o.type !== 'sticky' && o.type !== 'connector');
    const hit = (a: typeof all[0], b: typeof all[0]) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    expect(shapes.length).toBeGreaterThan(0);
    expect(shapes.some((d) => notes.some((n) => hit(d, n)))).toBe(false);
    c.disconnect();
  }, 90_000);
});

// needs a real model, so it only runs against a server that has a Gemini key (the live one)
describe.runIf(process.env.MIRRO_URL)('design review', () => {
  it('leaves comments on the shapes, and reverting takes them away again', async () => {
    const s = await evalSession();
    const url = `/api/boards/${s.board_id}`;
    for (const [i, text] of ['Client', 'API', 'Postgres'].entries()) {
      await api('POST', `${url}/objects`, s.editor_token, { type: 'rect', x: i * 300, y: 0, text });
    }
    const { data } = await api('POST', `${url}/ai`, s.editor_token, { kind: 'critique' });
    let status = '';
    for (let i = 0; i < 200 && status !== 'done' && status !== 'failed'; i++) {
      await sleep(250);
      status = (await api('GET', `${url}/ai/jobs`, s.editor_token)).data.jobs.find((j: any) => j.id === data.id).status;
    }
    expect(status).toBe('done');
    const comments = async () => (await api('GET', `${url}/comments`, s.viewer_token)).data.comments.length;
    expect(await comments()).toBeGreaterThan(0);
    expect((await api('POST', `${url}/ai/jobs/${data.id}/revert`, s.owner_token)).status).toBe(200);
    expect(await comments()).toBe(0);
  }, 90_000);
});
