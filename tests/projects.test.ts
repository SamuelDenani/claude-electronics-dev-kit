import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { Engine, POTENTIOMETER_SCRIPT, emptyWorkspace, playScript, type Shelf, type Workspace } from '../src/core/index.js';
import { createKitServer } from '../src/server/app.js';
import { ProjectLibrary } from '../src/server/library.js';
import type { ServerMessage } from '../src/server/protocol.js';

const folder = () => mkdtemp(join(tmpdir(), 'kit-'));

/** The engine over real files, saving after every call the way the server does. */
async function bench(dir?: string) {
  dir ??= await folder();
  const { library, ws } = await ProjectLibrary.open(dir);
  const engine = new Engine(ws, library);
  engine.subscribe((_event, next) => void library.save(next));
  const call = (tool: string, input: unknown = {}) => engine.call(tool, input, 'human');
  const shelf = async () => (await call('list_projects')).data as Shelf;
  const idOf = async (name: string) => (await shelf()).projects.find((p) => p.name === name)!.id;
  /** Waits for the saves still on their way to the disk. */
  const flush = () => library.save(engine.workspace);
  return { dir, library, engine, call, shelf, idOf, flush };
}

const circuit = ({ parts, wires, sketches, pinStatus, feed }: Workspace) => structuredClone({ parts, wires, sketches, pinStatus, feed });

/** A bench with something of everything a project has to keep. */
async function build(call: (tool: string, input?: unknown) => Promise<unknown>) {
  await playScript((tool, input) => call(tool, input), POTENTIOMETER_SCRIPT);
  await call('sketch', { shape: 'text', points: [[0, 30]], text: 'ventilador' });
  await call('set_pin_status', { terminal: 'board1.A0', status: 'verified' });
  await call('add_note', { text: '[A0](board1.A0) é analógica' });
}

