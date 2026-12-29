import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Engine, POTENTIOMETER_SCRIPT, playScript, type Shelf, type Workspace } from '../src/core/index.js';
import { adoptOldData, env } from '../src/server/compat.js';
import { ProjectLibrary } from '../src/server/library.js';
import { store, stored } from '../src/web/client/storage.js';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function bench(dir: string) {
  const { library, ws } = await ProjectLibrary.open(dir);
  const engine = new Engine(ws, library);
  engine.subscribe((_event, next) => void library.save(next));
  const call = (tool: string, input: unknown = {}) => engine.call(tool, input, 'human');
  return { engine, call, flush: () => library.save(engine.workspace) };
}

/** Every file under a folder with its bytes. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files[path.slice(dir.length + 1)] = await readFile(path, 'utf8');
  }
  return files;
}

const folders = async () => {
  const home = await mkdtemp(join(tmpdir(), 'kit-'));
  return { from: join(home, 'old'), to: join(home, 'new') };
};

/** A saved project with a version and a diary, under the old folder. */
async function oldBench(from: string): Promise<Workspace> {
  const old = await bench(from);
  await playScript((tool, input) => old.call(tool, input), POTENTIOMETER_SCRIPT);
  await old.call('add_note', { text: '[A0](board1.A0) é analógica' });
  await old.call('rename_project', { name: 'Ventilador' });
  await old.call('save_version', { note: 'antes do relé' });
  await old.flush();
  return structuredClone(old.engine.workspace);
}

describe('data folder from before the rename', () => {
  it('is copied whole and opens with its versions and diary', async () => {
    const { from, to } = await folders();
    const before = await oldBench(from);
    const files = await snapshot(from);

    expect(await adoptOldData(from, to)).toBe(true);
    expect(await snapshot(to)).toEqual(files);
    const next = await bench(to);
    const shelf = (await next.call('list_projects')).data as Shelf;
    expect(shelf.current.name).toBe('Ventilador');
    expect(shelf.versions.map((v) => v.note)).toEqual(['antes do relé']);
    expect(next.engine.workspace.feed).toEqual(before.feed);
    expect(await snapshot(from)).toEqual(files);
  });

  it('is not copied again over work done since', async () => {
    const { from, to } = await folders();
    await oldBench(from);
    await adoptOldData(from, to);
    const next = await bench(to);
    await next.call('rename_project', { name: 'Novo nome' });
    await next.flush();
    const files = await snapshot(to);

    expect(await adoptOldData(from, to)).toBe(false);
    expect(await snapshot(to)).toEqual(files);
  });

  it('is copied into a new folder that only holds a log, or a copy cut short', async () => {
    const { from, to } = await folders();
    await oldBench(from);
    await writeFile(join(from, 'server.log'), 'old log');
    await mkdir(join(to, 'projects.tmp', 'half'), { recursive: true });
    await writeFile(join(to, 'server.log'), 'log');

    expect(await adoptOldData(from, to)).toBe(true);
    expect(await snapshot(to)).toEqual({ ...await snapshot(from), 'server.log': 'log' });
  });

  it('brings a bench saved before there were projects', async () => {
    const { from, to } = await folders();
    const before = await oldBench(await mkdtemp(join(tmpdir(), 'kit-')));
    await mkdir(from);
    await writeFile(join(from, 'workspace.json'), JSON.stringify(before));

    await adoptOldData(from, to);
    expect((await bench(to)).engine.workspace.parts).toEqual(before.parts);
  });

  it('does nothing for someone who never had it', async () => {
    const { from, to } = await folders();
    expect(await adoptOldData(from, to)).toBe(false);
    await expect(readdir(to)).rejects.toThrow();
  });
});

describe('names from before the rename', () => {
  it('accepts the old variables, with the new ones first', () => {
    vi.stubEnv('ELECTRONICS_KIT_REMOTE_ORIGIN', 'https://old.example');
    expect(env('REMOTE_ORIGIN')).toBe('https://old.example');
    vi.stubEnv('ELECTROWRIGHT_REMOTE_ORIGIN', 'https://new.example');
    expect(env('REMOTE_ORIGIN')).toBe('https://new.example');
  });

  it('reads the old browser keys until the new ones exist, and keeps them', () => {
    const kept = new Map([['claude-electronics-dev-kit:controls', 'hidden']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
    expect(stored('controls')).toBe('hidden');
    store('controls', 'shown');
    expect(stored('controls')).toBe('shown');
    expect(kept.get('claude-electronics-dev-kit:controls')).toBe('hidden');
    expect(stored('workspace')).toBeNull();
  });
});
