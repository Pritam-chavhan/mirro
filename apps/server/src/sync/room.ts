import { deflateRawSync } from 'node:zlib';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import type { WebSocket } from 'ws';
import { MSG, canEdit, type BoardEvent, type Role } from '@mirro/shared';
import { config } from '../config.js';
import { appendUpdate, compact, loadDoc, saveVersion } from './persistence.js';
import { bus, fromB64, instanceId, toB64, type BusMessage } from './bus.js';

export interface Conn {
  ws: WebSocket;
  userId: string;
  name: string;
  role: Role;
  /** can read MSG.ZIPPED */
  zip: boolean;
  /** awareness client ids this socket owns, removed when it disconnects */
  clientIds: Set<number>;
}

/** Transaction origin for edits the AI worker produced. */
export interface AiOrigin {
  kind: 'ai';
  jobId: string;
  requestedBy: string;
  /** set when the edit was made on another instance and reached us over the bus */
  remote?: boolean;
}
const REDIS_ORIGIN = Symbol('redis');
const API_ORIGIN = Symbol('api');

const isAi = (o: unknown): o is AiOrigin => typeof o === 'object' && o !== null && (o as AiOrigin).kind === 'ai';

export class Room {
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  readonly conns = new Set<Conn>();

  private pending: Uint8Array[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> = Promise.resolve();
  private sinceCompact: number;
  private changedSinceVersion = false;
  private versionTimer: NodeJS.Timeout;
  idleTimer: NodeJS.Timeout | null = null;
  /** resolves the wait in getRoom once a peer instance has sent what we missed */
  caughtUp: (() => void) | null = null;

  /** the packed reply for a client that has nothing yet; dropped whenever the board changes */
  private firstSync: Uint8Array | null = null;

  constructor(readonly boardId: string, doc: Y.Doc, pendingUpdates: number) {
    this.doc = doc;
    this.sinceCompact = pendingUpdates;
    this.awareness = new awarenessProtocol.Awareness(doc);
    this.awareness.setLocalState(null); // the server itself has no cursor

    doc.on('update', (update: Uint8Array, origin: unknown) => this.onUpdate(update, origin));
    this.awareness.on('update', ({ added, updated, removed }: AwarenessChange, origin: unknown) => {
      const changed = [...added, ...updated, ...removed];
      if (origin && typeof origin === 'object' && 'clientIds' in origin) {
        const conn = origin as Conn;
        added.forEach((id) => conn.clientIds.add(id));
        removed.forEach((id) => conn.clientIds.delete(id));
      }
      const update = awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed);
      this.broadcast(frame(MSG.AWARENESS, (e) => encoding.writeVarUint8Array(e, update)));
      if (origin !== REDIS_ORIGIN) bus.publish(boardId, { t: 'awareness', update: toB64(update) });
    });

    this.versionTimer = setInterval(() => this.autoVersion(), config.autoVersionEveryMs);
  }

  // --- outgoing -------------------------------------------------------------