describe('projects', () => {
  it('brings the bench that was there before over as "Ventilador", and leaves the old file alone', async () => {
    const dir = await folder();
    const old = new Engine(emptyWorkspace());
    await build((tool, input) => old.call(tool, input, 'human'));
    const text = JSON.stringify(old.workspace);
    await writeFile(join(dir, 'workspace.json'), text);

    const first = await ProjectLibrary.open(dir);
    expect(first.seeded).toBe(false);
    expect(first.library.current.name).toBe('Ventilador');
    expect(first.ws).toEqual(JSON.parse(text));
    expect(await readFile(join(dir, 'workspace.json'), 'utf8')).toBe(text);
    // Only once.
    await ProjectLibrary.open(dir);
    expect((await readdir(join(dir, 'projects'))).length).toBe(1);
  });

  it('refuses to start over an old bench it cannot read', async () => {
    const dir = await folder();
    await writeFile(join(dir, 'workspace.json'), '{"version":1,');
    await expect(ProjectLibrary.open(dir)).rejects.toThrow();
    expect(await readFile(join(dir, 'workspace.json'), 'utf8')).toBe('{"version":1,');
  });

  it('opens a project again exactly as it was left, through switches and restarts', async () => {
    const { dir, call, engine, idOf, flush } = await bench();
    await build(call);
    const fan = circuit(engine.workspace);
    await call('create_project', { name: 'Bonsai' });
    expect(Object.keys(engine.workspace.parts)).toEqual(['board1']);
    expect(engine.canUndo).toBe(false);
    await call('add_part', { kind: 'led' });
    const bonsai = circuit(engine.workspace);

    const seq = engine.workspace.view.seq;
    await call('open_project', { project: 'meu projeto' });
    expect(circuit(engine.workspace)).toEqual(fan);
    expect(engine.workspace.view.seq).toBeGreaterThan(seq);
    // Undo never reaches into the other project.
    await expect(call('undo')).rejects.toThrow();

    await call('open_project', { project: await idOf('Bonsai') });
    expect(circuit(engine.workspace)).toEqual(bonsai);
    await flush();
    const again = await bench(dir);
    expect(again.library.current.name).toBe('Bonsai');
    expect(circuit(again.engine.workspace)).toEqual(bonsai);
  });

  it('saves as, duplicates and renames', async () => {
    const { call, engine, shelf, library, idOf } = await bench();
    await call('add_part', { kind: 'led' });
    await call('save_project_as', { name: 'Bonsai' });
    expect(library.current.name).toBe('Bonsai');
    await call('add_part', { kind: 'resistor' });
    await call('duplicate_project', {});
    await call('rename_project', { name: 'Horta' });
    expect((await shelf()).projects.map((p) => p.name)).toEqual(['Bonsai (cópia)', 'Horta', 'Meu projeto']);
    await call('open_project', { project: await idOf('Meu projeto') });
    expect(Object.keys(engine.workspace.parts).sort()).toEqual(['board1', 'led1']);
    await call('open_project', { project: 'Bonsai (cópia)' });
    expect(Object.keys(engine.workspace.parts).sort()).toEqual(['board1', 'led1', 'r1']);
  });

  it('keeps versions, and saves the current state before restoring one', async () => {
    const { call, engine, shelf } = await bench();
    await build(call);
    const before = circuit(engine.workspace);
    await call('save_version', { note: 'funcionando' });
    await call('clear_workspace');
    await call('add_part', { kind: 'led' });
    const after = circuit(engine.workspace);
    const [version] = (await shelf()).versions;
    expect(version).toMatchObject({ note: 'funcionando' });

    const looked = (await call('view_version', { version: version!.id })).data as { workspace: Workspace };
    expect(looked.workspace.parts).toEqual(before.parts);
    expect(circuit(engine.workspace).parts).toEqual(after.parts);

    await call('restore_version', { version: version!.id });
    expect(engine.workspace.parts).toEqual(before.parts);
    expect(engine.workspace.wires).toEqual(before.wires);
    expect(engine.workspace.sketches).toEqual(before.sketches);
    expect(engine.workspace.pinStatus).toEqual(before.pinStatus);
    expect(engine.workspace.feed.at(-1)!.tool).toBe('restore_version');

    const [safety] = (await shelf()).versions;
    expect(safety!.note).toBe('Antes de restaurar');
    await call('restore_version', { version: safety!.id });
    expect(engine.workspace.parts).toEqual(after.parts);
    await call('undo');
    expect(engine.workspace.parts).toEqual(before.parts);
  });

  it('takes odd names as names, never as paths, and refuses repeated or empty ones', async () => {
    const { dir, call, shelf, library } = await bench();
    for (const name of ['../../fora', 'a/b\\c', '.', 'Luz 💡']) await call('create_project', { name });
    expect((await shelf()).projects.map((p) => p.name)).toEqual(expect.arrayContaining(['../../fora', 'a/b\\c', '.', 'Luz 💡']));
    for (const id of await readdir(join(dir, 'projects'))) expect(id).toMatch(/^[a-z0-9-]+$/);
    expect((await readdir(dir)).sort()).toEqual(['current.json', 'projects']);

    const open = library.current.id;
    for (const name of ['meu PROJETO', '  Meu   projeto ', '', '   ', 'x'.repeat(61)]) {
      await expect(call('create_project', { name })).rejects.toThrow();
      await expect(call('rename_project', { name })).rejects.toThrow();
    }
    await expect(call('view_version', { version: '../../current' })).rejects.toThrow();
    await expect(call('delete_project', { project: '../projects' })).rejects.toThrow();
    expect(library.current.id).toBe(open);
  });

  it('moves a deleted project to the trash, from where it comes back whole', async () => {
    const { call, engine, shelf, library, idOf } = await bench();
    await call('add_part', { kind: 'led' });
    await call('save_version', {});
    const id = library.current.id;
    await call('delete_project', { project: id });
    // Deleting the only one leaves a new empty bench open.
    expect(library.current.id).not.toBe(id);
    expect(Object.keys(engine.workspace.parts)).toEqual(['board1']);
    expect((await shelf()).trash.map((p) => p.id)).toEqual([id]);

    await call('restore_project', { project: id });
    await call('open_project', { project: id });
    expect(Object.keys(engine.workspace.parts)).toContain('led1');
    expect((await shelf()).versions).toHaveLength(1);
    expect(await idOf(library.current.name)).toBe(id);
    await expect(engine.call('delete_project', { project: id }, 'agent')).rejects.toThrow();
  });

  it('gets past damaged files without touching them', async () => {
    const { dir, call, library, idOf, flush } = await bench();
    await call('add_part', { kind: 'led' });
    await call('create_project', { name: 'Bonsai' });
    await call('save_version', { note: 'boa' });
    const bonsai = library.current.id;
    const fan = await idOf('Meu projeto');
    await flush();
    const file = join(dir, 'projects', bonsai, 'project.json');
    await writeFile(file, '{"version":1,"name":"Bonsai","works');
    await writeFile(join(dir, 'projects', bonsai, 'versions', 'vbroken.json'), 'nada');
    await writeFile(join(dir, 'current.json'), 'nada');
    // A write that never finished leaves a folder with no project in it.
    await mkdir(join(dir, 'projects', 'pempty'), { recursive: true });

    const again = await bench(dir);
    expect(again.library.current.id).toBe(fan);
    const { projects } = await again.shelf();
    expect(projects).toHaveLength(2);
    expect(projects).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: fan, name: 'Meu projeto' }),
      expect.objectContaining({ id: bonsai, name: expect.stringContaining('danificado'), broken: true }),
    ]));
    await expect(again.call('open_project', { project: bonsai })).rejects.toThrow(/damaged/);
    expect(await readFile(file, 'utf8')).toBe('{"version":1,"name":"Bonsai","works');
  });

  it('lists a damaged version without losing the others, and does not restore it', async () => {
    const { dir, call, shelf, library, engine } = await bench();
    await call('save_version', { note: 'boa' });
    await writeFile(join(dir, 'projects', library.current.id, 'versions', 'vbroken.json'), '{}');
    const { versions } = await shelf();
    expect(versions.map((v) => Boolean(v.broken)).sort()).toEqual([false, true]);
    const before = engine.workspace.parts;
    await expect(call('restore_version', { version: 'vbroken' })).rejects.toThrow(/damaged/);
    expect(engine.workspace.parts).toEqual(before);
  });

  it('switches every open screen at once', async () => {
    const dir = await folder();
    const { library, ws } = await ProjectLibrary.open(dir);
    const kit = createKitServer(ws, { library, onChange: (next) => void library.save(next) });
    await new Promise<void>((r) => kit.http.listen(0, '127.0.0.1', r));
    const port = (kit.http.address() as AddressInfo).port;
    const screen = async () => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/live`, { origin: `http://127.0.0.1:${port}` });
      const seen: string[] = [];
      socket.on('message', (raw) => {
        const message = JSON.parse(String(raw)) as ServerMessage;
        if (message.type === 'state') seen.push(message.state.project!.name);
      });
      await new Promise((r) => socket.once('open', r));
      return { socket, seen };
    };
    const [mac, ipad] = [await screen(), await screen()];
    await kit.engine.call('create_project', { name: 'Bonsai' }, 'agent');
    for (let i = 0; i < 200 && ipad.seen.at(-1) !== 'Bonsai'; i++) await new Promise((r) => setTimeout(r, 5));
    expect([mac.seen.at(-1), ipad.seen.at(-1)]).toEqual(['Bonsai', 'Bonsai']);
    mac.socket.close();
    ipad.socket.close();
    kit.http.close();
  });
});
