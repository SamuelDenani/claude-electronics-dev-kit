import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Aedes } from 'aedes';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { EXAMPLES, PREBUILT, buildDevice } from '../scripts/firmware.mjs';
import {
  Engine, LiveTracker, Replay, TOLERANCE_MS, compare, emptyWorkspace, infoOf, runScenario, runsOf,
  type Change, type DeviceEvent, type FirmwareStore, type RecordingLine, type RecordingStore, type ReplayState,
} from '../src/core/index.js';
import { createKitServer } from '../src/server/app.js';
import { folderStore } from '../src/server/firmware-store.js';
import type { ServerMessage } from '../src/server/protocol.js';
import { Recorder } from '../src/server/recorder.js';
import { FakeBoard } from './fake-board.js';
import { liveOneBoot, porchSteps, type Said, type Step } from './porch-day.js';

const HOUR = 3_600_000;
const MINUTE = 60_000;
/** Noon, by no particular clock. */
const START = Date.UTC(2026, 2, 3, 12);

const out = mkdtempSync(join(tmpdir(), 'ew-'));
let firmware: FirmwareStore;
const modules: Record<string, WebAssembly.Module> = {};
let day: RecordingLine[];

/** What the mirror hands to the recorder. */
function heard(said: Said[]): RecordingLine[] {
  const lines: RecordingLine[] = [];
  const tracker = new LiveTracker((device, event, at) => {
    const { kind, board, firmware: version, pins } = device;
    if (event.seq === 0 || !lines.length) lines.push({ at, hello: { proto: 1, kind: kind!, board: board!, firmware: version!, boot: event.boot, pins: pins.map(({ pin, dir, signal }) => ({ pin, dir, signal })) } });
    lines.push({ at, event });
  });
  for (const { topic, payload, at } of said) tracker.receive(topic, new TextEncoder().encode(payload), false, at);
  return lines;
}

const memory = (days: Record<string, RecordingLine[]>, device = 'porch-light'): RecordingStore & { scenarios: Record<string, unknown> } => {
  const scenarios: Record<string, unknown> = {};
  return {
    scenarios,
    list: async () => Object.keys(days).sort().reverse().map((name) => infoOf(device, name, days[name]!)!),
    load: async (_device, name) => days[name]!,
    saveScenario: async (name, scenario) => { scenarios[name] = scenario; },
  };
};
const ws = emptyWorkspace();
const watch = async (days: Record<string, RecordingLine[]>, name: string, device?: string) => {
  const replay = await Replay.start(memory(days, device), firmware, { board: 'board1', firmware: name, day: Object.keys(days).sort().at(-1) });
  return { replay, state: replay.state(ws) };
};
const events = (lines: RecordingLine[]) => lines.flatMap((l) => ('event' in l ? [l] : []));

beforeAll(async () => {
  const folder = (name: string) => fileURLToPath(new URL(`firmware/${name}`, import.meta.url));
  for (const path of [folder('porch-light'), folder('porch-light-slow'), folder('desk-lamp'), join(EXAMPLES, 'led-button')]) {
    const built = await buildDevice(path, out, { host: false });
    modules[built.name] = await WebAssembly.compile(readFileSync(built.wasm));
  }
  firmware = folderStore([out]);
  await new Engine(ws).call('get_workspace', {}, 'agent');
  // A day with a power cut in the middle.
  const first = liveOneBoot(modules['porch-light']!, porchSteps(15 * HOUR, 1), 15 * HOUR, { start: START });
  const second = liveOneBoot(modules['porch-light']!, porchSteps(8.9 * HOUR, 2), 8.9 * HOUR, { start: START + 15.1 * HOUR, boots: 1, seed: 8 });
  day = heard([...first, ...second]);
}, 300_000);

