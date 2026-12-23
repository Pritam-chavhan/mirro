import {
  DEFAULT_COLORS, castVote, keyBetween, layoutGraph, objectsOf, parseMermaid, patchObject, putObject, sessionOf, topKey, voteTotals, votesFrom, votesOf,
  type BoardObject, type ObjectType, type VotingState,
} from '@mirro/shared';
import type { BoardProvider } from '../sync/provider';
import type { Scene } from './scene';
import {
  Camera, HANDLES, boundsOf, connectorEnds, contains, distToSegment, handlePoint, intersects, normalize, resize,
  type Handle, type Point, type Rect,
} from './geometry';
import { draw, type Overlay } from './render';

export type Tool = 'select' | 'hand' | 'sticky' | 'rect' | 'ellipse' | 'text' | 'frame' | 'connector';

type Drag =
  | { kind: 'pan'; start: Point; cam: Point }
  | { kind: 'move'; start: Point; origin: Map<string, Point>; moved: boolean }
  | { kind: 'resize'; start: Point; handle: Handle; bounds: Rect; origin: Map<string, Rect> }
  | { kind: 'marquee'; start: Point; additive: Set<string> }
  | { kind: 'create'; start: Point; id: string; type: ObjectType }
  | { kind: 'connect'; from: string };

export interface PresenceUser { id: string; name: string; color: string }

/**
 * Owns everything that happens on the canvas element: pointer input, keyboard
 * shortcuts, camera and the render loop. Kept outside React on purpose: pointer
 * moves fire 60+ times a second and should never cause a React render.
 * React only hears about things it shows (selection, tool, editing).
 */
export class CanvasController {
  readonly cam = new Camera(-200, -150, 1);
  tool: Tool = 'select';
  selected = new Set<string>();
  editingId: string | null = null;
  readOnly = false;
  /** awareness client id of the person whose view we're following, if any */
  following: number | null = null;
  /** I asked everyone to follow me */
  spotlight = false;
  /** spotlight requests I've waved away, so they don't grab my screen again */
  private ignoredSpotlight = new Set<number>();
  private lastViewport = '';
  /** set while dot voting is open: clicks on notes cast votes instead of selecting */
  voting: { perPerson: number } | null = null;

  private ctx: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private dirty = true;
  private raf = 0;
  private drag: Drag | null = null;
  private spaceDown = false;
  private hoverId: string | null = null;
  private marquee: Rect | null = null;
  private guides: Overlay['guides'] = [];
  private connectorDraft: Overlay['connectorDraft'] = null;
  /** fingers currently on the canvas, in screen pixels; two of them pan and zoom */
  private touches = new Map<number, Point>();
  private pinching = false;
  private lastCursorSent = 0;
  private clipboard: BoardObject[] = [];
  private unsub: (() => void)[] = [];

  /** React subscribes to this for selection/tool/edit state. */
  onChange: () => void = () => {};
  onEditRequest: (id: string) => void = () => {};
  onVoteRejected: () => void = () => {};

  constructor(
    private canvas: HTMLCanvasElement,
    readonly provider: BoardProvider,
    private scene: Scene,
    private me: PresenceUser,
  ) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.unsub.push(scene.subscribe(() => this.invalidate()));
    const onVotes = () => this.invalidate();
    votesOf(provider.doc).observeDeep(onVotes);
    sessionOf(provider.doc).observe(onVotes);
    this.unsub.push(() => {
      votesOf(provider.doc).unobserveDeep(onVotes);
      sessionOf(provider.doc).unobserve(onVotes);
    });
    const onAwareness = () => {
      this.followTick();
      this.invalidate();
    };
    provider.awareness.on('change', onAwareness);
    this.unsub.push(() => provider.awareness.off('change', onAwareness));
    provider.awareness.setLocalStateField('user', me);
    this.restoreCamera();

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('mousedown', this.onMouseDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    canvas.addEventListener('dblclick', this.onDoubleClick);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('paste', this.onPaste);
    this.loop();
  }

  // --- render loop ------------------------------------------------------------

  setSize(width: number, height: number) {
    const dpr = window.devicePixelRatio || 1;
    this.width = width;
    this.height = height;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.invalidate();
    // resizing wipes the canvas to black; paint now, or that shows for a frame each time a panel opens
    this.paint();
  }

  invalidate() {
    this.dirty = true;
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    this.paint();
  };

