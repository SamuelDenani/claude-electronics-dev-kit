import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Aedes } from 'aedes';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { buildDevice } from '../scripts/firmware.mjs';
import { Engine, LiveTracker, STALE_MS, boundBoards, emptyWorkspace, type LiveState } from '../src/core/index.js';
import { createKitServer, type KitServer } from '../src/server/app.js';
import type { ServerMessage } from '../src/server/protocol.js';
import { FakeBoard } from './fake-board.js';

const bytes = (body: unknown) => new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body));
const hello = (boot = 1, proto = 1) => ({
  proto, kind: 'desk-lamp', board: 'esp32-c3', firmware: '1.3.0', boot,
  pins: [{ pin: 'D1', dir: 'out', signal: 'digital' }, { pin: 'A0', dir: 'in', signal: 'analog' }],
});
const event = (seq: number, value = 1, boot = 1) => ({ boot, seq, t: seq, pin: 'D1', dir: 'out', value });

async function bound() {
  const engine = new Engine(emptyWorkspace());
  await engine.call('add_part', { kind: 'nodemcu-v3' }, 'human');
  await engine.call('bind_device', { part: 'board1', device: 'desk-lamp' }, 'human');
  return engine;
}

describe('the live tracker', () => {
  const tracker = (...messages: [string, unknown, boolean?][]) => {
    const t = new LiveTracker();
    messages.forEach(([topic, body, retained], i) => t.receive(topic, bytes(body), Boolean(retained), 1000 + i));
    return t;
  };
  const seen = (t: LiveTracker) => t.state('up', 2000).devices[0]!;

  it('puts a value on its pin and says an output was commanded', () => {
    const device = seen(tracker(['ew/desk-lamp/hello', hello()], ['ew/desk-lamp/event', event(0)]));
    expect(device.pins[0]).toEqual({ pin: 'D1', dir: 'out', signal: 'digital', value: 1, at: 1001 });
    expect(device.pins[1]).toEqual({ pin: 'A0', dir: 'in', signal: 'analog' });
  });

  it('takes a repeated event once and shows a lost one as a gap, without filling it', () => {
    const t = tracker(['ew/desk-lamp/hello', hello()], ['ew/desk-lamp/event', event(0)], ['ew/desk-lamp/event', event(0, 0)], ['ew/desk-lamp/event', event(3, 0)]);
    expect(seen(t).gap).toEqual({ lost: 2, at: 1003 });
    expect(seen(t).pins[0]!.value).toBe(0);
    // A new boot starts clean.
    t.receive('ew/desk-lamp/hello', bytes(hello(2)), false, 3000);
    expect(seen(t)).toMatchObject({ boot: 2, gap: undefined });
    expect(seen(t).pins[0]!.value).toBeUndefined();
  });

  it('takes nothing from a board whose version it refused', () => {
    const t = tracker(
      ['ew/desk-lamp/hello', hello(1, 2)], ['ew/desk-lamp/event', event(0)], ['ew/desk-lamp/live', { boot: 1, t: 1, samples: [{ pin: 'A0', value: 5 }] }],
    );
    expect(seen(t)).toMatchObject({ status: 'refused', pins: [], events: [] });
    expect(seen(t).reason).toContain('Unsupported protocol version 2');
    expect(seen(t).heardAt).toBeUndefined();
  });

  it('takes nothing from a board that never said hello', () => {
    expect(seen(tracker(['ew/desk-lamp/event', event(0)])).status).toBe('unseen');
  });

  it('does not count a retained hello as news from the board', () => {
    const device = seen(tracker(['ew/desk-lamp/hello', hello(), true]));
    expect(device.status).toBe('ok');
    expect(device.heardAt).toBeUndefined();
    expect(device.online).toBeUndefined();
  });

  it('turns stale after 30 s without news, keeping the time of the last reading', async () => {
    const engine = await bound();
    const state = tracker(['ew/desk-lamp/hello', hello()], ['ew/desk-lamp/event', event(0)]).state('up', 2000);
    const at = (now: number) => boundBoards(engine.workspace, state, now)[0]!;
    expect(at(1001 + STALE_MS).stale).toBe(false);
    const late = at(1002 + STALE_MS);
    expect(late.stale).toBe(true);
    expect(late.pins[0]).toMatchObject({ ref: 'board1.D1', value: 1, at: 1001, stale: true });
  });

  it('marks a value uncertain while events lost after it could have changed the pin', async () => {
    const engine = await bound();
    const t = tracker(
      ['ew/desk-lamp/hello', hello()], ['ew/desk-lamp/event', event(0)],
      ['ew/desk-lamp/event', { boot: 1, seq: 5, t: 5, type: 'link', up: true }],
    );
    const pin = () => boundBoards(engine.workspace, t.state('up', 2000))[0]!.pins[0]!;
    expect(pin().uncertain).toBe(true);
    t.receive('ew/desk-lamp/event', bytes(event(6)), false, 1900);
    expect(pin().uncertain).toBe(false);
  });
});

