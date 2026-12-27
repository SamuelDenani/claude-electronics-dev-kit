import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { request } from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TOOLS, emptyWorkspace } from '../src/core/index.js';
import { createKitServer, type KitServer } from '../src/server/app.js';
import type { ServerMessage } from '../src/server/protocol.js';
import { ProjectLibrary } from '../src/server/library.js';

let kit: KitServer;
let base: string;
let mcp: Client;

beforeEach(async () => {
  kit = createKitServer(emptyWorkspace());
  await new Promise<void>((r) => kit.http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(kit.http.address() as AddressInfo).port}`;
  mcp = new Client({ name: 'test', version: '0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
});
afterEach(async () => {
  await mcp.close();
  kit.http.closeAllConnections();
  kit.http.close();
});

/** A stand-in for the browser. */
async function openUi(origin = base, headers: Record<string, string> = {}) {
  const socket = new WebSocket(`${base.replace('http', 'ws')}/live`, { origin, headers });
  const inbox: ServerMessage[] = [];
  socket.on('message', (raw) => {
    const message = JSON.parse(String(raw)) as ServerMessage;
    inbox.push(message);
    if (message.type === 'capture') socket.send(JSON.stringify({ type: 'captured', id: message.id, data: 'cGl4ZWxz' }));
  });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const until = async <T extends ServerMessage>(test: (m: ServerMessage) => m is T): Promise<T> => {
    for (let i = 0; i < 200; i++) {
      const hit = inbox.find(test);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('The message never came');
  };
  return { socket, until };
}
type Result = { isError?: boolean; content: { type: string; text?: string; data?: string }[] };
const use = async (name: string, args: Record<string, unknown> = {}) => (await mcp.callTool({ name, arguments: args })) as Result;

describe('MCP', () => {
  it('offers exactly the tools of the registry', async () => {
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS.filter((t) => t.audience.includes('agent')).map((t) => t.name).sort());
  });
  it('shows the user, live, what the agent points at', async () => {
    const ui = await openUi();
    await use('point_at', { targets: [{ terminal: 'board1.A0', message: 'Aqui' }] });
    const seen = await ui.until((m): m is Extract<ServerMessage, { type: 'state' }> => m.type === 'state' && m.state.ws.pointers.length > 0);
    expect(seen.state.ws.pointers[0]).toMatchObject({ terminal: 'board1.A0', message: 'Aqui', by: 'agent' });
    expect(seen.state.last?.actor).toBe('agent');
    ui.socket.close();
  });
  it('lets the agent see what the user did by hand', async () => {
    const ui = await openUi();
    ui.socket.send(JSON.stringify({ type: 'call', id: 1, tool: 'add_part', input: { kind: 'led' } }));
    await ui.until((m): m is Extract<ServerMessage, { type: 'result' }> => m.type === 'result' && m.ok);
    const { content } = await use('get_workspace');
    expect(JSON.parse(content[0]!.text!).parts.map((p: { id: string }) => p.id)).toContain('led1');
    ui.socket.close();
  });
  it('warns that a pin was never checked, and refuses to check it for the user', async () => {
    const { content } = await use('point_at', { targets: [{ terminal: 'board1.A0' }] });
    expect(content[0]!.text).toContain('Not checked against the real board');
    const refused = await use('set_pin_status', { terminal: 'board1.A0', status: 'verified' });
    expect(refused.isError).toBe(true);
  });
  it('reads the selection of the tab touched last, and none without a tab', async () => {
    const read = async () => JSON.parse((await use('get_selection')).content[0]!.text!);
    const tab = async () => {
      const ui = await openUi();
      const tell = (id: string, touched: boolean) => ui.socket.send(JSON.stringify({
        type: 'screen', touched, screen: { selection: { type: 'terminal', id }, view: { name: 'top', movedByHand: true } },
      }));
      return { ...ui, tell };
    };
    const reads = (id: string) => vi.waitFor(async () => expect((await read()).selection?.id).toBe(id));
    expect(await read()).toMatchObject({ selection: null, message: expect.stringContaining('No tab') });

    const first = await tab();
    const second = await tab();
    first.tell('board1.A0', true);
    await reads('board1.A0');
    second.tell('board1.D1', true);
    await reads('board1.D1');
    expect(await read()).toMatchObject({ selection: { label: 'D1' }, view: { name: 'top', movedByHand: true } });
    // A change the person did not make, like a reconnect, does not take the turn.
    first.tell('board1.D2', false);
    first.socket.send(JSON.stringify({ type: 'screen', touched: true, screen: { selection: 'junk' } }));
    await new Promise((r) => setTimeout(r, 30));
    expect((await read()).selection.id).toBe('board1.D1');
    second.socket.close();
    await reads('board1.D2');
    expect(kit.engine.canUndo).toBe(false);
    first.socket.close();
    await vi.waitFor(async () => expect((await read()).selection).toBeNull());
  });
  it('captures the screen only while a UI is open', async () => {
    expect((await use('capture_view')).isError).toBe(true);
    const ui = await openUi();
    expect((await use('capture_view')).content[0]).toMatchObject({ type: 'image', data: 'cGl4ZWxz' });
    ui.socket.close();
  });
});

describe('opening the bench', () => {
  /** A second server whose "browser" is a fake that connects, the way a real tab would. */
  async function withOpener(run: (opened: () => number) => Promise<void>) {
    let opened = 0;
    let tab: Awaited<ReturnType<typeof openUi>> | undefined;
    await mcp.close();
    kit.http.close();
    kit = createKitServer(emptyWorkspace(), { openBench: () => { opened++; void openUi().then((ui) => { tab = ui; }); } });
    await new Promise<void>((r) => kit.http.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(kit.http.address() as AddressInfo).port}`;
    mcp = new Client({ name: 'test', version: '0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    await run(() => opened);
    tab?.socket.close();
  }

  it('opens one tab when Claude first uses the bench, not when it only connects', () => withOpener(async (opened) => {
    await mcp.listTools();
    expect(opened()).toBe(0);
    const [, shot] = await Promise.all([use('get_workspace'), use('capture_view')]);
    expect(shot.content[0]).toMatchObject({ type: 'image' });
    await use('point_at', { targets: [{ terminal: 'board1.A0' }] });
    expect(opened()).toBe(1);
  }), 15_000);

  it('uses the tab that is already there', () => withOpener(async (opened) => {
    const ui = await openUi();
    await use('get_workspace');
    expect(opened()).toBe(0);
    ui.socket.close();
  }));
});

describe('notes', () => {
  it('reach the open screen live, and a wrong pin comes back as an error', async () => {
    const ui = await openUi();
    const refused = await use('add_note', { text: 'Ligue no [D9](board1.D9)' });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain('has no terminal "D9"');
    await use('add_note', { text: '[A0](board1.A0) é analógica' });
    const seen = await ui.until((m): m is Extract<ServerMessage, { type: 'state' }> => m.type === 'state' && m.state.ws.feed.length > 0);
    expect(seen.state.ws.feed).toHaveLength(1);
    expect(seen.state.ws.feed[0]).toMatchObject({ actor: 'agent', tool: 'add_note', summary: '[A0](board1.A0) é analógica' });
    ui.socket.close();
  });

  it('survive a restart of the server', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kit-'));
    const { library, ws } = await ProjectLibrary.open(dir);
    const first = createKitServer(ws, { library, onChange: (next) => void library.save(next) });
    await first.engine.call('add_note', { text: 'Fica: [A0](board1.A0)' }, 'agent');
    await library.save(first.engine.workspace);
    const again = createKitServer((await ProjectLibrary.open(dir)).ws);
    expect(again.engine.workspace.feed.map((e) => e.summary)).toEqual(['Fica: [A0](board1.A0)']);
    await again.engine.call('add_note', { text: 'Depois' }, 'agent');
    expect(again.engine.workspace.feed.map((e) => e.seq)).toEqual([1, 2]);
  });
});

