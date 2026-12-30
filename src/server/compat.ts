import { cp, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** What the product was called before it was Electrowright, still honoured where people's setups and data carry it. */
export const env = (name: 'PORT' | 'OPEN' | 'DATA_DIR' | 'REMOTE_ORIGIN' | 'MQTT_URL' | 'MQTT_USERNAME' | 'MQTT_PASSWORD' | 'FIRMWARE_DIR'): string | undefined =>
  process.env[`ELECTROWRIGHT_${name}`] ?? process.env[`ELECTRONICS_KIT_${name}`];

export const OLD_DATA_DIR = '.claude-electronics-dev-kit';

const exists = (path: string) => stat(path).then(() => true, (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return false;
  throw error;
});

/**
 * Brings the old data folder over by copying it, so the old one stays as a way back. `projects` goes last and whole:
 * until it is there the copy counts as not done and is made again, and once it is there nothing is copied ever again.
 */
export async function adoptOldData(from: string, to: string): Promise<boolean> {
  if (await exists(join(to, 'projects')) || !await exists(from)) return false;
  await mkdir(to, { recursive: true });
  // Nothing already in the new folder is replaced: a shell may be writing the server's log there right now.
  const options = { recursive: true, preserveTimestamps: true, force: false };
  const entries = await readdir(from);
  for (const entry of entries.filter((name) => name !== 'projects')) await cp(join(from, entry), join(to, entry), options);
  if (entries.includes('projects')) {
    const staging = join(to, 'projects.tmp');
    await rm(staging, { recursive: true, force: true });
    await cp(join(from, 'projects'), staging, options);
    await rename(staging, join(to, 'projects'));
  }
  return true;
}
