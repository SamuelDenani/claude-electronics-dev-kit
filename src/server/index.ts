import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POTENTIOMETER_SCRIPT, playScript } from '../core/index.js';
import { createKitServer } from './app.js';
import { OLD_DATA_DIR, adoptOldData, env } from './compat.js';
import { PREBUILT_FIRMWARE, folderStore } from './firmware-store.js';
import { ProjectLibrary } from './library.js';
import { Recorder } from './recorder.js';

const port = Number(env('PORT') ?? 4747);
const webDir = fileURLToPath(new URL('../../dist/web', import.meta.url));
const dataDir = env('DATA_DIR') ?? join(homedir(), '.electrowright');
// A folder named by hand is used as it is.
if (!env('DATA_DIR') && await adoptOldData(join(homedir(), OLD_DATA_DIR), dataDir)) console.log(`Copied ~/${OLD_DATA_DIR} to ${dataDir}. The old folder was left as it was.`);
const { library, ws: saved, seeded } = await ProjectLibrary.open(dataDir);

/** The system's own "open this address", which uses the person's default browser. */
function openBench(): void {
  const url = `http://127.0.0.1:${port}`;
  const [command, args] = process.platform === 'darwin' ? ['open', [url]] as const
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] as const : ['xdg-open', [url]] as const;
  spawn(command, args, { stdio: 'ignore', detached: true })
    .on('error', (error) => console.error(`Could not open the browser: ${error.message}. The bench is at ${url}.`))
    .unref();
}

const brokerUrl = env('MQTT_URL');
const { http, engine } = createKitServer(saved, {
  broker: brokerUrl ? { url: brokerUrl, username: env('MQTT_USERNAME'), password: env('MQTT_PASSWORD') } : undefined,
  firmware: folderStore([PREBUILT_FIRMWARE, env('FIRMWARE_DIR')]),
  recorder: new Recorder(dataDir),
  library,
  webDir: existsSync(webDir) ? webDir : undefined,
  remoteOrigin: env('REMOTE_ORIGIN'),
  openBench: env('OPEN') === '0' || !existsSync(webDir) ? undefined : openBench,
  onChange: (ws) => void library.save(ws).catch((error: Error) => console.error(`Could not save the bench: ${error.message}`)),
});
if (seeded) await playScript((tool, input, actor) => engine.call(tool, input, actor), POTENTIOMETER_SCRIPT);

http.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is taken. Set ELECTROWRIGHT_PORT to another one.` : error.message);
  process.exit(1);
});
http.listen(port, '127.0.0.1', () => {
  console.log(`Bench    http://127.0.0.1:${port}`);
  console.log(`MCP      claude mcp add --transport http electronics http://127.0.0.1:${port}/mcp`);
  // Only the address: a password may be in the URL.
  if (brokerUrl) console.log(`Broker   ${new URL(brokerUrl).host}`);
  console.log(`Saved in ${dataDir}`);
});
