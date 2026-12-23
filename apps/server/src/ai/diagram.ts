import { z } from 'zod';
import { layoutGraph as layout } from '@mirro/shared';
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

/** Shared layout (packages/shared/src/layout.ts) with server ids. */
export const layoutGraph = (graph: Graph, at: { x: number; y: number }) => layout(graph, at, newId);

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
    console.warn(`gemini unavailable, using the offline fallback: ${err.message}`);
    source = 'offline parser';
    graph = parseArrows(prompt);
  }
  await progress(65, 'Laying out the diagram');
  const plan: Plan = { ...layoutGraph(graph, at), patch: [], comments: [], message: '' };
  plan.message = `Drew "${graph.title || 'diagram'}" with ${graph.nodes.length} components (${source})`;
  return plan;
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
