import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Workspace } from '../core/index.js';

const DEFAULT_DIR = join(homedir(), '.claude-electronics-dev-kit');

/** The bench as one JSON file, so it survives a restart and is easy to read or copy. */
export class WorkspaceStore {
  readonly file: string;
  private writing: Promise<void> = Promise.resolve();
  private pending?: string;

  constructor(private dir = process.env.ELECTRONICS_KIT_DATA_DIR ?? DEFAULT_DIR) {
    this.file = join(dir, 'workspace.json');
  }

  async load(): Promise<Workspace | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    const ws = JSON.parse(raw) as Workspace;
    if (ws.version !== 1) throw new Error(`${this.file} has version ${ws.version}, this build reads version 1.`);
    return ws;
  }

  /** Writes the latest state only, through a temporary file so a crash never leaves half a bench. */
  save(ws: Workspace): Promise<void> {
    this.pending = JSON.stringify(ws, null, 2);
    this.writing = this.writing.then(async () => {
      const text = this.pending;
      if (text === undefined) return;
      this.pending = undefined;
      await mkdir(this.dir, { recursive: true });
      await writeFile(`${this.file}.tmp`, text);
      await rename(`${this.file}.tmp`, this.file);
    });
    return this.writing;
  }
}
