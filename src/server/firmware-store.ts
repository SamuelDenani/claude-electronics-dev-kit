import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_FIRMWARE, FIRMWARE_NAME, MAX_FIRMWARE_BYTES, ToolError, type FirmwareStore } from '../core/index.js';

/** The firmware that ships with the bench. */
export const PREBUILT_FIRMWARE = fileURLToPath(new URL('../../lib/electrowright/prebuilt', import.meta.url));

/**
 * Local folders of .wasm files, taken by name. A later folder wins, so a build of your own replaces the one that
 * ships. Signed manifests, for firmware that comes from elsewhere, are a later step.
 */
export function folderStore(folders: (string | undefined)[]): FirmwareStore {
  const find = async () => {
    const found = new Map<string, string>();
    for (const folder of folders) {
      if (!folder) continue;
      for (const file of await readdir(folder).catch(() => [])) {
        const name = file.replace(/\.wasm$/, '');
        if (name !== file && FIRMWARE_NAME.test(name)) found.set(name, join(folder, file));
      }
    }
    return found;
  };
  return {
    list: async () => [...(await find()).keys()].sort((a, b) => Number(b === DEFAULT_FIRMWARE) - Number(a === DEFAULT_FIRMWARE) || a.localeCompare(b)),
    load: async (name) => {
      const path = (await find()).get(name);
      if (!path) throw new ToolError(`There is no firmware "${name}".`, 'Não há firmware com esse nome.');
      if ((await stat(path)).size > MAX_FIRMWARE_BYTES) throw new ToolError(`${name}.wasm is over ${MAX_FIRMWARE_BYTES} bytes.`);
      return readFile(path);
    },
  };
}
