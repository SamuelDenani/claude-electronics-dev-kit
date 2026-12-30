/**
 * The Simulado mode: the device's own logic, compiled to WebAssembly, with the parts of the bench as its hardware
 * and a clock that only moves when told. It has no network: the board is never linked, so it says nothing to
 * anyone, and a simulated relay reaches no real one. Like the live values, it is no part of the workspace.
 */
import { solve, type Level, type Solved } from './circuit.js';
import { loadFirmware, type Effect, type Firmware, type FirmwarePin } from './firmware.js';
import { ToolError, defOf } from './geometry.js';
import { terminalForPin } from './live.js';
import type { Actor, Part, Workspace } from './types.js';

/** Where the simulator may take firmware from: named files only, never an address. */
export interface FirmwareStore {
  list(): Promise<string[]>;
  load(name: string): Promise<Uint8Array>;
}

export const FIRMWARE_NAME = /^[a-z0-9-]{1,32}$/;
export const DEFAULT_FIRMWARE = 'bench';
export const MAX_STEP_MS = 3_600_000;
/** How far time goes by itself after an input, enough for a debounce to take it. */
export const SETTLE_MS = 100;
const TICK_MS = 10;
const MAX_LOG = 20;

const INPUT_KINDS = ['push-button', 'slide-switch', 'potentiometer'] as const;

export interface SimPin extends Omit<FirmwarePin, 'name'> {
  pin: string;
  value: number;
  /** The terminal of the bench, when the board has a pin of that name. */
  ref?: string;
}

export interface SimInput {
  part: string;
  kind: (typeof INPUT_KINDS)[number];
  /** Button: 1 held down. Switch: 0 side 1, 1 side 2. Potentiometer: 0 to 1 along its turn. */
  value: number;
}

export interface SimOutput {
  part: string;
  kind: 'led' | 'relay-2ch';
  /** A LED has one, a relay module one per channel. */
  on: boolean[];
}

export interface SimState {
  board: string;
  firmware: string;
  version: string;
  /** Milliseconds since the simulated board turned on. */
  now: number;
  available: string[];
  pins: SimPin[];
  inputs: SimInput[];
  outputs: SimOutput[];
  /** What the bench cannot make sense of, in the person's language. */
  notes: string[];
  /** The last changes. `by` is who moved an input: it stays out of the diary, so this is where it shows. */
  log: { t: number; text: string; by?: Actor }[];
}

export class Simulation {
  private now = 0;
  private driven = new Map<string, number>();
  private inputs: Record<string, number> = {};
  private relays: Record<string, [boolean, boolean]> = {};
  private fed = new Map<string, number>();
  private log: SimState['log'] = [];
  private solved!: Solved;
  private notes: string[] = [];

  private constructor(private firmware: Firmware, readonly board: string, readonly name: string, private available: string[]) {}

  static async start(ws: Workspace, board: Part, store: FirmwareStore, name: string): Promise<Simulation> {
    const available = await store.list();
    if (!FIRMWARE_NAME.test(name) || !available.includes(name)) {
      throw new ToolError(`There is no firmware "${name}". Available: ${available.join(', ') || 'none'}.`, 'Não há firmware com esse nome.');
    }
    const sim = new Simulation(await loadFirmware(await store.load(name)), board.id, name, available);
    sim.apply(sim.firmware.boot(undefined, 0));
    sim.sense(ws);
    return sim;
  }

  private apply(effects: Effect[]): boolean {
    let changed = false;
    for (const effect of effects) {
      // Publishing needs a link, which there is none, and what is saved ends with the session.
      if (effect.type !== 'set' || this.driven.get(effect.pin) === effect.value) continue;
      if (this.driven.has(effect.pin)) this.note(`${effect.pin} = ${effect.value}`);
      this.driven.set(effect.pin, effect.value);
      changed = true;
    }
    return changed;
  }

  private note(text: string, by?: Actor): void {
    this.log = [...this.log, { t: this.now, text, by }].slice(-MAX_LOG);
  }

  private position(part: string): number {
    return this.inputs[part] ?? 0.5;
  }

  /** What an analog input reads on a terminal: a potentiometer's position when its track has both ends powered. */
  private analog(ws: Workspace, ref: string): number {
    const pot = this.solved.node(ref).find((t) => t.endsWith('.W') && ws.parts[t.slice(0, -2)]?.kind === 'potentiometer')?.slice(0, -2);
    if (!pot) return (this.solved.level(ref) ?? 0) * 1023;
    const [a, b] = [this.solved.level(`${pot}.1`), this.solved.level(`${pot}.2`)];
    if (a === 0 && b === 1) return Math.round(this.position(pot) * 1023);
    if (a === 1 && b === 0) return Math.round((1 - this.position(pot)) * 1023);
    this.notes.push(`${ws.parts[pot]!.label} precisa de uma ponta no 3V e a outra no GND.`);
    return 0;
  }

