/**
 * The Replay mode: a recorded day given again to a firmware, inputs only, on a clock that only moves when told. What
 * the board commanded that day serves to compare. The world in the recording does not answer the new decisions, so
 * this finds what changed in the rules and foresees nothing. Like the simulation, it has no network and is no part of
 * the workspace.
 */
import { z } from 'zod';
import { bootEventSchema, commandEventSchema, linkEventSchema, pinEventSchema, type DeviceEvent } from './device-protocol.js';
import { Firmware, MAX_FIRMWARE_BYTES, type Effect, type FirmwareInfo, type Saved } from './firmware.js';
import { ToolError } from './geometry.js';
import { terminalForPin } from './live.js';
import { runsOf, type RecordingInfo, type RecordingLine, type RecordingStore, type Run, type TimedEvent } from './recording.js';
import { FIRMWARE_NAME, type FirmwareStore } from './sim.js';
import type { Workspace } from './types.js';

/** How far apart the board and the replay may do the same thing and still agree. */
export const TOLERANCE_MS = 50;
const TICK_MS = 10;
/** The replay of a long day lets the server breathe this often. */
const BREATHE_EVERY = 50_000;
const MAX_LISTED = 200;
const MAX_EVENTS = 5;

export interface Change { t: number; value: number }

/** From `t` on, until `until`, the replay commands something else than the board did. */
export interface Difference {
  pin: string;
  t: number;
  until?: number;
  recorded?: number;
  replayed?: number;
}

type Pins = Map<string, Change[]>;

interface Played {
  /** What each output was told, in order. */
  outputs: Pins;
  /** What the board would remember at the next boot, if the firmware kept anything. */
  saved?: Saved;
}

/** Decimals are written with three places, so that is as close as two values can be compared. */
const same = (a: number | undefined, b: number | undefined) => a === b || (a !== undefined && b !== undefined && Math.abs(a - b) < 0.0011);

const add = (pins: Pins, pin: string, t: number, value: number) => {
  const changes = pins.get(pin) ?? [];
  if (!same(changes.at(-1)?.value, value)) changes.push({ t, value });
  pins.set(pin, changes);
};

/** Gives the inputs of one run to a fresh device, and takes note of what it commands. */
async function play(module: WebAssembly.Module, run: Run, saved?: Saved): Promise<Played> {
  const device = new Firmware(module);
  const inputs = new Set(device.info.pins.filter((p) => p.dir === 'in').map((p) => p.name));
  const outputs: Pins = new Map();
  const first = run.events[0]!;
  let kept: Saved | undefined;
  let now = first.t;
  let ticks = 0;
  const take = (effects: Effect[]) => {
    for (const effect of effects) {
      // What it would publish goes nowhere.
      if (effect.type === 'set') add(outputs, effect.pin, now, effect.value);
      else if (effect.type === 'save' && effect.saved.data.length) kept = effect.saved;
    }
  };
  const until = async (t: number) => {
    while (now + TICK_MS < t) {
      now += TICK_MS;
      take(device.tick(now));
      if (++ticks % BREATHE_EVERY === 0) await new Promise((resolve) => setTimeout(resolve));
    }
    now = t;
  };
  take(device.boot({ boot: run.boot - 1, data: saved?.data ?? new Uint8Array() }, now));
  for (const { t, event } of run.events) {
    await until(t);
    if (event.type === undefined) {
      if (event.dir === 'in' && inputs.has(event.pin)) take(device.pin(event.pin, event.value, now));
    } else if (event.type === 'command') {
      take(device.command(event.name, event.value, now));
    } else if (event.type === 'link') {
      take(device.link(event.up, now));
    }
    take(device.tick(now));
  }
  // The board's last word may be a little ahead of the replay's.
  await until(now + TOLERANCE_MS);
  take(device.tick(now));
  return { outputs, saved: kept };
}

/**
 * Pairs the changes of one output. Two changes to the same value, close enough in time, agree. Any other one opens a
 * difference that lasts until both say the same again. After `end` nothing was heard, so silence there proves nothing.
 */
