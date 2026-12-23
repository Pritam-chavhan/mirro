import type { BoardObject } from '@mirro/shared';
import type { Scene } from './scene';
import { HANDLES, boundsOf, connectorEnds, handlePoint, intersects, type Camera, type Point, type Rect } from './geometry';

export const INK = '#1f1d1a';
export const ACCENT = '#ff7a59';
const FONT = '"Inter Variable", system-ui, sans-serif';
const TITLE_FONT = '"Bricolage Grotesque Variable", "Inter Variable", system-ui, sans-serif';

export interface Overlay {
  selected: Set<string>;
  editingId: string | null;
  marquee: Rect | null;
  connectorDraft: { from: string; to: Point } | null;
  remoteSelections: { color: string; ids: string[] }[];
  hoverId: string | null;
  votes: { counts: Map<string, number>; mine: boolean } | null;
  guides: { axis: 'x' | 'y'; at: number }[];
}

export function draw(ctx: CanvasRenderingContext2D, scene: Scene, cam: Camera, width: number, height: number, ui: Overlay) {
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  drawGrid(ctx, cam, width, height);

  ctx.setTransform(dpr * cam.zoom, 0, 0, dpr * cam.zoom, -cam.x * cam.zoom * dpr, -cam.y * cam.zoom * dpr);
  const view = cam.viewport(width, height);
  const lookup = (id: string) => scene.get(id);
  // Level of detail: when zoomed far out, text is unreadable anyway. Drawing grey
  // bars instead of laying out 2,000 paragraphs keeps panning smooth.
  const detail = cam.zoom > 0.35;

  for (const o of scene.list()) {
    if (o.type === 'connector') {
      const ends = connectorEnds(o, lookup);
      if (!ends) continue;
      const box = { x: Math.min(ends[0].x, ends[1].x) - 20, y: Math.min(ends[0].y, ends[1].y) - 20, w: Math.abs(ends[0].x - ends[1].x) + 40, h: Math.abs(ends[0].y - ends[1].y) + 40 };
      if (!intersects(box, view)) continue;
      drawConnector(ctx, o, ends, cam.zoom, detail);
      continue;
    }
    if (!intersects(o, view) && !(o.type === 'frame' && intersects({ ...o, y: o.y - 40, h: 40 }, view))) continue;
    if (o.id === ui.editingId) {
      // the textarea is on top; draw the shape without its text
      drawObject(ctx, { ...o, text: '' }, detail);
    } else {
      drawObject(ctx, o, detail);
    }
  }

  if (ui.votes) {
    for (const [id, n] of ui.votes.counts) {
      const o = scene.get(id);
      if (o && intersects(o, view)) drawVotes(ctx, o, n, ui.votes.mine, cam.zoom);
    }
  }

  // other people's selections, in their colour
  for (const sel of ui.remoteSelections) {
    for (const id of sel.ids) {
      const o = scene.get(id);
      if (o && o.type !== 'connector') outline(ctx, o, sel.color, cam.zoom, [6, 4]);
    }
  }

  if (ui.hoverId && !ui.selected.has(ui.hoverId)) {
    const o = scene.get(ui.hoverId);
    if (o && o.type !== 'connector') outline(ctx, o, ACCENT + '88', cam.zoom);
  }

  const selected = [...ui.selected].map(lookup).filter(Boolean) as BoardObject[];
  for (const o of selected) {
    if (o.type === 'connector') {
      const ends = connectorEnds(o, lookup);
      if (ends) {
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 4 / cam.zoom;
        ctx.globalAlpha = 0.35;
        line(ctx, ends[0], ends[1]);
        ctx.globalAlpha = 1;
      }
    } else outline(ctx, o, ACCENT, cam.zoom);
  }
  const boxes = selected.filter((o) => o.type !== 'connector');
  const bounds = boundsOf(boxes);
  if (bounds && !ui.editingId) {
    if (boxes.length > 1) outline(ctx, bounds, ACCENT, cam.zoom, [4, 4]);
    const s = 8 / cam.zoom;
    ctx.lineWidth = 1.5 / cam.zoom;
    for (const h of HANDLES) {
      const p = handlePoint(bounds, h);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = ACCENT;
      ctx.beginPath();
      ctx.rect(p.x - s / 2, p.y - s / 2, s, s);
      ctx.fill();
      ctx.stroke();
    }
  }

  if (ui.connectorDraft) {
    const from = scene.get(ui.connectorDraft.from);
    if (from) {
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 2 / cam.zoom;
      ctx.setLineDash([6 / cam.zoom, 4 / cam.zoom]);
      line(ctx, { x: from.x + from.w / 2, y: from.y + from.h / 2 }, ui.connectorDraft.to);
      ctx.setLineDash([]);
    }
  }

  // alignment guides while dragging
  if (ui.guides.length) {
    ctx.strokeStyle = '#e8590c';
    ctx.lineWidth = 1 / cam.zoom;
    ctx.setLineDash([4 / cam.zoom, 3 / cam.zoom]);
    for (const g of ui.guides) {
      if (g.axis === 'x') line(ctx, { x: g.at, y: view.y }, { x: g.at, y: view.y + view.h });
      else line(ctx, { x: view.x, y: g.at }, { x: view.x + view.w, y: g.at });
    }
    ctx.setLineDash([]);
  }

  if (ui.marquee) {
    ctx.fillStyle = ACCENT + '14';
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 1 / cam.zoom;
    ctx.fillRect(ui.marquee.x, ui.marquee.y, ui.marquee.w, ui.marquee.h);
    ctx.strokeRect(ui.marquee.x, ui.marquee.y, ui.marquee.w, ui.marquee.h);
  }
}

