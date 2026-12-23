import type { BoardObject } from '@mirro/shared';

export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }

export class Camera {
  constructor(public x = 0, public y = 0, public zoom = 1) {}

  toWorld(sx: number, sy: number): Point {
    return { x: sx / this.zoom + this.x, y: sy / this.zoom + this.y };
  }
  toScreen(wx: number, wy: number): Point {
    return { x: (wx - this.x) * this.zoom, y: (wy - this.y) * this.zoom };
  }
  /** Zoom around a screen point, so whatever is under the cursor stays under it. */
  zoomAt(sx: number, sy: number, factor: number) {
    const before = this.toWorld(sx, sy);
    this.zoom = clamp(this.zoom * factor, 0.05, 6);
    const after = this.toWorld(sx, sy);
    this.x += before.x - after.x;
    this.y += before.y - after.y;
  }
  viewport(width: number, height: number): Rect {
    return { x: this.x, y: this.y, w: width / this.zoom, h: height / this.zoom };
  }
}

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function normalize(r: Rect): Rect {
  return {
    x: Math.min(r.x, r.x + r.w),
    y: Math.min(r.y, r.y + r.h),
    w: Math.abs(r.w),
    h: Math.abs(r.h),
  };
}

export const intersects = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export const contains = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

export const center = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Where the line from `r`'s center towards `toward` leaves the rectangle (or ellipse). */
export function edgePoint(o: BoardObject, toward: Point): Point {
  const c = center(o);
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (dx === 0 && dy === 0) return c;
  if (o.type === 'ellipse') {
    const a = o.w / 2, b = o.h / 2;
    const t = 1 / Math.sqrt((dx * dx) / (a * a) + (dy * dy) / (b * b));
    return { x: c.x + dx * t, y: c.y + dy * t };
  }
  const tx = dx !== 0 ? o.w / 2 / Math.abs(dx) : Infinity;
  const ty = dy !== 0 ? o.h / 2 / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

/**
 * Where a connector starts and ends. Usually it joins two objects, edge to edge.
 * A connector made through the API with only x/y/w/h (no from/to) is a free line
 * from (x, y) to (x + w, y + h); if only one end is attached, the other is that point.
 */
export function connectorEnds(c: BoardObject, lookup: (id: string) => BoardObject | undefined): [Point, Point] | null {
  const a = c.from ? lookup(c.from) : undefined;
  const b = c.to ? lookup(c.to) : undefined;
  const p1 = { x: c.x, y: c.y };
  const p2 = { x: c.x + c.w, y: c.y + c.h };
  if (a && b) return [edgePoint(a, center(b)), edgePoint(b, center(a))];
  if ((c.from && !a) || (c.to && !b)) return null; // attached to something that was deleted
  if (a) return [edgePoint(a, p2), p2];
  if (b) return [p1, edgePoint(b, p1)];
  if (c.w === 0 && c.h === 0) return null;
  return [p1, p2];
}

export function distToSegment(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function boundsOf(objects: Rect[]): Rect | null {
  if (!objects.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const o of objects) {
    x1 = Math.min(x1, o.x); y1 = Math.min(y1, o.y);
    x2 = Math.max(x2, o.x + o.w); y2 = Math.max(y2, o.y + o.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function handlePoint(r: Rect, h: Handle): Point {
  const x = h.includes('w') ? r.x : h.includes('e') ? r.x + r.w : r.x + r.w / 2;
  const y = h.includes('n') ? r.y : h.includes('s') ? r.y + r.h : r.y + r.h / 2;
  return { x, y };
}

/** New rect after dragging handle `h` by (dx, dy). Never flips below a minimum size. */
export function resize(r: Rect, h: Handle, dx: number, dy: number, min = 20): Rect {
  let { x, y, w, h: hh } = r;
  if (h.includes('e')) w = Math.max(min, w + dx);
  if (h.includes('s')) hh = Math.max(min, hh + dy);
  if (h.includes('w')) {
    const nw = Math.max(min, w - dx);
    x += w - nw;
    w = nw;
  }
  if (h.includes('n')) {
    const nh = Math.max(min, hh - dy);
    y += hh - nh;
    hh = nh;
  }
  return { x, y, w, h: hh };
}