export function compare(pin: string, recorded: Change[], replayed: Change[], end: number): (Difference & { alone: boolean })[] {
  const found: (Difference & { alone: boolean })[] = [];
  let open: (typeof found)[number] | undefined;
  let was: number | undefined;
  let is: number | undefined;
  const settle = (t: number, alone: boolean) => {
    if (same(was, is)) {
      if (open) open.until = t;
      open = undefined;
    } else if (!open) {
      open = { pin, t, recorded: was, replayed: is, alone };
      found.push(open);
    }
  };
  for (let i = 0, j = 0; i < recorded.length || j < replayed.length;) {
    const a = recorded[i];
    const b = replayed[j];
    if (a && b && same(a.value, b.value) && Math.abs(a.t - b.t) <= TOLERANCE_MS) {
      was = a.value;
      is = b.value;
      i++;
      j++;
      settle(Math.max(a.t, b.t), false);
    } else if (a && (!b || a.t <= b.t)) {
      was = a.value;
      i++;
      settle(a.t, false);
    } else {
      // Too close to the end for the board's own word to have come.
      if (b!.t > end - TOLERANCE_MS) break;
      is = b!.value;
      j++;
      // Until the board says something of this pin there is nothing to compare with.
      if (was !== undefined) settle(b!.t, true);
    }
  }
  return found;
}

/** Outputs as the board told them, and inputs as it read them. */
function told(run: Run, dir: 'in' | 'out'): Pins {
  const pins: Pins = new Map();
  for (const { t, event } of run.events) if (event.type === undefined && event.dir === dir) add(pins, event.pin, t, event.value);
  return pins;
}

interface Judged {
  run: Run;
  inputs: Pins;
  recorded: Pins;
  replayed: Pins;
  /** Up to here the replay had everything the board had. Undefined when it never did. */
  sure?: number;
  reason?: Doubt;
  differences: (Difference & { proven: boolean })[];
  last: number;
  /** What the firmware was told it remembered. */
  memory?: Saved;
}

/** hole: events were lost. start: the board was already on when the recording begins. memory: it may have remembered something from before. */
export type Doubt = 'hole' | 'start' | 'memory';

/** Replays one run and says where it differs, and how far that can be trusted. */
async function judge(module: WebAssembly.Module, info: FirmwareInfo, run: Run, saved: Saved | undefined, remembers: boolean): Promise<Judged & { saved?: Saved }> {
  const played = await play(module, run, saved);
  const recorded = told(run, 'out');
  const last = run.events.at(-1)!.t;
  const outs = info.pins.filter((p) => p.dir === 'out').map((p) => p.name);
  const all = outs.flatMap((pin) => compare(pin, recorded.get(pin) ?? [], played.outputs.get(pin) ?? [], last)).sort((a, b) => a.t - b.t);
  const hole = run.holes[0];
  let sure = run.whole ? hole?.after ?? last : undefined;
  let reason: Doubt | undefined = !run.whole ? 'start' : hole && 'hole';
  const proven = (d: (typeof all)[number]) => sure !== undefined && d.t <= sure - (hole && d.alone ? TOLERANCE_MS : 0);
  // The recording does not carry what the board had in flash. When the firmware uses it, a difference may be only that.
  if (!remembers && played.saved && run.boot > 1 && all.some(proven)) {
    sure = undefined;
    reason = 'memory';
  }
  return {
    run, inputs: told(run, 'in'), recorded, replayed: played.outputs, sure, reason, last, memory: saved, saved: played.saved ?? saved,
    differences: all.map(({ alone, ...d }) => ({ ...d, proven: proven({ ...d, alone }) })),
  };
}

export interface ReplayPin {
  pin: string;
  dir: 'in' | 'out';
  signal: 'digital' | 'analog';
  ref?: string;
  /** What the board read or commanded that day. */
  recorded?: number;
  /** What this firmware commands. Outputs only. */
  replayed?: number;
  differs: boolean;
}

export interface ReplayDifference {
  pin: string;
  ref?: string;
  from: number;
  /** When both said the same again, or the last thing heard before the board went off. */
  to: number;
  recorded?: number;
  replayed?: number;
  /** False where the recording has a hole or no known start: it is shown, and proves nothing. */
  proven: boolean;
}

export interface ReplayStretch {
  from: number;
  to: number;
  proven: boolean;
  reason?: Doubt;
}

/** Times are in milliseconds since 1970. */
export interface ReplayState {
  board: string;
  device: string;
  day: string;
  firmware: string;
  version: string;
  /** The versions the board ran that day. */
  recordedVersions: string[];
  /** The replay runs what the board ran, so any difference is a fault of the simulation or of the recording. */
  sameVersion: boolean;
  from: number;
  to: number;
  /** The moment on screen. */
  at: number;
  /** unproven: there is no stretch that can be trusted, so nothing passed. */
  verdict: 'same' | 'different' | 'unproven';
  provenMs: number;
  unprovenMs: number;
  stretches: ReplayStretch[];
  /** The first ones, in order. `provenDifferences` counts all that count. */
  differences: ReplayDifference[];
  provenDifferences: number;
  pins: ReplayPin[];
  /** Whether the moment on screen is in a stretch that proves nothing, or the board was off. */
  moment: 'proven' | 'unproven' | 'off';
  events: { at: number; text: string }[];
  notes: string[];
  days: { device: string; day: string }[];
  available: string[];
}

