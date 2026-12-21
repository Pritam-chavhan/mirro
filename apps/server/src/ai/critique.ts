import { z } from 'zod';
import { askJson } from './gemini.js';
import type { JobInput, Plan, Progress } from './types.js';

const Review = z.object({
  comments: z.array(z.object({ objectId: z.string().nullable(), comment: z.string().min(1).max(500) })).max(10),
});

/** Bonus: reviews a system design drawn on the board and leaves comments on the shapes. */
export async function critiqueDesign(input: Extract<JobInput, { kind: 'critique' }>, progress: Progress): Promise<Plan> {
  if (!input.shapes.length) return { create: [], patch: [], comments: [], message: 'Draw some boxes and arrows first' };
  await progress(20, 'Reviewing the design');
  const labels = new Map(input.shapes.map((s) => [s.id, s.text || s.type]));
  const result = await askJson({
    system:
      'You are a senior engineer reviewing a system design sketch. Point out up to 6 concrete risks: single points of ' +
      'failure, missing caching, unbounded queues, consistency problems, missing auth, scaling limits. Attach each ' +
      'comment to the most relevant component id, or null for the design as a whole. Be specific and brief.',
    prompt: JSON.stringify({
      components: input.shapes,
      connections: input.edges.map((e) => ({ from: labels.get(e.from), to: labels.get(e.to), label: e.text })),
    }),
    responseSchema: {
      type: 'object',
      properties: {
        comments: {
          type: 'array',
          items: { type: 'object', properties: { objectId: { type: 'string', nullable: true }, comment: { type: 'string' } }, required: ['comment'] },
        },
      },
      required: ['comments'],
    },
    validate: Review,
  });
  await progress(80, 'Leaving comments');
  const comments = result.comments.map((c) => ({ objectId: c.objectId && labels.has(c.objectId) ? c.objectId : null, body: c.comment }));
  return { create: [], patch: [], comments, message: `Left ${comments.length} review comments` };
}
