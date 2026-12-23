import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PanelTab } from './SidePanel';
import { Icon } from './Icon';

const SEEN = 'mirro.tour.seen';
export const tourSeen = () => localStorage.getItem(SEEN) === '1';
export const markTourSeen = () => localStorage.setItem(SEEN, '1');

interface Step {
  /** what to point at; a step whose target isn't on screen (role, phone) is skipped */
  target: string;
  title: string;
  text: string;
  points?: [string, string][];
  panel?: PanelTab;
}

const STEPS: Step[] = [
  {
    target: '.toolbar', title: 'Your tools',
    text: 'Pick one and click the board. Double-click anywhere for a quick sticky note.',
    points: [['S', 'sticky note'], ['R / O', 'rectangle, ellipse'], ['T', 'text'], ['C', 'connector, stays attached to both shapes'], ['F', 'frame, carries what is inside it']],
  },
  { target: '.toolbar [aria-label="Undo"]', title: 'Undo is personal', text: 'It only takes back your own work, never a teammate’s. It works on AI changes you asked for, too.' },
  {
    target: '.session-bar', title: 'Run the meeting',
    text: 'Everyone on the board sees the same thing.',
    points: [['Timer', 'one shared countdown'], ['Present', 'every screen follows yours'], ['Dot voting', 'three dots each, hidden until you reveal']],
  },
  {
    target: '.panel', panel: 'ai', title: 'The AI facilitator',
    text: 'It works in the background, and what it makes is normal, editable content that everyone sees.',
    points: [['Cluster', 'sorts notes into named themes'], ['Draw it', 'turns a sentence into a diagram'], ['Summarize', 'pulls out action items'], ['Critique', 'reviews your design in comments'], ['Mermaid', 'paste code, get shapes'], ['Voice', 'talk, get sticky notes']],
  },
  { target: '.panel', panel: 'comments', title: 'Comments', text: 'Select something and comment on it, or comment on the whole board. Type @ to mention someone, and they’re notified right away.' },
  { target: '.panel', panel: 'history', title: 'Version history', text: 'Boards are saved as you go. Name a version before a big change, and restore any of them later. The current board is saved first, so a restore can be undone.' },
  { target: '.status', title: 'Works without internet', text: 'Click this to go offline and try it. Keep editing, click again, and your changes merge with everyone else’s.' },
  { target: '.presence', title: 'Who is here', text: 'Click someone’s picture to follow their view. Click it again to stop.' },
  { target: '.notif', title: 'Notifications', text: 'Mentions and replies to your comments land here.' },
  { target: '.export', title: 'Take it with you', text: 'Export the board as PNG, SVG or PDF.' },
  { target: '.share-button', title: 'Invite people', text: 'Make a link for editors, commenters or viewers. Change someone’s role, or remove them, while they’re on the board.' },
  { target: '.help-button', title: 'Lost? Start here', text: 'Every shortcut, this tour, and the film are behind this button. That’s everything, so go make a mess.' },
];

interface Box { x: number; y: number; w: number; h: number }
const CARD_W = 320;
const GAP = 14;
const EDGE = 12;

function measure(selector: string): Box | null {
  const r = document.querySelector(selector)?.getBoundingClientRect();
  return r && r.width > 8 && r.height > 8 ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
}

/** Beside the target if there's room, otherwise below or above it, and always fully on screen. */
function place(t: Box, h: number) {
  const W = window.innerWidth, H = window.innerHeight;
  const w = Math.min(CARD_W, W - EDGE * 2);
  const clampX = (x: number) => Math.max(EDGE, Math.min(W - w - EDGE, x));
  const clampY = (y: number) => Math.max(EDGE, Math.min(H - h - EDGE, y));
  const midX = clampX(t.x + t.w / 2 - w / 2), midY = clampY(t.y + t.h / 2 - h / 2);
  const tall = t.h > t.w * 1.5;
  if (tall && t.x + t.w + GAP + w + EDGE <= W) return { left: t.x + t.w + GAP, top: midY, width: w };
  if (tall && t.x - GAP - w >= EDGE) return { left: t.x - GAP - w, top: midY, width: w };
  if (t.y + t.h + GAP + h + EDGE <= H) return { left: midX, top: t.y + t.h + GAP, width: w };
  if (t.y - GAP - h >= EDGE) return { left: midX, top: t.y - GAP - h, width: w };
  return { left: midX, top: clampY(H), width: w };
}

/**
 * Points at one part of the screen at a time. The dimming lets clicks through on purpose:
 * people can try what a step describes without leaving the tour.
 */
export function Tour({ onPanel, onClose }: { onPanel: (t: PanelTab | null) => void; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [height, setHeight] = useState(220);
  const dir = useRef(1);
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const step = STEPS[index];
  const last = index === STEPS.length - 1;

  const finish = () => {
    onPanel(null);
    onClose();
  };
  const go = (by: number) => {
    dir.current = by;
    if (index + by >= STEPS.length) return finish();
    setIndex(Math.max(0, index + by));
  };

  useEffect(() => {
    markTourSeen();
    next.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => onPanel(step.panel ?? null), [index]);

  // Follow the target: panels open, the window resizes, the timer strip changes width.
  useEffect(() => {
    let missing = 0;
    const update = () => {
      const b = measure(step.target);
      if (b) {
        missing = 0;
        setBox((old) => (old && old.x === b.x && old.y === b.y && old.w === b.w && old.h === b.h ? old : b));
      } else if (++missing > 3) {
        // not on this screen: a viewer has no Share button, a phone hides the zoom controls
        const to = index + dir.current;
        if (to >= STEPS.length) finish();
        else if (to >= 0) setIndex(to);
        else dir.current = 1;
      }
    };
    update();
    const id = window.setInterval(update, 60);
    return () => window.clearInterval(id);
  }, [index]);

  useLayoutEffect(() => {
    if (card.current) setHeight(card.current.offsetHeight);
  }, [index, box]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && finish();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const pad = 5;
  return (
    <>
      {box && <div className="tour-ring" style={{ left: box.x - pad, top: box.y - pad, width: box.w + pad * 2, height: box.h + pad * 2 }} />}
      <div ref={card} className="tour-card" role="dialog" aria-label="Guided tour" aria-live="polite"
        style={box ? place(box, height) : { visibility: 'hidden' }}>
        <header>
          <h3>{step.title}</h3>
          <button className="icon" onClick={finish} aria-label="End the tour"><Icon name="close" size={14} /></button>
        </header>
        <p>{step.text}</p>
        {step.points && <dl>{step.points.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
        <footer>
          <span className="tour-progress" aria-label={`Step ${index + 1} of ${STEPS.length}`}><i style={{ width: `${((index + 1) / STEPS.length) * 100}%` }} /></span>
          {index > 0 && <button className="ghost" onClick={() => go(-1)}>Back</button>}
          <button ref={next} className="primary" onClick={() => go(1)}>{last ? 'Start working' : 'Next'}</button>
        </footer>
      </div>
    </>
  );
}

/** For people who land on someone else's board: an offer, since they came for the board. */
export function TourOffer({ onStart, onDismiss }: { onStart: () => void; onDismiss: () => void }) {
  return (
    <div className="tour-offer">
      <span>First time in Mirro?</span>
      <button className="link" onClick={onStart}>Show me around</button>
      <button className="icon" onClick={onDismiss} aria-label="No thanks"><Icon name="close" size={13} /></button>
    </div>
  );
}