describe('a recorded day', () => {
  it('replayed on the same version does the same things, within 50 ms', async () => {
    const { state } = await watch({ '2026-03-03': day }, 'porch-light');
    const lampTurns = events(day).filter(({ event }) => event.type === undefined && event.pin === 'D1').length;
    expect(lampTurns).toBeGreaterThan(40);
    expect(state.differences).toEqual([]);
    expect(state).toMatchObject({ verdict: 'same', sameVersion: true, recordedVersions: ['1.0.0'], unprovenMs: 0 });
    expect(state.provenMs).toBeGreaterThan(23.5 * HOUR);
  }, 60_000);

  it('points at a broken rule at the moment it shows', async () => {
    const { replay, state } = await watch({ '2026-03-03': day }, 'porch-light-slow');
    expect(state).toMatchObject({ verdict: 'different', sameVersion: false, version: '1.1.0' });

    // The board turned a forgotten lamp off after ten minutes. The broken rule leaves it on for two more.
    const lamp = runsOf(day).flatMap((run) => run.events.flatMap(({ t, event }) => (event.type === undefined && event.pin === 'D1' ? [{ at: run.start + t, value: event.value }] : [])));
    const turns = lamp.filter((e, i) => e.value !== (lamp[i - 1]?.value ?? 0));
    const forgotten = turns.filter((e, i) => i && e.value === 0 && Math.abs(e.at - turns[i - 1]!.at - 10 * MINUTE) < 100).map((e) => e.at);
    expect(forgotten.length).toBeGreaterThan(5);
    expect(state.differences.map((d) => d.from)).toEqual(forgotten);
    expect(state.provenDifferences).toBe(forgotten.length);
    for (const d of state.differences) {
      expect(d).toMatchObject({ pin: 'D1', ref: 'board1.D1', recorded: 0, replayed: 1, proven: true });
      expect(Math.abs(d.to - d.from - 2 * MINUTE)).toBeLessThanOrEqual(100);
    }

    // It opens on the first one, with both answers side by side.
    expect(state.at).toBe(forgotten[0]);
    expect(state.pins.find((p) => p.pin === 'D1')).toMatchObject({ recorded: 0, replayed: 1, differs: true });
    replay.seek(forgotten[0]! - 1000);
    expect(replay.state(ws).pins.find((p) => p.pin === 'D1')).toMatchObject({ recorded: 1, replayed: 1, differs: false });
    // And while the board was off there is nothing to tell.
    replay.seek(START + 15.05 * HOUR);
    expect(replay.state(ws)).toMatchObject({ moment: 'off', events: [] });
  }, 60_000);

  it('does not pass a stretch with a hole, until the next boot', async () => {
    const at = START + 5 * HOUR;
    const lost = events(day).find((l) => l.at > at && l.event.type === undefined && l.event.pin === 'D2')!;
    const holed = day.filter((l) => l !== lost);
    const { state } = await watch({ '2026-03-03': holed }, 'porch-light-slow');
    expect(infoOf('porch-light', '2026-03-03', holed)!.lost).toBe(1);
    expect(state.stretches.map((s) => [s.proven, s.reason])).toEqual([[true, undefined], [false, 'hole'], [true, undefined]]);
    const [, hole] = state.stretches;
    expect(hole!.from).toBeLessThan(lost.at);
    expect(hole!.to - hole!.from).toBeGreaterThan(9 * HOUR);
    for (const d of state.differences) expect(d.proven, new Date(d.from).toISOString()).toBe(!(d.from > hole!.from && d.from <= hole!.to));
    expect(state.differences.some((d) => !d.proven)).toBe(true);

    const same = (await watch({ '2026-03-03': holed }, 'porch-light')).state;
    expect(same.unprovenMs).toBeGreaterThan(9 * HOUR);
  }, 60_000);

  it('says that nothing passed when all of it is in doubt', async () => {
    const firstBoot = day.slice(0, day.findIndex((l) => 'event' in l && l.event.boot === 2));
    const late = firstBoot.filter((l) => 'hello' in l || l.event.seq > 3);
    const { state } = await watch({ '2026-03-03': late }, 'porch-light');
    expect(state).toMatchObject({ verdict: 'unproven', provenMs: 0, provenDifferences: 0 });
    expect(state.stretches).toEqual([expect.objectContaining({ proven: false, reason: 'start' })]);
  }, 60_000);

  it('begins at the boot, when the board was already on at midnight', async () => {
    // Clear of the outages, whose events arrive minutes after they happened.
    const midnight = START + 6.5 * HOUR;
    const [hello] = day;
    const before = day.filter((l) => l.at < midnight);
    const after = [hello!, ...day.filter((l) => l.at >= midnight)];
    const { state } = await watch({ '2026-03-03': before, '2026-03-04': after }, 'porch-light');
    expect(state).toMatchObject({ day: '2026-03-04', verdict: 'same', unprovenMs: 0, differences: [] });
    expect(Math.abs(state.from - events(after)[0]!.at)).toBeLessThan(200);
    // A day alone does not know what the board had in mind.
    expect((await watch({ '2026-03-04': after }, 'porch-light')).state.stretches[0]).toMatchObject({ proven: false, reason: 'start' });
  }, 60_000);
});