describe('the mirror, with a simulated board on a test broker', () => {
  let wasm: Uint8Array;
  let aedes: Awaited<ReturnType<typeof Aedes.createBroker>>;
  let tcp: Server;
  let url: string;
  let kit: KitServer;
  let base: string;
  let mcp: Client;
  let board: FakeBoard | undefined;
  /** What the server itself published. */
  let said: { topic: string; payload: string; retain: boolean; qos: number }[];
  const sockets: WebSocket[] = [];

  beforeAll(async () => {
    const out = mkdtempSync(join(tmpdir(), 'ew-'));
    const built = await buildDevice(fileURLToPath(new URL('firmware/desk-lamp', import.meta.url)), out, { host: false });
    wasm = readFileSync(built.wasm);
  }, 300_000);

  beforeEach(async () => {
    aedes = await Aedes.createBroker();
    said = [];
    aedes.on('publish', (packet, client) => {
      if (client?.id.startsWith('electrowright-')) said.push({ topic: packet.topic, payload: packet.payload.toString(), retain: packet.retain, qos: packet.qos });
    });
    tcp = createServer(aedes.handle);
    await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r));
    url = `mqtt://127.0.0.1:${(tcp.address() as AddressInfo).port}`;
    kit = createKitServer(emptyWorkspace(), { broker: { url } });
    await new Promise<void>((r) => kit.http.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(kit.http.address() as AddressInfo).port}`;
    mcp = new Client({ name: 'test', version: '0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    await kit.engine.call('add_part', { kind: 'nodemcu-v3' }, 'human');
  });

  afterEach(async () => {
    await board?.stop().catch(() => {});
    board = undefined;
    for (const s of sockets.splice(0)) s.close();
    await mcp.close();
    kit.http.closeAllConnections();
    kit.http.close();
    await new Promise<void>((r) => aedes.close(() => r()));
    tcp.close();
  });

  async function openUi() {
    const socket = new WebSocket(`${base.replace('http', 'ws')}/live`, { origin: base });
    sockets.push(socket);
    const inbox: ServerMessage[] = [];
    socket.on('message', (raw) => inbox.push(JSON.parse(String(raw)) as ServerMessage));
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    const live = () => inbox.flatMap((m) => (m.type === 'live' ? [m.live] : [])).at(-1);
    const device = () => live()?.devices.find((d) => d.id === 'desk-lamp');
    const value = (pin: string) => device()?.pins.find((p) => p.pin === pin)?.value;
    return { socket, inbox, live, device, value };
  }
  const use = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await mcp.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { isError: result.isError, text: result.content[0]!.text };
  };
  const soon = <T>(check: () => T) => vi.waitFor(check, { timeout: 4000, interval: 20 });

  it('shows what the board says on the screen and to Claude, and keeps it out of the bench', async () => {
    await use('bind_device', { part: 'board1', device: 'desk-lamp' });
    const ui = await openUi();
    await soon(() => expect(ui.live()?.broker).toBe('up'));
    const before = structuredClone(kit.engine.workspace);
    board = await FakeBoard.start(wasm, url, { D2: 1, A0: 300 });
    await soon(() => expect([ui.value('D1'), ui.value('D2'), ui.value('A0')]).toEqual([1, 1, 300]));
    expect(ui.device()).toMatchObject({ status: 'ok', online: true, firmware: '1.3.0' });

    // A quick sample reaches the screen through `live`, which the board only sends while watched.
    board.pin('A0', 302);
    await soon(() => expect(ui.value('A0')).toBe(302));

    const told = JSON.parse((await use('get_live')).text);
    expect(told.source).toBe('real');
    expect(told.boards[0]).toMatchObject({ part: 'board1', device: 'desk-lamp', stale: false });
    expect(told.boards[0].pins).toContainEqual(expect.objectContaining({ pin: 'D1', ref: 'board1.D1', value: 1, commanded: true }));
    expect(told.boards[0].pins).toContainEqual(expect.objectContaining({ pin: 'D2', commanded: false }));

    // Nothing of it is in the bench: no undo step, nothing in the diary, nothing to save.
    expect(kit.engine.workspace).toEqual(before);
    // All the server ever says is that someone is looking.
    expect(said.length).toBeGreaterThan(0);
    expect(said.every((m) => m.topic === 'ew/desk-lamp/watch' && !m.retain && m.qos === 0 && m.payload === '{"lease_s":30}')).toBe(true);
    // Live values travel in their own message, never inside the state.
    expect(JSON.stringify(ui.inbox.filter((m) => m.type === 'state'))).not.toContain('heardAt');
  });

  it('shows a lost event as a gap and a board that lost power as offline', async () => {
    await use('bind_device', { part: 'board1', device: 'desk-lamp' });
    const ui = await openUi();
    board = await FakeBoard.start(wasm, url, { D2: 0, A0: 300 });
    await soon(() => expect(ui.value('D2')).toBe(0));
    // The switch and the lamp each tell an event. The first is eaten.
    board.lose = 1;
    board.pin('D2', 1);
    await soon(() => expect(ui.device()?.gap?.lost).toBe(1));
    board.unplug();
    await soon(() => expect(ui.device()?.online).toBe(false));
    expect(boundBoards(kit.engine.workspace, ui.live() as LiveState)[0]!.stale).toBe(true);
    expect(ui.value('D1')).toBe(1);
  });

  it('answers Claude about a board nobody had on screen', async () => {
    await use('bind_device', { part: 'board1', device: 'desk-lamp' });
    board = await FakeBoard.start(wasm, url, { A0: 300 });
    const told = await soon(async () => {
      const answer = JSON.parse((await use('get_live')).text);
      expect(answer.boards[0].pins.find((p: { pin: string }) => p.pin === 'A0').value).toBe(300);
      return answer;
    });
    expect(told.boards[0].stale).toBe(false);
  });

  it('binds a board part to one device at a time, and only a board', async () => {
    await use('add_part', { kind: 'led' });
    await use('add_part', { kind: 'nodemcu-v3' });
    expect((await use('bind_device', { part: 'led1', device: 'desk-lamp' })).isError).toBe(true);
    expect((await use('bind_device', { part: 'board1', device: 'Desk Lamp' })).isError).toBe(true);
    expect((await use('bind_device', { part: 'board1', device: 'desk-lamp' })).isError).toBeFalsy();
    expect((await use('bind_device', { part: 'board2', device: 'desk-lamp' })).isError).toBe(true);
    expect((await use('bind_device', { part: 'board1' })).isError).toBeFalsy();
    expect(kit.engine.workspace.parts.board1!.device).toBeUndefined();
  });
});
