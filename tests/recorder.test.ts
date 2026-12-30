import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readRecording, type DeviceEvent, type LiveDevice } from '../src/core/index.js';
import { Recorder, dayOf } from '../src/server/recorder.js';

const lamp: LiveDevice = {
  id: 'desk-lamp', status: 'ok', kind: 'desk-lamp', board: 'esp32-c3', firmware: '1.3.0', boot: 1,
  pins: [{ pin: 'D1', dir: 'out', signal: 'digital', value: 1, at: 5 }], events: [],
};
const event = (seq: number, boot = 1): DeviceEvent => ({ boot, seq, t: seq * 1000, pin: 'D1', dir: 'out', value: seq % 2 });
const local = (day: string, time = '12:00:00') => new Date(`${day}T${time}`).getTime();
const DAY_MS = 86_400_000;

const open: Recorder[] = [];
const recorderIn = (folder: string, max?: number) => {
  const recorder = new Recorder(folder, max);
  open.push(recorder);
  return recorder;
};
const temp = () => mkdtempSync(join(tmpdir(), 'ew-'));
afterEach(() => {
  open.splice(0).forEach((r) => r.close());
  vi.restoreAllMocks();
});

describe('recordings on disk', () => {
  it('are one file per device and per day, that say who was talking', async () => {
    const folder = temp();
    const recorder = recorderIn(folder);
    recorder.record(lamp, event(0), local('2026-03-03', '23:59:59'));
    recorder.record({ ...lamp, id: 'plant-pot' }, event(0), local('2026-03-03', '23:59:59'));
    recorder.record(lamp, event(1), local('2026-03-04', '00:00:01'));
    recorder.record(lamp, event(2), local('2026-03-04', '00:00:02'));
    await recorder.flush();
    expect(readdirSync(join(folder, 'recordings')).sort()).toEqual(['desk-lamp', 'plant-pot']);
    expect(readdirSync(join(folder, 'recordings/desk-lamp')).sort()).toEqual(['2026-03-03.jsonl', '2026-03-04.jsonl']);
    const second = readRecording(readFileSync(join(folder, 'recordings/desk-lamp/2026-03-04.jsonl'), 'utf8'));
    expect(second).toEqual([
      { at: local('2026-03-04', '00:00:01'), hello: { proto: 1, kind: 'desk-lamp', board: 'esp32-c3', firmware: '1.3.0', boot: 1, pins: [{ pin: 'D1', dir: 'out', signal: 'digital' }] } },
      { at: local('2026-03-04', '00:00:01'), event: event(1) },
      { at: local('2026-03-04', '00:00:02'), event: event(2) },
    ]);
    if (process.platform !== 'win32') {
      expect(statSync(join(folder, 'recordings/desk-lamp/2026-03-04.jsonl')).mode & 0o077).toBe(0);
      expect(statSync(join(folder, 'recordings/desk-lamp')).mode & 0o077).toBe(0);
    }
  });

  it('go away after 30 days, and take nothing else with them', async () => {
    const folder = temp();
    const now = Date.now();
    const ages = [0, 29, 30, 400];
    for (const device of ['desk-lamp', 'Not A Device']) {
      mkdirSync(join(folder, 'recordings', device), { recursive: true });
      for (const age of ages) writeFileSync(join(folder, 'recordings', device, `${dayOf(now - age * DAY_MS)}.jsonl`), '');
      writeFileSync(join(folder, 'recordings', device, 'notes.txt'), '');
    }
    const recorder = recorderIn(folder);
    await recorder.prune(now);
    expect(readdirSync(join(folder, 'recordings/desk-lamp')).sort()).toEqual([dayOf(now - 29 * DAY_MS), dayOf(now)].map((d) => `${d}.jsonl`).concat('notes.txt'));
    expect(readdirSync(join(folder, 'recordings/Not A Device'))).toHaveLength(5);
  });

  it('survive a restart in the middle of a write, and tell what is missing', async () => {
    const folder = temp();
    const now = Date.now();
    const first = recorderIn(folder);
    first.record(lamp, event(0), now);
    first.record(lamp, event(1), now);
    await first.flush();
    const file = join(folder, 'recordings/desk-lamp', `${dayOf(now)}.jsonl`);
    writeFileSync(file, readFileSync(file, 'utf8').slice(0, -12));
    const second = recorderIn(folder);
    second.record(lamp, event(2), now);
    expect(await second.list()).toEqual([expect.objectContaining({ device: 'desk-lamp', day: dayOf(now), events: 2, lost: 1, firmware: '1.3.0' })]);
    second.record(lamp, event(3), now);
    expect((await second.list())[0]!.events).toBe(3);
  });

  it('stop at a size, and say so once', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const recorder = recorderIn(temp(), 600);
    for (let i = 0; i < 50; i++) recorder.record(lamp, event(i), Date.now());
    await recorder.flush();
    expect((await recorder.list())[0]!.events).toBeLessThan(10);
    expect(said).toHaveBeenCalledTimes(1);
  });

  it('are asked for by name, never by path, and a scenario never replaces another', async () => {
    const folder = temp();
    const recorder = recorderIn(folder);
    writeFileSync(join(folder, '2026-03-03.jsonl'), '');
    await expect(recorder.load('..', '2026-03-03')).rejects.toThrow('no recording');
    await expect(recorder.load('desk-lamp', '../../2026-03-03')).rejects.toThrow('no recording');
    await recorder.saveScenario('evening', { a: 1 });
    await expect(recorder.saveScenario('evening', { a: 2 })).rejects.toThrow('already');
    await expect(recorder.saveScenario('../evening', {})).rejects.toThrow('Invalid');
    expect(JSON.parse(readFileSync(join(folder, 'scenarios/evening.json'), 'utf8'))).toEqual({ a: 1 });
  });
});
