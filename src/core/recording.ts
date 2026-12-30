/**
 * What a board told, as it is kept: one line of JSON per event, one file per device and day. A recording shows the
 * routine of a house, so it stays in the data folder of the server and never goes in a repository.
 */
import { z } from 'zod';
import { bootEventSchema, commandEventSchema, helloSchema, linkEventSchema, pinEventSchema, type DeviceEvent, type Hello } from './device-protocol.js';

export const RECORDING_DAYS = 30;
/** The day of a recording, by the clock of the server. */
export const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** `at` is when the server heard it, in milliseconds since 1970. */
export interface RecordedEvent { at: number; event: DeviceEvent }
/** Who was talking from here on: which firmware and which pins. */
export interface RecordedHello { at: number; hello: Hello }
export type RecordingLine = RecordedEvent | RecordedHello;

export interface RecordingInfo {
  device: string;
  day: string;
  from: number;
  to: number;
  events: number;
  /** Events the board numbered and the server never heard. */
  lost: number;
  kind?: string;
  firmware?: string;
}

/** Where recordings are kept. The names of days and devices are all it takes, never a path. */
export interface RecordingStore {
  /** Newest day first. */
  list(): Promise<RecordingInfo[]>;
  load(device: string, day: string): Promise<RecordingLine[]>;
  /** Keeps a scenario beside the recordings. Refuses a name already taken. */
  saveScenario(name: string, scenario: unknown): Promise<void>;
}

const at = z.int().min(0);
const helloLine = z.object({ at, hello: helloSchema });
const EVENTS = { boot: bootEventSchema, command: commandEventSchema, link: linkEventSchema } as const;

function readLine(text: string): RecordingLine | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const line = value as { at?: unknown; hello?: unknown; event?: { type?: unknown } | null };
  if (line.hello !== undefined) return helloLine.safeParse(line).data;
  const type = line.event?.type;
  const schema = type === undefined ? pinEventSchema : Object.hasOwn(EVENTS, String(type)) ? EVENTS[type as keyof typeof EVENTS] : undefined;
  const event = schema?.safeParse(line.event).data;
  const time = at.safeParse(line.at).data;
  return event && time !== undefined ? { at: time, event: event as DeviceEvent } : undefined;
}

export const writeLine = (line: RecordingLine): string => `${JSON.stringify(line)}\n`;

/** A line that cannot be read, as one cut short by a power loss, is left out. Its number then shows as a hole. */
export const readRecording = (text: string): RecordingLine[] =>
  text.split('\n').flatMap((line) => (line && readLine(line)) || []);

export interface TimedEvent {
  /** Milliseconds since the board turned on. Unlike in the message, it does not go back to zero after 49 days. */
  t: number;
  at: number;
  event: DeviceEvent;
}

/** Events that never arrived, somewhere between two that did. */
export interface Hole {
  after: number;
  until: number;
  lost: number;
}

/** One stretch of the board's life, from a boot to the next, as far as it was heard. */
export interface Run {
  boot: number;
  hello?: Hello;
  /** The moment the board turned on, in milliseconds since 1970. */
  start: number;
  /** Heard from its first event. Otherwise what the board remembered when the recording begins is not known. */
  whole: boolean;
  events: TimedEvent[];
  holes: Hole[];
}

export function runsOf(lines: RecordingLine[]): Run[] {
  const runs: Run[] = [];
  let hello: Hello | undefined;
  let run: Run | undefined;
  let turns = 0;
  for (const line of lines) {
    if ('hello' in line) {
      hello = line.hello;
      continue;
    }
    const { at, event } = line;
    const last = run?.events.at(-1);
    if (!run || !last || event.boot !== run.boot) {
      turns = 0;
      run = { boot: event.boot, hello, start: at - event.t, whole: event.seq === 0, events: [{ t: event.t, at, event }], holes: [] };
      runs.push(run);
      continue;
    }
    // At least once delivery, and a server that restarted, may tell the same event twice.
    if (event.seq <= last.event.seq) continue;
    if (event.t + turns * 2 ** 32 < last.t - 2 ** 31) turns++;
    const t = event.t + turns * 2 ** 32;
    if (event.seq > last.event.seq + 1) run.holes.push({ after: last.t, until: t, lost: event.seq - last.event.seq - 1 });
    run.events.push({ t, at, event });
    // An event told late, after an outage, says nothing about the clock. The quickest one does.
    run.start = Math.min(run.start, at - t);
  }
  return runs;
}

/** What a file holds, or nothing when it has no event. */
export function infoOf(device: string, day: string, lines: RecordingLine[]): RecordingInfo | undefined {
  const runs = runsOf(lines);
  const events = runs.flatMap((r) => r.events);
  if (!events.length) return undefined;
  const hello = runs.at(-1)!.hello;
  return {
    device, day, from: events[0]!.at, to: events.at(-1)!.at, events: events.length,
    lost: runs.reduce((sum, r) => sum + r.holes.reduce((n, h) => n + h.lost, 0), 0),
    kind: hello?.kind, firmware: hello?.firmware,
  };
}
