import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  CATALOG, ToolError, emptyWorkspace, findTerminal,
  type Library, type ProjectInfo, type Shelf, type VersionInfo, type Workspace,
} from '../core/index.js';

/** Ids are ours and are the only thing that ever becomes part of a path. Names stay inside the files. */
const ID = /^[a-z0-9-]+$/;
const NAME_LIMIT = 60;

interface Meta extends ProjectInfo { createdAt: string }

const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const keyOf = (name: string) => name.normalize('NFKC').toLocaleLowerCase('pt-BR');
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const isRecord = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Through a temporary file that reaches the disk before it takes the old one's place, so a crash leaves a whole file. */
async function writeAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const handle = await open(`${file}.tmp`, 'w');
  try {
    await handle.writeFile(JSON.stringify(value, null, 2));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(`${file}.tmp`, file);
}

const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8'));

/** A bench the screen and the engine can show, or a throw. */
function checked(ws: Workspace): Workspace {
  if (ws?.version !== 1 || ![ws.parts, ws.wires, ws.sketches, ws.pinStatus, ws.view].every(isRecord) || !Array.isArray(ws.pointers)) {
    throw new Error('Not a bench.');
  }
  for (const part of Object.values(ws.parts)) if (!Object.hasOwn(CATALOG, part.kind)) throw new Error(`Unknown part ${part.kind}.`);
  for (const wire of Object.values(ws.wires)) [wire.from, wire.to].forEach((ref) => findTerminal(ws, ref));
  return ws;
}