  private onUpdate(update: Uint8Array, origin: unknown) {
    this.firstSync = null;
    if (isAi(origin)) {
      // Everyone gets the same bytes, but tagged with who asked, so that person's
      // client can put it on their own undo stack (see web/src/sync/provider.ts).
      this.broadcast(aiFrame(update, origin));
    } else {
      const msg = frame(MSG.SYNC, (e) => syncProtocol.writeUpdate(e, update));
      for (const conn of this.conns) if (conn !== origin) send(conn.ws, msg);
    }
    // the instance that produced an edit persists and publishes it, not us
    if (origin === REDIS_ORIGIN || (isAi(origin) && origin.remote)) return;

    bus.publish(this.boardId, {
      t: 'update',
      update: toB64(update),
      ai: isAi(origin) ? { jobId: origin.jobId, requestedBy: origin.requestedBy } : undefined,
    });
    this.changedSinceVersion = true;
    this.pending.push(update);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => void this.flush(), config.flushMs);
  }

  broadcast(message: Uint8Array) {
    for (const conn of this.conns) send(conn.ws, message);
  }

  sendEvent(event: BoardEvent, onlyUserId?: string, fromBus = false) {
    const msg = frame(MSG.EVENT, (e) => encoding.writeVarString(e, JSON.stringify(event)));
    for (const conn of this.conns) if (!onlyUserId || conn.userId === onlyUserId) send(conn.ws, msg);
    if (!fromBus) bus.publish(this.boardId, { t: 'event', event, userId: onlyUserId });
  }

  // --- incoming -------------------------------------------------------------

  join(conn: Conn) {
    this.conns.add(conn);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;

    send(conn.ws, frame(MSG.SYNC, (e) => syncProtocol.writeSyncStep1(e, this.doc)));
    const states = [...this.awareness.getStates().keys()];
    if (states.length) {
      const update = awarenessProtocol.encodeAwarenessUpdate(this.awareness, states);
      send(conn.ws, frame(MSG.AWARENESS, (e) => encoding.writeVarUint8Array(e, update)));
    }
  }

  leave(conn: Conn) {
    this.conns.delete(conn);
    awarenessProtocol.removeAwarenessStates(this.awareness, [...conn.clientIds], null);
  }

  handleMessage(conn: Conn, data: Uint8Array) {
    const decoder = decoding.createDecoder(data);
    const type = decoding.readVarUint(decoder);

    if (type === MSG.SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG.SYNC);
      const syncType = decoding.readVarUint(decoder);
      if (syncType === syncProtocol.messageYjsSyncStep1) {
        // Everyone opening the board for the first time knows nothing yet, so they all get the same answer.
        // Packing it once matters when several browsers open a big board together.
        const isNew = conn.zip && data.length === 4 && data[2] === 1 && data[3] === 0;
        if (isNew && this.firstSync) return send(conn.ws, this.firstSync);
        syncProtocol.readSyncStep1(decoder, encoder, this.doc);
        const reply = encoding.toUint8Array(encoder);
        const packed = conn.zip && reply.length > ZIP_ABOVE ? zipped(reply) : reply;
        if (isNew) this.firstSync = packed;
        send(conn.ws, packed);
      } else if (canEdit(conn.role)) {
        // step 2 and plain updates both carry document changes
        syncProtocol.readUpdate(decoder, this.doc, conn);
      }
      // Viewers and commenters can sync *down* but their writes are dropped here,
      // whatever their client does. This is the server-side enforcement.
      return;
    }

    if (type === MSG.AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), conn);
    }
  }

  /** Applies to open sockets at once. null means access was removed, so their sockets are closed. */
  setRole(userId: string, role: Role | null, fromBus = false) {
    for (const conn of [...this.conns]) {
      if (conn.userId !== userId) continue;
      if (role) conn.role = role;
      else {
        // Closing takes a while (Render's proxy sat on the close frame for 20 s in the live
        // tests), so tell the client first, and refuse anything it sends in the meantime.
        conn.role = 'viewer';
        send(conn.ws, frame(MSG.EVENT, (e) => encoding.writeVarString(e, JSON.stringify({ kind: 'removed' } satisfies BoardEvent))));
        conn.ws.close(4403, 'access removed');
      }
    }
    if (fromBus) return;
    // that person's socket may be connected to another instance
    bus.publish(this.boardId, { t: 'role', userId, role });
    if (role) this.sendEvent({ kind: 'role', role }, userId);
  }

  /** Edits from REST (incl. the eval hooks). Same doc, same broadcast path as the canvas. */
  transactApi(fn: (doc: Y.Doc) => void) {
    this.doc.transact(() => fn(this.doc), API_ORIGIN);
  }

  transactAi(origin: AiOrigin, fn: (doc: Y.Doc) => void) {
    this.doc.transact(() => fn(this.doc), origin);
  }

  fromBus(msg: BusMessage) {
    if (msg.t === 'update') {
      const origin: unknown = msg.ai ? { kind: 'ai', ...msg.ai, remote: true } : REDIS_ORIGIN;
      Y.applyUpdate(this.doc, fromB64(msg.update), origin);
    } else if (msg.t === 'awareness') {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, fromB64(msg.update), REDIS_ORIGIN);
    } else if (msg.t === 'event') {
      this.sendEvent(msg.event as BoardEvent, msg.userId, true);
    } else if (msg.t === 'role') {
      this.setRole(msg.userId, msg.role as Role | null, true);
    } else if (msg.t === 'hello') {
      // always answer, even with nothing, so the new room knows it can stop waiting
      const diff = Y.encodeStateAsUpdate(this.doc, fromB64(msg.stateVector));
      bus.publish(this.boardId, { t: 'catchup', update: toB64(diff), to: msg.from });
    } else if (msg.t === 'catchup' && msg.to === instanceId) {
      Y.applyUpdate(this.doc, fromB64(msg.update), REDIS_ORIGIN);
      this.caughtUp?.();
    }
  }

  // --- persistence ----------------------------------------------------------

  /** Writes buffered updates as one merged row. Serialized so rows keep their order. */
  flush() {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.pending.length) return this.flushing;
    const batch = Y.mergeUpdates(this.pending);
    this.pending = [];
    this.flushing = this.flushing.then(async () => {
      try {
        await appendUpdate(this.boardId, batch);
        if (++this.sinceCompact >= config.compactAfterUpdates) {
          this.sinceCompact = 0;
          await compact(this.boardId);
        }
      } catch (err) {
        // keep the bytes and try again; losing an update would mean losing someone's work
        console.error(`flush failed for ${this.boardId}, retrying`, err);
        this.pending.unshift(batch);
        this.flushTimer = setTimeout(() => void this.flush(), 2000);
      }
    });
    return this.flushing;
  }

  private async autoVersion() {
    if (!this.changedSinceVersion) return;
    this.changedSinceVersion = false;
    await saveVersion(this.boardId, this.doc, 'Autosave', null).catch((err) => console.error('autosave failed', err));
  }

  async close() {
    clearInterval(this.versionTimer);
    await this.flush();
    await this.autoVersion();
    await compact(this.boardId).catch((err) => console.error('compact on close failed', err));
    this.awareness.destroy();
    this.doc.destroy();
  }
}

