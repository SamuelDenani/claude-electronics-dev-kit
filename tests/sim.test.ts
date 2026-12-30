import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Aedes } from 'aedes';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { EXAMPLES, PREBUILT, buildDevice, devicesIn } from '../scripts/firmware.mjs';
import { Engine, Firmware, emptyWorkspace, solve, type Actor, type SimState } from '../src/core/index.js';
import { createKitServer, type KitServer } from '../src/server/app.js';
import { folderStore } from '../src/server/firmware-store.js';
import type { ServerMessage } from '../src/server/protocol.js';

const store = folderStore([PREBUILT]);

/** The four parts of the demo, wired straight to the board. */
const WIRING: [string, string][] = [
  ['board1.D1', 'led1.A'], ['led1.K', 'board1.G_1'],
  ['board1.D2', 'btn1.1a'], ['btn1.2a', 'board1.G_2'],
  ['board1.D5', 'relay1.IN1'], ['board1.3V_1', 'relay1.VCC'], ['board1.G_3', 'relay1.GND'],
  ['board1.3V_2', 'pot1.2'], ['board1.G_4', 'pot1.1'], ['pot1.W', 'board1.A0'],
];

async function wire(call: (tool: string, input: unknown) => Promise<unknown>) {
  for (const kind of ['led', 'push-button', 'relay-2ch', 'potentiometer']) await call('add_part', { kind });
  for (const [from, to] of WIRING) await call('connect', { from, to });
}

async function bench() {
  const engine = new Engine(emptyWorkspace());
  engine.host = { firmware: store };
  const call = async (tool: string, input: unknown = {}, actor: Actor = 'agent') => (await engine.call(tool, input, actor)).data as SimState;
  await wire(call);
  return { engine, call };
}

const pin = (state: SimState, name: string) => state.pins.find((p) => p.pin === name)!.value;
const on = (state: SimState, part: string) => state.outputs.find((o) => o.part === part)!.on;
const press = async (call: (tool: string, input?: unknown) => Promise<SimState>) => {
  await call('set_input', { target: 'btn1', value: 1 });
  return call('set_input', { target: 'btn1', value: 0 });
};

describe('the Simulado mode', () => {
  it('runs the firmware on the parts as they are wired', async () => {
    const { call } = await bench();
    let state = await call('start_sim');
    expect(state.firmware).toBe('bench');
    expect([pin(state, 'D1'), pin(state, 'D2'), pin(state, 'D5'), pin(state, 'A0')]).toEqual([0, 1, 1, 512]);
    expect(state.notes).toEqual([]);

    state = await press(call);
    expect(on(state, 'led1')).toEqual([true]);
    state = await press(call);
    expect(on(state, 'led1')).toEqual([false]);

    state = await call('set_input', { target: 'pot1', value: 0.8 });
    expect([pin(state, 'A0'), pin(state, 'D5')]).toEqual([818, 0]);
    expect(on(state, 'relay1')).toEqual([true, false]);
    state = await call('set_input', { target: 'pot1', value: 0.5 });
    expect(on(state, 'relay1')).toEqual([true, false]);
    state = await call('set_input', { target: 'pot1', value: 0.1 });
    expect(on(state, 'relay1')).toEqual([false, false]);
  });

  it('only counts a button that is wired, and hears of a wire taken off', async () => {
    const { engine, call } = await bench();
    await call('start_sim');
    const wireId = Object.values(engine.workspace.wires).find((w) => w.from === 'btn1.2a')!.id;
    await call('disconnect', { wire: wireId });
    expect(on(await press(call), 'led1')).toEqual([false]);
    await call('undo');
    expect(on(await press(call), 'led1')).toEqual([true]);
    await call('remove_part', { part: 'led1' });
    expect((await call('step_sim')).outputs.some((o) => o.part === 'led1')).toBe(false);
    await call('remove_part', { part: 'board1' });
    await expect(call('step_sim')).rejects.toThrow('start_sim');
  });

  it('runs an hour in under a second, and the board forgets nothing on the way', async () => {
    const { call } = await bench();
    await call('start_sim');
    await press(call);
    expect(on(await call('step_sim', { ms: 9 * 60_000 }), 'led1')).toEqual([true]);
    const before = performance.now();
    const state = await call('step_sim', { ms: 3_600_000 });
    expect(performance.now() - before).toBeLessThan(1000);
    // Ten minutes after it was lit the firmware put it out.
    expect(on(state, 'led1')).toEqual([false]);
    expect(state.now).toBeGreaterThan(3_600_000);
  });

  it('is no part of the bench: no undo, no diary, and nothing to save', async () => {
    const { engine, call } = await bench();
    const before = structuredClone(engine.workspace);
    await call('start_sim');
    await press(call);
    await call('step_sim', { ms: 1000 });
    expect(engine.workspace).toEqual(before);
    await call('stop_sim');
    expect(engine.sim).toBeUndefined();
  });

  it('refuses a firmware it does not have, and anything that is not a plain name', async () => {
    const { call } = await bench();
    for (const firmware of ['nothing', '../bench', '/etc/passwd', 'https://example.com/x']) {
      await expect(call('start_sim', { firmware })).rejects.toThrow(/firmware|Invalid|String/);
    }
    await expect(store.load('../prebuilt/bench')).rejects.toThrow('no firmware');
    await expect(call('set_input', { target: 'btn1', value: 1 })).rejects.toThrow('start_sim');
  });

  it('runs a build of your own from a folder, over the one that ships', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'ew-'));
    writeFileSync(join(folder, 'bench.wasm'), readFileSync(join(PREBUILT, 'led-button.wasm')));
    const own = folderStore([PREBUILT, folder]);
    expect(await own.list()).toEqual(['bench', 'led-button']);
    expect(Buffer.from(await own.load('bench'))).toEqual(readFileSync(join(folder, 'bench.wasm')));
  });
});

