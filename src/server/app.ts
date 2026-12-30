import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { Engine, TOOLS, ToolError, boundParts, type FirmwareStore, type Library, type LiveState, type Screen, type Workspace } from '../core/index.js';
import { PREBUILT_FIRMWARE, folderStore } from './firmware-store.js';
import { handleMcp } from './mcp.js';
import { Mirror, type BrokerOptions } from './mirror.js';
import type { ClientMessage, ServerMessage, WireState } from './protocol.js';
import type { Recorder } from './recorder.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png',
};
const CAPTURE_TIMEOUT = 8000;
/** An open tab retries every 1.2 s, so this is long enough for one to come back after a restart. */
const RECONNECT_WAIT = 1800;
const OPEN_WAIT = 8000;
/** A browser that never showed up is not asked again for a while. */
const OPEN_RETRY = 60_000;
/** Live values travel together, at most this often. */
const LIVE_EVERY_MS = 100;
/** Asking once counts as looking for this long. */
const ASKED_MS = 30_000;

/** The remote address sends this too, so it is checked like any tool input. */
const SCREEN = z.object({
  selection: z.object({ type: z.enum(['terminal', 'part', 'wire']), id: z.string().max(100) }).optional(),
  view: z.object({ name: z.enum(['iso', 'top', 'bottom', 'focus']), target: z.string().max(100).optional(), movedByHand: z.boolean() }),
  viewingVersion: z.string().max(100).optional(),
});

const isLocal = (host: string) => ['localhost', '127.0.0.1', '[::1]'].includes(host);
const hostOf = (value: string) => {
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname;
  } catch {
    return '';
  }
};

/**
 * The bench has no login, so it answers this machine and, when configured, one exact address that a proxy forwards
 * here. Checking Host stops DNS rebinding and checking Origin stops other websites open in the same browser from
 * driving it. A forwarded request is never local, whatever Host it claims.
 */
function accessOf(req: IncomingMessage, remote?: URL): 'local' | 'remote' | undefined {
  const { host, origin, 'x-forwarded-for': forwarded } = req.headers;
  if (forwarded === undefined && isLocal(hostOf(host ?? '')) && (!origin || isLocal(hostOf(origin)))) return 'local';
  if (remote && host === remote.host && (!origin || origin === remote.origin)) return 'remote';
  return undefined;
}

export interface KitServer {
  http: Server;
  engine: Engine;
}