  /** Works out the circuit and tells the firmware what changed on its inputs, until it stops answering. */
  private sense(ws: Workspace): void {
    const board = ws.parts[this.board]!;
    const refs = new Map(this.firmware.info.pins.map((p) => [p.name, terminalForPin(board, p.name)]));
    for (let round = 0; round < 8; round++) {
      this.solveAll(ws, refs);
      let changed = false;
      for (const pin of this.firmware.info.pins) {
        if (pin.dir !== 'in') continue;
        const ref = refs.get(pin.name);
        if (!ref) continue;
        const value = pin.signal === 'analog' ? this.analog(ws, ref) : this.solved.read(ref);
        if (this.fed.get(pin.name) === value) continue;
        this.fed.set(pin.name, value);
        changed = this.apply(this.firmware.pin(pin.name, value, this.now)) || changed;
      }
      if (!changed) break;
    }
    this.solveAll(ws, refs);
    for (const [name, ref] of refs) if (!ref) this.notes.push(`A placa não tem o pino ${name}.`);
    for (const nodes of this.solved.shorts) this.notes.push(`Curto entre alimentação, saída ou GND em ${nodes.find((n) => n.startsWith(`${this.board}.`)) ?? nodes[0]}.`);
  }

  /** The levels with the relays where they end up: a relay may feed the circuit that drives it. */
  private solveAll(ws: Workspace, refs: Map<string, string | undefined>): void {
    const driven = new Map<string, Level>();
    for (const pin of this.firmware.info.pins) {
      const ref = refs.get(pin.name);
      if (pin.dir === 'out' && ref) driven.set(ref, this.driven.get(pin.name) ? 1 : 0);
    }
    for (let round = 0; round < 4; round++) {
      this.notes = [];
      this.solved = solve(ws, { inputs: this.inputs, relays: this.relays, driven });
      let moved = false;
      for (const part of Object.values(ws.parts)) {
        if (part.kind !== 'relay-2ch') continue;
        // The module closes on a low input, and an input left alone is held high on it. The JD-VCC jumper is
        // taken as in place.
        const powered = this.solved.level(`${part.id}.VCC`) === 1 && this.solved.level(`${part.id}.GND`) === 0;
        const on = [1, 2].map((n) => powered && this.solved.level(`${part.id}.IN${n}`) === 0) as [boolean, boolean];
        const before = this.relays[part.id] ?? [false, false];
        if (on[0] !== before[0] || on[1] !== before[1]) moved = true;
        this.relays[part.id] = on;
      }
      if (!moved) break;
    }
  }

  private advance(ws: Workspace, ms: number): void {
    const end = this.now + ms;
    while (this.now < end) {
      this.now = Math.min(end, this.now + TICK_MS);
      if (this.apply(this.firmware.tick(this.now))) this.sense(ws);
    }
  }

  /** The bench changed: a wire came or went. */
  rewire(ws: Workspace): void {
    this.sense(ws);
  }

  set(ws: Workspace, target: string, value: number, by?: Actor): void {
    const part = ws.parts[target];
    if (!part) throw new ToolError(`There is no part "${target}".`);
    if (!INPUT_KINDS.includes(part.kind as SimInput['kind'])) {
      throw new ToolError(`${target} is not an input. Inputs are buttons, slide switches and potentiometers.`, 'Essa peça não é uma entrada.');
    }
    if (part.kind !== 'potentiometer' && value !== 0 && value !== 1) throw new ToolError(`${target} takes 0 or 1.`);
    if ((this.inputs[target] ?? (part.kind === 'potentiometer' ? 0.5 : 0)) !== value) {
      this.note(part.kind === 'push-button' ? `${target} ${value ? 'apertado' : 'solto'}` : `${target} = ${Math.round(value * 100) / 100}`, by);
    }
    this.inputs[target] = value;
    this.sense(ws);
    this.advance(ws, SETTLE_MS);
  }

  step(ws: Workspace, ms: number): void {
    this.advance(ws, ms);
  }

  state(ws: Workspace): SimState {
    const board = ws.parts[this.board]!;
    const inputs: SimInput[] = [];
    const outputs: SimOutput[] = [];
    for (const part of Object.values(ws.parts)) {
      if (INPUT_KINDS.includes(part.kind as SimInput['kind'])) {
        inputs.push({ part: part.id, kind: part.kind as SimInput['kind'], value: this.inputs[part.id] ?? (part.kind === 'potentiometer' ? 0.5 : 0) });
      } else if (part.kind === 'led') {
        outputs.push({ part: part.id, kind: 'led', on: [this.solved.level(`${part.id}.A`) === 1 && this.solved.level(`${part.id}.K`) === 0] });
      } else if (defOf(part).kind === 'relay-2ch') {
        outputs.push({ part: part.id, kind: 'relay-2ch', on: [...(this.relays[part.id] ?? [false, false])] });
      }
    }
    return {
      board: this.board, firmware: this.name, version: this.firmware.info.firmware, now: this.now, available: this.available,
      pins: this.firmware.info.pins.map(({ name, ...p }) => ({ ...p, pin: name, value: this.firmware.value(name), ref: terminalForPin(board, name) })),
      inputs, outputs, notes: [...new Set(this.notes)], log: [...this.log],
    };
  }
}
