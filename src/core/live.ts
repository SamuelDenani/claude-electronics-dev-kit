/**
 * What boards say, kept apart from the bench: it is never part of the workspace, so it is not undone, saved or
 * told in the diary. It runs in Node and in the browser and has no clock of its own.
 */
import { DEVICE_ID, parseMessage, type DeviceEvent, type Hello } from './device-protocol.js';
import { defOf } from './geometry.js';
import type { Part, Workspace } from './types.js';

/** Without news for this long, a reading is shown faded, with the time it was taken. */
export const STALE_MS = 30_000;
const MAX_DEVICES = 64;
const MAX_EVENTS = 20;

export interface LivePin {
  pin: string;
  /** For "out", the value is what the board commanded, not a measurement. */
  dir: 'in' | 'out';
  signal: 'digital' | 'analog';
  value?: number;
  /** When the server heard it, in milliseconds since 1970. */
  at?: number;
}

export interface LiveEvent {
  at: number;
  seq: number;
  text: string;
}

export interface LiveDevice {
  id: string;
  /** unseen: no hello yet. refused: its hello was not accepted, so nothing else from it is. */
  status: 'unseen' | 'ok' | 'refused';
  reason?: string;
  /** From home/<id>/availability. Missing when the board never said. */
  online?: boolean;
  kind?: string;
  board?: string;
  firmware?: string;
  boot?: number;
  /** The last message the board sent while we were listening. A retained one does not count. */
  heardAt?: number;
  /** Events of this boot that never arrived, and when the last loss was noticed. */
  gap?: { lost: number; at: number };
  pins: LivePin[];
  events: LiveEvent[];
}

export interface LiveState {
  /** The server's clock when this was sent. */
  now: number;
  broker: 'none' | 'connecting' | 'up' | 'down';
  devices: LiveDevice[];
}

interface Tracked extends LiveDevice {
  /** The last `seq` taken in this boot. */
  seq?: number;
}

const AVAILABILITY = /^home\/([^/]+)\/availability$/;

export class LiveTracker {
  private devices = new Map<string, Tracked>();

  /** `onEvent` hears each event once, in order, after the device took it. */
  constructor(private onEvent?: (device: LiveDevice, event: DeviceEvent, at: number) => void) {}

  private device(id: string): Tracked | undefined {
    let device = this.devices.get(id);
    if (!device && this.devices.size < MAX_DEVICES) {
      device = { id, status: 'unseen', pins: [], events: [] };
      this.devices.set(id, device);
    }
    return device;
  }

  /** Takes one MQTT message. Says whether anything changed. */
  receive(topic: string, payload: Uint8Array, retained: boolean, now: number): boolean {
    const availability = AVAILABILITY.exec(topic);
    if (availability) {
      const id = availability[1]!;
      const word = new TextDecoder().decode(payload.subarray(0, 16)).trim().toLowerCase();
      // A plain device of the house says this too. It only counts for one that speaks the protocol.
      const device = DEVICE_ID.test(id) && (word === 'online' || word === 'offline') ? this.device(id) : undefined;
      if (!device) return false;
      const online = word === 'online';
      if (device.online === online) return false;
      device.online = online;
      return true;
    }
    const parsed = parseMessage(topic, payload);
    const [, id = '', kind] = /^ew\/([^/]+)\/(.+)$/.exec(topic) ?? [];
    if (!parsed.ok) {
      if (kind !== 'hello' || !DEVICE_ID.test(id)) return false;
      const device = this.device(id);
      if (!device) return false;
      Object.assign(device, { status: 'refused', reason: parsed.error, pins: [], events: [], gap: undefined, seq: undefined, boot: undefined });
      return true;
    }
    const { message } = parsed;
    if (message.type !== 'hello' && message.type !== 'event' && message.type !== 'live') return false;
    const device = this.device(message.id);
    if (!device) return false;
    if (message.type === 'hello') {
      this.hello(device, message.body, retained, now);
      return true;
    }
    if (device.status !== 'ok') return false;
    if (message.type === 'event') return this.event(device, message.body, now);
    if (message.body.boot !== device.boot) return false;
    device.heardAt = now;
    for (const sample of message.body.samples) {
      const pin = device.pins.find((p) => p.pin === sample.pin);
      if (pin) Object.assign(pin, { value: sample.value, at: now });
    }
    return true;
  }