describe('levels on the bench', () => {
  async function lay(parts: string[], wires: [string, string][]) {
    const engine = new Engine(emptyWorkspace());
    for (const kind of parts) await engine.call('add_part', { kind }, 'agent');
    for (const [from, to] of wires) await engine.call('connect', { from, to }, 'agent');
    return engine;
  }
  const at = (engine: Engine, inputs: Record<string, number> = {}, driven: [string, 0 | 1][] = []) =>
    solve(engine.workspace, { inputs, relays: {}, driven: new Map(driven) });

  it('passes through a resistor without fighting a straight wire', async () => {
    const engine = await lay(['resistor'], [['board1.D1', 'r1.1']]);
    expect(at(engine, {}, [['board1.D1', 1]]).level('r1.2')).toBe(1);
    await engine.call('connect', { from: 'r1.2', to: 'board1.G_1' }, 'agent');
    const solved = at(engine, {}, [['board1.D1', 1]]);
    expect([solved.level('r1.1'), solved.level('r1.2'), solved.shorts]).toEqual([1, 0, []]);
  });

  it('follows a slide switch to the side it rests on, and says when two sources meet', async () => {
    const engine = await lay(['slide-switch'], [['board1.3V_1', 'sw1.1'], ['board1.G_1', 'sw1.2'], ['board1.D2', 'sw1.C']]);
    expect([at(engine).read('board1.D2'), at(engine, { sw1: 1 }).read('board1.D2')]).toEqual([1, 0]);
    expect(at(engine, {}, [['board1.D2', 0]]).shorts).toHaveLength(1);
  });

  it('rests a floating input high, and low when its button leads to power', async () => {
    const engine = await lay(['push-button'], [['board1.D2', 'btn1.1a'], ['board1.3V_1', 'btn1.2a']]);
    expect(at(engine).level('board1.D2')).toBeUndefined();
    expect([at(engine).read('board1.D2'), at(engine, { btn1: 1 }).read('board1.D2'), at(engine).read('board1.D5')]).toEqual([0, 1, 1]);
  });

  it('closes a relay contact, so a lamp beyond it lights', async () => {
    const engine = await lay(['relay-2ch', 'led'], [
      ['board1.3V_1', 'relay1.VCC'], ['board1.G_1', 'relay1.GND'], ['board1.D5', 'relay1.IN1'],
      ['board1.3V_2', 'relay1.COM1'], ['relay1.NO1', 'led1.A'], ['led1.K', 'board1.G_2'],
    ]);
    engine.host = { firmware: store };
    const call = async (tool: string, input: unknown = {}) => (await engine.call(tool, input, 'agent')).data as SimState;
    // Nothing holds A0, so it reads low and the relay stays released.
    expect(on(await call('start_sim'), 'led1')).toEqual([false]);
    await call('connect', { from: 'board1.3V_3', to: 'board1.A0' });
    const state = await call('step_sim', { ms: 100 });
    expect([on(state, 'relay1'), on(state, 'led1')]).toEqual([[true, false], [true]]);
  });
});

describe('the firmware that ships', () => {
  it('is what the source builds today', async () => {
    const out = mkdtempSync(join(tmpdir(), 'ew-'));
    const folders = devicesIn(EXAMPLES);
    for (const folder of folders) {
      const built = await buildDevice(folder, out, { host: false });
      expect(readFileSync(built.wasm).equals(readFileSync(join(PREBUILT, `${built.name}.wasm`))), `${built.name}.wasm is old: npm run firmware:prebuilt`).toBe(true);
    }
    expect(readdirSync(PREBUILT).sort()).toEqual(folders.map((f) => `${f.split('/').at(-1)}.wasm`).sort());
  }, 300_000);

  it('imports nothing, so it can open neither a file nor a connection', () => {
    for (const file of readdirSync(PREBUILT)) {
      expect(WebAssembly.Module.imports(new WebAssembly.Module(readFileSync(join(PREBUILT, file))))).toEqual([]);
    }
  });
});

