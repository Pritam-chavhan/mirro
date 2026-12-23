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

/**
 * Object text is a Y.Text, not a plain string, so two people typing in the same
 * sticky at the same time both keep every keystroke (Yjs merges character by
 * character). Boards made before this change have plain strings; reading accepts
 * both, and the first edit upgrades it.
 */
export const textValue = (v: unknown) => (v instanceof Y.Text ? v.toString() : typeof v === 'string' ? v : '');

/**
 * Turn `ytext` into `next` with the smallest edit: keep the common start and end,
 * replace only the middle. A whole-string replace would delete whatever someone
 * else typed at the same moment; a minimal edit leaves it alone.
 *
 * Comparing strings alone can't always tell where the edit was: typing a space
 * right before someone else's space gives the same result as typing it after.
 * Pass the caret (right after typing, it sits at the end of what was typed) and
 * the edit lands exactly there. Without it, two people starting a word at the same
 * spot could end up with scrambled letters ("plan" as "lanp ").
 */
export function setText(ytext: Y.Text, next: string, caret?: number) {
  const prev = ytext.toString();
  if (prev === next) return;
  let start = 0;
  let endPrev = prev.length;
  let endNext = next.length;
  const tail = caret === undefined ? '' : next.slice(caret);
  if (tail && prev.endsWith(tail)) {
    endPrev -= tail.length;
    endNext -= tail.length;
  }
  while (start < endPrev && start < endNext && prev[start] === next[start]) start++;
  while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
    endPrev--;
    endNext--;
  }
  // An emoji is two UTF-16 units. Two different ones can share a half; never edit between the halves.
  if (start > 0 && isHighSurrogate(prev[start - 1])) start--;
  if (endPrev < prev.length && isLowSurrogate(prev[endPrev])) {
    endPrev++;
    endNext++;
  }
  if (endPrev > start) ytext.delete(start, endPrev - start);
  if (endNext > start) ytext.insert(start, next.slice(start, endNext));
}

const isHighSurrogate = (c: string) => c >= '\ud800' && c <= '\udbff';
const isLowSurrogate = (c: string) => c >= '\udc00' && c <= '\udfff';

/** The object's Y.Text, upgrading a legacy plain-string text on the way. Call inside a transaction. */
export function textOf(ymap: Y.Map<unknown>) {
  const v = ymap.get('text');
  if (v instanceof Y.Text) return v;
  const t = new Y.Text(textValue(v));
  ymap.set('text', t);
  return t;
}

export function readObject(id: string, ymap: Y.Map<unknown>): BoardObject {
  const o = Object.fromEntries(ymap.entries()) as Partial<BoardObject> & { text?: unknown };
  return {
    id,
    type: (o.type ?? 'rect') as ObjectType,
    x: num(o.x),
    y: num(o.y),
    w: num(o.w, 160),
    h: num(o.h, 100),
    text: textValue(o.text),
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
    if (k === 'id' || v === undefined) continue;
    ymap.set(k, k === 'text' ? new Y.Text(String(v)) : v);
  }
  objectsOf(doc).set(obj.id, ymap);
}

export function patchObject(doc: Y.Doc, id: string, fields: Partial<BoardObject>) {
  const ymap = objectsOf(doc).get(id);
  if (!ymap) return false;
  for (const [k, v] of Object.entries(fields)) {
    if (k === 'id') continue;
    if (k === 'text') setText(textOf(ymap), v == null ? '' : String(v));
    else if (v === undefined || v === null) ymap.delete(k);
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
