import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { IndexeddbPersistence } from 'y-indexeddb';
import { MSG, objectsOf, type BoardEvent } from '@mirro/shared';
import { api, ApiError, syncUrl } from '../lib/api';

export type Status = 'connecting' | 'online' | 'offline' | 'no-access';

/** Origin for edits made by this person's own hands. */
export const LOCAL = Symbol('local');
/** Origin for AI results this person asked for. Tracked by their undo manager too. */
export const MY_AI = Symbol('my-ai');
const REMOTE = Symbol('remote');

/** give up on a connection attempt that hasn't opened by then */
const CONNECT_TIMEOUT_MS = 8_000;
/** the server relays our own cursor heartbeat back every 15 s, so this much silence means a dead line */
const SILENCE_MS = 45_000;

/**
 * Our own small Yjs websocket provider. We wrote it instead of using y-websocket
 * for two reasons: the server speaks a couple of extra message types (board
 * events, AI updates tagged with who asked for them), and we wanted reconnect
 * and offline behaviour we fully understand.
 *
 * Offline story: every change is also written to IndexedDB. If the tab closes
 * while offline, the edits are still there next time. On reconnect, the normal
 * Yjs handshake (exchange state vectors, send each other the diff) merges them.
 */
export class BoardProvider {
  readonly doc = new Y.Doc();
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  readonly undo: Y.UndoManager;
  readonly local: IndexeddbPersistence;

  status: Status = 'connecting';
  synced = false;

  private ws: WebSocket | null = null;
  private retries = 0;
  private retryTimer: number | undefined;
  private watchdog: number | undefined;
  private lastHeard = 0;
  /** true once there's something to show and edit, from the server or from the copy on this device */
  ready = false;
  private destroyed = false;
  private listeners = new Set<() => void>();
  private eventListeners = new Set<(e: BoardEvent) => void>();

