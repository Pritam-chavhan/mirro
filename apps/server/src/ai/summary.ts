import { z } from 'zod';
import { keyBetween, type BoardObject } from '@mirro/shared';
import { newId } from '../lib/ids.js';
import { askJson, AiUnavailable } from './gemini.js';
import type { Plan, Progress } from './types.js';

const Summary = z.object({
  summary: z.string().min(1).max(1200),
  // a summary with no next steps isn't what people asked for, so an empty list counts as a bad answer and is retried
  actionItems: z.array(z.object({ text: z.string().min(1).max(160), owner: z.string().max(40).default('') })).min(1).max(10),
});
type Summary = z.infer<typeof Summary>;

type Item = { type: string; text: string; frame: string | null; votes: number };

export async function summarizeBoard(items: Item[], at: { x: number; y: number }, progress: Progress): Promise<Plan> {
  const withText = items.filter((i) => i.text.trim());
  if (!withText.length) {
    return { create: [], patch: [], comments: [], message: 'Nothing to summarize yet, the board has no text' };
  }
  await progress(20, `Reading ${withText.length} items`);

  let result: Summary;
  let source = 'Gemini';
  try {
    result = await askJson({
      system:
        'You are the facilitator of a team whiteboard session. Write a summary of 3 to 5 sentences of what the board ' +
        'says (decisions, open questions, main themes). Then list 1 to 8 action items, always at least one: the concrete ' +
        'next steps the team should take. Each one is the next step for a note or theme: ' +
        'start with a verb, say what to do in at most 12 words, and don\'t just copy the note. If notes have votes, ' +
        'put the most voted first and leave out notes nobody voted for. Only include an owner if the board names one. ' +
        'Never invent facts, numbers, dates or names that are not on the board.',
      prompt: render(withText),
      responseSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          actionItems: {
            type: 'array',
            minItems: 1,
            maxItems: 8,
            items: { type: 'object', properties: { text: { type: 'string' }, owner: { type: 'string' } }, required: ['text'] },
          },
        },
        required: ['summary', 'actionItems'],
      },
      validate: Summary,
    });
  } catch (err) {
    if (!(err instanceof AiUnavailable)) throw err;
    console.warn(`gemini unavailable, using the offline fallback: ${err.message}`);
    source = 'offline summary';
    result = naiveSummary(withText);
  }
  await progress(75, 'Writing the summary onto the board');
  return { ...summaryObjects(result, at), comments: [], patch: [], message: `Summarized the board with ${result.actionItems.length} action items (${source})` };
}

/** Grouping by frame keeps the model aware of structure, e.g. which column a retro note sat in. */
function render(items: Item[]) {
  const groups = new Map<string, string[]>();
  for (const i of items) {
    const key = i.frame ?? 'Ungrouped';
    const votes = i.votes ? ` (${i.votes} vote${i.votes > 1 ? 's' : ''})` : '';
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(`- (${i.type}) ${i.text.replace(/\s+/g, ' ').slice(0, 300)}${votes}`);
  }
  return [...groups].map(([frame, lines]) => `## ${frame}\n${lines.join('\n')}`).join('\n\n').slice(0, 30_000);
}

export function summaryObjects(s: Summary, at: { x: number; y: number }) {
  const create: BoardObject[] = [];
  let z: string | null = null;
  const nextZ = () => (z = keyBetween(z, null));
  const W = 640;
  const itemsH = Math.ceil(s.actionItems.length / 3) * 150;
  // The canvas draws the whole text whatever its box height, so a long summary used to run
  // under the action items. Roughly 46 characters fit on a line, and a line is 29px tall.
  const lines = s.summary.split('\n').reduce((n, p) => n + Math.max(1, Math.ceil(p.length / 46)), 0);
  const textH = Math.max(180, lines * 29 + 10);
  const itemsY = at.y + 50 + textH + 20;
  create.push({ id: newId(), type: 'frame', text: 'Board summary', x: at.x, y: at.y, w: W, h: 120 + textH + itemsH, color: '#eef2ff', z: nextZ() });
  create.push({ id: newId(), type: 'text', text: s.summary, x: at.x + 30, y: at.y + 50, w: W - 60, h: textH, z: nextZ() });
  s.actionItems.forEach((a, i) => {
    create.push({
      id: newId(), type: 'sticky', color: '#c7d2fe', z: nextZ(),
      text: a.owner ? `${a.text}\n— ${a.owner}` : a.text,
      x: at.x + 30 + (i % 3) * 195, y: itemsY + Math.floor(i / 3) * 150, w: 180, h: 130,
    });
  });
  return { create };
}

function naiveSummary(items: Item[]): Summary {
  const frames = [...new Set(items.map((i) => i.frame).filter(Boolean))];
  const verbs = /^(add|fix|ship|move|plan|review|write|test|freeze|talk|set|create|reduce|improve|follow)\b/i;
  const voted = [...items].filter((i) => i.votes > 0).sort((a, b) => b.votes - a.votes);
  if (voted.length) {
    return {
      summary: `The team voted. Top picks: ${voted.slice(0, 3).map((i) => `"${i.text.trim().slice(0, 60)}" (${i.votes})`).join(', ')}. AI summary is offline right now, so this is ranked by votes only.`,
      actionItems: voted.slice(0, 6).map((i) => ({ text: i.text.trim().slice(0, 160), owner: '' })),
    };
  }
  return {
    summary:
      `The board has ${items.length} items` +
      (frames.length ? ` across ${frames.length} sections: ${frames.slice(0, 5).join(', ')}.` : '.') +
      ' AI summary is offline right now, so this is a quick count; the action items below are notes that read like tasks.',
    actionItems: items.filter((i) => verbs.test(i.text.trim())).slice(0, 6).map((i) => ({ text: i.text.trim().slice(0, 160), owner: '' })),
  };
}
