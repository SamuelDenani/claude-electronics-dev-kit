import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POTENTIOMETER_SCRIPT, playScript } from '../core/index.js';
import { createKitServer } from './app.js';
import { ProjectLibrary } from './library.js';

const port = Number(process.env.ELECTRONICS_KIT_PORT ?? 4747);
const webDir = fileURLToPath(new URL('../../dist/web', import.meta.url));
const dataDir = process.env.ELECTRONICS_KIT_DATA_DIR ?? join(homedir(), '.claude-electronics-dev-kit');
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

const { http, engine } = createKitServer(saved, {
  library,
  webDir: existsSync(webDir) ? webDir : undefined,
  remoteOrigin: process.env.ELECTRONICS_KIT_REMOTE_ORIGIN,
  openBench: process.env.ELECTRONICS_KIT_OPEN === '0' || !existsSync(webDir) ? undefined : openBench,
  onChange: (ws) => void library.save(ws).catch((error: Error) => console.error(`Could not save the bench: ${error.message}`)),
});
if (seeded) await playScript((tool, input, actor) => engine.call(tool, input, actor), POTENTIOMETER_SCRIPT);

http.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is taken. Set ELECTRONICS_KIT_PORT to another one.` : error.message);
  process.exit(1);
});
http.listen(port, '127.0.0.1', () => {
  console.log(`Bench    http://127.0.0.1:${port}`);
  console.log(`MCP      claude mcp add --transport http electronics http://127.0.0.1:${port}/mcp`);
  console.log(`Saved in ${dataDir}`);
});