  constructor(readonly boardId: string, readonly userId: string) {
    this.undo = new Y.UndoManager(objectsOf(this.doc), {
      trackedOrigins: new Set([LOCAL, MY_AI]),
      captureTimeout: 400,
    });
    // One local copy per person: on a shared computer, the next person to sign in must
    // not inherit (or upload) someone else's unsynced edits.
    this.local = new IndexeddbPersistence(`mirro:${boardId}:${userId}`, this.doc);

    this.local.once('synced', () => {
      // a saved copy can be used straight away; whatever is newer on the server merges in
      if (objectsOf(this.doc).size) this.markReady();
    });
    this.watchdog = window.setInterval(() => this.checkLine(), 5_000);

    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      // remote and AI updates came from the server, no need to echo them back
      if (origin === REMOTE || origin === MY_AI) return;
      this.send(MSG.SYNC, (e) => syncProtocol.writeUpdate(e, update));
    });
    this.awareness.on('update', ({ added, updated, removed }: Record<string, number[]>, origin: unknown) => {
      if (origin === REMOTE) return;
      const update = awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...added, ...updated, ...removed]);
      this.send(MSG.AWARENESS, (e) => encoding.writeVarUint8Array(e, update));
    });

    window.addEventListener('online', this.reconnectNow);
    window.addEventListener('beforeunload', this.goodbye);
    this.connect();
  }

  // --- connection -----------------------------------------------------------

  private connect() {
    if (this.destroyed) return;
    this.setStatus('connecting');
    const ws = new WebSocket(syncUrl(this.boardId));
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.lastHeard = Date.now();

    ws.onopen = () => {
      this.retries = 0;
      this.setStatus('online');
      this.send(MSG.SYNC, (e) => syncProtocol.writeSyncStep1(e, this.doc));
      const me = this.awareness.getLocalState();
      if (me) {
        const update = awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]);
        this.send(MSG.AWARENESS, (e) => encoding.writeVarUint8Array(e, update));
      }
    };
    ws.onmessage = (ev) => {
      this.lastHeard = Date.now();
      this.receive(new Uint8Array(ev.data as ArrayBuffer));
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      if (ev.code === 4403) {
        this.ws = null;
        return this.accessGone();
      }
      this.lost();
    };
  }

  /** The connection is gone, or as good as gone. Clean up and try again later. */
  private lost() {
    this.ws = null;
    // everyone else's cursor is stale now; they'll come back with the next sync
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
    awarenessProtocol.removeAwarenessStates(this.awareness, others, REMOTE);
    this.setStatus('offline');
    // nothing saved here and no server: an empty board you can draw on beats a spinner
    this.markReady();
    if (!this.forcedOffline) this.scheduleReconnect();
  }

  /**
   * A socket can hang without ever closing: a connection attempt made just as the network
   * changes, or a laptop that moved to another wifi. The browser only notices after minutes,
   * and until then edits would pile up here while the pill says "Live".
   */
  private checkLine() {
    const ws = this.ws;
    if (!ws || this.forcedOffline) return;
    // browsers slow a hidden tab's timers to one a minute, heartbeat included, so silence proves nothing there
    if (document.hidden) this.lastHeard = Date.now();
    const silent = Date.now() - this.lastHeard;
    const hung = ws.readyState === WebSocket.CONNECTING ? silent > CONNECT_TIMEOUT_MS : silent > SILENCE_MS;
    if (hung) this.drop();
  }

  private drop() {
    const ws = this.ws;
    this.lost(); // first, so the old socket's own close event is ignored
    ws?.close();
  }

  private markReady() {
    if (this.ready) return;
    this.ready = true;
    this.emit();
  }

  /** Access was removed: stop for good and don't leave a copy of the board on this computer. */
  private accessGone() {
    window.clearTimeout(this.retryTimer);
    window.clearInterval(this.watchdog);
    this.destroyed = true;
    void this.local.clearData();
    this.setStatus('no-access');
  }

  /** Exponential backoff with jitter, capped at 10s, so a server restart isn't hit by everyone at once. */
  private scheduleReconnect() {
    if (this.destroyed) return;
    // The browser never tells us *why* a websocket failed. After a few failures in a
    // row, ask the API: if access was removed, stop retrying instead of looping forever.
    if (this.retries === 3) void this.checkAccess();
    const delay = Math.min(10_000, 400 * 2 ** this.retries) * (0.7 + Math.random() * 0.6);
    this.retries++;
    window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => this.connect(), delay);
  }

  private async checkAccess() {
    try {
      await api('GET', `/boards/${this.boardId}`);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        this.accessGone();
      }
    }
  }

  private reconnectNow = () => {
    if (this.forcedOffline || this.destroyed || this.ws?.readyState === WebSocket.OPEN) return;
    // an attempt started before the network was back may never finish, so start a new one
    this.closeSocket();
    this.retries = 0;
    window.clearTimeout(this.retryTimer);
    this.connect();
  };

  /** Lets the demo "go offline" without touching the machine's network settings. */
  forcedOffline = false;
  setForcedOffline(off: boolean) {
    this.forcedOffline = off;
    window.clearTimeout(this.retryTimer);
    if (off) {
      this.closeSocket();
      this.setStatus('offline');
    } else {
      this.retries = 0;
      this.connect();
    }
  }

  private closeSocket() {
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  private async receiveZipped(data: Uint8Array<ArrayBuffer>) {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const message = new Uint8Array(await new Response(stream).arrayBuffer());
    // Newer updates may have been applied while this was unpacking. Yjs doesn't mind the order.
    if (!this.destroyed) this.receive(message);
  }

  private receive(data: Uint8Array) {
    const decoder = decoding.createDecoder(data);
    const type = decoding.readVarUint(decoder);
    switch (type) {
      case MSG.SYNC: {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MSG.SYNC);
        const kind = syncProtocol.readSyncMessage(decoder, encoder, this.doc, REMOTE);
        if (encoding.length(encoder) > 1) this.ws?.send(encoding.toUint8Array(encoder));
        if (kind === syncProtocol.messageYjsSyncStep2 && !this.synced) {
          this.synced = true;
          this.ready = true;
          this.emit();
        }
        break;
      }
      case MSG.ZIPPED:
        void this.receiveZipped(new Uint8Array(decoding.readVarUint8Array(decoder)));
        break;
      case MSG.AWARENESS:
        awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), REMOTE);
        break;
      case MSG.EVENT: {
        const event = JSON.parse(decoding.readVarString(decoder)) as BoardEvent;
        if (event.kind === 'removed') {
          this.closeSocket();
          return this.accessGone();
        }
        this.eventListeners.forEach((fn) => fn(event));
        break;
      }
      case MSG.AI_UPDATE: {
        const requestedBy = decoding.readVarString(decoder);
        decoding.readVarString(decoder); // job id, unused here
        const update = decoding.readVarUint8Array(decoder);
        // If I asked for it, it goes on *my* undo stack: Ctrl+Z removes the AI's work.
        // Nobody else gets it on theirs; they can use "Revert" in the AI panel instead.
        Y.applyUpdate(this.doc, update, requestedBy === this.userId ? MY_AI : REMOTE);
        if (requestedBy === this.userId) this.undo.stopCapturing();
        break;
      }
    }
  }

  private send(type: number, write: (e: encoding.Encoder) => void) {
    if (this.ws?.readyState !== WebSocket.OPEN || this.forcedOffline) return;
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, type);
    write(e);
    this.ws.send(encoding.toUint8Array(e));
  }

  // --- small event plumbing for React ---------------------------------------

  private setStatus(s: Status) {
    if (this.status === s) return;
    this.status = s;
    this.emit();
  }
  private emit() {
    this.listeners.forEach((fn) => fn());
  }
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  onEvent(fn: (e: BoardEvent) => void) {
    this.eventListeners.add(fn);
    return () => void this.eventListeners.delete(fn);
  }

  /** Run a local edit. Everything the user does on the canvas goes through here. */
  edit(fn: () => void) {
    this.doc.transact(fn, LOCAL);
  }

  private goodbye = () => {
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'unload');
  };

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.goodbye();
    window.clearTimeout(this.retryTimer);
    window.clearInterval(this.watchdog);
    window.removeEventListener('online', this.reconnectNow);
    window.removeEventListener('beforeunload', this.goodbye);
    this.closeSocket();
    this.undo.destroy();
    void this.local.destroy();
    this.doc.destroy();
  }
}