describe('the simulator has no network', () => {
  let kit: KitServer | undefined;
  afterEach(() => {
    vi.restoreAllMocks();
    kit?.http.closeAllConnections();
    kit?.http.close();
    kit = undefined;
  });

  it('never links the board, so the board has nothing to say and no one to say it to', async () => {
    const linked = vi.spyOn(Firmware.prototype, 'link');
    const effects = [vi.spyOn(Firmware.prototype, 'boot'), vi.spyOn(Firmware.prototype, 'pin'), vi.spyOn(Firmware.prototype, 'tick')];
    const { call } = await bench();
    await call('start_sim');
    await press(call);
    await call('step_sim', { ms: 120_000 });
    expect(linked).not.toHaveBeenCalled();
    const published = effects.flatMap((spy) => spy.mock.results.flatMap((r) => r.value as { type: string }[])).filter((e) => e.type === 'publish');
    expect(published).toEqual([]);
  });

  it('a simulated relay says nothing on the broker the bench listens to', async () => {
    const aedes = await Aedes.createBroker();
    const heard: string[] = [];
    aedes.on('publish', (packet, client) => { if (client) heard.push(packet.topic); });
    const tcp = createServer(aedes.handle);
    await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r));
    kit = createKitServer(emptyWorkspace(), { broker: { url: `mqtt://127.0.0.1:${(tcp.address() as AddressInfo).port}` } });
    await vi.waitFor(() => expect(aedes.connectedClients).toBe(1));
    await wire((tool, input) => kit!.engine.call(tool, input, 'agent'));
    await kit.engine.call('start_sim', {}, 'agent');
    const state = (await kit.engine.call('set_input', { target: 'pot1', value: 1 }, 'agent')).data as SimState;
    expect(on(state, 'relay1')).toEqual([true, false]);
    await kit.engine.call('step_sim', { ms: 60_000 }, 'agent');
    await new Promise((r) => setTimeout(r, 100));
    expect(heard).toEqual([]);
    kit.http.emit('close');
    await new Promise<void>((r) => aedes.close(() => r()));
    tcp.close();
  });
});

describe('the screen and Claude', () => {
  it('get the same result from the same presses, and see each other', async () => {
    const results: SimState[] = [];
    for (const who of ['screen', 'claude'] as const) {
      const kit = createKitServer(emptyWorkspace());
      await new Promise<void>((r) => kit.http.listen(0, '127.0.0.1', r));
      const base = `http://127.0.0.1:${(kit.http.address() as AddressInfo).port}`;
      await wire((tool, input) => kit.engine.call(tool, input, 'human'));
      const socket = new WebSocket(`${base.replace('http', 'ws')}/live`, { origin: base });
      const inbox: ServerMessage[] = [];
      socket.on('message', (raw) => inbox.push(JSON.parse(String(raw)) as ServerMessage));
      await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      const mcp = new Client({ name: 'test', version: '0' });
      await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
      let id = 0;
      const act = async (name: string, args: Record<string, unknown> = {}) => {
        if (who === 'claude') return void (await mcp.callTool({ name, arguments: args }));
        const mine = ++id;
        socket.send(JSON.stringify({ type: 'call', id: mine, tool: name, input: args }));
        await vi.waitFor(() => expect(inbox.some((m) => m.type === 'result' && m.id === mine && m.ok)).toBe(true));
      };
      await act('start_sim');
      await act('set_input', { target: 'btn1', value: 1 });
      await act('set_input', { target: 'btn1', value: 0 });
      await act('set_input', { target: 'pot1', value: 0.9 });
      const seen = () => inbox.flatMap((m) => (m.type === 'sim' && m.sim ? [m.sim] : [])).at(-1)!;
      await vi.waitFor(() => expect(on(seen(), 'relay1')).toEqual([true, false]));
      results.push(seen());
      socket.close();
      await mcp.close();
      kit.http.closeAllConnections();
      kit.http.close();
    }
    // The same down to who did it, which each log keeps.
    const [byScreen, byClaude] = results.map((r) => ({ ...r, log: r.log.map(({ by, ...entry }) => entry) }));
    expect(byScreen).toEqual(byClaude);
    expect(on(results[0]!, 'led1')).toEqual([true]);
    expect(results.map((r) => r.log.find((e) => e.text === 'btn1 apertado')!.by)).toEqual(['human', 'agent']);
  });
});