export interface ReplayRequest {
  board: string;
  device?: string;
  day?: string;
  firmware?: string;
}

const describe = (event: DeviceEvent) => event.type === undefined ? `${event.pin} = ${event.value}`
  : event.type === 'boot' ? 'a placa ligou' : event.type === 'link' ? `rede ${event.up ? 'no ar' : 'fora'}` : `comando ${event.name} ${event.value}`;

const valueAt = (changes: Change[] | undefined, t: number) => changes?.findLast((c) => c.t <= t)?.value;

/** The day's lines, with what came before when the day begins with the board already on. */
async function gather(store: RecordingStore, all: RecordingInfo[], device: string, day: string): Promise<{ runs: Run[]; from: number }> {
  let lines: RecordingLine[] = await store.load(device, day);
  const [first] = runsOf(lines);
  if (!first) throw new ToolError(`The recording of ${device} on ${day} has no events.`, 'Essa gravação está vazia.');
  const started = (runs: Run[]) => runs.findIndex((r) => r.boot === first.boot && r.events.at(-1)!.at >= first.events[0]!.at);
  const before = all.filter((r) => r.device === device && r.day < day).map((r) => r.day);
  let runs = runsOf(lines);
  // Newest first. Stops at the boot, or where the board is already another boot.
  while (!runs[started(runs)]!.whole && started(runs) === 0 && before.length) {
    lines = [...await store.load(device, before.shift()!), ...lines];
    runs = runsOf(lines);
  }
  runs = runs.slice(started(runs));
  const [run] = runs as [Run];
  return { runs, from: run.start + run.events.find((e) => e.event.seq === first.events[0]!.event.seq)!.t };
}

const compile = async (store: FirmwareStore, name: string) => {
  const bytes = await store.load(name);
  if (bytes.byteLength > MAX_FIRMWARE_BYTES) throw new Error(`The firmware is over ${MAX_FIRMWARE_BYTES} bytes.`);
  const module = await WebAssembly.compile(bytes as BufferSource);
  return { name, module, info: new Firmware(module).info };
};

/** The firmware asked for, or the one of that kind of device, in the version it ran when there is one. */
async function choose(store: FirmwareStore, run: Run, wanted?: string) {
  const names = await store.list();
  const kind = run.hello?.kind;
  if (wanted !== undefined && (!FIRMWARE_NAME.test(wanted) || !names.includes(wanted))) {
    throw new ToolError(`There is no firmware "${wanted}". Available: ${names.join(', ') || 'none'}.`, 'Não há firmware com esse nome.');
  }
  const found = [];
  // One that cannot be loaded is no reason to refuse the others.
  for (const name of names) found.push(await compile(store, name).catch((error: Error) => ({ name, error })));
  const fit = found.flatMap((f) => ('info' in f && f.info.kind === kind ? [f] : []));
  const asked = found.find((f) => f.name === wanted);
  if (asked && 'error' in asked) throw new ToolError(`${wanted}: ${asked.error.message}`, 'Esse firmware não abre.');
  if (asked && asked.info.kind !== kind) {
    throw new ToolError(`${wanted} is for a "${asked.info.kind}", and this recording is of a "${kind}". For it: ${fit.map((f) => f.name).join(', ') || 'none'}.`, `Esse firmware não é de um ${kind}.`);
  }
  const chosen = asked ?? fit.find((f) => f.info.firmware === run.hello?.firmware) ?? fit[0];
  if (!chosen) {
    throw new ToolError(`There is no firmware for a "${kind}" to replay this on. Available: ${names.join(', ') || 'none'}. The server reads ELECTROWRIGHT_FIRMWARE_DIR.`, `Falta o firmware de ${kind ?? 'esse aparelho'} para repetir a gravação.`);
  }
  return { ...chosen, available: fit.map((f) => f.name) };
}

export class Replay {
  private at: number;

  private constructor(
    readonly board: string, private device: string, private day: string, private firmware: string, private info: FirmwareInfo,
    private judged: Judged[], private from: number, private to: number, private days: ReplayState['days'], private available: string[],
  ) {
    const found = this.differences();
    this.at = (found.find((d) => d.proven) ?? found[0])?.from ?? to;
  }

