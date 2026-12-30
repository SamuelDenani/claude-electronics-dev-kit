/**
 * A test broker and a board that does not exist, to see the live mirror without hardware.
 * npx tsx scripts/fake-board.ts [port], then start the bench with ELECTROWRIGHT_MQTT_URL=mqtt://127.0.0.1:<port>.
 * Bind a NodeMCU on the bench to "desk-lamp". Ctrl+C stops both.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Aedes } from 'aedes';
import { FakeBoard } from '../tests/fake-board.js';
import { buildDevice } from './firmware.mjs';

const port = Number(process.argv[2] ?? 18830);
const built = await buildDevice(fileURLToPath(new URL('../tests/firmware/desk-lamp', import.meta.url)), mkdtempSync(join(tmpdir(), 'ew-')), { host: false });
const broker = await Aedes.createBroker();
const server = createServer(broker.handle);
await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
console.log(`Test broker  mqtt://127.0.0.1:${port}`);

const board = await FakeBoard.start(readFileSync(built.wasm), `mqtt://127.0.0.1:${port}`, { D2: 1, A0: 512 });
console.log('Board        desk-lamp. The switch D2 flips every 5 s and the light on A0 wanders.');
let step = 0;
setInterval(() => {
  step++;
  board.pin('A0', Math.round(512 + 300 * Math.sin(step / 8)));
  if (step % 10 === 0) board.pin('D2', (step / 10) % 2 ? 0 : 1);
}, 500);