type AwarenessChange = { added: number[]; updated: number[]; removed: number[] };

function frame(type: number, write: (e: encoding.Encoder) => void) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, type);
  write(encoder);
  return encoding.toUint8Array(encoder);
}

/**
 * 2,000 objects are 330 KB raw and 62 KB zipped, in about 3 ms. That saves several round trips on
 * a long-distance connection. We do it ourselves because Render's proxy removes the websocket's
 * own compression extension (the live performance test prints what was negotiated: none).
 */
const ZIP_ABOVE = 16 * 1024;
function zipped(message: Uint8Array) {
  const data = deflateRawSync(message, { level: 3 });
  return frame(MSG.ZIPPED, (e) => encoding.writeVarUint8Array(e, data));
}

function aiFrame(update: Uint8Array, origin: AiOrigin) {
  return frame(MSG.AI_UPDATE, (e) => {
    encoding.writeVarString(e, origin.requestedBy);
    encoding.writeVarString(e, origin.jobId);
    encoding.writeVarUint8Array(e, update);
  });
}

function send(ws: WebSocket, data: Uint8Array) {
  if (ws.readyState !== ws.OPEN) return;
  ws.send(data, (err) => err && ws.terminate());
}

// --- room registry ------------------------------------------------------------

const rooms = new Map<string, Room>();
const loading = new Map<string, Promise<Room>>();
/** rooms that are flushing their last updates before unloading */
const closing = new Map<string, Promise<void>>();

/**
 * Single-flight: 50 eval requests hitting a cold board at once all wait on the
 * same load instead of each building its own Y.Doc (which would fork the board).
 */
export function getRoom(boardId: string): Promise<Room> {
  const existing = rooms.get(boardId);
  if (existing) return Promise.resolve(existing);
  let p = loading.get(boardId);
  if (!p) {
    p = (async () => {
      // If this board is mid-unload, wait for its final flush. Otherwise we could read
      // Postgres just before the old room writes its last ~250 ms of updates, and the
      // new room would be missing them until the next reload.
      await closing.get(boardId);
      const { doc, pendingUpdates } = await loadDoc(boardId);
      const room = new Room(boardId, doc, pendingUpdates);
      await bus.subscribe(boardId, (msg) => room.fromBus(msg));
      if (bus.enabled) {
        // Another instance may hold this board with edits it hasn't flushed to Postgres
        // yet. If one does, ask it for them and wait for the answer before serving the
        // board, so the first client here never sees an old (or empty) board. On a tiny
        // free-tier CPU that answer can take a while after a big write, hence 3 s; the
        // wait only happens when another instance really has the board open.
        const others = await bus.otherHolders(boardId);
        if (others.length) {
          const answered = new Promise<void>((resolve) => {
            room.caughtUp = resolve;
            setTimeout(resolve, 3000);
          });
          bus.publish(boardId, { t: 'hello', stateVector: toB64(Y.encodeStateVector(doc)), from: instanceId });
          await answered;
          room.caughtUp = null;
        }
        await bus.addHolder(boardId);
      }
      // only now is it visible to other callers (they've been waiting on `loading`)
      rooms.set(boardId, room);
      scheduleIdle(room);
      return room;
    })().finally(() => loading.delete(boardId));
    loading.set(boardId, p);
  }
  return p;
}

export function peekRoom(boardId: string) {
  return rooms.get(boardId);
}

/** Role changes reach the person's open sockets even if this instance doesn't hold the board. */
export function applyRole(boardId: string, userId: string, role: Role | null) {
  const room = rooms.get(boardId);
  if (room) return room.setRole(userId, role);
  bus.publish(boardId, { t: 'role', userId, role });
  if (role) bus.publish(boardId, { t: 'event', event: { kind: 'role', role }, userId });
}

/** Same for events: use the local room if there is one, otherwise whoever holds it. */
export function emitEvent(boardId: string, event: BoardEvent, onlyUserId?: string) {
  const room = rooms.get(boardId);
  if (room) room.sendEvent(event, onlyUserId);
  else bus.publish(boardId, { t: 'event', event, userId: onlyUserId });
}

export function scheduleIdle(room: Room) {
  if (room.conns.size || room.idleTimer) return;
  room.idleTimer = setTimeout(async () => {
    if (room.conns.size) return;
    rooms.delete(room.boardId);
    const done = (async () => {
      await bus.removeHolder(room.boardId);
      await bus.unsubscribe(room.boardId);
      await room.close();
    })().finally(() => closing.delete(room.boardId));
    closing.set(room.boardId, done);
    await done;
  }, config.roomIdleMs);
}

export async function closeAllRooms() {
  await Promise.all([...rooms.values()].map(async (r) => {
    await bus.removeHolder(r.boardId);
    await r.close();
  }));
  rooms.clear();
}
