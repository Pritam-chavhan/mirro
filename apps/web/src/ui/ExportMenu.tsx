import { useEffect, useRef, useState } from 'react';
import type { BoardObject } from '@mirro/shared';
import type { Scene } from '../canvas/scene';
import { boundsOf, connectorEnds } from '../canvas/geometry';
import { drawConnector, drawObject, linesOf } from '../canvas/render';
import { Icon } from './Icon';
import { toast } from './Toasts';

const PAD = 40;

export function ExportMenu({ scene, title }: { scene: Scene; title: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const file = title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'board';

  async function run(kind: 'png' | 'svg' | 'pdf') {
    setOpen(false);
    const objects = scene.list();
    if (!objects.length) return toast('The board is empty');
    if (kind === 'svg') return download(new Blob([toSvg(scene)], { type: 'image/svg+xml' }), `${file}.svg`);
    const canvas = toCanvas(scene, kind === 'pdf' ? 1.5 : 2);
    if (kind === 'png') return canvas.toBlob((b) => b && download(b, `${file}.png`), 'image/png');
    const { jsPDF } = await import('jspdf'); // ~300kb, only loaded when someone exports
    const w = canvas.width / 1.5, h = canvas.height / 1.5;
    const pdf = new jsPDF({ orientation: w > h ? 'landscape' : 'portrait', unit: 'px', format: [w, h], hotfixes: ['px_scaling'] });
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, w, h);
    pdf.save(`${file}.pdf`);
  }

  return (
    <div className="export" ref={box}>
      <button className="icon" onClick={() => setOpen(!open)} aria-label="Export"><Icon name="download" /></button>
      {open && (
        <div className="dropdown">
          <button onClick={() => run('png')}>Export as PNG</button>
          <button onClick={() => run('svg')}>Export as SVG</button>
          <button onClick={() => run('pdf')}>Export as PDF</button>
        </div>
      )}
    </div>
  );
}

function contentBounds(scene: Scene) {
  const boxes = scene.list().filter((o) => o.type !== 'connector');
  const b = boundsOf(boxes.map((o) => (o.type === 'frame' ? { ...o, y: o.y - 10 } : o)))!;
  return { x: b.x - PAD, y: b.y - PAD, w: b.w + PAD * 2, h: b.h + PAD * 2 };
}

function toCanvas(scene: Scene, scale: number) {
  const b = contentBounds(scene);
  // browsers cap canvas size; shrink huge boards instead of failing silently
  const s = Math.min(scale, 16000 / b.w, 16000 / b.h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(b.w * s);
  canvas.height = Math.ceil(b.h * s);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fbfaf7';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(s, 0, 0, s, -b.x * s, -b.y * s);
  for (const o of scene.list()) {
    if (o.type === 'connector') {
      const ends = connectorEnds(o, (id) => scene.get(id));
      if (ends) drawConnector(ctx, o, ends);
    } else drawObject(ctx, o);
  }
  return canvas;
}

function toSvg(scene: Scene) {
  const b = contentBounds(scene);
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // SVG has no text wrapping of its own, so measure and break lines the way the canvas does
  const measure = document.createElement('canvas').getContext('2d')!;
  const textBlock = (o: BoardObject, size: number, center: boolean) => {
    const pad = o.type === 'text' ? 0 : o.type === 'ellipse' ? o.w * 0.15 : center ? 10 : 14;
    const lines = linesOf(measure, o, size, pad, o.type === 'text' ? 600 : 450);
    const x = center ? o.x + o.w / 2 : o.x + pad;
    const y0 = center ? o.y + o.h / 2 - ((lines.length - 1) * size * 1.3) / 2 : o.y + pad + size;
    return `<text x="${x}" y="${y0}" font-size="${size}" ${center ? 'text-anchor="middle" dominant-baseline="middle"' : ''}>${lines
      .map((l, i) => `<tspan x="${x}" dy="${i ? size * 1.3 : 0}">${esc(l)}</tspan>`).join('')}</text>`;
  };
  const parts: string[] = [];
  for (const o of scene.list()) {
    const fill = o.color ?? '#fff';
    switch (o.type) {
      case 'frame':
        parts.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="14" fill="${fill}" stroke="#00000014"/>`);
        parts.push(`<text x="${o.x + 16}" y="${o.y + 30}" font-size="18" font-weight="600" fill="#57534e">${esc(o.text)}</text>`);
        break;
      case 'sticky':
        parts.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="${fill}"/>`, textBlock(o, 16, false));
        break;
      case 'rect':
        parts.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="10" fill="${fill}" stroke="#1f1d1a" stroke-width="1.5"/>`, textBlock(o, 15, true));
        break;
      case 'ellipse':
        parts.push(`<ellipse cx="${o.x + o.w / 2}" cy="${o.y + o.h / 2}" rx="${o.w / 2}" ry="${o.h / 2}" fill="${fill}" stroke="#1f1d1a" stroke-width="1.5"/>`, textBlock(o, 15, true));
        break;
      case 'text':
        parts.push(`<g font-weight="600">${textBlock(o, 22, false)}</g>`);
        break;
      case 'connector': {
        const ends = connectorEnds(o, (id) => scene.get(id));
        if (!ends) break;
        const [a, c] = ends;
        parts.push(`<line x1="${a.x}" y1="${a.y}" x2="${c.x}" y2="${c.y}" stroke="${o.color ?? '#52525b'}" stroke-width="2" marker-end="url(#arrow)"/>`);
        if (o.text) parts.push(`<text x="${(a.x + c.x) / 2}" y="${(a.y + c.y) / 2 - 6}" font-size="13" text-anchor="middle">${esc(o.text)}</text>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x} ${b.y} ${b.w} ${b.h}" width="${b.w}" height="${b.h}" font-family="Inter, system-ui, sans-serif" fill="#1f1d1a">
<defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#52525b"/></marker></defs>
<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="#fbfaf7"/>
${parts.join('\n')}
</svg>`;
}

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