/** Draws one object in world coordinates. Also used by the PNG/PDF exporter. */
export function drawObject(ctx: CanvasRenderingContext2D, o: BoardObject, detail = true) {
  const color = o.color ?? '#fff';
  switch (o.type) {
    case 'frame': {
      ctx.fillStyle = color;
      roundRect(ctx, o.x, o.y, o.w, o.h, 14);
      ctx.fill();
      ctx.strokeStyle = '#00000014';
      ctx.lineWidth = 1;
      ctx.stroke();
      if (o.text) {
        ctx.fillStyle = '#57534e';
        ctx.font = `600 18px ${TITLE_FONT}`;
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(o.text, o.x + 16, o.y + 30, o.w - 32);
      }
      return;
    }
    case 'sticky': {
      // a cheap "shadow": an offset darker rect, much faster than shadowBlur at 2k objects
      ctx.fillStyle = '#0000000f';
      ctx.fillRect(o.x + 2, o.y + 4, o.w, o.h);
      ctx.fillStyle = color;
      ctx.fillRect(o.x, o.y, o.w, o.h);
      text(ctx, o, { size: 16, pad: 14, align: 'left', detail });
      return;
    }
    case 'rect': {
      ctx.fillStyle = color;
      roundRect(ctx, o.x, o.y, o.w, o.h, 10);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      text(ctx, o, { size: 15, pad: 10, align: 'center', detail });
      return;
    }
    case 'ellipse': {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(o.x + o.w / 2, o.y + o.h / 2, o.w / 2, o.h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      text(ctx, o, { size: 15, pad: o.w * 0.15, align: 'center', detail });
      return;
    }
    case 'text':
      text(ctx, o, { size: 22, pad: 0, align: 'left', detail, weight: 600, font: TITLE_FONT });
      return;
  }
}

export function drawConnector(ctx: CanvasRenderingContext2D, o: BoardObject, [a, b]: [Point, Point], zoom = 1, detail = true) {
  ctx.strokeStyle = o.color ?? '#52525b';
  ctx.fillStyle = o.color ?? '#52525b';
  ctx.lineWidth = 2;
  line(ctx, a, b);
  // arrowhead
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const size = 12;
  ctx.beginPath();
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(b.x - size * Math.cos(angle - 0.4), b.y - size * Math.sin(angle - 0.4));
  ctx.lineTo(b.x - size * Math.cos(angle + 0.4), b.y - size * Math.sin(angle + 0.4));
  ctx.closePath();
  ctx.fill();
  if (o.text && detail) {
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    ctx.font = `500 13px ${FONT}`;
    const w = ctx.measureText(o.text).width + 10;
    ctx.fillStyle = '#fbfaf7';
    ctx.fillRect(mid.x - w / 2, mid.y - 10, w, 20);
    ctx.fillStyle = '#3f3f46';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(o.text, mid.x, mid.y);
    ctx.textAlign = 'left';
  }
  void zoom;
}

function drawVotes(ctx: CanvasRenderingContext2D, o: BoardObject, n: number, mine: boolean, zoom: number) {
  const r = Math.max(9, 11 / zoom);
  if (mine) {
    // my own dots, like real sticker dots in a corner
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = ACCENT;
      ctx.beginPath();
      ctx.arc(o.x + o.w - r - 4 - i * (r * 1.6), o.y + o.h - r - 4, r * 0.7, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }
  // revealed totals: one badge with the count
  const cx = o.x + o.w - r - 2, cy = o.y + r + 2;
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${r * 1.1}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(n), cx, cy + 0.5);
  ctx.textAlign = 'left';
}

// --- text -------------------------------------------------------------------

const wrapCache = new Map<string, string[]>();

function text(
  ctx: CanvasRenderingContext2D,
  o: BoardObject,
  opt: { size: number; pad: number; align: 'left' | 'center'; detail: boolean; weight?: number; font?: string },
) {
  if (!o.text) return;
  const maxW = o.w - opt.pad * 2;
  const lineH = opt.size * 1.3;
  if (!opt.detail) {
    // placeholder bars, roughly where the text would be
    ctx.fillStyle = '#00000022';
    const bars = Math.min(3, Math.ceil(o.text.length / 20));
    for (let i = 0; i < bars; i++) ctx.fillRect(o.x + opt.pad, o.y + opt.pad + i * lineH, maxW * (i === bars - 1 ? 0.6 : 1), opt.size * 0.6);
    return;
  }
  ctx.font = `${opt.weight ?? 450} ${opt.size}px ${opt.font ?? FONT}`;
  ctx.fillStyle = INK;
  ctx.textBaseline = 'top';
  const lines = wrap(ctx, o.text, maxW, `${o.id}|${opt.size}|${o.w}|${o.text}`);
  const maxLines = Math.max(1, Math.floor((o.h - opt.pad * 2) / lineH));
  const shown = lines.slice(0, o.type === 'text' ? lines.length : maxLines);
  if (shown.length < lines.length) shown[shown.length - 1] = shown[shown.length - 1].replace(/.{0,2}$/, '…');
  const blockH = shown.length * lineH;
  const top = opt.align === 'center' ? o.y + (o.h - blockH) / 2 : o.y + opt.pad;
  ctx.textAlign = opt.align;
  const x = opt.align === 'center' ? o.x + o.w / 2 : o.x + opt.pad;
  shown.forEach((l, i) => ctx.fillText(l, x, top + i * lineH));
  ctx.textAlign = 'left';
}

/** Text of an object broken into the same lines the canvas shows. For the SVG exporter. */
export function linesOf(ctx: CanvasRenderingContext2D, o: BoardObject, size: number, pad: number, weight: number, font = FONT) {
  ctx.font = `${weight} ${size}px ${font}`;
  const lines = wrap(ctx, o.text, o.w - pad * 2, `${o.id}|${size}|${o.w}|${o.text}`);
  if (o.type === 'text') return lines;
  return lines.slice(0, Math.max(1, Math.floor((o.h - pad * 2) / (size * 1.3))));
}

function wrap(ctx: CanvasRenderingContext2D, value: string, maxW: number, key: string) {
  const hit = wrapCache.get(key);
  if (hit) return hit;
  const out: string[] = [];
  for (const para of value.split('\n')) {
    let current = '';
    for (const word of para.split(/(\s+)/)) {
      const next = current + word;
      if (ctx.measureText(next).width > maxW && current.trim()) {
        out.push(current.trimEnd());
        current = word.trimStart();
      } else current = next;
    }
    out.push(current);
  }
  if (wrapCache.size > 5000) wrapCache.clear();
  wrapCache.set(key, out);
  return out;
}

// --- helpers ------------------------------------------------------------------

function drawGrid(ctx: CanvasRenderingContext2D, cam: Camera, width: number, height: number) {
  ctx.fillStyle = '#fbfaf7';
  ctx.fillRect(0, 0, width, height);
  let step = 24 * cam.zoom;
  while (step < 12) step *= 4; // keep dots from turning into noise when zoomed out
  ctx.fillStyle = '#d6d3cd';
  const ox = -(cam.x * cam.zoom) % step;
  const oy = -(cam.y * cam.zoom) % step;
  for (let x = ox; x < width; x += step) for (let y = oy; y < height; y += step) ctx.fillRect(x, y, 1.5, 1.5);
}

function outline(ctx: CanvasRenderingContext2D, r: Rect, color: string, zoom: number, dash?: number[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 / zoom;
  if (dash) ctx.setLineDash(dash.map((d) => d / zoom));
  const p = 3 / zoom;
  ctx.strokeRect(r.x - p, r.y - p, r.w + p * 2, r.h + p * 2);
  ctx.setLineDash([]);
}

function line(ctx: CanvasRenderingContext2D, a: Point, b: Point) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, rr);
}
