import * as Y from 'yjs';
import { objectsOf, readObject, type BoardObject } from '@mirro/shared';

/**
 * A plain-JS mirror of the Y.Doc, kept in sync incrementally.
 *
 * The renderer runs at 60fps and touches every visible object per frame. Reading
 * Y.Maps that often is slower than reading plain objects, and rebuilding the whole
 * list on every keystroke would be O(n) per change. So we only re-read the objects
 * a transaction actually touched, and only re-sort when z order changed.
 */
export class Scene {
  readonly objects = new Map<string, BoardObject>();
  /** draw order: frames first (they are backgrounds), then by z */
  ordered: BoardObject[] = [];
  version = 0;
  private needsSort = true;
  private listeners = new Set<() => void>();
  private ymap: Y.Map<Y.Map<unknown>>;

  constructor(doc: Y.Doc) {
    this.ymap = objectsOf(doc);
    this.ymap.forEach((m, id) => this.objects.set(id, readObject(id, m)));
    this.ymap.observeDeep(this.onChange);
  }

  private onChange = (events: Y.YEvent<any>[]) => {
    const touched = new Set<string>();
    for (const ev of events) {
      if (ev.target === this.ymap) {
        // objects added or removed
        for (const [id, change] of (ev as Y.YMapEvent<unknown>).changes.keys) {
          touched.add(id);
          if (change.action !== 'update') this.needsSort = true;
        }
      } else {
        // a field changed inside one object; its key in the parent map is the id
        const id = ev.path[0] as string;
        touched.add(id);
        const keys = (ev as Y.YMapEvent<unknown>).changes.keys;
        if (keys.has('z') || keys.has('type')) this.needsSort = true;
      }
    }
    for (const id of touched) {
      const m = this.ymap.get(id);
      if (m) this.objects.set(id, readObject(id, m));
      else this.objects.delete(id);
    }
    if (!this.needsSort) {
      // same order, but the array holds stale copies of the touched objects
      this.ordered = this.ordered.map((o) => (touched.has(o.id) ? this.objects.get(o.id)! : o));
    }
    this.version++;
    this.listeners.forEach((fn) => fn());
  };

  list() {
    if (this.needsSort) {
      this.ordered = [...this.objects.values()].sort(drawOrder);
      this.needsSort = false;
    }
    return this.ordered;
  }

  get(id: string) {
    return this.objects.get(id);
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  destroy() {
    this.ymap.unobserveDeep(this.onChange);
  }
}

function drawOrder(a: BoardObject, b: BoardObject) {
  const fa = a.type === 'frame' ? 0 : 1;
  const fb = b.type === 'frame' ? 0 : 1;
  if (fa !== fb) return fa - fb;
  if (a.z !== b.z) return a.z < b.z ? -1 : 1;
  return a.id < b.id ? -1 : 1;
}
