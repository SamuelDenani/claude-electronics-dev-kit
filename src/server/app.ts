import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { Engine, TOOLS, ToolError, type Workspace } from '../core/index.js';
import { handleMcp } from './mcp.js';
import type { ClientMessage, ServerMessage, WireState } from './protocol.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png',
};
const CAPTURE_TIMEOUT = 8000;

const isLocal = (host: string) => ['localhost', '127.0.0.1', '[::1]'].includes(host);
const hostOf = (value: string) => {
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname;
  } catch {
    return '';
  }
};

/**
 * The bench has no login, so it only talks to this machine. Checking Host stops DNS rebinding and checking Origin
 * stops other websites open in the same browser from driving it.
 */
export function isTrusted(req: IncomingMessage): boolean {
  const { host, origin } = req.headers;
  return isLocal(hostOf(host ?? '')) && (!origin || isLocal(hostOf(origin)));
}

export interface KitServer {
  http: Server;
  engine: Engine;
}

export function createKitServer(ws: Workspace, options: { webDir?: string; onChange?: (ws: Workspace) => void } = {}): KitServer {
  const engine = new Engine(ws);
  const clients = new Set<WebSocket>();
  const captures = new Map<number, (data: string) => void>();
  let captureId = 0;

  const send = (socket: WebSocket, message: ServerMessage) => socket.send(JSON.stringify(message));
  const state = (): WireState => ({
    ws: engine.workspace, events: engine.events.slice(-40), last: engine.events.at(-1), canUndo: engine.canUndo, canRedo: engine.canRedo,
  });

  engine.subscribe((_event, next) => {
    const message: ServerMessage = { type: 'state', state: state() };
    for (const client of clients) send(client, message);
    options.onChange?.(next);
  });

  const capture = () => new Promise<string>((resolve, reject) => {
    const viewer = [...clients].at(-1)!;
    const id = ++captureId;
    const timer = setTimeout(() => {
      captures.delete(id);
      reject(new ToolError('The browser did not answer. Its tab may be in the background: ask the user to bring it to the front.'));
    }, CAPTURE_TIMEOUT);
    captures.set(id, (data) => {
      clearTimeout(timer);
      captures.delete(id);
      if (data) resolve(data);
      else reject(new ToolError('The browser could not draw the picture.'));
    });
    send(viewer, { type: 'capture', id });
  });
  const refreshHost = () => { engine.host = clients.size ? { capture } : {}; };

  const json = (res: ServerResponse, status: number, body: unknown) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

  async function serveFile(path: string, res: ServerResponse): Promise<void> {
    const root = options.webDir;
    if (!root) {
      json(res, 404, { error: 'The UI is not built. Run "npm run build", or "npm run dev".' });
      return;
    }
    const file = normalize(join(root, path === '/' ? 'index.html' : path));
    if (!file.startsWith(root + sep)) {
      json(res, 404, { error: 'Not found' });
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      json(res, 404, { error: 'Not found' });
    }
  }

  const http = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    if (!isTrusted(req)) return void json(res, 403, { error: 'This bench only answers to this computer.' });
    if (path === '/mcp') {
      return void handleMcp(engine, req, res).catch((error: Error) => {
        console.error(error);
        if (!res.headersSent) json(res, 500, { error: 'Internal error' });
      });
    }
    if (path === '/api/tools') {
      return void json(res, 200, TOOLS.map((t) => ({
        name: t.name, title: t.title, description: t.description, audience: t.audience, readOnly: t.readOnly, input: z.toJSONSchema(t.input, { io: 'input' }),
      })));
    }
    void serveFile(path, res);
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  http.on('upgrade', (req, socket, head) => {
    if (!isTrusted(req) || !req.headers.origin || new URL(req.url ?? '/', 'http://localhost').pathname !== '/live') return socket.destroy();
    sockets.handleUpgrade(req, socket, head, (client) => {
      clients.add(client);
      refreshHost();
      send(client, { type: 'state', state: state() });
      client.on('close', () => {
        clients.delete(client);
        refreshHost();
      });
      client.on('message', (raw) => {
        let message: ClientMessage;
        try {
          message = JSON.parse(String(raw)) as ClientMessage;
        } catch {
          return;
        }
        if (message.type === 'captured') return captures.get(message.id)?.(message.data);
        if (message.type !== 'call') return;
        const { id, tool, input } = message;
        engine.call(tool, input, 'human').then(
          (result) => send(client, { type: 'result', id, ok: true, result }),
          (error: Error) => send(client, { type: 'result', id, ok: false, error: error instanceof ToolError ? error.human : error.message }),
        );
      });
    });
  });
  http.on('close', () => sockets.close());
  return { http, engine };
}