describe('access', () => {
  it('turns away other websites and other hosts', async () => {
    await expect(openUi('https://evil.example')).rejects.toThrow();
    const response = await fetch(`${base}/api/tools`, { headers: { origin: 'https://evil.example' } });
    expect(response.status).toBe(403);
  });

  const host = 'bench.example.ts.net:4747';
  const origin = `https://${host}`;
  const forwarded = { host, 'x-forwarded-for': '100.64.0.2' };
  // fetch does not let a caller choose Host.
  const status = (path: string, headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
    request(`${base}${path}`, { headers }, (res) => { res.resume(); resolve(res.statusCode!); }).on('error', reject).end();
  });
  async function restart(remoteOrigin?: string) {
    const webDir = await mkdtemp(join(tmpdir(), 'kit-web-'));
    await writeFile(join(webDir, 'index.html'), 'screen');
    await mcp.close();
    kit.http.close();
    kit = createKitServer(emptyWorkspace(), { webDir, remoteOrigin });
    await new Promise<void>((r) => kit.http.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(kit.http.address() as AddressInfo).port}`;
  }

  it('gives the configured address the screen and its socket, not the agent side', async () => {
    await restart(origin);
    expect(await status('/', forwarded)).toBe(200);
    expect(await status('/mcp', forwarded)).toBe(403);
    expect(await status('/api/tools', forwarded)).toBe(403);
    (await openUi(origin, forwarded)).socket.close();
    expect(await status('/mcp', { host: '127.0.0.1' })).toBe(405);
  });

  it('turns away everything else that a proxy forwards', async () => {
    await restart(origin);
    expect(await status('/', { ...forwarded, host: 'bench.example.ts.net:8443' })).toBe(403);
    expect(await status('/', { ...forwarded, origin: 'https://other.example.ts.net:4747' })).toBe(403);
    expect(await status('/mcp', { ...forwarded, host: '127.0.0.1' })).toBe(403);
    await expect(openUi('http://127.0.0.1', forwarded)).rejects.toThrow();
  });

  it('has no remote address unless one is configured', async () => {
    await restart();
    expect(await status('/', forwarded)).toBe(403);
    await expect(openUi(origin, forwarded)).rejects.toThrow();
  });
});
