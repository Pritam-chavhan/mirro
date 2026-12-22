import type { Graph, NodeKind } from './layout.js';

/**
 * A small parser for Mermaid flowcharts, the "graph TD / flowchart LR" kind that
 * people already keep in READMEs and design docs. It covers the common subset:
 *
 *   A[Box]  B(Rounded)  C((Circle))  D[(Database)]  E{Decision}  F([Stadium])
 *   A --> B   A --- B   A -.-> B   A ==> B   A -->|label| B   A -- label --> B
 *   A --> B --> C   (chains)      A & B --> C   (fan-in / fan-out)
 *
 * Subgraphs, styles and click handlers are skipped rather than rejected, so a
 * real-world diagram still imports. It returns null if the text isn't a flowchart.
 */
export function parseMermaid(code: string): { graph: Graph; direction: 'LR' | 'TD' } | null {
  const statements = code
    .split('\n')
    .flatMap((line) => line.split(';'))
    .map((l) => l.replace(/%%.*$/, '').trim())
    .filter(Boolean);
  const header = statements.shift()?.match(/^(?:graph|flowchart)\s*(TD|TB|BT|LR|RL)?\s*$/i);
  if (!header) return null;
  const direction = /LR|RL/i.test(header[1] ?? '') ? 'LR' : 'TD';

  const nodes = new Map<string, Graph['nodes'][number]>();
  const edges: Graph['edges'] = [];
  let title = '';

  for (const st of statements) {
    if (/^(subgraph|end$|classDef|class |style |linkStyle|click |direction )/i.test(st)) {
      const sub = st.match(/^subgraph\s+(?:\w+\s*\[)?["']?([^"'\]]+)/i);
      if (sub && !title) title = sub[1].trim();
      continue;
    }
    parseStatement(st, nodes, edges);
  }
  if (!nodes.size) return null;
  return { graph: { title: title || 'Diagram', nodes: [...nodes.values()], edges }, direction };
}

// node id followed by an optional shape. Order matters: longer brackets first.
const SHAPES: { open: string; close: string; kind: NodeKind }[] = [
  { open: '[(', close: ')]', kind: 'database' },
  { open: '((', close: '))', kind: 'service' },
  { open: '([', close: '])', kind: 'service' },
  { open: '[[', close: ']]', kind: 'service' },
  { open: '{{', close: '}}', kind: 'decision' },
  { open: '[', close: ']', kind: 'service' },
  { open: '(', close: ')', kind: 'service' },
  { open: '{', close: '}', kind: 'decision' },
  { open: '>', close: ']', kind: 'service' },
];

// -->, --->, ---, -.->, -.-, ==>, ===, --x, --o, <-->, with an optional |label|
const EDGE = /^\s*(<?(?:-{2,}|-\.+-|={2,})[->xo]?)\s*(?:\|([^|]*)\|)?\s*/;
// "-- some label -->" form
const EDGE_TEXT = /^\s*(?:--|==|-\.)\s+([^->=.][^-=]*?)\s+(-{2,}>|={2,}>|\.->|-{3,})\s*/;

function parseStatement(st: string, nodes: Map<string, Graph['nodes'][number]>, edges: Graph['edges']) {
  let rest = st;
  let previous: string[] | null = null;
  let pendingLabel = '';

  while (rest.length) {
    // a group of nodes joined by &
    const group: string[] = [];
    for (;;) {
      const parsed = readNode(rest);
      if (!parsed) return;
      group.push(parsed.id);
      if (!nodes.has(parsed.id) || parsed.label !== null) {
        nodes.set(parsed.id, {
          id: parsed.id,
          label: parsed.label ?? nodes.get(parsed.id)?.label ?? parsed.id,
          kind: parsed.kind ?? nodes.get(parsed.id)?.kind ?? guess(parsed.label ?? parsed.id),
        });
      }
      rest = parsed.rest;
      const amp = rest.match(/^\s*&\s*/);
      if (!amp) break;
      rest = rest.slice(amp[0].length);
    }

    if (previous) {
      for (const from of previous) for (const to of group) edges.push({ from, to, label: pendingLabel });
    }
    previous = group;

    const withText = rest.match(EDGE_TEXT);
    const plain = withText ? null : rest.match(EDGE);
    if (withText) {
      pendingLabel = withText[1].trim();
      rest = rest.slice(withText[0].length);
    } else if (plain && plain[1]) {
      pendingLabel = (plain[2] ?? '').trim();
      rest = rest.slice(plain[0].length);
    } else {
      return;
    }
  }
}

function readNode(s: string): { id: string; label: string | null; kind: NodeKind | null; rest: string } | null {
  const m = s.match(/^\s*([A-Za-z0-9_\-.]+)/);
  if (!m) return null;
  const id = m[1].replace(/-+$/, ''); // "A--" in "A-- text -->" is not part of the id
  let rest = s.slice(m[0].length - (m[1].length - id.length));
  for (const shape of SHAPES) {
    if (!rest.startsWith(shape.open)) continue;
    const end = rest.indexOf(shape.close, shape.open.length);
    if (end < 0) continue;
    const label = clean(rest.slice(shape.open.length, end));
    return { id, label, kind: shape.kind === 'service' ? guess(label) : shape.kind, rest: rest.slice(end + shape.close.length) };
  }
  return { id, label: null, kind: null, rest };
}

const clean = (label: string) => label.trim().replace(/^["']|["']$/g, '').replace(/<br\s*\/?>/gi, ' ').slice(0, 60) || ' ';

function guess(label: string): NodeKind {
  const l = label.toLowerCase();
  if (/\bdb\b|database|postgres|mysql|mongo|sql/.test(l)) return 'database';
  if (/cache|redis|memcache/.test(l)) return 'cache';
  if (/queue|kafka|sqs|rabbit|pub\/?sub/.test(l)) return 'queue';
  if (/s3|bucket|blob|storage/.test(l)) return 'storage';
  if (/user|client|browser|mobile|\bapp\b/.test(l)) return 'client';
  return 'service';
}