  private paint() {
    if (!this.dirty || !this.width) return;
    this.dirty = false;
    // drop selected ids that someone else deleted
    for (const id of this.selected) if (!this.scene.get(id)) this.selected.delete(id);
    draw(this.ctx, this.scene, this.cam, this.width, this.height, {
      selected: this.selected,
      editingId: this.editingId,
      marquee: this.marquee,
      guides: this.guides,
      connectorDraft: this.connectorDraft,
      remoteSelections: this.remoteSelections(),
      hoverId: this.hoverId,
      votes: this.voteOverlay(),
    });
    this.drawCursors();
    this.saveCamera();
    this.broadcastViewport();
  }

  /**
   * While voting is open you only see your own dots, so people vote for what they
   * think rather than piling onto what's already winning. Totals show once the
   * facilitator reveals results.
   */
  private voteOverlay(): Overlay['votes'] {
    const voting = sessionOf(this.provider.doc).get('voting') as VotingState | undefined;
    if (!voting) return null;
    if (!voting.active) return { counts: voteTotals(this.provider.doc), mine: false };
    return { counts: votesFrom(this.provider.doc, this.me.id), mine: true };
  }

  // --- follow mode ---------------------------------------------------------------
  // Everyone shares the rectangle of the board they're looking at (in awareness,
  // so it's never stored). Following someone = copying their rectangle into our
  // camera whenever it changes. Any pan or zoom of your own stops following, the
  // same way FigJam does it, so you're never fighting the person you follow.

  private broadcastViewport() {
    const v = this.cam.viewport(this.width, this.height);
    const key = `${Math.round(v.x)}|${Math.round(v.y)}|${Math.round(v.w)}`;
    if (key === this.lastViewport) return;
    this.lastViewport = key;
    this.provider.awareness.setLocalStateField('viewport', { x: v.x, y: v.y, w: v.w, h: v.h });
  }

  follow(clientId: number | null) {
    this.following = clientId === this.provider.doc.clientID ? null : clientId;
    this.followTick();
    this.invalidate();
    this.onChange();
  }

  stopFollowing() {
    if (this.following === null) return;
    // if it was a spotlight that pulled me in, don't pull me back on the next update
    const state = this.provider.awareness.getStates().get(this.following);
    if (state?.spotlight) this.ignoredSpotlight.add(this.following);
    this.follow(null);
  }

  setSpotlight(on: boolean) {
    this.spotlight = on;
    this.provider.awareness.setLocalStateField('spotlight', on || null);
    this.onChange();
  }

  /** Who is asking everyone to follow them right now (first one wins). */
  spotlighter(): { clientId: number; name: string } | null {
    for (const [clientId, s] of this.provider.awareness.getStates()) {
      if (clientId !== this.provider.doc.clientID && s.spotlight && s.user) return { clientId, name: s.user.name };
    }
    return null;
  }

  private followTick() {
    if (this.following === null) {
      const spot = this.spotlighter();
      if (spot && !this.ignoredSpotlight.has(spot.clientId)) {
        this.following = spot.clientId;
        this.onChange();
      } else return;
    }
    const state = this.provider.awareness.getStates().get(this.following!);
    if (!state) {
      // they left
      this.following = null;
      this.onChange();
      return;
    }
    const v = state.viewport as { x: number; y: number; w: number; h: number } | undefined;
    if (!v || !this.width) return;
    // fit their whole view into ours, centred, even if our window is a different shape
    const zoom = Math.min(this.width / v.w, this.height / v.h);
    const cx = v.x + v.w / 2;
    const cy = v.y + v.h / 2;
    // Their view arrives about ten times a second. Glide towards it so it doesn't look like a slideshow.
    const nowX = this.cam.x + this.width / 2 / this.cam.zoom;
    const nowY = this.cam.y + this.height / 2 / this.cam.zoom;
    const off = Math.max(Math.abs(cx - nowX) * zoom, Math.abs(cy - nowY) * zoom, Math.abs(zoom / this.cam.zoom - 1) * this.width);
    if (off < 0.01) return; // already there, nothing to draw
    const k = off < 0.5 ? 1 : 0.25;
    this.cam.zoom += (zoom - this.cam.zoom) * k;
    this.cam.x = nowX + (cx - nowX) * k - this.width / 2 / this.cam.zoom;
    this.cam.y = nowY + (cy - nowY) * k - this.height / 2 / this.cam.zoom;
    this.onChange(); // the zoom percentage in the corner is React's
    this.invalidate();
  }

  private remoteSelections() {
    const out: Overlay['remoteSelections'] = [];
    this.provider.awareness.getStates().forEach((state, clientId) => {
      if (clientId === this.provider.doc.clientID || !state.user || !state.selection?.length) return;
      out.push({ color: state.user.color, ids: state.selection });
    });
    return out;
  }

