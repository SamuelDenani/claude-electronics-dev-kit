// Builds every device in the given folders, for WebAssembly and for this computer, with Zig.
// node scripts/firmware.mjs [out-dir] [folder ...]
// node scripts/firmware.mjs --prebuilt   writes the .wasm of the examples that the bench ships with
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

export const ZIG_VERSION = '0.17.1';
const root = fileURLToPath(new URL('..', import.meta.url));
const library = join(root, 'lib/electrowright');

/** The ZIG variable, "zig" on the path, or the "ziglang" package of Python. */
export function findZig() {
  const candidates = process.env.ZIG ? [[process.env.ZIG]] : [['zig'], ['python3', '-m', 'ziglang']];
  for (const [command, ...args] of candidates) {
    try {
      const version = execFileSync(command, [...args, 'version'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      return { command, args, version };
    } catch { /* try the next one */ }
  }
  throw new Error(`Zig is missing. Install ${ZIG_VERSION} with "pip install ziglang==${ZIG_VERSION}", or point ZIG at it.`);
}

const FLAGS = [
  '-std=c++17', '-Os', '-fno-exceptions', '-fno-rtti', '-fno-threadsafe-statics', '-ffp-contract=off',
  '-Wall', '-Wextra', '-Werror', '-nostdlib++',
  '-I', join(library, 'src'), '-I', join(library, 'shells'),
];
const WASM = ['-target', 'wasm32-freestanding', '-Wl,--no-entry', '-Wl,--strip-all', '-Wl,-z,stack-size=8192'];

export const sources = () => readdirSync(join(library, 'src')).filter((f) => f.endsWith('.cpp')).map((f) => join(library, 'src', f));

/** A device is a folder with a main.cpp. Its name is the folder's. */
export const devicesIn = (folder) => readdirSync(folder, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(folder, entry.name, 'main.cpp')))
  .map((entry) => join(folder, entry.name));

/** Writes <out>/<name>.wasm and, unless `host` is false, the program <out>/<name>. */
export async function buildDevice(folder, out, { host = true } = {}) {
  const zig = findZig();
  mkdirSync(out, { recursive: true });
  const name = basename(folder);
  const compile = (extra, output) => promisify(execFile)(
    zig.command,
    [...zig.args, 'c++', ...FLAGS, ...extra, '-I', folder, '-o', output, join(folder, 'main.cpp'), ...sources()],
    // Paths are given from the root, so the same source builds to the same bytes anywhere.
    { cwd: root },
  );
  const wasm = join(out, `${name}.wasm`);
  const program = host ? join(out, name) : undefined;
  await Promise.all([compile(WASM, wasm), ...(program ? [compile([], program)] : [])]);
  return { name, wasm, program };
}

export const EXAMPLES = join(library, 'examples');
/** Kept in the repository, so simulating needs no compiler. A test builds them again and compares. */
export const PREBUILT = join(library, 'prebuilt');

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const prebuilt = process.argv[2] === '--prebuilt';
  const [out = join(root, 'build/firmware'), ...folders] = prebuilt ? [PREBUILT] : process.argv.slice(2);
  for (const folder of folders.length ? folders : devicesIn(EXAMPLES)) {
    const built = await buildDevice(folder, out, { host: !prebuilt });
    console.log(`${built.name}: ${built.wasm}`);
  }
}
