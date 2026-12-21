import { z } from 'zod';
import { keyBetween, type BoardObject, type ObjectType } from '@mirro/shared';
import { newId } from '../lib/ids.js';
import { askJson, AiUnavailable } from './gemini.js';
import type { Plan, Progress } from './types.js';

const KINDS = ['client', 'service', 'database', 'cache', 'queue', 'external', 'storage'] as const;

const Graph = z.object({
  title: z.string().max(80),
  nodes: z.array(z.object({ id: z.string(), label: z.string().min(1).max(60), kind: z.enum(KINDS) })).min(1).max(24),
  edges: z.array(z.object({ from: z.string(), to: z.string(), label: z.string().max(40).default('') })).max(48),
});
export type Graph = z.infer<typeof Graph>;

export async function textToDiagram(prompt: string, at: { x: number; y: number }, progress: Progress): Promise<Plan> {
  await progress(15, 'Designing the components');
  let graph: Graph;
  let source = 'Gemini';
  try {
    graph = await askJson({
      system:
        'You turn a request into a box-and-arrow diagram. Return 4 to 14 nodes with short labels (max 4 words) ' +
        'and directed edges for the main request/data flow. Edge labels are optional and short (e.g. "HTTP", "reads"). ' +
        'Pick each node kind from: ' + KINDS.join(', ') + '. Do not return coordinates.',
      prompt,
      responseSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          nodes: {
            type: 'array',
            items: {
              type: 'object',
              properties: { id: { type: 'string' }, label: { type: 'string' }, kind: { type: 'string', enum: [...KINDS] } },
              required: ['id', 'label', 'kind'],
            },
          },
          edges: {
            type: 'array',
            items: {
              type: 'object',
              properties: { from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' } },
              required: ['from', 'to'],
            },
          },
        },
        required: ['title', 'nodes', 'edges'],
      },
      validate: Graph,
    });
  } catch (err) {
    if (!(err instanceof AiUnavailable)) throw err;
    source = 'offline parser';
    graph = parseArrows(prompt);
  }
  await progress(65, 'Laying out the diagram');
  const plan = layoutGraph(graph, at);
  plan.message = `Drew "${graph.title || 'diagram'}" with ${graph.nodes.length} components (${source})`;
  return plan;
}

// --- layout ----------------------------------------------------------------------
// We never ask the model for coordinates; LLMs are bad at geometry. Instead a small
// layered layout: rank = longest path from a source, columns left to right, and
// inside a column nodes are ordered by the average row of their parents so arrows
// cross less. Good enough for architecture sketches, and fully deterministic.

const NODE_W = 190;
const NODE_H = 84;
const COL_GAP = 120;
const ROW_GAP = 50;

const SHAPE: Record<(typeof KINDS)[number], { type: ObjectType; color: string }> = {
  client: { type: 'rect', color: '#e0f2fe' },
  service: { type: 'rect', color: '#ffffff' },
  database: { type: 'ellipse', color: '#dcfce7' },
  storage: { type: 'ellipse', color: '#dcfce7' },
  cache: { type: 'ellipse', color: '#fef9c3' },
  queue: { type: 'rect', color: '#f3e8ff' },
  external: { type: 'rect', color: '#f4f4f5' },
};