describe('what a recording cannot tell', () => {
  const press = (t: number): Step[] => [[t, (b) => b.pin('D2', 1)], [t + 200, (b) => b.pin('D2', 0)]];
  const steps: Step[] = [[0, (b) => b.pin('D2', 0)], [500, (b) => b.link(true)], ...press(5000), ...press(9000), [20_000, (b) => b.link(false)], [20_100, (b) => b.link(true)]];

  it('is what the board had in flash: a difference that may come from it proves nothing', async () => {
    // It comes back with the LED on, from before the recording.
    const lines = heard(liveOneBoot(modules['led-button']!, steps, 21_000, { start: START, boots: 4, saved: Uint8Array.of(1) }));
    const { state } = await watch({ '2026-03-03': lines }, 'led-button', 'led-button');
    expect(state).toMatchObject({ verdict: 'unproven', provenDifferences: 0 });
    expect(state.stretches[0]!.reason).toBe('memory');
    expect(state.differences.length).toBeGreaterThan(0);
  });

  it('is known when the boot before was followed to its end', async () => {
    const one = liveOneBoot(modules['led-button']!, [...steps.slice(0, 4), [20_000, (b) => b.link(false)], [20_100, (b) => b.link(true)]], 21_000, { start: START });
    const two = liveOneBoot(modules['led-button']!, steps, 21_000, { start: START + MINUTE, boots: 1, saved: Uint8Array.of(1) });
    const { state } = await watch({ '2026-03-03': heard([...one, ...two]) }, 'led-button', 'led-button');
    expect(state).toMatchObject({ verdict: 'same', differences: [], unprovenMs: 0 });
  });
});

describe('two ways to say the same thing', () => {
  const at = (...list: [number, number][]): Change[] => list.map(([t, value]) => ({ t, value }));
  const seen = (recorded: Change[], replayed: Change[], end = 10_000) => compare('D1', recorded, replayed, end).map(({ t, until, recorded: was, replayed: is }) => [t, until, was, is]);

  it('agree up to 50 ms apart, and not one more', () => {
    expect(seen(at([0, 0], [100, 1]), at([0, 0], [100 + TOLERANCE_MS, 1]))).toEqual([]);
    expect(seen(at([0, 0], [100, 1]), at([0, 0], [101 + TOLERANCE_MS, 1]))).toEqual([[100, 151, 1, 0]]);
    expect(seen(at([0, 0], [200, 1]), at([0, 0], [149, 1]))).toEqual([[149, 200, 0, 1]]);
  });
  it('do not agree when one of them blinks', () => {
    expect(seen(at([0, 0]), at([0, 0], [500, 1], [510, 0]))).toEqual([[500, 510, 0, 1]]);
    expect(seen(at([0, 0], [500, 1], [510, 0]), at([0, 0]))).toEqual([[500, 510, 1, 0]]);
  });
  it('are not compared before the board says anything, nor after its last word', () => {
    expect(seen(at([900, 1]), at([0, 0], [300, 1]))).toEqual([]);
    expect(seen(at([0, 0]), at([0, 0], [9980, 1]))).toEqual([]);
    expect(seen(at([0, 0]), at([0, 0], [9900, 1]))).toEqual([[9900, undefined, 0, 1]]);
  });
});

