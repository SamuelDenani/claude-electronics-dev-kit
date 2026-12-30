/**
 * A device's WebAssembly, as built from lib/electrowright. The other side is lib/electrowright/shells/wasm.h.
 * It runs in Node and in the browser. A module that imports anything is refused, so what runs here can reach
 * neither files nor network: all it can do is answer calls.
 */

export const FIRMWARE_ABI = 1;
/** Far above any real device. A bigger file is not one of ours. */
export const MAX_FIRMWARE_BYTES = 1024 * 1024;

export interface FirmwarePin {
  name: string;
  dir: 'in' | 'out';
  signal: 'digital' | 'analog';
}

export interface FirmwareInfo {
  id: string;
  kind: string;
  board: string;
  firmware: string;
  pins: FirmwarePin[];
}

export interface Saved {
  boot: number;
  data: Uint8Array;
}

export type Effect =
  | { type: 'set'; pin: string; value: number }
  | { type: 'publish'; topic: string; payload: string; qos: number; retain: boolean }
  | { type: 'save'; saved: Saved };

type Exports = Record<string, (...args: number[]) => number> & { memory: WebAssembly.Memory };

export async function loadFirmware(bytes: Uint8Array): Promise<Firmware> {
  if (bytes.byteLength > MAX_FIRMWARE_BYTES) throw new Error(`The firmware is over ${MAX_FIRMWARE_BYTES} bytes.`);
  return new Firmware(await WebAssembly.compile(bytes as BufferSource));
}

/** One running device. Every call hands back what the device did in answer to it. */
export class Firmware {
  readonly info: FirmwareInfo;
  private wasm: Exports;

  constructor(module: WebAssembly.Module) {
    const imports = WebAssembly.Module.imports(module);
    if (imports.length) {
      throw new Error(`The firmware asks for ${imports.map((i) => `${i.module}.${i.name}`).join(', ')}. It may import nothing.`);
    }
    this.wasm = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    if (typeof this.wasm.ew_abi !== 'function') throw new Error('This WebAssembly is not an Electrowright device.');
    this.wasm.ew_init!();
    const abi = this.wasm.ew_abi();
    if (abi !== FIRMWARE_ABI) throw new Error(`The firmware speaks ABI ${abi}. This bench speaks ${FIRMWARE_ABI}: build it again.`);
    this.info = {
      id: this.text(this.wasm.ew_id!()),
      kind: this.text(this.wasm.ew_kind!()),
      board: this.text(this.wasm.ew_board!()),
      firmware: this.text(this.wasm.ew_firmware!()),
      pins: Array.from({ length: this.wasm.ew_pin_count!() }, (_, i) => ({
        name: this.text(this.wasm.ew_pin_name!(i)),
        dir: this.wasm.ew_pin_dir!(i) === 0 ? 'in' : 'out',
        signal: this.wasm.ew_pin_signal!(i) === 0 ? 'digital' : 'analog',
      })),
    };
  }

  private memory(): Uint8Array {
    return new Uint8Array(this.wasm.memory.buffer);
  }

  private text(at: number, size?: number): string {
    const memory = this.memory();
    const end = size === undefined ? memory.indexOf(0, at) : at + size;
    return new TextDecoder().decode(memory.slice(at, end));
  }

  /** Writes byte runs one after the other into the device's input buffer and returns where each starts. */
  private write(...runs: Uint8Array[]): number[] {
    const io = this.wasm.ew_io!();
    const size = this.wasm.ew_io_size!();
    let at = 0;
    return runs.map((run) => {
      if (at + run.length > size) throw new Error(`The input of ${at + run.length} bytes is over the ${size} the device takes.`);
      this.memory().set(run, io + at);
      const start = at;
      at += run.length;
      return start;
    });
  }

  private drain(): Effect[] {
    const effects: Effect[] = [];
    const w = this.wasm;
    for (let kind = w.ew_next!(); kind; kind = w.ew_next!()) {
      if (kind === 1) {
        effects.push({ type: 'set', pin: this.info.pins[w.ew_effect_pin!()]!.name, value: w.ew_effect_value!() });
      } else if (kind === 2) {
        effects.push({
          type: 'publish', topic: this.text(w.ew_effect_topic!()), payload: this.text(w.ew_effect_payload!(), w.ew_effect_length!()),
          qos: w.ew_effect_qos!(), retain: w.ew_effect_retain!() !== 0,
        });
      } else {
        const at = w.ew_saved_data!();
        effects.push({ type: 'save', saved: { boot: w.ew_saved_boot!() >>> 0, data: this.memory().slice(at, at + w.ew_saved_length!()) } });
      }
    }
    return effects;
  }

  private indexOf(pin: string): number {
    const index = this.info.pins.findIndex((p) => p.name === pin);
    if (index < 0) throw new Error(`The firmware has no pin "${pin}". Pins: ${this.info.pins.map((p) => p.name).join(', ')}.`);
    return index;
  }

  /** What the device reads or commands on a pin right now. */
  value(pin: string): number {
    return this.wasm.ew_pin_value!(this.indexOf(pin));
  }

  boot(saved: Saved | undefined, now: number): Effect[] {
    const data = saved?.data ?? new Uint8Array();
    this.write(data);
    this.wasm.ew_boot!(saved?.boot ?? 0, data.length, now);
    return this.drain();
  }

  pin(name: string, value: number, now: number): Effect[] {
    this.wasm.ew_pin!(this.indexOf(name), value, now);
    return this.drain();
  }

  command(name: string, value: string, now: number): Effect[] {
    const encode = (text: string) => new TextEncoder().encode(`${text}\0`);
    const [, at] = this.write(encode(name), encode(value));
    this.wasm.ew_command!(at!, now);
    return this.drain();
  }

  link(up: boolean, now: number): Effect[] {
    this.wasm.ew_link!(up ? 1 : 0, now);
    return this.drain();
  }

  message(topic: string, payload: string, retained: boolean, now: number): Effect[] {
    const body = new TextEncoder().encode(payload);
    const [, at] = this.write(new TextEncoder().encode(`${topic}\0`), body);
    this.wasm.ew_message!(at!, body.length, retained ? 1 : 0, now);
    return this.drain();
  }

  tick(now: number): Effect[] {
    this.wasm.ew_tick!(now);
    return this.drain();
  }

  /** An export of the product's own, for what the library does not know. Its effects come with the next call. */
  call(name: string, ...args: number[]): number {
    const own = name.startsWith('ew_') ? undefined : this.wasm[name];
    if (typeof own !== 'function') throw new Error(`The firmware has no export "${name}" of its own.`);
    return own(...args);
  }
}