export function layoutGraph(graph: Graph, at: { x: number; y: number }): Plan {
  const nodes = dedupeNodes(graph.nodes);
  const ids = new Set(nodes.map((n) => n.id));
  const edges = graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);

  const rank = longestPathRanks(nodes.map((n) => n.id), edges);
  const columns: string[][] = [];
  for (const n of nodes) (columns[rank.get(n.id)!] ??= []).push(n.id);

  const row = new Map<string, number>();
  columns.forEach((col, c) => {
    if (c > 0) {
      const parentRow = (id: string) => {
        const ps = edges.filter((e) => e.to === id && row.has(e.from)).map((e) => row.get(e.from)!);
        return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : Infinity;
      };
      col.sort((a, b) => parentRow(a) - parentRow(b));
    }
    col.forEach((id, r) => row.set(id, r));
  });

  const tallest = Math.max(...columns.map((c) => c.length));
  const totalW = columns.length * NODE_W + (columns.length - 1) * COL_GAP;
  const totalH = tallest * NODE_H + (tallest - 1) * ROW_GAP;
  const left = at.x - totalW / 2;
  const top = at.y - totalH / 2;

  // z keys here only fix the relative order (lines under boxes); the sync
  // server lifts the whole set above whatever is on the board when it applies it
  const plan: Plan = { create: [], patch: [], comments: [], message: '' };
  const objectId = new Map<string, string>();
  let z: string | null = null;
  const nextZ = () => (z = keyBetween(z, null));

  plan.create.push({
    id: newId(), type: 'frame', text: graph.title || 'Diagram', color: '#fafafa',
    x: left - 50, y: top - 80, w: totalW + 100, h: totalH + 130, z: nextZ(),
  });

  const boxes: BoardObject[] = [];
  columns.forEach((col, c) => {
    // center shorter columns vertically
    const offset = ((tallest - col.length) * (NODE_H + ROW_GAP)) / 2;
    col.forEach((id, r) => {
      const node = nodes.find((n) => n.id === id)!;
      const oid = newId();
      objectId.set(id, oid);
      boxes.push({
        id: oid, ...SHAPE[node.kind], text: node.label, z: '',
        x: left + c * (NODE_W + COL_GAP), y: top + offset + r * (NODE_H + ROW_GAP), w: NODE_W, h: NODE_H,
      });
    });
  });
  for (const e of edges) {
    plan.create.push({
      id: newId(), type: 'connector', from: objectId.get(e.from), to: objectId.get(e.to),
      text: e.label ?? '', x: 0, y: 0, w: 0, h: 0, color: '#52525b', z: nextZ(),
    });
  }
  for (const b of boxes) plan.create.push({ ...b, z: nextZ() });
  return plan;
}

function longestPathRanks(ids: string[], edges: { from: string; to: string }[]) {
  const rank = new Map(ids.map((id) => [id, 0]));
  // Bellman-Ford style relaxation, capped so cycles (A <-> B) can't loop forever
  for (let i = 0; i < ids.length; i++) {
    let changed = false;
    for (const e of edges) {
      const next = rank.get(e.from)! + 1;
      if (next > rank.get(e.to)! && next < ids.length) {
        rank.set(e.to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  // compact: remove empty columns left behind by cycles
  const used = [...new Set(rank.values())].sort((a, b) => a - b);
  for (const [id, r] of rank) rank.set(id, used.indexOf(r));
  return rank;
}

function dedupeNodes<T extends { id: string }>(nodes: T[]) {
  const seen = new Set<string>();
  return nodes.filter((n) => !seen.has(n.id) && seen.add(n.id));
}

// --- offline fallback ----------------------------------------------------------
// Understands "A -> B -> C" and "A -> B: label" lines. Anything else gets a
// generic client/API/database sketch titled with the prompt, which is honest
// about what it is and still editable.

export function parseArrows(prompt: string): Graph {
  const nodes = new Map<string, Graph['nodes'][number]>();
  const edges: Graph['edges'] = [];
  const add = (label: string) => {
    const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    if (!nodes.has(id)) nodes.set(id, { id, label, kind: guessKind(label) });
    return id;
  };
  for (const line of prompt.split(/\n|;/)) {
    const [chain, label = ''] = line.split(':');
    const parts = chain.split(/->|→/).map((p) => p.trim()).filter(Boolean);
    for (let i = 0; i + 1 < parts.length; i++) edges.push({ from: add(parts[i]), to: add(parts[i + 1]), label: label.trim() });
  }
  if (nodes.size) return { title: 'Diagram', nodes: [...nodes.values()], edges };

  const title = prompt.replace(/^(draw|sketch|show)( me)?( the)?/i, '').trim().slice(0, 60) || 'Architecture';
  return {
    title,
    nodes: [
      { id: 'c', label: 'Client', kind: 'client' },
      { id: 'lb', label: 'Load balancer', kind: 'service' },
      { id: 'api', label: 'API service', kind: 'service' },
      { id: 'cache', label: 'Cache', kind: 'cache' },
      { id: 'db', label: 'Database', kind: 'database' },
    ],
    edges: [
      { from: 'c', to: 'lb', label: 'HTTPS' },
      { from: 'lb', to: 'api', label: '' },
      { from: 'api', to: 'cache', label: 'read' },
      { from: 'api', to: 'db', label: 'read/write' },
    ],
  };
}

function guessKind(label: string): Graph['nodes'][number]['kind'] {
  const l = label.toLowerCase();
  if (/db|database|postgres|mysql|mongo|sql/.test(l)) return 'database';
  if (/cache|redis|memcache/.test(l)) return 'cache';
  if (/queue|kafka|sqs|rabbit|pub\/?sub/.test(l)) return 'queue';
  if (/s3|bucket|blob|storage/.test(l)) return 'storage';
  if (/user|client|browser|app|mobile/.test(l)) return 'client';
  return 'service';
}
