import * as Y from 'yjs';
import { keyBetween, layoutGraph, listObjects, putObject, type BoardObject } from '@mirro/shared';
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

export function applyTemplate(doc: Y.Doc, template: 'retro' | 'journey' | 'design' | 'tour', userId: string) {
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
  } else if (template === 'tour') {
    practiceBoard(doc, userId);
  } else {
    place(doc, [
      title(0, -90, 'System design'),
      frame(0, 0, 1200, 700, 'Architecture'),
      { type: 'text', x: 40, y: 60, w: 600, h: 40, text: 'Try the AI: "draw the architecture of a URL shortener"' },
    ], userId);
  }
}

/** The board behind "Show me around": something for every feature to work on. */
function practiceBoard(doc: Y.Doc, userId: string) {
  const tip = (x: number, text: string, color: string): Draft => ({ type: 'rect', x, y: 0, w: 290, h: 110, text, color });
  // Real-sounding feedback, on purpose in no order, so clustering has something to sort out.
  const notes = [
    ['Login takes ten seconds', '#fde68a'], ['Add dark mode', '#fbcfe8'], ['Card payment fails twice a day', '#fecaca'],
    ['Search finds nothing in Hindi', '#bfdbfe'], ['Pages load slowly on 4G', '#fde68a'], ['Let me pay with UPI', '#fecaca'],
    ['Bigger text option, please', '#fbcfe8'], ['Refund status is hard to find', '#fecaca'], ['Search by order number', '#bfdbfe'],
    ['App freezes on old phones', '#fde68a'],
  ];
  place(doc, [
    title(0, -80, 'Practice board: nothing here can break'),
    tip(0, '1. Open the ✦ panel and press Cluster', '#fff3ee'),
    tip(320, '2. Move a box in the diagram. Its arrows follow.', '#fff3ee'),
    tip(640, '3. Share this board and edit it from two windows', '#fff3ee'),
    // last in the column, so the themes the AI makes have empty space to land in
    ...notes.map(([text, color], i) => sticky((i % 5) * 200, 640 + Math.floor(i / 5) * 160, text, color)),
  ], userId);

  const plan = layoutGraph({
    title: 'What happens when you move a note',
    nodes: [
      { id: 'you', label: 'Your browser', kind: 'client' }, { id: 'sync', label: 'Sync server', kind: 'service' },
      { id: 'team', label: 'Everyone else', kind: 'client' }, { id: 'db', label: 'Postgres', kind: 'database' },
    ],
    edges: [{ from: 'you', to: 'sync', label: 'edit' }, { from: 'sync', to: 'team', label: 'live' }, { from: 'sync', to: 'db', label: 'saved' }],
  }, { x: 465, y: 390 }, newId);
  let z = listObjects(doc).at(-1)?.z ?? null;
  for (const o of plan.create) {
    z = keyBetween(z, null);
    putObject(doc, { ...o, z, createdBy: userId });
  }
}
