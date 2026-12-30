/**
 * An invented day of the porch light: a board that does not exist, on a clock that runs as fast as it can. It says what
 * a board would say on the broker, so nothing in the repository comes from a real house.
 */
import { Firmware, type Effect, type Saved } from '../src/core/index.js';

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
export function liveOneBoot(module: WebAssembly.Module, steps: Step[], end: number, options: { start: number; boots?: number; saved?: Uint8Array; seed?: number }): Said[] {
  const device = new Firmware(module);
  const random = dice(options.seed ?? 7);
  const said: Said[] = [];
  const saved: Saved = { boot: options.boots ?? 0, data: options.saved ?? new Uint8Array() };
  let now = 0;
  const hear = (effects: Effect[]) => {
    // The network takes a moment, never the same.
    for (const e of effects) if (e.type === 'publish') said.push({ topic: e.topic, payload: e.payload, at: options.start + now + Math.floor(random() * 40) });
  };
  hear(device.boot(saved, 0));
  let next = 0;
  while (now < end) {
    now = Math.min(end, now + 5 + Math.floor(random() * 30));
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
  steps.push([end * 0.31, (b) => b.command('lamp', 'on')], [end * 0.31 + 2 * MINUTE, (b) => b.command('lamp', 'off')]);
  for (const t of [end * 0.4, end * 0.75]) steps.push([t, (b) => b.link(false)], [t + 6 * MINUTE, (b) => b.link(true)]);
  return steps.sort((a, b) => a[0] - b[0]);
}
