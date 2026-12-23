import { inflateRawSync } from 'node:zlib';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { MSG, type BoardEvent } from '@mirro/shared';

export const BASE = process.env.MIRRO_URL ?? 'http://localhost:4000';

export async function api<T = any>(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

export const evalSession = async () =>
  (await api<{ board_id: string; owner_token: string; editor_token: string; commenter_token: string; viewer_token: string }>('POST', '/api/eval/session')).data;

/** A headless board client speaking the same protocol as the browser. */
export class TestClient {
  doc = new Y.Doc();
  ws!: WebSocket;
  synced!: Promise<void>;
  /** board events received so far (comments, roles, AI progress...) */
  events: BoardEvent[] = [];
  /** bytes received in compressed messages */
  zippedBytes = 0;
  private online = false;

  constructor(private boardId: string, private token: string, private base = BASE, private query = '') {
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this || !this.online) return;
      this.send((e) => {
        encoding.writeVarUint(e, MSG.SYNC);
        syncProtocol.writeUpdate(e, update);
      });
    });
  }

  connect() {
    const url = `${this.base.replace(/^http/, 'ws')}/sync/${this.boardId}?token=${this.token}&z=1${this.query}`;
    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';
    this.synced = new Promise((resolve, reject) => {
      this.ws.on('error', reject);
      this.ws.on('message', (data: ArrayBuffer) => {
        let decoder = decoding.createDecoder(new Uint8Array(data));
        let type = decoding.readVarUint(decoder);
        if (type === MSG.ZIPPED) {
          const packed = decoding.readVarUint8Array(decoder);
          this.zippedBytes += packed.length;
          decoder = decoding.createDecoder(new Uint8Array(inflateRawSync(packed)));
          type = decoding.readVarUint(decoder);
        }
        if (type === MSG.SYNC) {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MSG.SYNC);
          const kind = syncProtocol.readSyncMessage(decoder, encoder, this.doc, this);
          if (encoding.length(encoder) > 1) this.ws.send(encoding.toUint8Array(encoder));
          if (kind === syncProtocol.messageYjsSyncStep2) resolve();
        } else if (type === MSG.EVENT) {
          this.events.push(JSON.parse(decoding.readVarString(decoder)));
        } else if (type === MSG.AI_UPDATE) {
          decoding.readVarString(decoder);
          decoding.readVarString(decoder);
          Y.applyUpdate(this.doc, decoding.readVarUint8Array(decoder), this);
        }
      });
      this.ws.on('open', () => {
        this.online = true;
        // send our state vector, server answers with what we're missing (step 2)
        // and its own state vector, to which we answer with what *it* is missing
        this.send((e) => {
          encoding.writeVarUint(e, MSG.SYNC);
          syncProtocol.writeSyncStep1(e, this.doc);
        });
      });
    });
    return this.synced;
  }

  disconnect() {
    this.online = false;
    this.ws.close();
  }

  private send(write: (e: encoding.Encoder) => void) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const e = encoding.createEncoder();
    write(e);
    this.ws.send(encoding.toUint8Array(e));
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(check: () => boolean, timeoutMs = 5000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting');
    await sleep(25);
  }
}
