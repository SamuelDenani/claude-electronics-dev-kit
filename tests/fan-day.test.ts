/**
 * A day of the fan, with the fan's own rules. firmware/googly-fan.wasm is server/sim/fan.wasm of
 * github.com/SamuelDenani/googly-fan at commit cceb3c96141a6edd0d25eea2dfa7d229ac94cff8, whose CI builds it from the code the board runs. The day is
 * invented: who presses what and when comes from dice.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { Replay, emptyWorkspace, runsOf, type FirmwareStore, type RecordingLine, type Saved } from '../src/core/index.js';
import { dice, heard, liveOneBoot, memory, type Step } from './invented-day.js';

const SHA256 = '498e1f0504332c2240e8d744c52d3ac4e566326adfe665c4915811b03146e183';
const HOUR = 3_600_000;
const MINUTE = 60_000;
const START = Date.UTC(2026, 2, 3, 12);
const DEAD_TIME_MS = 500;
const SLOW_MS = 800;

const fan = readFileSync(new URL('firmware/googly-fan.wasm', import.meta.url));
/** The same fan with its rule broken: 800 ms between one relay and the other, and not 500. */
function slowed(): Uint8Array {
  // "i32.const 500", which the module has once, and "i32.const 800".
  const at = fan.indexOf(Buffer.from([0x41, 0xf4, 0x03]));
  expect(fan.indexOf(Buffer.from([0x41, 0xf4, 0x03]), at + 1)).toBe(-1);
  const bytes = Buffer.from(fan);
  bytes.set([0x41, 0xa0, 0x06], at);
  return bytes;
}

/** Hands on the button and the switch, commands from the app, and the network going away. */
function fanSteps(end: number, seed: number): Step[] {
  const random = dice(seed);
  const steps: Step[] = [[0, (b) => { b.pin('D3', 1); b.pin('D5', 1); }], [4000, (b) => b.link(true)]];
  const press = (t: number) => steps.push([t, (b) => b.pin('D3', 0)], [t + 7, (b) => b.pin('D3', 1)], [t + 12, (b) => b.pin('D3', 0)], [t + 140, (b) => b.pin('D3', 1)]);
  let closed = false;
  for (let t = 2 * MINUTE; t < end - 10 * MINUTE; t += (4 + random() * 20) * MINUTE) {
    const what = random();
    if (what < 0.35) press(t);
    // Twice in a row, so the second one lands in the wait of the first.
    else if (what < 0.5) { press(t); press(t + 300 + random() * 300); }
    else if (what < 0.65) { closed = !closed; const level = closed ? 0 : 1; steps.push([t, (b) => b.pin('D5', level)]); }
    else { const speed = String(Math.floor(random() * 3)); steps.push([t, (b) => b.command('speed', speed)]); }
  }
  steps.push([end * 0.45, (b) => b.link(false)], [end * 0.45 + 8 * MINUTE, (b) => b.link(true)]);
  // Left on when the power goes.
  steps.push([end - 5 * MINUTE, (b) => b.command('speed', '2')]);
  return steps.sort((a, b) => a[0] - b[0]);
}

const modules: Record<string, Uint8Array> = {};
const firmware: FirmwareStore = { list: async () => Object.keys(modules), load: async (name) => modules[name]! };
const ws = emptyWorkspace();
const replayOf = async (lines: RecordingLine[], name: string) =>
  (await Replay.start(memory({ '2026-03-03': lines }, 'fan'), firmware, { board: 'board1', firmware: name })).state(ws);

let day: RecordingLine[];
/** Every time the board closed a relay, which it does with a low level. */
let closings: { pin: string; at: number }[];

beforeAll(async () => {
  Object.assign(modules, { fan, 'fan-slow': slowed() });
  const module = await WebAssembly.compile(fan);
  // A short loop, as the fan's is.
  let flash: Saved | undefined;
  const board = { loopMs: 9, onSave: (saved: Saved) => { flash = saved; } };
  const morning = liveOneBoot(module, fanSteps(16 * HOUR, 3), 16 * HOUR, { ...board, start: START });
  const night = liveOneBoot(module, fanSteps(7.9 * HOUR, 4), 7.9 * HOUR, { ...board, start: START + 16.1 * HOUR, boots: flash!.boot, saved: flash!.data, seed: 9 });
  day = heard([...morning, ...night]);
  closings = runsOf(day).flatMap((run) => {
    const level: Record<string, number> = {};
    return run.events.flatMap(({ t, event }) => {
      if (event.type !== undefined || event.dir !== 'out') return [];
      const closed = event.value === 0 && level[event.pin] !== 0;
      level[event.pin] = event.value;
      return closed ? [{ pin: event.pin, at: run.start + t }] : [];
    });
  });
}, 60_000);

describe('a day of the fan', () => {
  it('runs on the fan of the commit named above', () => {
    expect(createHash('sha256').update(fan).digest('hex')).toBe(SHA256);
  });

  it('gives the same outputs on the same version, within 50 ms, across a power cut', async () => {
    const state = await replayOf(day, 'fan');
    expect(new Set(closings.map((c) => c.pin))).toEqual(new Set(['D1', 'D2']));
    expect(closings.length).toBeGreaterThan(40);
    // The speed it was left at came back by itself, before the network did.
    const [, night] = runsOf(day);
    expect(closings.some((c) => c.pin === 'D2' && c.at - night!.start >= DEAD_TIME_MS && c.at - night!.start < DEAD_TIME_MS + 50)).toBe(true);
    expect(state.differences).toEqual([]);
    expect(state).toMatchObject({ device: 'fan', verdict: 'same', sameVersion: true, unprovenMs: 0 });
    expect(state.provenMs).toBeGreaterThan(23.5 * HOUR);
  }, 60_000);

  it('points at every change of speed when the wait between the relays is not kept', async () => {
    const state = await replayOf(day, 'fan-slow');
    expect(state.verdict).toBe('different');
    expect(state.differences.map(({ pin, from }) => ({ pin, at: from }))).toEqual(closings);
    for (const d of state.differences) {
      expect(d).toMatchObject({ recorded: 0, replayed: 1, proven: true, ref: `board1.${d.pin}` });
      expect(d.to - d.from).toBeLessThanOrEqual(SLOW_MS - DEAD_TIME_MS + 50);
    }
  }, 60_000);

  it('proves nothing on a first boot that brings back a speed from before the recording', async () => {
    const night = day.slice(day.findIndex((l) => 'hello' in l && l.hello.boot === 2));
    const state = await replayOf(night, 'fan');
    expect(state).toMatchObject({ verdict: 'unproven', provenMs: 0 });
    expect(state.stretches[0]!.reason).toBe('memory');
    expect(state.differences[0]).toMatchObject({ pin: 'D2', recorded: 0, replayed: 1, proven: false });
  }, 60_000);
});