describe('the clock of a board', () => {
  it('goes on after 49 days, and a late event does not move the hour of the others', () => {
    const line = (seq: number, t: number, at: number): RecordingLine => ({ at, event: { boot: 1, seq, t, pin: 'D1', dir: 'out', value: seq } as DeviceEvent });
    const [run] = runsOf([line(0, 2 ** 32 - 1000, 5000), line(1, 2 ** 32 - 500, 9000), line(1, 2 ** 32 - 500, 9000), line(2, 200, 6200)]);
    expect(run!.events.map((e) => e.t - 2 ** 32)).toEqual([-1000, -500, 200]);
    expect(run!.events.map((e) => run!.start + e.t)).toEqual([5000, 5500, 6200]);
    expect(run!.holes).toEqual([]);
  });
});

describe('a scenario', () => {
  it('is cut from the recording, with no device and no date in it, and fails on the broken rule', async () => {
    const store = memory({ '2026-03-03': day });
    const engine = new Engine(structuredClone(ws));
    engine.host = { firmware, recordings: store };
    const call = (tool: string, input: unknown = {}) => engine.call(tool, input, 'agent');
    const { differences } = (await call('start_replay', { firmware: 'porch-light-slow' })).data as { differences: { from: string }[] };
    const broken = Date.parse(differences[0]!.from);
    await call('save_scenario', { name: 'goes-off', from: new Date(broken - MINUTE).toISOString(), to: new Date(broken + 5 * MINUTE).toISOString() });

    const scenario = store.scenarios['goes-off'];
    const text = JSON.stringify(scenario);
    expect(text).not.toMatch(/porch-light-|"at"|"seq"|"boot":|2026|17\d{11}/);
    expect(await runScenario(await firmware.load('porch-light'), scenario)).toEqual([]);
    const failed = await runScenario(await firmware.load('porch-light-slow'), scenario);
    expect(failed).toEqual([expect.objectContaining({ pin: 'D1', recorded: 0, replayed: 1 })]);
    await expect(runScenario(await firmware.load('desk-lamp'), scenario)).rejects.toThrow('desk-lamp');
  }, 60_000);

  it('is refused where the recording proves nothing', async () => {
    const holed = day.filter((l) => !('event' in l && l.event.boot === 1 && l.event.seq === 5));
    const { replay } = await watch({ '2026-03-03': holed }, 'porch-light');
    expect(() => replay.scenario('x', undefined, START + 10 * HOUR)).toThrow('hole');
    expect(() => replay.scenario('x', undefined, START + 15.05 * HOUR)).toThrow('off');
    expect(() => replay.scenario('x', START, START + 20 * HOUR)).toThrow('same boot');
  }, 60_000);

  it('of the bench example, which is invented, passes on the firmware that ships', async () => {
    const folder = join(EXAMPLES, 'bench/scenarios');
    for (const file of readdirSync(folder)) {
      expect(await runScenario(readFileSync(join(PREBUILT, 'bench.wasm')), JSON.parse(readFileSync(join(folder, file), 'utf8'))), file).toEqual([]);
    }
  });
});

