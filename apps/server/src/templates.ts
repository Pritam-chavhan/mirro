import * as Y from 'yjs';
import { keyBetween, putObject, type BoardObject } from '@mirro/shared';
import { newId } from './lib/ids.js';

type Draft = Omit<BoardObject, 'id' | 'z'>;

function place(doc: Y.Doc, drafts: Draft[], userId: string) {
  let z: string | null = null;
  for (const d of drafts) {
    z = keyBetween(z, null);
    putObject(doc, { ...d, id: newId(), z, createdBy: userId });
  }
}

const frame = (x: number, y: number, w: number, h: number, text: string, color = '#f4f4f5'): Draft => ({ type: 'frame', x, y, w, h, text, color });
const sticky = (x: number, y: number, text: string, color = '#fde68a'): Draft => ({ type: 'sticky', x, y, w: 180, h: 140, text, color });
const title = (x: number, y: number, text: string): Draft => ({ type: 'text', x, y, w: 600, h: 48, text });

export function applyTemplate(doc: Y.Doc, template: 'retro' | 'journey' | 'design', userId: string) {
  if (template === 'retro') {
    place(doc, [
      title(0, -90, 'Sprint retro'),
      frame(0, 0, 420, 620, 'Went well', '#dcfce7'),
      frame(460, 0, 420, 620, 'Could be better', '#fee2e2'),
      frame(920, 0, 420, 620, 'Action items', '#dbeafe'),
      sticky(30, 60, 'Shipped the onboarding flow on time', '#bbf7d0'),
      sticky(490, 60, 'Too many late scope changes', '#fecaca'),
      sticky(950, 60, 'Freeze scope 2 days before demo', '#bfdbfe'),
    ], userId);
  } else if (template === 'journey') {
    const stages = ['Discover', 'Sign up', 'First use', 'Habit', 'Advocate'];
    place(doc, [
      title(0, -90, 'User journey'),
      ...stages.map((s, i) => frame(i * 300, 0, 280, 560, s)),
      ...stages.map((_, i) => sticky(i * 300 + 50, 60, 'What is the user doing?')),
      ...stages.map((_, i) => sticky(i * 300 + 50, 230, 'What are they feeling?', '#fbcfe8')),
      ...stages.map((_, i) => sticky(i * 300 + 50, 400, 'Where do we lose them?', '#fecaca')),
    ], userId);
  } else {
    place(doc, [
      title(0, -90, 'System design'),
      frame(0, 0, 1200, 700, 'Architecture'),
      { type: 'text', x: 40, y: 60, w: 600, h: 40, text: 'Try the AI: "draw the architecture of a URL shortener"' },
    ], userId);
  }
}
