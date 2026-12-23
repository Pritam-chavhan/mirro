import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { userFromToken } from '../auth.js';
import { roleOn } from '../access.js';
import { getRoom, scheduleIdle, type Conn } from './room.js';

const HEARTBEAT_MS = 25_000;

/**
 * ws://host/sync/<boardId>?token=<jwt>
 * Browsers can't set headers on a websocket, hence the token in the query string.
 */
export function attachSync(server: Server) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 8 * 1024 * 1024,
    // Only the first sync of a big board is worth compressing: 2,000 objects are ~330 KB, which
    // on a far-away connection costs several extra round trips. Cursor moves and small edits
    // stay below the threshold. Keeping no compression state between messages saves memory.
    perMessageDeflate: {
      threshold: 16 * 1024,
      serverNoContextTakeover: true,
      clientNoContextTakeover: true,
      concurrencyLimit: 2,
      zlibDeflateOptions: { level: 3, memLevel: 7 },
    },
  });

  server.on('upgrade', (req, socket, head) => {
    // A rejected promise in an event handler would take the whole process down with it,
    // and everyone's sockets too. A failed lookup should only cost this one connection.
    upgrade(req, socket, head).catch((err) => {
      console.error('websocket upgrade failed', err);
      socket.destroy();
    });
  });

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = new URL(req.url ?? '/', 'http://x');
    const match = url.pathname.match(/^\/sync\/([a-z0-9]+)$/);
    if (!match) return socket.destroy();

    const user = await userFromToken(url.searchParams.get('token'));
    const role = user ? await roleOn(match[1], user.id) : null;
    if (!user || !role) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      onConnection(ws, match[1], { userId: user.id, name: user.name, role }).catch((err) => {
        console.error(`could not open board ${match[1]}`, err);
        ws.close(1011, 'could not open board'); // the client retries with backoff
      });
    });
  }

  // Drop sockets that stopped answering pings (laptop lid closed, wifi gone).
  // Their awareness state is removed on close, so ghost cursors go away.
  const alive = new WeakSet<WebSocket>();
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, HEARTBEAT_MS);
  wss.on('close', () => clearInterval(timer));

  async function onConnection(ws: WebSocket, boardId: string, who: Omit<Conn, 'ws' | 'clientIds'>) {
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    ws.binaryType = 'arraybuffer';

    // Buffer messages that arrive while the room loads from the database.
    const early: Uint8Array[] = [];
    ws.on('message', (data) => early.push(toBytes(data)));

    const room = await getRoom(boardId);
    // They may have closed the tab while the board was loading. That 'close' event is
    // already gone, so joining now would leave a ghost that keeps the room in memory.
    if (ws.readyState !== ws.OPEN) return scheduleIdle(room);
    const conn: Conn = { ws, ...who, clientIds: new Set() };
    room.join(conn);

    ws.removeAllListeners('message');
    const handle = (data: Uint8Array) => {
      try {
        room.handleMessage(conn, data);
      } catch (err) {
        console.error('bad sync message, closing socket', err);
        ws.close(1003, 'bad message');
      }
    };
    early.forEach(handle);
    ws.on('message', (data) => handle(toBytes(data)));
    ws.on('close', () => {
      room.leave(conn);
      scheduleIdle(room);
    });
  }

  return wss;
}

function toBytes(data: unknown): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  return new Uint8Array(data as Buffer);
}
