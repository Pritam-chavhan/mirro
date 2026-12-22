import { keyBetween, type BoardObject, type ObjectType } from './objects.js';

/**
 * Graph -> positioned board objects. Shared by the AI worker (text to diagram)
 * and the browser (Mermaid import), so both produce identical, editable layouts.
 */
export const NODE_KINDS = ['client', 'service', 'database', 'cache', 'queue', 'external', 'storage', 'decision'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export interface Graph {
  title: string;
  nodes: { id: string; label: string; kind: NodeKind }[];
  edges: { from: string; to: string; label?: string }[];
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

const SHAPE: Record<NodeKind, { type: ObjectType; color: string }> = {
  client: { type: 'rect', color: '#e0f2fe' },
  service: { type: 'rect', color: '#ffffff' },
  database: { type: 'ellipse', color: '#dcfce7' },
  storage: { type: 'ellipse', color: '#dcfce7' },
  cache: { type: 'ellipse', color: '#fef9c3' },
  queue: { type: 'rect', color: '#f3e8ff' },
  external: { type: 'rect', color: '#f4f4f5' },
  decision: { type: 'rect', color: '#fef3c7' },
};

export function layoutGraph(
  graph: Graph,
  at: { x: number; y: number },
  newId: () => string,
  direction: 'LR' | 'TD' = 'LR',
): { create: BoardObject[] } {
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

  // Lay out in "rank along the main axis, order across it" terms, then map to x/y.
  // LR: ranks are columns left to right. TD: ranks are rows top to bottom.
  const td = direction === 'TD';
  const along = td ? NODE_H + COL_GAP * 0.6 : NODE_W + COL_GAP; // step between ranks
  const across = td ? NODE_W + ROW_GAP : NODE_H + ROW_GAP; // step between siblings
  const widest = Math.max(...columns.map((c) => c.length));
  const spanAlong = columns.length * along - (along - (td ? NODE_H : NODE_W));
  const spanAcross = widest * across - (across - (td ? NODE_W : NODE_H));
  const totalW = td ? spanAcross : spanAlong;
  const totalH = td ? spanAlong : spanAcross;
  const left = at.x - totalW / 2;
  const top = at.y - totalH / 2;

  // z keys here only fix the relative order (lines under boxes); the sync
  // server lifts the whole set above whatever is on the board when it applies it
  const plan = { create: [] as BoardObject[] };
  const objectId = new Map<string, string>();
  let z: string | null = null;
  const nextZ = () => (z = keyBetween(z, null));

  plan.create.push({
    id: newId(), type: 'frame', text: graph.title || 'Diagram', color: '#fafafa',
    x: left - 50, y: top - 80, w: totalW + 100, h: totalH + 130, z: nextZ(),
  });

  const boxes: BoardObject[] = [];
  columns.forEach((col, c) => {
    // centre shorter ranks across the main axis
    const offset = ((widest - col.length) * across) / 2;
    col.forEach((id, r) => {
      const node = nodes.find((n) => n.id === id)!;
      const oid = newId();
      objectId.set(id, oid);
      boxes.push({
        id: oid, ...SHAPE[node.kind], text: node.label, z: '',
        x: td ? left + offset + r * across : left + c * along,
        y: td ? top + c * along : top + offset + r * across,
        w: NODE_W, h: NODE_H,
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