  static async start(recordings: RecordingStore, firmware: FirmwareStore, { board, device, day, firmware: name }: ReplayRequest): Promise<Replay> {
    const all = await recordings.list();
    const mine = device ? all.filter((r) => r.device === device) : all;
    const info = day ? mine.find((r) => r.day === day) : mine[0];
    if (!info) {
      const have = all.map((r) => `${r.device} ${r.day}`).slice(0, 20).join(', ') || 'none';
      throw new ToolError(`There is no recording${device ? ` of ${device}` : ''}${day ? ` on ${day}` : ''}. Recordings: ${have}.`, device && !day ? `Ainda não há gravação de ${device}.` : 'Ainda não há gravação.');
    }
    const { runs, from } = await gather(recordings, all, info.device, info.day);
    const chosen = await choose(firmware, runs.at(-1)!, name);
    const judged: Judged[] = [];
    let saved: Saved | undefined;
    let before: Judged | undefined;
    for (const run of runs) {
      // What the last boot left is known only when it was followed from end to end.
      const remembers = before !== undefined && before.run.boot === run.boot - 1 && before.sure === before.last;
      const { saved: left, ...result } = await judge(chosen.module, chosen.info, run, before?.run.boot === run.boot - 1 ? saved : undefined, remembers);
      saved = left;
      before = result;
      judged.push(result);
    }
    const last = judged.at(-1)!;
    return new Replay(board, info.device, info.day, chosen.name, chosen.info, judged, from, Math.max(from, last.run.start + last.last), all.map((r) => ({ device: r.device, day: r.day })), chosen.available);
  }

  /** In the day only: what came before it was given to the firmware just to know how the day begins. */
  private differences(): ReplayDifference[] {
    return this.judged.flatMap(({ run, differences, last }) => differences.flatMap(({ t, until, ...d }) => {
      const to = run.start + (until ?? last);
      return to < this.from ? [] : [{ ...d, from: Math.max(run.start + t, this.from), to }];
    }));
  }

  private stretches(): ReplayStretch[] {
    const found: ReplayStretch[] = [];
    const put = (from: number, to: number, proven: boolean, reason?: Doubt) => {
      const start = Math.max(from, this.from);
      if (to < start) return;
      const last = found.at(-1);
      // Alike and side by side, as a board that restarts often: one stretch.
      if (last && last.proven === proven && last.reason === reason && start - last.to < 60_000) last.to = to;
      else found.push({ from: start, to, proven, reason });
    };
    for (const { run, sure, reason, last } of this.judged) {
      const first = run.events[0]!.t;
      if (sure !== undefined) put(run.start + first, run.start + sure, true);
      if (sure === undefined || sure < last) put(run.start + (sure ?? first), run.start + last, false, reason);
    }
    return found;
  }

  /** The run going on at a moment. */
  private running(at: number): Judged | undefined {
    const judged = this.judged.findLast(({ run }) => run.start + run.events[0]!.t <= at);
    return judged && at <= judged.run.start + judged.last + TOLERANCE_MS ? judged : undefined;
  }

  seek(at: number): void {
    this.at = Math.min(Math.max(at, this.from), this.to);
  }

  state(ws: Workspace): ReplayState {
    const part = ws.parts[this.board]!;
    const ref = (pin: string) => terminalForPin(part, pin);
    const { at } = this;
    const judged = this.running(at);
    const t = judged ? at - judged.run.start : 0;
    const differences = this.differences();
    const stretches = this.stretches();
    const length = (proven: boolean) => stretches.filter((s) => s.proven === proven).reduce((sum, s) => sum + s.to - s.from, 0);
    const provenDifferences = differences.filter((d) => d.proven).length;
    const versions = [...new Set(this.judged.map(({ run }) => run.hello?.firmware ?? '?'))];
    const known = new Set(this.info.pins.map((p) => p.name));
    const strange = [...new Set(this.judged.flatMap((j) => [...j.inputs.keys(), ...j.recorded.keys()]))].filter((pin) => !known.has(pin));
    return {
      board: this.board, device: this.device, day: this.day, firmware: this.firmware, version: this.info.firmware,
      recordedVersions: versions, sameVersion: versions.every((v) => v === this.info.firmware),
      from: this.from, to: this.to, at,
      verdict: provenDifferences ? 'different' : stretches.some((s) => s.proven) ? 'same' : 'unproven',
      provenMs: length(true), unprovenMs: length(false), stretches,
      differences: differences.slice(0, MAX_LISTED).map((d) => ({ ...d, ref: ref(d.pin) })), provenDifferences,
      pins: this.info.pins.map(({ name, dir, signal }) => ({
        pin: name, dir, signal, ref: ref(name),
        recorded: valueAt((dir === 'in' ? judged?.inputs : judged?.recorded)?.get(name), t),
        replayed: dir === 'out' ? valueAt(judged?.replayed.get(name), t) : undefined,
        differs: Boolean(judged?.differences.some((d) => d.pin === name && d.t <= t && (d.until === undefined || t < d.until))),
      })),
      moment: !judged ? 'off' : judged.sure !== undefined && t <= judged.sure ? 'proven' : 'unproven',
      events: judged ? judged.run.events.slice(0, judged.run.events.findLastIndex((e) => e.t <= t) + 1).slice(-MAX_EVENTS).map((e) => ({ at: judged.run.start + e.t, text: describe(e.event) })) : [],
      notes: strange.map((pin) => `O firmware não tem o pino ${pin} da gravação.`),
      days: this.days, available: this.available,
    };
  }