  private restart(device: Tracked, boot: number): void {
    device.boot = boot;
    device.gap = undefined;
    device.events = [];
    for (const pin of device.pins) {
      delete pin.value;
      delete pin.at;
    }
  }

  private hello(device: Tracked, hello: Hello, retained: boolean, now: number): void {
    const before = device.boot;
    const pins = hello.pins.map((p) => ({ ...device.pins.find((old) => old.pin === p.pin), ...p }));
    Object.assign(device, { status: 'ok', reason: undefined, kind: hello.kind, board: hello.board, firmware: hello.firmware, pins });
    if (!retained) {
      device.heardAt = now;
      device.online = true;
    }
    if (hello.boot === before) return;
    // A retained hello can be older than what was already heard. A live one with a lower count is a board whose
    // flash was erased.
    if (retained && before !== undefined && hello.boot < before) return;
    this.restart(device, hello.boot);
    // Watching the board through its reboot, its events are expected from the first one.
    device.seq = before !== undefined && !retained ? -1 : undefined;
  }

  private event(device: Tracked, event: DeviceEvent, now: number): boolean {
    if (device.boot !== undefined && event.boot < device.boot) return false;
    if (event.boot !== device.boot) {
      const watched = device.boot !== undefined;
      this.restart(device, event.boot);
      device.seq = watched ? -1 : undefined;
    }
    // At least once delivery: the same event may come twice.
    if (device.seq !== undefined && event.seq <= device.seq) return false;
    if (device.seq !== undefined && event.seq > device.seq + 1) {
      device.gap = { lost: (device.gap?.lost ?? 0) + event.seq - device.seq - 1, at: now };
    }
    device.seq = event.seq;
    device.heardAt = now;
    this.onEvent?.(device, event, now);
    if (event.type === undefined) {
      const pin = device.pins.find((p) => p.pin === event.pin);
      if (pin) Object.assign(pin, { value: event.value, at: now });
      return true;
    }
    const text = event.type === 'boot' ? 'boot' : event.type === 'link' ? `link ${event.up ? 'up' : 'down'}` : `command ${event.name} ${event.value}`;
    device.events = [...device.events, { at: now, seq: event.seq, text }].slice(-MAX_EVENTS);
    return true;
  }

  state(broker: LiveState['broker'], now: number): LiveState {
    return { now, broker, devices: [...this.devices.values()].map(({ seq: _seq, ...device }) => structuredClone(device)) };
  }
}

/** The boards of the bench that a real device was bound to. */
export const boundParts = (ws: Workspace): Part[] => Object.values(ws.parts).filter((p) => p.device);

/** Where a pin the board names is on the part: by terminal id, or by the label printed beside it. */
export function terminalForPin(part: Part, pin: string): string | undefined {
  const { terminals } = defOf(part);
  const terminal = terminals.find((t) => t.id === pin) ?? terminals.find((t) => t.label === pin);
  return terminal && `${part.id}.${terminal.id}`;
}

export interface Reading extends LivePin {
  /** The terminal of the bench, when the part has a pin of that name. */
  ref?: string;
  /** No news from the board for too long, or it said it went away. */
  stale: boolean;
  /** Events were lost after this value was taken, so the pin may have changed unseen. */
  uncertain: boolean;
}

export interface BoundBoard {
  part: string;
  device: string;
  status: LiveDevice['status'];
  reason?: string;
  online?: boolean;
  firmware?: string;
  stale: boolean;
  heardAt?: number;
  gap?: LiveDevice['gap'];
  events: LiveEvent[];
  pins: Reading[];
}

/** The live state seen from the bench, with `now` on the server's clock. */
export function boundBoards(ws: Workspace, state: LiveState, now = state.now): BoundBoard[] {
  return boundParts(ws).map((part) => {
    const device = state.devices.find((d) => d.id === part.device);
    const stale = !device || device.online === false || device.heardAt === undefined || now - device.heardAt > STALE_MS;
    return {
      part: part.id, device: part.device!, status: device?.status ?? 'unseen', reason: device?.reason, online: device?.online,
      firmware: device?.firmware, stale, heardAt: device?.heardAt, gap: device?.gap, events: device?.events ?? [],
      pins: (device?.pins ?? []).map((pin) => ({
        ...pin, ref: terminalForPin(part, pin.pin), stale,
        uncertain: pin.at !== undefined && device!.gap !== undefined && pin.at < device!.gap.at,
      })),
    };
  });
}
