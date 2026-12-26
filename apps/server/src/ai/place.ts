import type { BoardObject } from '@mirro/shared';

type Box = { x: number; y: number; w: number; h: number };

/**
 * A diagram is laid out around the point the requester was looking at, which may already
 * be covered in notes. If the new group would overlap anything, move all of it to the
 * nearest clear side of the board (right, below, left or above), keeping its shape.
 * The requester's view then moves to it, as it does for every AI result.
 */
export function placeClear(existing: BoardObject[], created: BoardObject[], gap = 120): BoardObject[] {
  const ids = new Set(created.map((o) => o.id));
  // a re-applied plan finds its own objects already on the board; they don't count
  const others = existing.filter((o) => o.type !== 'connector' && !ids.has(o.id));
  const box = bounds(created.filter((o) => o.type !== 'connector'));
  if (!box || !others.some((o) => overlaps(box, o, gap / 2))) return created;

  const board = bounds(others)!;
  const spots = [
    { x: board.x + board.w + gap, y: box.y },
    { x: box.x, y: board.y + board.h + gap },
    { x: board.x - gap - box.w, y: box.y },
    { x: box.x, y: board.y - gap - box.h },
  ];
  const distance = (p: { x: number; y: number }) => Math.hypot(p.x - box.x, p.y - box.y);
  const best = spots.reduce((a, b) => (distance(b) < distance(a) ? b : a));
  const dx = best.x - box.x;
  const dy = best.y - box.y;
  return created.map((o) => ({ ...o, x: o.x + dx, y: o.y + dy }));
}

function bounds(objects: Box[]): Box | null {
  if (!objects.length) return null;
  const x = Math.min(...objects.map((o) => o.x));
  const y = Math.min(...objects.map((o) => o.y));
  return { x, y, w: Math.max(...objects.map((o) => o.x + o.w)) - x, h: Math.max(...objects.map((o) => o.y + o.h)) - y };
}

const overlaps = (a: Box, b: Box, margin: number) =>
  a.x - margin < b.x + b.w && b.x < a.x + a.w + margin && a.y - margin < b.y + b.h && b.y < a.y + a.h + margin;
