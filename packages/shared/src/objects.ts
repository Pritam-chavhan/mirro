import * as Y from 'yjs';

export const OBJECT_TYPES = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame'] as const;
export type ObjectType = (typeof OBJECT_TYPES)[number];

export interface BoardObject {
  id: string;
  type: ObjectType;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color?: string;
  /** fractional index string, sorts lexicographically */
  z: string;
  /** connectors only */
  from?: string;
  to?: string;
  /** set when an AI job created or last touched the object */
  aiJob?: string;
  createdBy?: string;
}

/**
 * Board document layout:
 *   doc.getMap('objects')  id -> Y.Map of fields
 *   doc.getMap('meta')     board level things (title, template)
 *
 * Each object is its own Y.Map rather than a plain JSON value. That way two
 * people moving and retyping the same sticky at the same time both win:
 * x/y from one, text from the other. A plain JSON value would be replaced as
 * a whole and one of the edits would be lost.
 */
export const objectsOf = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('objects');
export const metaOf = (doc: Y.Doc) => doc.getMap<unknown>('meta');

export const EDITABLE_FIELDS = ['type', 'x', 'y', 'w', 'h', 'text', 'color', 'z', 'from', 'to'] as const;

export function readObject(id: string, ymap: Y.Map<unknown>): BoardObject {
  const o = Object.fromEntries(ymap.entries()) as Partial<BoardObject>;
  return {
    id,
    type: (o.type ?? 'rect') as ObjectType,
    x: num(o.x),
    y: num(o.y),
    w: num(o.w, 160),
    h: num(o.h, 100),
    text: typeof o.text === 'string' ? o.text : '',
    color: o.color,
    z: o.z ?? 'a0',
    from: o.from,
    to: o.to,
    aiJob: o.aiJob,
    createdBy: o.createdBy,
  };
}

export function listObjects(doc: Y.Doc): BoardObject[] {
  const out: BoardObject[] = [];
  objectsOf(doc).forEach((ymap, id) => out.push(readObject(id, ymap)));
  return out.sort((a, b) => (a.z < b.z ? -1 : a.z > b.z ? 1 : a.id < b.id ? -1 : 1));
}

/** Must be called inside doc.transact so the whole object arrives as one update. */
export function putObject(doc: Y.Doc, obj: BoardObject) {
  const ymap = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(obj)) {
    if (k !== 'id' && v !== undefined) ymap.set(k, v);
  }
  objectsOf(doc).set(obj.id, ymap);
}

export function patchObject(doc: Y.Doc, id: string, fields: Partial<BoardObject>) {
  const ymap = objectsOf(doc).get(id);
  if (!ymap) return false;
  for (const [k, v] of Object.entries(fields)) {
    if (k === 'id') continue;
    if (v === undefined || v === null) ymap.delete(k);
    else if (ymap.get(k) !== v) ymap.set(k, v);
  }
  return true;
}

export const DEFAULT_COLORS: Record<ObjectType, string> = {
  sticky: '#fde68a',
  rect: '#ffffff',
  ellipse: '#ffffff',
  text: 'transparent',
  connector: '#3f3f46',
  frame: '#f4f4f5',
};

function num(v: unknown, fallback = 0) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

// --- z ordering -----------------------------------------------------------
// Fractional keys let two people "bring to front" at once without renumbering
// every object. Base-36 digits, compared as plain strings.
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';

export function keyBetween(a: string | null, b: string | null): string {
  const lo = a ?? '';
  const hi = b ?? '';
  let out = '';
  for (let i = 0; ; i++) {
    const l = i < lo.length ? DIGITS.indexOf(lo[i]) : 0;
    const h = b === null || i >= hi.length ? DIGITS.length : DIGITS.indexOf(hi[i]);
    if (h - l > 1) return out + DIGITS[Math.floor((l + h) / 2)];
    out += DIGITS[l];
  }
}

/**
 * Next z-key above everything in the doc. Reads only the `z` field of each
 * object, no allocation and no sort: this runs on every create, and on a
 * 2,000-object board building and sorting full objects was the slow part.
 */
export function topKeyOf(doc: Y.Doc) {
  let max: string | null = null;
  for (const m of objectsOf(doc).values()) {
    const z = m.get('z');
    if (typeof z === 'string' && (max === null || z > max)) max = z;
  }
  return keyBetween(max, null);
}

export function topKey(objects: Pick<BoardObject, 'z'>[]) {
  let max: string | null = null;
  for (const o of objects) if (max === null || o.z > max) max = o.z;
  return keyBetween(max, null);
}