/** The bench as it was saved before there were projects. It is read once and never written again. */
async function legacyBench(dir: string): Promise<Workspace | undefined> {
  const file = join(dir, 'workspace.json');
  try {
    const ws = (await readJson(file)) as Workspace;
    if (ws.version !== 1) throw new Error(`${file} has version ${ws.version}, this build reads version 1.`);
    return ws;
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

/**
 * Projects on disk: projects/<id>/project.json with its versions/ beside it, deleted ones under trash/, and
 * current.json naming the open one. A file that cannot be read is listed as broken and never written over.
 */
export class ProjectLibrary implements Library {
  revision = 0;
  private projects = new Map<string, Meta>();
  private trashed = new Map<string, Meta>();
  private openId = '';
  private written = new Map<string, string>();
  private writes: Promise<unknown> = Promise.resolve();

  private constructor(private dir: string) {}

  /** `seeded` says the project is new and empty, with nothing of the user's to bring over. */
  static async open(dir: string): Promise<{ library: ProjectLibrary; ws: Workspace; seeded: boolean }> {
    const library = new ProjectLibrary(dir);
    await library.scan('projects', library.projects);
    await library.scan('trash', library.trashed);

    if (!library.projects.size && !library.trashed.size) {
      const legacy = await legacyBench(dir);
      const id = await library.create(legacy ? 'Ventilador' : 'Meu projeto', legacy ?? emptyWorkspace());
      return { library, ws: await library.open(id), seeded: !legacy };
    }

    const last = await readJson(join(dir, 'current.json')).then((c: { id: string }) => c.id, () => '');
    const healthy = [...library.projects.values()].filter((m) => !m.broken).sort((a, b) => b.updatedAt!.localeCompare(a.updatedAt!));
    const id = healthy.find((m) => m.id === last)?.id ?? healthy[0]?.id
      ?? await library.create(library.freeName('Meu projeto'), emptyWorkspace());
    return { library, ws: await library.open(id), seeded: false };
  }

  get current() {
    return { id: this.openId, name: this.projects.get(this.openId)!.name };
  }

  private fileOf(id: string, folder = 'projects'): string {
    return join(this.dir, folder, id, 'project.json');
  }

  private versionsOf(id: string): string {
    return join(this.dir, 'projects', id, 'versions');
  }

  /** Changes to the disk happen one at a time, in the order they were asked for. */
  private queue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.writes.then(job);
    this.writes = run.catch(() => undefined);
    return run;
  }

  private async scan(folder: string, into: Map<string, Meta>): Promise<void> {
    const ids = await readdir(join(this.dir, folder)).catch((error) => { if (missing(error)) return []; throw error; });
    for (const id of ids.filter((name) => ID.test(name))) {
      let name = `Arquivo danificado (${id})`;
      try {
        const file = await readJson(this.fileOf(id, folder));
        if (typeof file.name === 'string') name = file.name;
        checked(file.workspace);
        into.set(id, { id, name, createdAt: file.createdAt ?? '', updatedAt: file.updatedAt ?? '' });
      } catch (error) {
        // A folder that never got its file is a write that did not finish, not a project.
        if (!missing(error)) into.set(id, { id, name, createdAt: '', updatedAt: '', broken: true });
      }
    }
  }

  private nameTaken(name: string, except?: string): boolean {
    return [...this.projects.values()].some((m) => !m.broken && m.id !== except && keyOf(m.name) === keyOf(name));
  }

  private cleanName(name: string, except?: string): string {
    const text = name.normalize('NFC').replace(/[\p{Cc}\s]+/gu, ' ').trim();
    if (!text) throw new ToolError('A project needs a name.', 'Dê um nome ao projeto.');
    if (text.length > NAME_LIMIT) throw new ToolError(`A name has at most ${NAME_LIMIT} characters.`, `O nome pode ter até ${NAME_LIMIT} letras.`);
    if (this.nameTaken(text, except)) throw new ToolError(`There is already a project called "${text}".`, 'Já existe um projeto com esse nome.');
    return text;
  }

  private freeName(wanted: string, except?: string): string {
    let name = wanted;
    for (let n = 2; this.nameTaken(name, except); n++) name = `${wanted} (${n})`;
    return name;
  }

  /** By id or by name; the open one when nothing is said. */
  private find(project?: string): Meta {
    const ref = project ?? this.openId;
    const meta = this.projects.get(ref) ?? [...this.projects.values()].find((m) => !m.broken && keyOf(m.name) === keyOf(ref));
    if (!meta) throw new ToolError(`There is no project "${ref}".`, 'Esse projeto não existe mais.');
    if (meta.broken) throw new ToolError(`The file of project "${meta.id}" is damaged.`, 'O arquivo desse projeto está danificado.');
    return meta;
  }

  private async write(meta: Meta, ws: Workspace): Promise<void> {
    const body = JSON.stringify(ws);
    if (this.written.get(meta.id) === body) return;
    const updatedAt = new Date().toISOString();
    await writeAtomic(this.fileOf(meta.id), { version: 1, id: meta.id, name: meta.name, createdAt: meta.createdAt, updatedAt, workspace: ws });
    meta.updatedAt = updatedAt;
    this.written.set(meta.id, body);
  }

  private async writeName(meta: Meta, name: string): Promise<void> {
    const file = await readJson(this.fileOf(meta.id));
    await writeAtomic(this.fileOf(meta.id), { ...file, name });
    meta.name = name;
  }

  save(ws: Workspace): Promise<void> {
    const id = this.openId;
    return this.queue(() => this.write(this.projects.get(id)!, ws));
  }

  async list(): Promise<Shelf> {
    const sorted = (map: Map<string, Meta>) => [...map.values()]
      .map(({ createdAt: _, ...info }) => info)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    const folder = this.versionsOf(this.openId);
    const files = await readdir(folder).catch((error) => { if (missing(error)) return []; throw error; });
    const versions = await Promise.all(files.filter((f) => f.endsWith('.json')).map(async (f): Promise<VersionInfo> => {
      const id = f.slice(0, -'.json'.length);
      try {
        const file = await readJson(join(folder, f));
        checked(file.workspace);
        return { id, at: String(file.at), note: file.note };
      } catch {
        return { id, at: '', broken: true };
      }
    }));
    versions.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
    return { current: this.current, projects: sorted(this.projects), trash: sorted(this.trashed), versions };
  }

  create(name: string, ws: Workspace): Promise<string> {
    return this.queue(async () => {
      const id = newId('p');
      const meta: Meta = { id, name: this.cleanName(name), createdAt: new Date().toISOString() };
      await this.write(meta, ws);
      this.projects.set(id, meta);
      this.revision++;
      return id;
    });
  }

  /** The open project changes only once the other one has been read whole. */
  open(project: string): Promise<Workspace> {
    return this.queue(async () => {
      const { id } = this.find(project);
      let ws: Workspace;
      try {
        ws = checked((await readJson(this.fileOf(id))).workspace);
      } catch {
        this.projects.get(id)!.broken = true;
        this.revision++;
        throw new ToolError(`The file of project "${id}" is damaged.`, 'O arquivo desse projeto está danificado.');
      }
      await writeAtomic(join(this.dir, 'current.json'), { id });
      this.openId = id;
      this.written.delete(id);
      this.revision++;
      return { ...ws, pointers: ws.pointers.filter((p) => { try { return Boolean(findTerminal(ws, p.terminal)); } catch { return false; } }) };
    });
  }

  rename(name: string, project?: string): Promise<string> {
    return this.queue(async () => {
      const meta = this.find(project);
      await this.writeName(meta, this.cleanName(name, meta.id));
      this.revision++;
      return meta.name;
    });
  }

  async duplicate(project?: string, name?: string): Promise<{ id: string; name: string }> {
    const source = this.find(project);
    const copy = name ?? this.freeName(`${source.name.slice(0, NAME_LIMIT - 12)} (cópia)`);
    const ws = checked((await readJson(this.fileOf(source.id))).workspace);
    const id = await this.create(copy, ws);
    return { id, name: this.projects.get(id)!.name };
  }

  /** To the trash, versions and all. A damaged project can go there too. */
  remove(project: string): Promise<string> {
    return this.queue(async () => {
      const meta = this.projects.get(project) ?? this.find(project);
      await mkdir(join(this.dir, 'trash'), { recursive: true });
      await rename(join(this.dir, 'projects', meta.id), join(this.dir, 'trash', meta.id));
      this.projects.delete(meta.id);
      this.trashed.set(meta.id, meta);
      this.written.delete(meta.id);
      this.revision++;
      return meta.name;
    });
  }

  restore(project: string): Promise<string> {
    return this.queue(async () => {
      const meta = this.trashed.get(project) ?? [...this.trashed.values()].find((m) => keyOf(m.name) === keyOf(project));
      if (!meta) throw new ToolError(`There is no project "${project}" in the trash.`, 'Esse projeto não está na lixeira.');
      await mkdir(join(this.dir, 'projects'), { recursive: true });
      await rename(join(this.dir, 'trash', meta.id), join(this.dir, 'projects', meta.id));
      this.trashed.delete(meta.id);
      this.projects.set(meta.id, meta);
      // Its name may have been taken while it was away.
      if (!meta.broken && this.nameTaken(meta.name, meta.id)) await this.writeName(meta, this.freeName(meta.name, meta.id));
      this.revision++;
      return meta.name;
    });
  }

  saveVersion(ws: Workspace, note?: string): Promise<VersionInfo> {
    const project = this.openId;
    return this.queue(async () => {
      const version = { id: newId('v'), at: new Date().toISOString(), note: note?.trim() || undefined };
      await writeAtomic(join(this.versionsOf(project), `${version.id}.json`), { version: 1, ...version, workspace: ws });
      this.revision++;
      return version;
    });
  }

  async readVersion(id: string): Promise<{ version: VersionInfo; workspace: Workspace }> {
    const gone = () => new ToolError(`This project has no version "${id}".`, 'Essa versão não existe neste projeto.');
    if (!ID.test(id)) throw gone();
    try {
      const file = await readJson(join(this.versionsOf(this.openId), `${id}.json`));
      return { version: { id, at: file.at, note: file.note }, workspace: checked(file.workspace) };
    } catch (error) {
      if (missing(error)) throw gone();
      throw new ToolError(`The file of version "${id}" is damaged.`, 'O arquivo dessa versão está danificado.');
    }
  }
}
