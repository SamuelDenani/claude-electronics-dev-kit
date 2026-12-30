import { appendFile, mkdir, readFile, readdir, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DAY, DEVICE_ID, RECORDING_DAYS, ToolError, infoOf, readRecording, writeLine,
  type DeviceEvent, type Hello, type LiveDevice, type RecordingInfo, type RecordingLine, type RecordingStore,
} from '../core/index.js';

/** Far above a talkative board's day. Past it the day stops being recorded, which shows as a hole. */
const MAX_BYTES = 64 * 1024 * 1024;
const PRUNE_EVERY_MS = 3_600_000;
const SCENARIO_NAME = /^[a-z0-9-]{1,40}$/;

const two = (n: number) => String(n).padStart(2, '0');
/** By the server's own clock and time zone. */
export function dayOf(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
/** Today and the 29 days before it stay. */
function oldestKept(now: number): string {
  const date = new Date(now);
  date.setDate(date.getDate() - RECORDING_DAYS + 1);
  return dayOf(date.getTime());
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/**
 * Keeps what the boards tell in recordings/<device>/<day>.jsonl. It shows when people are home, so only the person who
 * runs the server can read the files, and nothing here ever sends them anywhere.
 */
export class Recorder implements RecordingStore {
  private folder: string;
  private scenarios: string;
  private tail: Promise<void> = Promise.resolve();
  /** The file each device is writing to, and the last hello in it. */
  private open = new Map<string, { day: string; hello: string; size?: number }>();
  private read = new Map<string, { stamp: string; info?: RecordingInfo }>();
  private timer: ReturnType<typeof setInterval>;
  private lastError = '';

  constructor(dataDir: string, private maxBytes = MAX_BYTES) {
    this.folder = join(dataDir, 'recordings');
    this.scenarios = join(dataDir, 'scenarios');
    void this.prune();
    this.timer = setInterval(() => void this.prune(), PRUNE_EVERY_MS);
    this.timer.unref();
  }

  /** Never throws and never waits: a full disk must not stop the mirror. */
  record(device: LiveDevice, event: DeviceEvent, at: number): void {
    const { id, kind, board, firmware, pins } = device;
    const day = dayOf(at);
    let file = this.open.get(id);
    if (file?.day !== day) this.open.set(id, file = { day, hello: '' });
    let text = '';
    if (kind !== undefined && board !== undefined && firmware !== undefined) {
      const hello: Hello = { proto: 1, kind, board, firmware, boot: event.boot, pins: pins.map(({ pin, dir, signal }) => ({ pin, dir, signal })) };
      if (JSON.stringify(hello) !== file.hello) {
        file.hello = JSON.stringify(hello);
        text += writeLine({ at, hello });
      }
    }
    text += writeLine({ at, event });
    const target = file;
    this.tail = this.tail.then(() => this.append(id, target, text)).catch((error: Error) => {
      // Said once for each kind of trouble, not once per event.
      if (error.message !== this.lastError) console.error(`Could not record ${id}: ${error.message}`);
      this.lastError = error.message;
    });
  }

  private async append(id: string, file: { day: string; size?: number }, text: string): Promise<void> {
    const folder = join(this.folder, id);
    const path = join(folder, `${file.day}.jsonl`);
    if (file.size === undefined) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      file.size = await stat(path).then((s) => s.size, (error) => { if (missing(error)) return 0; throw error; });
      // The last write of a server that was cut off may have no end.
      if (file.size) text = `\n${text}`;
    }
    if (file.size + text.length > this.maxBytes) throw new Error(`${file.day} is over ${this.maxBytes} bytes, so the rest of the day is not kept.`);
    await appendFile(path, text, { mode: 0o600 });
    file.size += Buffer.byteLength(text);
  }

  private async files(): Promise<{ device: string; day: string; path: string }[]> {
    const found: { device: string; day: string; path: string }[] = [];
    for (const device of await readdir(this.folder).catch(() => [])) {
      if (!DEVICE_ID.test(device)) continue;
      for (const name of await readdir(join(this.folder, device)).catch(() => [])) {
        const day = name.replace(/\.jsonl$/, '');
        if (day !== name && DAY.test(day)) found.push({ device, day, path: join(this.folder, device, name) });
      }
    }
    return found;
  }

  /** Drops the days that are too old, and nothing but files this class writes. */
  async prune(now = Date.now()): Promise<void> {
    const oldest = oldestKept(now);
    for (const { device, day, path } of await this.files()) {
      if (day >= oldest) continue;
      await rm(path, { force: true }).catch((error: Error) => console.error(`Could not drop ${device} ${day}: ${error.message}`));
      this.read.delete(path);
      // Only goes when it is empty.
      await rmdir(join(this.folder, device)).catch(() => {});
    }
  }

  async list(): Promise<RecordingInfo[]> {
    await this.tail;
    const oldest = oldestKept(Date.now());
    const infos: RecordingInfo[] = [];
    for (const { device, day, path } of await this.files()) {
      if (day < oldest) continue;
      const { size, mtimeMs } = await stat(path);
      const stamp = `${size} ${mtimeMs}`;
      let known = this.read.get(path);
      if (known?.stamp !== stamp) {
        known = { stamp, info: infoOf(device, day, readRecording(await readFile(path, 'utf8'))) };
        this.read.set(path, known);
      }
      if (known.info) infos.push(known.info);
    }
    return infos.sort((a, b) => b.day.localeCompare(a.day) || b.to - a.to);
  }

  async load(device: string, day: string): Promise<RecordingLine[]> {
    if (!DEVICE_ID.test(device) || !DAY.test(day)) throw new ToolError(`There is no recording of "${device}" on "${day}".`);
    await this.tail;
    return readRecording(await readFile(join(this.folder, device, `${day}.jsonl`), 'utf8'));
  }

  async saveScenario(name: string, scenario: unknown): Promise<void> {
    if (!SCENARIO_NAME.test(name)) throw new ToolError(`Invalid scenario name "${name}".`);
    await mkdir(this.scenarios, { recursive: true, mode: 0o700 });
    await writeFile(join(this.scenarios, `${name}.json`), `${JSON.stringify(scenario, null, 1)}\n`, { flag: 'wx', mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw new ToolError(`There is already a scenario "${name}". Choose another name.`, 'Já há um cenário com esse nome.');
      throw error;
    });
  }

  /** What was heard so far is on disk. */
  async flush(): Promise<void> {
    await this.tail;
  }

  close(): void {
    clearInterval(this.timer);
  }
}
