/** The firmware that ships, carried inside the page: the demo has no server to read it from. */
import bench from '../../../lib/electrowright/prebuilt/bench.wasm?url&inline';
import ledButton from '../../../lib/electrowright/prebuilt/led-button.wasm?url&inline';
import type { FirmwareStore } from '../../core/index.js';

const FILES: Record<string, string> = { bench, 'led-button': ledButton };

export const bundledFirmware: FirmwareStore = {
  list: async () => Object.keys(FILES),
  load: async (name) => Uint8Array.from(atob(FILES[name]!.split(',')[1]!), (c) => c.charCodeAt(0)),
};