  /** The recording from a boot up to `to`, judged from `from` on, with nothing in it that tells whose house it was. */
  scenario(name: string, from?: number, to = this.at): Scenario {
    const judged = this.running(to);
    if (!judged) throw new ToolError('The board was off at that moment.', 'A placa estava desligada nessa hora.');
    const { run } = judged;
    const end = to - run.start;
    if (judged.sure === undefined || end > judged.sure) {
      throw new ToolError('That stretch has a hole or no known start, so it proves nothing. Choose a moment in a proven stretch.', 'Esse trecho tem buraco ou não tem começo, então não serve de teste.');
    }
    const first = run.events[0]!.t;
    const start = from === undefined ? 0 : from - run.start - first;
    if (start < 0 || start > end - first) throw new ToolError('"from" must be in the same boot and before "to".', 'O trecho precisa começar e terminar na mesma vez em que a placa ficou ligada.');
    return {
      version: 1, name, kind: this.info.kind, from: start, to: end - first,
      ...(judged.memory?.data.length ? { memory: [...judged.memory.data] } : {}),
      events: run.events.filter((e) => e.t <= end).map(({ t, event }) => {
        const { boot: _boot, seq: _seq, ...rest } = event;
        return { ...rest, t: t - first };
      }) as Scenario['events'],
    };
  }
}

const numbering = { boot: true, seq: true } as const;
const scenarioEvent = z.union([bootEventSchema.omit(numbering), commandEventSchema.omit(numbering), linkEventSchema.omit(numbering), pinEventSchema.omit(numbering)]);
export const scenarioSchema = z.object({
  version: z.literal(1),
  name: z.string().max(60),
  /** The kind of device its firmware has to be. */
  kind: z.string().max(32),
  /** Milliseconds since the board turned on. Before `from` nothing is judged. */
  from: z.number().int().min(0),
  to: z.number().int().min(0),
  /** The bytes the board had in flash when it turned on, if any. */
  memory: z.array(z.number().int().min(0).max(255)).max(32).optional(),
  /** Inputs are given to the firmware. Outputs are what it has to command. */
  events: z.array(scenarioEvent).min(1),
});
export type Scenario = z.infer<typeof scenarioSchema>;

/** What this firmware does otherwise than the scenario wants. Nothing means it passed. */
export async function runScenario(bytes: Uint8Array, input: unknown): Promise<Difference[]> {
  const scenario = scenarioSchema.parse(input);
  const module = await WebAssembly.compile(bytes as BufferSource);
  const { info } = new Firmware(module);
  if (info.kind !== scenario.kind) throw new Error(`The scenario "${scenario.name}" is for a "${scenario.kind}", and this firmware is of a "${info.kind}".`);
  const events: TimedEvent[] = scenario.events.map((event, seq) => ({ t: event.t, at: event.t, event: { ...event, boot: 1, seq } as DeviceEvent }));
  // The end of the scenario is known to be quiet, so a command that never came is a difference up to there.
  if (events.at(-1)!.t < scenario.to) events.push({ t: scenario.to, at: scenario.to, event: { boot: 1, seq: events.length, t: scenario.to, type: 'link', up: false } });
  const { differences } = await judge(module, info, { boot: 1, start: 0, whole: true, events, holes: [] }, scenario.memory && { boot: 0, data: Uint8Array.from(scenario.memory) }, true);
  return differences.filter((d) => d.until === undefined || d.until > scenario.from).map(({ proven: _proven, ...d }) => d);
}
