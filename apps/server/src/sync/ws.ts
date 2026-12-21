import type { Server } from 'node:http';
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
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });

  server.on('upgrade', async (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const match = url.pathname.match(/^\/sync\/([a-z0-9]+)$/);
    if (!match) return socket.destroy();

    const user = await userFromToken(url.searchParams.get('token'));
    const role = user ? await roleOn(match[1], user.id) : null;
    if (!user || !role) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }

    wss.handleUpgrade(req, socket, head, (ws) => void onConnection(ws, match[1], { userId: user.id, name: user.name, role }));
  });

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
