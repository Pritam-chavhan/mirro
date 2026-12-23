import { z } from 'zod';
import { keyBetween, type BoardObject } from '@mirro/shared';
import { newId } from '../lib/ids.js';
import { askJson, AiUnavailable } from './gemini.js';
import type { NoteInput, Plan, Progress } from './types.js';

const Themes = z.object({
  themes: z.array(z.object({ label: z.string().min(1).max(60), noteIds: z.array(z.string()) })).min(1).max(12),
});
type Themes = z.infer<typeof Themes>;

export async function clusterNotes(notes: NoteInput[], progress: Progress): Promise<Plan> {
  await progress(15, `Reading ${notes.length} notes`);
  let themes: Themes;
  let source = 'Gemini';
  try {
    themes = await askJson({
      system:
        'You group sticky notes from a team workshop into themes. Every note goes in exactly one theme. ' +
        'Use 2 to 7 themes. Labels are short (2-4 words), specific, in sentence case (only the first word and names capitalised). Do not invent note ids.',
      prompt: JSON.stringify(notes.map((n) => ({ id: n.id, text: n.text }))),
      responseSchema: {
        type: 'object',
        properties: {
          themes: {
            type: 'array',
            items: {
              type: 'object',
              properties: { label: { type: 'string' }, noteIds: { type: 'array', items: { type: 'string' } } },
              required: ['label', 'noteIds'],
            },
          },
        },
        required: ['themes'],
      },
      validate: Themes,
    });
  } catch (err) {
    if (!(err instanceof AiUnavailable)) throw err;
    console.warn(`gemini unavailable, using the offline fallback: ${err.message}`);
    source = 'offline grouping';
    themes = keywordClusters(notes);
  }
  await progress(70, 'Arranging themes on the canvas');
  return layoutClusters(notes, repairThemes(themes, notes), source);
}

/** Models sometimes drop a note or put one in two themes. Fix that rather than fail. */
export function repairThemes(themes: Themes, notes: NoteInput[]): Themes {
  const valid = new Set(notes.map((n) => n.id));
  const seen = new Set<string>();
  const fixed = themes.themes
    .map((t) => ({
      label: t.label.trim(),
      noteIds: t.noteIds.filter((id) => valid.has(id) && !seen.has(id) && seen.add(id)),
    }))
    .filter((t) => t.noteIds.length);
  const leftovers = notes.filter((n) => !seen.has(n.id)).map((n) => n.id);
  if (leftovers.length) fixed.push({ label: 'Other', noteIds: leftovers });
  return { themes: fixed };
}

const NOTE_W = 180;
const NOTE_H = 140;
const GAP = 20;
const PAD = 30;
const HEADER = 50;

export function layoutClusters(notes: NoteInput[], themes: Themes, source: string): Plan {
  const byId = new Map(notes.map((n) => [n.id, n]));
  // anchor at the top-left of the current selection so the result stays where people were looking
  const x0 = Math.min(...notes.map((n) => n.x));
  const y0 = Math.min(...notes.map((n) => n.y));

  const plan: Plan = { create: [], patch: [], comments: [], message: '' };
  let cursorX = x0;
  let z: string | null = '0'; // frames go to the back
  themes.themes.forEach((theme) => {
    // size the grid for the largest note in the theme, so resized notes don't overlap
    const inTheme = theme.noteIds.map((id) => byId.get(id)!);
    const cellW = Math.max(NOTE_W, ...inTheme.map((n) => n.w));
    const cellH = Math.max(NOTE_H, ...inTheme.map((n) => n.h));
    const cols = theme.noteIds.length > 4 ? 2 : 1;
    const rows = Math.ceil(theme.noteIds.length / cols);
    const w = PAD * 2 + cols * cellW + (cols - 1) * GAP;
    const h = HEADER + PAD + rows * cellH + (rows - 1) * GAP;

    z = keyBetween(z, '1');
    plan.create.push(frameObj(cursorX, y0, w, h, theme.label, z));
    theme.noteIds.forEach((id, i) => {
      const note = byId.get(id)!;
      plan.patch.push({
        id,
        fields: {
          x: cursorX + PAD + (i % cols) * (cellW + GAP),
          y: y0 + HEADER + Math.floor(i / cols) * (cellH + GAP),
          w: note.w || NOTE_W,
          h: note.h || NOTE_H,
        },
      });
    });
    cursorX += w + 40;
  });
  plan.message = `Grouped ${notes.length} notes into ${themes.themes.length} themes (${source})`;
  return plan;
}

function frameObj(x: number, y: number, w: number, h: number, text: string, z: string): BoardObject {
  return { id: newId(), type: 'frame', x, y, w, h, text, z, color: '#f4f4f5' };
}

// --- offline fallback ----------------------------------------------------------
// Used when there's no API key or the free tier is rate limited. Greedy grouping
// by shared meaningful words. Much dumber than the model, but never blocks the user.

const STOP = new Set('a an the and or but to of in on for with is are was were be been it this that we our you i they them at by as from not no do does did should could would can will more less very too so just have has had need needs'.split(' '));

const words = (s: string) =>
  new Set(s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).map(stem));
const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, '');

export function keywordClusters(notes: NoteInput[]): Themes {
  const bags = notes.map((n) => ({ id: n.id, words: words(n.text) }));
  const groups: { ids: string[]; words: Map<string, number> }[] = [];
  for (const bag of bags) {
    let best: (typeof groups)[number] | null = null;
    let bestScore = 0;
    for (const g of groups) {
      let score = 0;
      for (const w of bag.words) score += g.words.get(w) ?? 0;
      if (score > bestScore) [best, bestScore] = [g, score];
    }
    if (!best) {
      // no shared words with any group: start a new one, but cap it so we don't end up with one group per note
      best = groups.length < 6 ? { ids: [], words: new Map() } : groups[groups.length - 1];
      if (best.ids.length === 0) groups.push(best);
    }
    best.ids.push(bag.id);
    for (const w of bag.words) best.words.set(w, (best.words.get(w) ?? 0) + 1);
  }
  return {
    themes: groups.map((g) => {
      const top = [...g.words.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([w]) => w);
      return { label: top.length ? top.map(cap).join(' & ') : 'Misc', noteIds: g.ids };
    }),
  };
}

const cap = (w: string) => w[0].toUpperCase() + w.slice(1);