export function createKitServer(ws: Workspace, options: { library?: Library; webDir?: string; onChange?: (ws: Workspace) => void; openBench?: () => void; remoteOrigin?: string; broker?: BrokerOptions; firmware?: FirmwareStore; recorder?: Recorder } = {}): KitServer {
  const remote = options.remoteOrigin ? new URL(options.remoteOrigin) : undefined;
  const engine = new Engine(ws, options.library);
  const clients = new Set<WebSocket>();
  const captures = new Map<number, (data: string) => void>();
  let captureId = 0;
  const screens = new Map<WebSocket, { screen: Screen; touched: number }>();
  let touches = 0;
  /** The tab touched last; among untouched ones, the newest. */
  const screen = () => [...clients].reverse().flatMap((c) => screens.get(c) ?? []).sort((a, b) => b.touched - a.touched)[0]?.screen;

  const send = (socket: WebSocket, message: ServerMessage) => socket.send(JSON.stringify(message));
  const state = (): WireState => ({
    ws: engine.workspace, last: engine.last, canUndo: engine.canUndo, canRedo: engine.canRedo,
    project: options.library && { ...options.library.current, revision: options.library.revision },
  });

  const firmware = options.firmware ?? folderStore([PREBUILT_FIRMWARE]);
  const simState = () => engine.sim?.state(engine.workspace) ?? null;
  const replayState = () => engine.replay?.state(engine.workspace) ?? null;
  /** The last ones the screens were told of, so calls that do not touch them say nothing. */
  let simTold = 'null';
  let replayTold = 'null';
  const { recorder } = options;
  const mirror = options.broker && new Mirror(options.broker, recorder && ((device, event, at) => recorder.record(device, event, at)));
  const nothing = (): LiveState => ({ now: Date.now(), broker: 'none', devices: [] });
  const asked = new Map<string, number>();
  /** Boards on screen in an open tab, and the ones just asked about, are asked to report quickly. */
  const look = () => {
    const bound = boundParts(engine.workspace).map((p) => p.device!);
    mirror?.watch(bound.filter((id) => clients.size || Date.now() - (asked.get(id) ?? 0) < ASKED_MS));
  };
  const live = async (devices: string[]): Promise<LiveState> => {
    if (!mirror) return nothing();
    for (const id of devices) asked.set(id, Date.now());
    look();
    return mirror.fresh(devices);
  };
  let telling: ReturnType<typeof setTimeout> | undefined;
  mirror?.subscribe(() => {
    telling ??= setTimeout(() => {
      telling = undefined;
      const message: ServerMessage = { type: 'live', live: mirror.state() };
      for (const client of clients) send(client, message);
    }, LIVE_EVERY_MS);
  });
  const looking = mirror && setInterval(look, 5000);

  engine.subscribe((_event, next) => {
    const message: ServerMessage = { type: 'state', state: state() };
    for (const client of clients) send(client, message);
    const sim = simState();
    const told = JSON.stringify(sim);
    if (told !== simTold) {
      simTold = told;
      for (const client of clients) send(client, { type: 'sim', sim });
    }
    const replay = replayState();
    const retold = JSON.stringify(replay);
    if (retold !== replayTold) {
      replayTold = retold;
      for (const client of clients) send(client, { type: 'replay', replay });
    }
    look();
    options.onChange?.(next);
  });

  const capture = () => new Promise<string>((resolve, reject) => {
    const latest = [...clients].at(-1)!;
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
    send(latest, { type: 'capture', id });
  });
  const refreshHost = () => { engine.host = { live, firmware, recordings: recorder, ...(clients.size ? { capture, screen } : {}) }; };
  refreshHost();

  const viewer = async (ms: number) => {
    for (const end = Date.now() + ms; !clients.size && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
    return clients.size > 0;
  };
  let opening: Promise<void> | undefined;
  let gaveUp = 0;
  /** Claude is about to use the bench: make sure the person can watch. One open tab is enough. */
  const showBench = async (): Promise<void> => {
    if (!options.openBench || clients.size || Date.now() - gaveUp < OPEN_RETRY) return;
    opening ??= (async () => {
      if (await viewer(RECONNECT_WAIT)) return;
      options.openBench!();
      if (!(await viewer(OPEN_WAIT))) gaveUp = Date.now();
    })().finally(() => { opening = undefined; });
    return opening;
  };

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
    const access = accessOf(req, remote);
    const refuse = () => void json(res, 403, { error: 'This bench only answers to this computer.' });
    if (!access) return refuse();
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    // The remote address gets the screen and what it uses, never the agent's side.
    if (access === 'remote' && (path === '/mcp' || path.startsWith('/api/'))) return refuse();
    if (path === '/mcp') {
      return void handleMcp(engine, req, res, showBench).catch((error: Error) => {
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
    if (!accessOf(req, remote) || !req.headers.origin || new URL(req.url ?? '/', 'http://localhost').pathname !== '/live') return socket.destroy();
    sockets.handleUpgrade(req, socket, head, (client) => {
      clients.add(client);
      refreshHost();
      send(client, { type: 'state', state: state() });
      send(client, { type: 'live', live: mirror?.state() ?? nothing() });
      send(client, { type: 'sim', sim: simState() });
      send(client, { type: 'replay', replay: replayState() });
      look();
      client.on('close', () => {
        clients.delete(client);
        screens.delete(client);
        refreshHost();
        look();
      });
      client.on('message', (raw) => {
        let message: ClientMessage;
        try {
          message = JSON.parse(String(raw)) as ClientMessage;
        } catch {
          return;
        }
        if (message.type === 'captured') return captures.get(message.id)?.(message.data);
        if (message.type === 'screen') {
          const parsed = SCREEN.safeParse(message.screen);
          if (parsed.success) screens.set(client, { screen: parsed.data, touched: message.touched ? ++touches : screens.get(client)?.touched ?? 0 });
          return;
        }
        if (message.type !== 'call') return;
        const { id, tool, input } = message;
        engine.call(tool, input, 'human').then(
          (result) => send(client, { type: 'result', id, ok: true, result }),
          (error: Error) => send(client, { type: 'result', id, ok: false, error: error instanceof ToolError ? error.human : error.message }),
        );
      });
    });
  });
  http.on('close', () => {
    sockets.close();
    clearInterval(looking);
    clearTimeout(telling);
    void mirror?.close();
    recorder?.close();
  });
  return { http, engine };
}
