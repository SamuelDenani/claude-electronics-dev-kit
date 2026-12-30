/**
 * Invented days: a board that does not exist, on a clock that runs as fast as it can. It says what a board would say on
 * the broker, so nothing in the repository comes from a real house.
 */
import { Firmware, LiveTracker, infoOf, type Effect, type RecordingLine, type RecordingStore, type Saved } from '../src/core/index.js';

export interface Said { topic: string; payload: string; at: number }

export type Step = [t: number, act: (board: { pin(name: string, value: number): void; command(name: string, value: string): void; link(up: boolean): void }) => void];

/** The same numbers every time. */
export function dice(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

/** From one boot to the end. Its loop is uneven, as a real one is, and never in step with the replay's. */
export function liveOneBoot(module: WebAssembly.Module, steps: Step[], end: number, options: {
  start: number; boots?: number; saved?: Uint8Array; seed?: number;
  /** The longest a turn of its loop takes. */
  loopMs?: number;
  /** What the board writes to its flash. */
  onSave?(saved: Saved): void;
}): Said[] {
  const device = new Firmware(module);
  const random = dice(options.seed ?? 7);
  const said: Said[] = [];
  const saved: Saved = { boot: options.boots ?? 0, data: options.saved ?? new Uint8Array() };
  let now = 0;
  const hear = (effects: Effect[]) => {
    // The network takes a moment, never the same.
    for (const e of effects) {
      if (e.type === 'publish') said.push({ topic: e.topic, payload: e.payload, at: options.start + now + Math.floor(random() * 40) });
      else if (e.type === 'save') options.onSave?.(e.saved);
    }
  };
  hear(device.boot(saved, 0));
  let next = 0;
  const longest = options.loopMs ?? 20;
  while (now < end) {
    now = Math.min(end, now + 1 + Math.floor(random() * longest));
    for (; next < steps.length && steps[next]![0] <= now; next++) {
      steps[next]![1]({
        pin: (name, value) => hear(device.pin(name, value, now)),
        command: (name, value) => hear(device.command(name, value, now)),
        link: (up) => hear(device.link(up, now)),
      });
    }
    hear(device.tick(now));
  }
  // Messages of one connection arrive in the order they were sent.
  for (let i = 1; i < said.length; i++) said[i]!.at = Math.max(said[i]!.at, said[i - 1]!.at);
  return said;
}

/** What the mirror hands to the recorder. */
export function heard(said: Said[]): RecordingLine[] {
  const lines: RecordingLine[] = [];
  const tracker = new LiveTracker((device, event, at) => {
    const { kind, board, firmware: version, pins } = device;
    if (event.seq === 0 || !lines.length) lines.push({ at, hello: { proto: 1, kind: kind!, board: board!, firmware: version!, boot: event.boot, pins: pins.map(({ pin, dir, signal }) => ({ pin, dir, signal })) } });
    lines.push({ at, event });
  });
  for (const { topic, payload, at } of said) tracker.receive(topic, new TextEncoder().encode(payload), false, at);
  return lines;
}

/** Recordings that were never on a disk. */
export const memory = (days: Record<string, RecordingLine[]>, device = 'porch-light'): RecordingStore & { scenarios: Record<string, unknown> } => {
  const scenarios: Record<string, unknown> = {};
  return {
    scenarios,
    list: async () => Object.keys(days).sort().reverse().map((name) => infoOf(device, name, days[name]!)!),
    load: async (_device, name) => days[name]!,
    saveScenario: async (name, scenario) => { scenarios[name] = scenario; },
  };
};

const MINUTE = 60_000;

/** Presses, commands, light and two outages, until `end`. */
export function porchSteps(end: number, seed = 1): Step[] {
  const random = dice(seed);
  const steps: Step[] = [[0, (b) => { b.pin('D2', 1); b.pin('A0', 700); }], [900, (b) => b.link(true)]];
  for (let t = 5 * MINUTE; t < end - 30 * MINUTE; t += (15 + random() * 45) * MINUTE) {
    // Half of the time someone turns it off again. The other half it is forgotten.
    for (const at of random() < 0.5 ? [t, t + (1 + random() * 8) * MINUTE] : [t]) {
      steps.push([at, (b) => b.pin('D2', 0)], [at + 8, (b) => b.pin('D2', 1)], [at + 16, (b) => b.pin('D2', 0)], [at + 220, (b) => b.pin('D2', 1)]);
    }
  }
  let light = 700;
  for (let t = 3 * MINUTE; t < end; t += (4 + random() * 9) * MINUTE) {
    const value = Math.round(350 + 330 * Math.cos((t / end) * 2 * Math.PI) + random() * 20);
    if (Math.abs(value - light) < 16) continue;
    light = value;
    steps.push([t, (b) => b.pin('A0', value)]);
  }
  // Dusk in a few quick steps: the relay is decided by readings that come too fast to be told one by one.
  for (let i = 0; i < 8; i++) steps.push([end * 0.52 + i * 130, (b) => b.pin('A0', 520 - i * 40)]);
  steps.push([end * 0.31, (b) => b.command('lamp', 'on')], [end * 0.31 + 2 * MINUTE, (b) => b.command('lamp', 'off')]);
  for (const t of [end * 0.4, end * 0.75]) steps.push([t, (b) => b.link(false)], [t + 6 * MINUTE, (b) => b.link(true)]);
  return steps.sort((a, b) => a[0] - b[0]);
}
