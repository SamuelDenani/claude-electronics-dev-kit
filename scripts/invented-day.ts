/**
 * Two invented days of a porch light that does not exist, to see the Replay mode without hardware.
 * npx tsx scripts/invented-day.ts <empty folder>, then start the bench with the two variables it prints.
 */
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LiveTracker } from '../src/core/index.js';
import { Recorder } from '../src/server/recorder.js';
import { liveOneBoot, porchSteps } from '../tests/invented-day.js';
import { buildDevice } from './firmware.mjs';

const folder = resolve(process.argv[2] ?? '');
mkdirSync(folder, { recursive: true });
// Never among real recordings.
if (!process.argv[2] || readdirSync(folder).length) {
  console.error('Give an empty folder: npx tsx scripts/invented-day.ts /tmp/porch');
  process.exit(1);
}
const source = (name: string) => fileURLToPath(new URL(`../tests/firmware/${name}`, import.meta.url));
const [light] = await Promise.all(['porch-light', 'porch-light-slow'].map((name) => buildDevice(source(name), join(folder, 'firmware'), { host: false })));
const module = await WebAssembly.compile(readFileSync(light!.wasm));

const HOUR = 3_600_000;
const midnight = new Date();
midnight.setHours(0, 0, 0, 0);
const start = midnight.getTime() - 41 * HOUR;
const recorder = new Recorder(folder);
const tracker = new LiveTracker((device, event, at) => recorder.record(device, event, at));
const days = [
  ...liveOneBoot(module, porchSteps(26 * HOUR, 1), 26 * HOUR, { start }),
  ...liveOneBoot(module, porchSteps(14.5 * HOUR, 2), 14.5 * HOUR, { start: start + 26.4 * HOUR, boots: 1, seed: 8 }),
];
// One message in the evening of the last day is eaten, so there is a hole to see.
const eaten = days.findIndex((m) => m.at > midnight.getTime() - 5 * HOUR && m.topic.endsWith('/event'));
for (const [i, { topic, payload, at }] of days.entries()) if (i !== eaten) tracker.receive(topic, new TextEncoder().encode(payload), false, at);
await recorder.flush();
recorder.close();
console.log(`ELECTROWRIGHT_DATA_DIR=${folder} ELECTROWRIGHT_FIRMWARE_DIR=${join(folder, 'firmware')} npm start`);