describe('the Replay mode', () => {
  it('records a board from the broker and replays it, the same from the screen and from Claude', async () => {
    const aedes = await Aedes.createBroker();
    const said: string[] = [];
    aedes.on('publish', (packet, client) => { if (client?.id.startsWith('electrowright-')) said.push(packet.topic); });
    const tcp = createServer(aedes.handle);
    await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r));
    const url = `mqtt://127.0.0.1:${(tcp.address() as AddressInfo).port}`;
    const recorder = new Recorder(mkdtempSync(join(tmpdir(), 'ew-')));
    const kit = createKitServer(emptyWorkspace(), { broker: { url }, firmware, recorder });
    await new Promise<void>((r) => kit.http.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(kit.http.address() as AddressInfo).port}`;
    const mcp = new Client({ name: 'test', version: '0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    const use = async (name: string, args: Record<string, unknown> = {}) => {
      const result = (await mcp.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
      return { isError: Boolean(result.isError), text: result.content[0]!.text };
    };
    const socket = new WebSocket(`${base.replace('http', 'ws')}/live`, { origin: base });
    const inbox: ServerMessage[] = [];
    socket.on('message', (raw) => inbox.push(JSON.parse(String(raw)) as ServerMessage));
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    const shown = () => inbox.flatMap((m) => (m.type === 'replay' ? [m.replay] : [])).at(-1);
    let id = 0;
    const press = async (tool: string, input: unknown = {}) => {
      const mine = ++id;
      socket.send(JSON.stringify({ type: 'call', id: mine, tool, input }));
      await vi.waitFor(() => expect(inbox.some((m) => m.type === 'result' && m.id === mine)).toBe(true), { timeout: 4000 });
      return inbox.find((m) => m.type === 'result' && m.id === mine) as Extract<ServerMessage, { type: 'result' }>;
    };

    try {
      expect(await press('start_replay')).toMatchObject({ ok: false, error: 'Ainda não há gravação.' });
      await vi.waitFor(() => expect(aedes.connectedClients).toBe(1));
      await use('bind_device', { part: 'board1', device: 'desk-lamp' });
      const board = await FakeBoard.start(await firmware.load('desk-lamp'), url, { D2: 0, A0: 300 });
      for (const value of [1, 0, 1]) {
        await new Promise((r) => setTimeout(r, 80));
        board.pin('D2', value);
      }
      await vi.waitFor(async () => expect((await recorder.list())[0]?.events).toBeGreaterThanOrEqual(12));
      await board.stop();

      const listed = JSON.parse((await use('list_recordings')).text).recordings;
      expect(listed).toEqual([expect.objectContaining({ device: 'desk-lamp', firmware: '1.3.0', lost: 0 })]);

      const before = structuredClone(kit.engine.workspace);
      const told = JSON.parse((await use('start_replay')).text);
      expect(told).toMatchObject({ source: 'replay', board: 'board1', device: 'desk-lamp', firmware: 'desk-lamp', verdict: 'same', sameVersion: true, differences: [] });
      expect(told.limit).toContain('does not react');
      await vi.waitFor(() => expect(shown()?.verdict).toBe('same'));
      const byClaude = shown()!;
      await press('stop_replay');
      await vi.waitFor(() => expect(shown()).toBeNull());
      expect((await press('start_replay')).ok).toBe(true);
      await vi.waitFor(() => expect(shown()).toEqual(byClaude));

      // One moves the clock, the other sees it.
      await use('seek_replay', { at: told.from });
      await vi.waitFor(() => expect(shown()!.at).toBe(byClaude.from));
      const at = (state: ReplayState) => new Date(state.at).toISOString();
      await press('seek_replay', { at: byClaude.to });
      expect(JSON.parse((await use('seek_replay', { at: new Date(byClaude.to).toISOString() })).text).at).toBe(at(byClaude));

      // One source at a time, and none of it is part of the bench.
      expect((await use('set_input', { target: 'btn1', value: 1 })).isError).toBe(true);
      expect(kit.engine.workspace).toEqual(before);
      expect(kit.engine.replay).toBeDefined();
      await press('remove_part', { part: 'board1' });
      await vi.waitFor(() => expect(shown()).toBeNull());
      // Nothing it did reached the broker.
      expect(said.every((topic) => topic === 'ew/desk-lamp/watch')).toBe(true);
    } finally {
      socket.close();
      await mcp.close();
      kit.http.closeAllConnections();
      kit.http.close();
      await new Promise<void>((r) => aedes.close(() => r()));
      tcp.close();
    }
  }, 30_000);

  it('takes the place of the simulation, and gives it back', async () => {
    const engine = new Engine(structuredClone(ws));
    engine.host = { firmware: { list: async () => [...await firmware.list(), 'bench'], load: async (name) => (name === 'bench' ? readFileSync(join(PREBUILT, 'bench.wasm')) : firmware.load(name)) }, recordings: memory({ '2026-03-03': day.slice(0, 40) }) };
    await engine.call('start_sim', {}, 'human');
    await engine.call('start_replay', {}, 'human');
    expect([engine.sim, Boolean(engine.replay)]).toEqual([undefined, true]);
    await engine.call('start_sim', {}, 'human');
    expect([Boolean(engine.sim), engine.replay]).toEqual([true, undefined]);
    await expect(engine.call('seek_replay', { at: 0 }, 'human')).rejects.toThrow('start_replay');
    await expect(engine.call('start_replay', { firmware: 'desk-lamp' }, 'human')).rejects.toThrow('porch-light');
    await expect(engine.call('start_replay', { day: '../../etc' }, 'human')).rejects.toThrow();
  });
});