  private drawCursors() {
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.provider.awareness.getStates().forEach((state, clientId) => {
      if (clientId === this.provider.doc.clientID || !state.cursor || !state.user) return;
      const p = this.cam.toScreen(state.cursor.x, state.cursor.y);
      if (p.x < -50 || p.y < -50 || p.x > this.width + 50 || p.y > this.height + 50) return;
      ctx.fillStyle = state.user.color;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + 3, p.y + 17);
      ctx.lineTo(p.x + 7.5, p.y + 11.5);
      ctx.lineTo(p.x + 15, p.y + 11);
      ctx.closePath();
      ctx.fill();
      ctx.font = '600 12px "Inter Variable", system-ui';
      const label = state.user.name as string;
      const w = ctx.measureText(label).width + 12;
      ctx.beginPath();
      ctx.roundRect(p.x + 12, p.y + 16, w, 20, 6);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, p.x + 18, p.y + 26.5);
    });
  }

  // --- camera persistence (per board, per browser) ----------------------------

  private cameraKey = () => `mirro.cam.${this.provider.boardId}`;
  private saveTimer: number | undefined;
  /** Debounced: the last position after a pan is the one that gets saved. */
  private saveCamera() {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      localStorage.setItem(this.cameraKey(), JSON.stringify({ x: this.cam.x, y: this.cam.y, zoom: this.cam.zoom }));
    }, 300);
  }
  private restoreCamera() {
    const raw = localStorage.getItem(this.cameraKey());
    this.firstVisit = !raw;
    if (!raw) return;
    const c = JSON.parse(raw);
    Object.assign(this.cam, c);
  }

  /** Someone opening a board for the first time should see what's on it, not an empty corner. */
  private firstVisit = false;
  showBoardOnFirstVisit() {
    if (!this.firstVisit || !this.width || this.drag || this.editingId || this.following !== null) return;
    this.firstVisit = false;
    if (!this.scene.list().length) return;
    this.zoomToFit();
    if (this.cam.zoom > 1) this.zoomBy(1 / this.cam.zoom);
  }

  zoomBy(factor: number) {
    this.stopFollowing();
    this.cam.zoomAt(this.width / 2, this.height / 2, factor);
    this.invalidate();
    this.onChange();
  }

  /** An AI result can be bigger than the screen or land beside it. Show it to the person who asked. */
  revealJob(jobId: string) {
    if (this.drag || this.editingId || this.following !== null) return; // busy, don't move the board under them
    const b = boundsOf(this.scene.list().filter((o) => o.aiJob === jobId && o.type !== 'connector'));
    if (!b || contains(this.cam.viewport(this.width, this.height), b)) return;
    this.fit(b, this.cam.zoom);
  }

  zoomToFit() {
    this.stopFollowing();
    const b = boundsOf(this.scene.list().filter((o) => o.type !== 'connector'));
    if (b) this.fit(b, 2);
  }

  private fit(b: Rect, maxZoom: number) {
    if (this.width < 50 || this.height < 50) return; // hidden right now; fitting to nothing would zoom out to a speck
    // fixed margins would eat half of a phone, or of a small window with a panel open
    const pad = Math.min(80, Math.min(this.width, this.height) * 0.08);
    // keep clear of the toolbar on the left (on phones it's at the bottom) and the strip on top
    const left = this.width > 640 ? 60 : 0;
    const top = this.height > 500 ? 36 : 0;
    const w = this.width - left - pad * 2;
    const h = this.height - top - pad * 2;
    this.cam.zoom = Math.min(maxZoom, Math.max(0.05, Math.min(w / b.w, h / b.h)));
    this.cam.x = b.x + b.w / 2 - (left + this.width) / 2 / this.cam.zoom;
    this.cam.y = b.y + b.h / 2 - (top + this.height) / 2 / this.cam.zoom;
    this.invalidate();
    this.onChange();
  }

  centerOn(id: string) {
    const o = this.scene.get(id);
    if (!o) return;
    this.cam.x = o.x + o.w / 2 - this.width / 2 / this.cam.zoom;
    this.cam.y = o.y + o.h / 2 - this.height / 2 / this.cam.zoom;
    this.select([id]);
  }

  viewportCenter(): Point {
    return this.cam.toWorld(this.width / 2, this.height / 2);
  }

  // --- selection ----------------------------------------------------------------

  select(ids: Iterable<string>) {
    this.selected = new Set(ids);
    this.provider.awareness.setLocalStateField('selection', [...this.selected]);
    this.invalidate();
    this.onChange();
  }

  setTool(tool: Tool) {
    if (this.readOnly && tool !== 'select' && tool !== 'hand') return;
    this.tool = tool;
    this.canvas.style.cursor = tool === 'hand' ? 'grab' : tool === 'select' ? 'default' : 'crosshair';
    this.onChange();
  }

  // --- hit testing ----------------------------------------------------------------

  /** Top-most object under a world point. Frames only count when nothing else is hit. */
  hit(p: Point): BoardObject | null {
    const list = this.scene.list();
    const tolerance = 6 / this.cam.zoom;
    let frame: BoardObject | null = null;
    for (let i = list.length - 1; i >= 0; i--) {
      const o = list[i];
      if (o.type === 'connector') {
        const ends = connectorEnds(o, (id) => this.scene.get(id));
        if (ends && distToSegment(p, ends[0], ends[1]) < tolerance) return o;
        continue;
      }
      const inside = p.x >= o.x && p.x <= o.x + o.w && p.y >= o.y && p.y <= o.y + o.h;
      if (!inside) continue;
      if (o.type === 'frame') frame ??= o;
      else return o;
    }
    return frame;
  }

  private hitHandle(p: Point): Handle | null {
    const boxes = [...this.selected].map((id) => this.scene.get(id)).filter((o) => o && o.type !== 'connector') as BoardObject[];
    const b = boundsOf(boxes);
    if (!b) return null;
    const r = 8 / this.cam.zoom;
    return HANDLES.find((h) => {
      const hp = handlePoint(b, h);
      return Math.abs(hp.x - p.x) < r && Math.abs(hp.y - p.y) < r;
    }) ?? null;
  }

  // --- pointer input ------------------------------------------------------------------

  private point(e: PointerEvent | MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    return this.cam.toWorld(e.clientX - r.left, e.clientY - r.top);
  }

  /**
   * The sticky and text tools open the text editor on pointerdown. The browser's own
   * mousedown action comes right after and moves focus to the page, which blurred the
   * new editor straight away: the note stayed empty and an empty text box was deleted.
   * onPointerDown takes focus off whatever had it, so nothing is lost by stopping this.
   */
  private onMouseDown = (e: MouseEvent) => e.preventDefault();

  /**
   * Two fingers pan and zoom together: the board point between the fingers stays
   * between them, and the zoom follows how far apart they are.
   */
  private pinch(e: PointerEvent) {
    const before = [...this.touches.values()];
    const r = this.canvas.getBoundingClientRect();
    this.touches.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
    const after = [...this.touches.values()];
    const mid = ([a, b]: Point[]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const gap = ([a, b]: Point[]) => Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const m0 = mid(before), m1 = mid(after);
    this.stopFollowing();
    this.cam.x -= (m1.x - m0.x) / this.cam.zoom;
    this.cam.y -= (m1.y - m0.y) / this.cam.zoom;
    this.cam.zoomAt(m1.x, m1.y, gap(after) / gap(before));
    this.invalidate();
    this.onChange();
  }

  /** The first finger of a pinch already started something (a marquee, a move, a new shape). Take it back. */
  private cancelDrag() {
    const d = this.drag;
    this.drag = null;
    this.marquee = null;
    this.guides = [];
    this.connectorDraft = null;
    if (!d) return;
    this.provider.edit(() => {
      if (d.kind === 'create') objectsOf(this.provider.doc).delete(d.id);
      if (d.kind === 'move' && d.moved) for (const [id, o] of d.origin) patchObject(this.provider.doc, id, { x: o.x, y: o.y });
      if (d.kind === 'resize') for (const [id, o] of d.origin) patchObject(this.provider.doc, id, o);
    });
    this.provider.undo.stopCapturing();
  }

  private onPointerDown = (e: PointerEvent) => {
    this.canvas.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') {
      const r = this.canvas.getBoundingClientRect();
      this.touches.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
      if (this.touches.size > 1) {
        this.pinching = true;
        return this.cancelDrag();
      }
    }
    (document.activeElement as HTMLElement | null)?.blur(); // saves an open editor or the board title
    this.onEditRequest(''); // commits any open text editor
    const p = this.point(e);
    this.provider.undo.stopCapturing(); // one gesture = one undo step

    if (e.button === 1 || this.spaceDown || this.tool === 'hand') {
      this.drag = { kind: 'pan', start: { x: e.clientX, y: e.clientY }, cam: { x: this.cam.x, y: this.cam.y } };
      this.canvas.style.cursor = 'grabbing';
      return;
    }
    if (this.voting && this.tool === 'select' && !this.readOnly) {
      const target = this.hit(p);
      if (target && target.type !== 'frame' && target.type !== 'connector') {
        let ok = false;
        // votes are deliberately not on the undo stack: Shift+click is the way to take one back
        this.provider.doc.transact(() => {
          ok = castVote(this.provider.doc, target.id, this.me.id, e.shiftKey || e.altKey ? -1 : 1, this.voting!.perPerson);
        });
        if (!ok && !e.shiftKey && !e.altKey) this.onVoteRejected();
        return;
      }
    }
    if (this.readOnly) {
      const target = this.hit(p);
      this.select(target ? [target.id] : []);
      if (!target) this.drag = { kind: 'pan', start: { x: e.clientX, y: e.clientY }, cam: { x: this.cam.x, y: this.cam.y } };
      return;
    }

    switch (this.tool) {
      case 'sticky':
      case 'text': {
        const id = this.create(this.tool, p.x - (this.tool === 'sticky' ? 90 : 0), p.y - (this.tool === 'sticky' ? 70 : 16));
        this.setTool('select');
        this.select([id]);
        this.onEditRequest(id);
        return;
      }
      case 'rect':
      case 'ellipse':
      case 'frame': {
        const id = this.create(this.tool, p.x, p.y, 1, 1);
        this.drag = { kind: 'create', start: p, id, type: this.tool };
        return;
      }
      case 'connector': {
        const from = this.hit(p);
        if (from && from.type !== 'connector') {
          this.drag = { kind: 'connect', from: from.id };
          this.connectorDraft = { from: from.id, to: p };
        }
        return;
      }
    }

    const handle = this.hitHandle(p);
    if (handle) {
      const boxes = [...this.selected].map((id) => this.scene.get(id)!).filter((o) => o.type !== 'connector');
      this.drag = {
        kind: 'resize', start: p, handle, bounds: boundsOf(boxes)!,
        origin: new Map(boxes.map((o) => [o.id, { x: o.x, y: o.y, w: o.w, h: o.h }])),
      };
      return;
    }

    const target = this.hit(p);
    if (!target) {
      if (!e.shiftKey) this.select([]);
      this.drag = { kind: 'marquee', start: p, additive: new Set(this.selected) };
      return;
    }
    if (e.shiftKey) {
      const next = new Set(this.selected);
      next.has(target.id) ? next.delete(target.id) : next.add(target.id);
      this.select(next);
    } else if (!this.selected.has(target.id)) {
      this.select([target.id]);
    }
    this.beginMove(p);
  };

  /**
   * Snap the moving selection's left/centre/right (and top/middle/bottom) to the
   * same lines of nearby objects, within 6 screen pixels, and remember which line
   * matched so the renderer can draw a guide. Only objects on screen are checked,
   * so this stays cheap on a 2,000-object board.
   */
  private snap(origin: Map<string, Point>, dx: number, dy: number): [number, number] {
    const moving = [...origin.keys()].map((id) => this.scene.get(id)!).filter(Boolean);
    const startBounds = boundsOf(moving.map((o) => ({ ...o, ...origin.get(o.id)! })));
    if (!startBounds) return [dx, dy];
    const b = { ...startBounds, x: startBounds.x + dx, y: startBounds.y + dy };
    const view = this.cam.viewport(this.width, this.height);
    const tolerance = 6 / this.cam.zoom;
    let bestX: { diff: number; line: number } | null = null;
    let bestY: { diff: number; line: number } | null = null;
    const xs = [b.x, b.x + b.w / 2, b.x + b.w];
    const ys = [b.y, b.y + b.h / 2, b.y + b.h];
    for (const o of this.scene.list()) {
      if (origin.has(o.id) || o.type === 'connector' || o.type === 'frame' || !intersects(o, view)) continue;
      for (const line of [o.x, o.x + o.w / 2, o.x + o.w]) {
        for (const x of xs) {
          const diff = line - x;
          if (Math.abs(diff) < tolerance && (!bestX || Math.abs(diff) < Math.abs(bestX.diff))) bestX = { diff, line };
        }
      }
      for (const line of [o.y, o.y + o.h / 2, o.y + o.h]) {
        for (const y of ys) {
          const diff = line - y;
          if (Math.abs(diff) < tolerance && (!bestY || Math.abs(diff) < Math.abs(bestY.diff))) bestY = { diff, line };
        }
      }
    }
    this.guides = [];
    if (bestX) this.guides.push({ axis: 'x', at: bestX.line });
    if (bestY) this.guides.push({ axis: 'y', at: bestY.line });
    return [dx + (bestX?.diff ?? 0), dy + (bestY?.diff ?? 0)];
  }

  private beginMove(p: Point) {
    // Moving a frame carries everything inside it along, like a real board.
    const moving = new Set<string>();
    for (const id of this.selected) {
      const o = this.scene.get(id);
      if (!o) continue;
      // attached connectors follow their objects; free-standing ones move themselves
      if (o.type === 'connector' && (o.from || o.to)) continue;
      moving.add(id);
      if (o.type === 'frame') {
        for (const inner of this.scene.list()) {
          if (inner.id !== o.id && inner.type !== 'connector' && contains(o, inner)) moving.add(inner.id);
        }
      }
    }
    const origin = new Map<string, Point>();
    for (const id of moving) {
      const o = this.scene.get(id)!;
      origin.set(id, { x: o.x, y: o.y });
    }
    this.drag = { kind: 'move', start: p, origin, moved: false };
  }

  private onPointerMove = (e: PointerEvent) => {
    if (this.pinching) {
      if (this.touches.size === 2 && this.touches.has(e.pointerId)) this.pinch(e);
      return;
    }
    const p = this.point(e);
    const now = performance.now();
    if (now - this.lastCursorSent > 40) {
      this.lastCursorSent = now;
      this.provider.awareness.setLocalStateField('cursor', p);
    }

    const d = this.drag;
    if (!d) {
      const over = this.tool === 'select' || this.tool === 'connector' ? this.hit(p) : null;
      const id = over?.type === 'frame' ? null : over?.id ?? null;
      if (id !== this.hoverId) {
        this.hoverId = id;
        this.invalidate();
      }
      if (this.tool === 'select' && !this.readOnly) {
        const h = this.hitHandle(p);
        this.canvas.style.cursor = h ? cursorFor(h) : over && over.type !== 'frame' ? 'move' : 'default';
      }
      return;
    }

    switch (d.kind) {
      case 'pan':
        this.stopFollowing();
        this.cam.x = d.cam.x - (e.clientX - d.start.x) / this.cam.zoom;
        this.cam.y = d.cam.y - (e.clientY - d.start.y) / this.cam.zoom;
        break;
      case 'move': {
        let dx = p.x - d.start.x;
        let dy = p.y - d.start.y;
        if (!d.moved && Math.hypot(dx, dy) * this.cam.zoom < 3) return;
        d.moved = true;
        // hold Alt to place freely
        if (!e.altKey) [dx, dy] = this.snap(d.origin, dx, dy);
        else this.guides = [];
        this.provider.edit(() => {
          for (const [id, o] of d.origin) patchObject(this.provider.doc, id, { x: round(o.x + dx), y: round(o.y + dy) });
        });
        break;
      }
      case 'resize': {
        const next = resize(d.bounds, d.handle, p.x - d.start.x, p.y - d.start.y);
        const sx = next.w / d.bounds.w;
        const sy = next.h / d.bounds.h;
        this.provider.edit(() => {
          for (const [id, o] of d.origin) {
            patchObject(this.provider.doc, id, {
              x: round(next.x + (o.x - d.bounds.x) * sx),
              y: round(next.y + (o.y - d.bounds.y) * sy),
              w: round(Math.max(20, o.w * sx)),
              h: round(Math.max(20, o.h * sy)),
            });
          }
        });
        break;
      }
      case 'marquee': {
        this.marquee = normalize({ x: d.start.x, y: d.start.y, w: p.x - d.start.x, h: p.y - d.start.y });
        const inBox = this.scene.list().filter((o) => o.type !== 'connector' && contains(this.marquee!, o)).map((o) => o.id);
        this.select([...d.additive, ...inBox]);
        break;
      }
      case 'create': {
        const r = normalize({ x: d.start.x, y: d.start.y, w: p.x - d.start.x, h: p.y - d.start.y });
        this.provider.edit(() => patchObject(this.provider.doc, d.id, { x: round(r.x), y: round(r.y), w: round(r.w), h: round(r.h) }));
        break;
      }
      case 'connect':
        this.connectorDraft = { from: d.from, to: p };
        this.hoverId = this.hit(p)?.id ?? null;
        break;
    }
    this.invalidate();
  };

  private onPointerUp = (e: PointerEvent) => {
    this.touches.delete(e.pointerId);
    if (this.pinching) {
      // stay in pinch mode until every finger is up, so the last one doesn't start drawing
      if (this.touches.size === 0) this.pinching = false;
      return;
    }
    const d = this.drag;
    this.drag = null;
    this.marquee = null;
    this.guides = [];
    this.provider.undo.stopCapturing();
    if (!d) return;

    if (d.kind === 'pan') this.setTool(this.tool);
    if (d.kind === 'create') {
      const o = this.scene.get(d.id);
      // a click without dragging gets a sensible default size
      if (o && o.w < 10 && o.h < 10) {
        const size = d.type === 'frame' ? { w: 640, h: 420 } : { w: 180, h: 110 };
        this.provider.edit(() => patchObject(this.provider.doc, d.id, { x: o.x - size.w / 2, y: o.y - size.h / 2, ...size }));
      }
      this.setTool('select');
      this.select([d.id]);
    }
    if (d.kind === 'connect') {
      const to = this.hit(this.point(e));
      if (to && to.id !== d.from && to.type !== 'connector' && to.type !== 'frame') {
        const id = this.create('connector', 0, 0, 0, 0, { from: d.from, to: to.id });
        this.select([id]);
      }
      this.connectorDraft = null;
    }
    this.invalidate();
  };

  private onPointerLeave = () => {
    this.provider.awareness.setLocalStateField('cursor', null);
  };

  private onDoubleClick = (e: MouseEvent) => {
    if (this.readOnly) return;
    const p = this.point(e);
    const target = this.hit(p);
    if (target && target.type !== 'frame') {
      this.select([target.id]);
      this.onEditRequest(target.id);
    } else if (target?.type === 'frame' && p.y < target.y + 44) {
      this.onEditRequest(target.id); // rename the frame by double clicking its title
    } else {
      const id = this.create('sticky', p.x - 90, p.y - 70);
      this.select([id]);
      this.onEditRequest(id);
    }
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.stopFollowing();
    const r = this.canvas.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      // pinch on a trackpad arrives as ctrl+wheel
      this.cam.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.01));
    } else {
      this.cam.x += e.deltaX / this.cam.zoom;
      this.cam.y += e.deltaY / this.cam.zoom;
    }
    this.invalidate();
    this.onChange();
  };

  // --- keyboard --------------------------------------------------------------------

  private onKeyDown = (e: KeyboardEvent) => {
    if (isTyping(e)) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();

    if (e.code === 'Space' && !this.spaceDown) {
      this.spaceDown = true;
      this.canvas.style.cursor = 'grab';
      e.preventDefault();
      return;
    }
    if (mod && key === 'z') {
      e.preventDefault();
      if (this.readOnly) return;
      e.shiftKey ? this.provider.undo.redo() : this.provider.undo.undo();
      return;
    }
    if (mod && key === 'y') {
      e.preventDefault();
      if (!this.readOnly) this.provider.undo.redo();
      return;
    }
    if (mod && key === 'a') {
      e.preventDefault();
      this.select(this.scene.list().map((o) => o.id));
      return;
    }
    if (mod && key === 'c') return this.copy();
    if (mod && key === 'v') return; // handled by onPaste, which can see the system clipboard
    if (mod && key === 'd') {
      e.preventDefault();
      this.copy();
      return this.paste();
    }
    if (mod && (key === '=' || key === '+')) return void (e.preventDefault(), this.zoomBy(1.2));
    if (mod && key === '-') return void (e.preventDefault(), this.zoomBy(1 / 1.2));
    if (e.shiftKey && key === '1') return this.zoomToFit();
    if (mod) return;

    if ((key === 'backspace' || key === 'delete') && this.selected.size && !this.readOnly) {
      e.preventDefault();
      return this.deleteSelected();
    }
    if (key === 'escape') {
      this.stopFollowing();
      this.select([]);
      return this.setTool('select');
    }
    if (key === 'enter' && this.selected.size === 1 && !this.readOnly) {
      e.preventDefault();
      return this.onEditRequest([...this.selected][0]);
    }
    if (key.startsWith('arrow') && this.selected.size && !this.readOnly) {
      e.preventDefault();
      const step = e.shiftKey ? 20 : 1;
      const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
      const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0;
      this.provider.edit(() => {
        for (const id of this.selected) {
          const o = this.scene.get(id);
          if (o && o.type !== 'connector') patchObject(this.provider.doc, id, { x: o.x + dx, y: o.y + dy });
        }
      });
      return;
    }
    const tools: Record<string, Tool> = { v: 'select', h: 'hand', s: 'sticky', r: 'rect', o: 'ellipse', t: 'text', f: 'frame', c: 'connector', l: 'connector' };
    if (tools[key]) this.setTool(tools[key]);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'Space') {
      this.spaceDown = false;
      this.setTool(this.tool);
    }
  };

  // --- editing helpers ----------------------------------------------------------------

  create(type: ObjectType, x: number, y: number, w?: number, h?: number, extra: Partial<BoardObject> = {}) {
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 14);
    const size = { sticky: [180, 140], text: [260, 40], rect: [180, 110], ellipse: [160, 110], frame: [640, 420], connector: [0, 0] }[type];
    this.provider.edit(() => {
      putObject(this.provider.doc, {
        id, type, x: round(x), y: round(y), w: w ?? size[0], h: h ?? size[1], text: '',
        color: DEFAULT_COLORS[type], z: topKey(this.scene.list()), createdBy: this.me.id, ...extra,
      });
    });
    return id;
  }

  deleteSelected() {
    const ids = new Set(this.selected);
    this.provider.edit(() => {
      const objects = objectsOf(this.provider.doc);
      // connectors pointing at deleted objects would dangle, so they go too
      for (const o of this.scene.list()) {
        if (o.type === 'connector' && (ids.has(o.from!) || ids.has(o.to!))) objects.delete(o.id);
      }
      for (const id of ids) objects.delete(id);
    });
    this.select([]);
  }

  setColor(color: string) {
    this.provider.edit(() => {
      for (const id of this.selected) patchObject(this.provider.doc, id, { color });
    });
  }

  bringToFront() {
    this.provider.edit(() => {
      let z = topKey(this.scene.list());
      for (const id of this.selected) {
        patchObject(this.provider.doc, id, { z });
        z = keyBetween(z, null);
      }
    });
  }

  private copy() {
    const ids = new Set(this.selected);
    this.clipboard = this.scene.list().filter((o) => ids.has(o.id));
  }

  private paste() {
    if (!this.clipboard.length || this.readOnly) return;
    const remap = new Map(this.clipboard.map((o) => [o.id, crypto.randomUUID().replace(/-/g, '').slice(0, 14)]));
    let z = topKey(this.scene.list());
    this.provider.edit(() => {
      for (const o of this.clipboard) {
        // an attached connector only comes along if both its ends do
        if (o.type === 'connector' && ((o.from && !remap.has(o.from)) || (o.to && !remap.has(o.to)))) continue;
        putObject(this.provider.doc, {
          ...o, id: remap.get(o.id)!, x: o.x + 30, y: o.y + 30, z, aiJob: undefined, createdBy: this.me.id,
          from: o.from && remap.get(o.from), to: o.to && remap.get(o.to),
        });
        z = keyBetween(z, null);
      }
    });
    this.clipboard = this.clipboard.map((o) => ({ ...o, x: o.x + 30, y: o.y + 30 }));
    this.select(remap.values());
  }

  private onPaste = (e: ClipboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (this.readOnly) return;
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (text && this.importMermaid(text) > 0) {
      e.preventDefault();
      this.onImported(text);
      return;
    }
    this.paste();
  };

  onImported: (code: string) => void = () => {};

  /**
   * Mermaid flowchart -> editable shapes and connectors, placed in the middle of
   * the screen as one undoable edit. Same layout code as the AI diagrams.
   * Returns how many objects were created (0 if the text isn't a flowchart).
   */
  importMermaid(code: string) {
    const parsed = parseMermaid(code);
    if (!parsed) return 0;
    const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 14);
    const { create } = layoutGraph(parsed.graph, this.viewportCenter(), newId, parsed.direction);
    this.provider.undo.stopCapturing();
    this.provider.edit(() => {
      let z: string | null = topKey(this.scene.list());
      for (const o of [...create].sort((a, b) => (a.z < b.z ? -1 : 1))) {
        putObject(this.provider.doc, { ...o, z: (z = keyBetween(z, null)), createdBy: this.me.id });
      }
    });
    this.provider.undo.stopCapturing();
    this.select(create.filter((o) => o.type !== 'connector').map((o) => o.id));
    return create.length;
  }

  /** Screen rect of an object, for positioning the text editor and popovers. */
  screenRect(id: string): Rect | null {
    const o = this.scene.get(id);
    if (!o) return null;
    if (o.type === 'connector') {
      const ends = connectorEnds(o, (i) => this.scene.get(i));
      if (!ends) return null;
      const mid = this.cam.toScreen((ends[0].x + ends[1].x) / 2, (ends[0].y + ends[1].y) / 2);
      return { x: mid.x - 80, y: mid.y - 16, w: 160, h: 32 };
    }
    const p = this.cam.toScreen(o.x, o.y);
    return { x: p.x, y: p.y, w: o.w * this.cam.zoom, h: o.h * this.cam.zoom };
  }

  visibleCount() {
    const view = this.cam.viewport(this.width, this.height);
    return this.scene.list().filter((o) => intersects(o, view)).length;
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.unsub.forEach((fn) => fn());
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvas.removeEventListener('dblclick', this.onDoubleClick);
    this.canvas.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('paste', this.onPaste);
  }
}

const round = (n: number) => Math.round(n * 10) / 10;

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
}

function cursorFor(h: Handle) {
  return { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' }[h];
}
