import { z } from 'zod';
import { CATALOG, ID_PREFIX, PART_KINDS } from './catalog.js';
import { DEVICE_ID } from './device-protocol.js';
import { checkCircuit, pinStatusOf } from './checks.js';
import {
  ToolError, defOf, findTerminal, freeSpot, holesUnder, occupiedHoles, overlapping, positionForHole, snap, terminalPoint,
} from './geometry.js';
import { checkRefs, link } from './refs.js';
import { emptyWorkspace } from './examples.js';
import { boundBoards, boundParts, type LiveState } from './live.js';
import { mainsWires } from './mains.js';
import { DEFAULT_FIRMWARE, MAX_STEP_MS, SETTLE_MS, Simulation, type FirmwareStore } from './sim.js';
import { DAY, RECORDING_DAYS, type RecordingStore } from './recording.js';
import { Replay, TOLERANCE_MS, type ReplayState } from './replay.js';
import { buildNets, terminalIndex } from './nets.js';
import type { Actor, Library, Part, PinRole, Screen, Workspace } from './types.js';

/** What a tool may need from whoever hosts the engine. */
export interface Host {
  /** PNG of the live 3D view, base64. Only available while a UI is open. */
  capture?(): Promise<string>;
  /** The tab the person touched last. Missing when no tab is open. */
  screen?(): Screen | undefined;
  /** What these devices say right now. Missing where there is no server to listen to them. */
  live?(devices: string[]): Promise<LiveState>;
  /** The firmware the Simulado mode may run. Missing where the host has none. */
  firmware?: FirmwareStore;
  /** What the boards told, day by day. Missing where there is no server to keep it. */
  recordings?: RecordingStore;
}

export interface ToolContext {
  ws: Workspace;
  actor: Actor;
  host: Host;
  history: { undo(): string | undefined; redo(): string | undefined };
  library?: Library;
  /** The running simulation, which lives beside the bench and not in it. */
  sim: { current(): Simulation | undefined; set(sim: Simulation | undefined): void };
  /** The recorded day being replayed. Setting one ends the simulation, and the other way around. */
  replay: { current(): Replay | undefined; set(replay: Replay | undefined): void };
  /** Puts another project on the bench. Do it last: from here on `ws` is not the bench any more. */
  switchTo(project: string): Promise<void>;
}

export interface ToolResult {
  /** One line for the activity feed, in the user's language. */
  summary: string;
  data?: unknown;
  image?: { data: string; mimeType: string };
  touched?: string[];
}

export interface Tool<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  /** Written for the model that calls the tool through MCP. */
  description: string;
  input: z.ZodObject<S>;
  /** Changes the document, so it is saved and can be undone. */
  edits: boolean;
  /** Changes anything at all. Pointers and camera do, without being undoable. */
  readOnly: boolean;
  audience: Actor[];
  run(ctx: ToolContext, input: z.output<z.ZodObject<S>>): ToolResult | Promise<ToolResult>;
}

const tool = <S extends z.ZodRawShape>(def: Partial<Pick<Tool, 'edits' | 'readOnly' | 'audience'>> & Omit<Tool<S>, 'edits' | 'readOnly' | 'audience'>): Tool =>
  ({ edits: false, readOnly: false, audience: ['human', 'agent'], ...def }) as unknown as Tool;

const terminalRef = z.string().describe('A terminal as "part.terminal": "board1.A0", "pot1.W", "bb1.e10", "bb1.L+3".');
const rotation = z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]);
const point = z.tuple([z.number(), z.number()]).describe('[x, z] in millimetres on the bench. x grows right, z grows toward the viewer.');

const WIRE_COLORS: Partial<Record<PinRole, string>> = { '3v3': '#e5484d', '5v': '#e5484d', '12v': '#f2c14e', gnd: '#565e64', vin: '#e5484d' };
/** Darker than any jumper colour. These are the bench's colours, not the colours of the real cable. */
const MAINS_COLORS = { line: '#7a3b12', neutral: '#1f4fc4' };
const SIGNAL_COLORS = ['#f2a65a', '#6fb7ff', '#8fd694', '#d9c7ff', '#f4f1ea'];

const nextId = (prefix: string, taken: Record<string, unknown>) => {
  let n = 1;
  while (taken[`${prefix}${n}`]) n++;
  return `${prefix}${n}`;
};

const placeOf = (ws: Workspace, ref: string) => {
  const { part, terminal } = findTerminal(ws, ref);
  if (part.kind === 'nodemcu-v3') return terminal.label;
  return part.kind === 'breadboard-400' ? `furo ${terminal.label}` : `${terminal.label} (${part.label})`;
};
/** The selection in words, or nothing if it is no longer on the bench. */
function selected(ws: Workspace, { type, id }: NonNullable<Screen['selection']>) {
  if (type === 'wire') return ws.wires[id] && { type, id, from: ws.wires[id].from, to: ws.wires[id].to };
  const part = ws.parts[id.split('.')[0]!];
  if (!part) return undefined;
  if (type === 'part') return { type, id, kind: part.kind, label: part.label };
  return { type, id, label: findTerminal(ws, id).terminal.label, part: part.label };
}

const pinLink = (ws: Workspace, ref: string) => link(ref, placeOf(ws, ref));
const partLink = (part: Part) => link(part.id, part.label);

function pinInfo(ws: Workspace, ref: string) {
  const { part, terminal } = findTerminal(ws, ref);
  const status = pinStatusOf(ws, ref, terminal.status);
  return {
    ref,
    label: terminal.label,
    gpio: terminal.gpio,
    role: terminal.role,
    detail: terminal.detail,
    warning: terminal.warning,
    status,
    note: ws.pinStatus[ref]?.note,
    ...(part.kind === 'nodemcu-v3' && status !== 'verified'
      ? { caution: 'Not checked against the real board. Ask the user to read the printed label before plugging anything in.' }
      : {}),
  };
}

function settle(ws: Workspace, part: Part): void {
  part.mount = undefined;
  const mount = holesUnder(ws, part);
  if (mount) {
    const taken = occupiedHoles(ws, part.id);
    const clash = Object.values(mount.holes).find((hole) => taken.has(hole));
    if (clash) throw new ToolError(`Hole ${clash} is already taken by ${taken.get(clash)}.`, 'Já tem algo nesse furo.');
    part.mount = mount;
    return;
  }
  const other = overlapping(ws, part, 0);
  if (other) throw new ToolError(`${part.id} would sit on top of ${other.id}. Pick another spot.`, `Aí já está ${other.label}.`);
}

function place(ws: Workspace, part: Part, at: { position?: [number, number]; hole?: string }): void {
  if (at.hole) {
    if (!defOf(part).mountable) throw new ToolError(`${part.kind} does not fit a breadboard.`);
    if (findTerminal(ws, at.hole).part.kind !== 'breadboard-400') throw new ToolError(`${at.hole} is not a breadboard hole.`);
    Object.assign(part, positionForHole(ws, part, at.hole));
    settle(ws, part);
    if (!part.mount) throw new ToolError(`With the first leg in ${at.hole} the other legs miss the holes. Try another hole or rotation.`, 'As pernas não caem todas em furos.');
    return;
  }
  Object.assign(part, at.position ? { x: at.position[0], z: at.position[1] } : freeSpot(ws, part));
  settle(ws, part);
}

function libraryOf({ library }: ToolContext): Library {
  if (!library) throw new ToolError('This bench does not keep projects.', 'A demo não guarda projetos.');
  return library;
}

const projectRef = z.string().describe('Project id or name, as list_projects gives them.');
const projectName = z.string().max(200).describe('Name of the project, unique, in the language the user speaks.');
const whenOf = (at: string) => new Date(at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Saves the open project, then puts a new one with this bench in its place. */
async function startProject(ctx: ToolContext, name: string, ws: Workspace): Promise<void> {
  const library = libraryOf(ctx);
  await library.save(ctx.ws);
  await ctx.switchTo(await library.create(name, ws));
}

const isBoard = (part: Part) => part.kind === 'nodemcu-v3';

const LIVE_TOOLS: Tool[] = [
  tool({
    name: 'bind_device',
    title: 'Ligar a placa a um aparelho',
    description: 'Say which real device a board of the bench mirrors, by the id of its MQTT topics (ew/<id>/...). From then on the bench shows what that device reports. Leave "device" empty to unbind. It only watches: the bench never commands the device.',
    input: z.object({
      part: z.string().describe('Board part id, for example "board1".'),
      device: z.string().max(32).default('').describe('Device id, 1 to 32 lowercase letters, digits and hyphens. get_live lists the ones heard from.'),
    }),
    edits: true,
    run: ({ ws }, { part: id, device }) => {
      const part = ws.parts[id];
      if (!part) throw new ToolError(`There is no part "${id}".`);
      if (!isBoard(part)) throw new ToolError(`${id} is not a board.`, 'Só uma placa pode ser ligada a um aparelho.');
      if (!device) {
        if (!part.device) throw new ToolError(`${id} is not bound to any device.`, 'Essa placa não está ligada a nenhum aparelho.');
        delete part.device;
        return { summary: `Desligou ${partLink(part)} do aparelho`, touched: [id] };
      }
      if (!DEVICE_ID.test(device)) {
        throw new ToolError(`Invalid device id "${device}", expected ${DEVICE_ID.source}.`, 'O nome do aparelho usa letras minúsculas, números e hífens.');
      }
      const other = boundParts(ws).find((p) => p.device === device && p.id !== id);
      if (other) throw new ToolError(`${device} is already bound to ${other.id}.`, `Esse aparelho já está em ${other.label}.`);
      if (part.device === device) throw new ToolError(`${id} is already bound to ${device}.`, 'Essa placa já está ligada a esse aparelho.');
      part.device = device;
      return { summary: `Ligou ${partLink(part)} ao aparelho ${device}`, touched: [id], data: part };
    },
  }),
  tool({
    name: 'get_live',
    title: 'Ver o que a placa diz',
    description: 'What the real devices bound to the boards say right now, and which other devices were heard. For an output ("dir": "out") the value is what the board commanded, never a measurement: say "commanded", not that a relay closed or a motor turned. When "stale" is true the reading is old: say when it was taken. "uncertain" and "gap" mean events were lost, so do not fill them in.',
    input: z.object({}),
    readOnly: true,
    run: async ({ ws, host }) => {
      const state = await host.live?.(boundParts(ws).map((p) => p.device!));
      if (!state || state.broker === 'none') {
        return {
          summary: 'Olhou o que a placa diz',
          data: { source: 'real', broker: 'none', boards: [], message: 'This bench is not listening to any broker, so there is nothing live. The server reads ELECTROWRIGHT_MQTT_URL.' },
        };
      }
      const iso = (at?: number) => (at === undefined ? undefined : new Date(at).toISOString());
      const boards = boundBoards(ws, state).map((board) => ({
        ...board,
        heardAt: iso(board.heardAt),
        gap: board.gap && { lost: board.gap.lost, at: iso(board.gap.at) },
        events: board.events.map((e) => ({ ...e, at: iso(e.at) })),
        pins: board.pins.map((pin) => ({
          ...pin, commanded: pin.dir === 'out', at: iso(pin.at),
          ageSeconds: pin.at === undefined ? undefined : Math.round((state.now - pin.at) / 1000),
        })),
      }));
      const taken = new Set(boards.map((b) => b.device));
      return {
        summary: 'Olhou o que a placa diz',
        data: {
          source: 'real', broker: state.broker, boards,
          unbound: state.devices.filter((d) => !taken.has(d.id)).map(({ id, status, reason, online, kind, board, firmware }) => ({ id, status, reason, online, kind, board, firmware })),
        },
      };
    },
  }),
];

const running = (sim: ToolContext['sim']): Simulation => {
  const current = sim.current();
  if (!current) throw new ToolError('Nothing is being simulated. Call start_sim first.', 'O modo Simulado está desligado.');
  return current;
};
const seconds = (ms: number) => `${(ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`;

const SIM_TOOLS: Tool[] = [
  tool({
    name: 'start_sim',
    title: 'Ligar o modo Simulado',
    description: `Turn on the Simulado mode: the firmware's own logic runs with the parts wired to a board as its hardware and a clock that only moves when told. Nothing reaches any real device. It restarts the simulation when one is running. The default firmware "${DEFAULT_FIRMWARE}" expects a LED on D1, a push button from D2 to GND, a relay module's IN1 on D5 (VCC and GND powered) and a potentiometer's middle on A0 with its ends on 3V and GND.`,
    input: z.object({
      part: z.string().optional().describe('Board part to simulate, for example "board1". Default: the first board.'),
      firmware: z.string().max(32).default(DEFAULT_FIRMWARE).describe('Name of the firmware. A wrong name answers with the available ones.'),
    }),
    run: async ({ ws, host, sim }, { part: id, firmware }) => {
      const part = id ? ws.parts[id] : Object.values(ws.parts).find(isBoard);
      if (!part) throw new ToolError(id ? `There is no part "${id}".` : 'There is no board on the bench.', 'Não há placa na bancada para simular.');
      if (!isBoard(part)) throw new ToolError(`${part.id} is not a board.`, 'Só uma placa pode ser simulada.');
      if (!host.firmware) throw new ToolError('This bench has no firmware to run.', 'Esta bancada não tem firmware para simular.');
      const next = await Simulation.start(ws, part, host.firmware, firmware);
      sim.set(next);
      return { summary: `Ligou o modo Simulado com o firmware ${firmware}`, data: next.state(ws), touched: [part.id] };
    },
  }),
  tool({
    name: 'set_input',
    title: 'Mexer numa entrada simulada',
    description: `In the Simulado mode, act on a part as a hand would: a push button (1 held down, 0 released), a slide switch (0 or 1, its side) or a potentiometer (0 to 1 along its turn). Time then goes ${SETTLE_MS} ms by itself. To press and let go, call it twice. Returns the simulated state.`,
    input: z.object({
      target: z.string().describe('Part id, for example "btn1" or "pot1".'),
      value: z.number().min(0).max(1),
    }),
    run: ({ ws, sim, actor }, { target, value }) => {
      const current = running(sim);
      current.set(ws, target, value, actor);
      return { summary: `Mexeu em ${target} na simulação`, data: current.state(ws), touched: [target] };
    },
  }),
  tool({
    name: 'step_sim',
    title: 'Avançar o tempo simulado',
    description: 'In the Simulado mode, let time pass, up to one hour in a call. With ms 0 it only returns the simulated state: pins, inputs, LEDs, relays, the last changes and what the bench could not make sense of.',
    input: z.object({ ms: z.number().int().min(0).max(MAX_STEP_MS).default(0).describe('Milliseconds of simulated time.') }),
    run: ({ ws, sim }, { ms }) => {
      const current = running(sim);
      current.step(ws, ms);
      return { summary: ms ? `Avançou ${seconds(ms)} na simulação` : 'Olhou a simulação', data: current.state(ws) };
    },
  }),
  tool({
    name: 'stop_sim',
    title: 'Sair do modo Simulado',
    description: 'Turn the Simulado mode off. The bench goes back to showing what the real boards say.',
    input: z.object({}),
    run: ({ sim }) => {
      running(sim);
      sim.set(undefined);
      return { summary: 'Desligou o modo Simulado' };
    },
  }),
];

const recordingsOf = ({ host }: Pick<ToolContext, 'host'>): RecordingStore => {
  if (!host.recordings) throw new ToolError('This bench keeps no recordings: only the server does.', 'O Replay precisa do servidor.');
  return host.recordings;
};
const replaying = (replay: ToolContext['replay']): Replay => {
  const current = replay.current();
  if (!current) throw new ToolError('Nothing is being replayed. Call start_replay first.', 'O modo Replay está desligado.');
  return current;
};
const instant = z.union([z.number().min(0), z.iso.datetime({ offset: true })]);
const momentOf = (value: z.output<typeof instant>) => (typeof value === 'number' ? value : Date.parse(value));
const INSTANT = 'ISO 8601 with offset, or milliseconds since 1970.';
const isoTime = (at: number) => new Date(at).toISOString();

/** The same as the screen shows, with times a model can read. */
const replayReport = (state: ReplayState) => ({
  source: 'replay', limit: 'The recorded world does not react to the new decisions: this finds regressions, it predicts nothing.',
  ...state, from: isoTime(state.from), to: isoTime(state.to), at: isoTime(state.at),
  stretches: state.stretches.map((s) => ({ ...s, from: isoTime(s.from), to: isoTime(s.to) })),
  differences: state.differences.map((d) => ({ ...d, from: isoTime(d.from), to: isoTime(d.to) })),
  events: state.events.map((e) => ({ ...e, at: isoTime(e.at) })),
});

const REPLAY_TOOLS: Tool[] = [
  tool({
    name: 'list_recordings',
    title: 'Ver as gravações',
    description: `The days the server recorded, newest first: one per device and day, kept for ${RECORDING_DAYS} days. "lost" counts events that never arrived. They show the routine of the user's home, so do not copy them anywhere else.`,
    input: z.object({ device: z.string().max(32).optional().describe('Only this device.') }),
    readOnly: true,
    run: async (ctx, { device }) => {
      const recordings = (await recordingsOf(ctx).list()).filter((r) => !device || r.device === device);
      return { summary: 'Viu as gravações', data: { recordings: recordings.map((r) => ({ ...r, from: isoTime(r.from), to: isoTime(r.to) })) } };
    },
  }),
  tool({
    name: 'start_replay',
    title: 'Repetir um dia gravado',
    description: `Turn on the Replay mode: the inputs of a recorded day go through a firmware, and its outputs are compared with what the board commanded that day, ${TOLERANCE_MS} ms apart at most. "verdict" is "same", "different" or "unproven", and only stretches with "proven" true count: a hole or an unknown start proves nothing, so never call it passed. With "sameVersion" true a difference is a fault of the simulation or something the recording does not carry, such as an analog reading between two samples, not a change of behaviour. The recorded world does not react to the new decisions, so do not tell the user what would have happened. Nothing reaches any real device.`,
    input: z.object({
      device: z.string().max(32).optional().describe('Device id. Default: the one the board is bound to, or the one recorded last.'),
      day: z.string().regex(DAY).optional().describe('YYYY-MM-DD, from list_recordings. Default: the newest.'),
      firmware: z.string().max(32).optional().describe('Name of the firmware. Default: one for this kind of device, in the recorded version when there is one.'),
      part: z.string().optional().describe('Board part to show it on. Default: the one bound to the device, or the first board.'),
    }),
    run: async (ctx, { device, day, firmware, part: id }) => {
      const { ws, host, replay } = ctx;
      const recordings = recordingsOf(ctx);
      if (!host.firmware) throw new ToolError('This bench has no firmware to run.', 'Esta bancada não tem firmware para repetir a gravação.');
      const boards = Object.values(ws.parts).filter(isBoard);
      const named = id === undefined ? undefined : ws.parts[id];
      if (id !== undefined && !(named && isBoard(named))) throw new ToolError(`${id} is not a board of the bench.`, 'Só uma placa pode mostrar uma gravação.');
      const part = named ?? (device ? boards.find((p) => p.device === device) : boards.find((p) => p.device)) ?? boards[0];
      if (!part) throw new ToolError('There is no board on the bench.', 'Não há placa na bancada para mostrar a gravação.');
      const next = await Replay.start(recordings, host.firmware, { board: part.id, device: device ?? part.device, day, firmware });
      replay.set(next);
      const state = next.state(ws);
      return { summary: `Repetiu ${state.day} de ${state.device} com o firmware ${state.firmware}`, data: replayReport(state), touched: [part.id] };
    },
  }),
  tool({
    name: 'seek_replay',
    title: 'Ir a um momento da gravação',
    description: 'In the Replay mode, show the bench as it was at a moment: what the board read and commanded, and what this firmware commands. Use it to take the user to a difference.',
    input: z.object({ at: instant.describe(INSTANT) }),
    run: ({ ws, replay }, { at }) => {
      const current = replaying(replay);
      current.seek(momentOf(at));
      return { summary: 'Foi a um momento da gravação', data: replayReport(current.state(ws)) };
    },
  }),
  tool({
    name: 'save_scenario',
    title: 'Guardar um trecho como teste',
    description: 'In the Replay mode, keep a stretch of the recording as a test scenario, in the data folder of the server. It begins at the boot before "to", since that is the only known start, and is judged from "from" on. It wants what the board commanded that day. It carries no device id and no date, but it is still real data from the user\'s home: never put it in a repository.',
    input: z.object({
      name: z.string().regex(/^[a-z0-9-]{1,40}$/).describe('Lowercase letters, digits and hyphens.'),
      from: instant.optional().describe(`Default: the boot. ${INSTANT}`),
      to: instant.optional().describe(`Default: the moment on screen. ${INSTANT}`),
    }),
    run: async (ctx, { name, from, to }) => {
      const scenario = replaying(ctx.replay).scenario(name, from === undefined ? undefined : momentOf(from), to === undefined ? undefined : momentOf(to));
      await recordingsOf(ctx).saveScenario(name, scenario);
      return { summary: `Guardou o cenário ${name}`, data: { name, kind: scenario.kind, from: scenario.from, to: scenario.to, events: scenario.events.length } };
    },
  }),
  tool({
    name: 'stop_replay',
    title: 'Sair do modo Replay',
    description: 'Turn the Replay mode off. The bench goes back to showing what the real boards say.',
    input: z.object({}),
    run: ({ replay }) => {
      replaying(replay);
      replay.set(undefined);
      return { summary: 'Desligou o modo Replay' };
    },
  }),
];

const PROJECT_TOOLS: Tool[] = [
  tool({
    name: 'list_projects',
    title: 'Ver os projetos',
    description: 'The open project, all projects, the trash, and the versions of the open project, newest first. A project is one whole circuit: parts, wires, sketches and the notes.',
    input: z.object({}),
    readOnly: true,
    run: async (ctx) => ({ summary: 'Viu os projetos', data: await libraryOf(ctx).list() }),
  }),
  tool({
    name: 'create_project',
    title: 'Criar um projeto',
    description: 'Start a new project with just the board and open it. The open one is saved first.',
    input: z.object({ name: projectName }),
    run: async (ctx, { name }) => {
      await startProject(ctx, name, emptyWorkspace());
      return { summary: `Criou o projeto ${name}` };
    },
  }),
  tool({
    name: 'save_project_as',
    title: 'Salvar como outro projeto',
    description: 'Save the circuit on the bench as a new project with this name and keep working on the new one. The old project stays as it is now.',
    input: z.object({ name: projectName }),
    run: async (ctx, { name }) => {
      await startProject(ctx, name, ctx.ws);
      return { summary: `Salvou como ${name}` };
    },
  }),
  tool({
    name: 'open_project',
    title: 'Abrir um projeto',
    description: 'Switch every screen to another project. The open one is saved first. Undo history does not cross projects.',
    input: z.object({ project: projectRef }),
    run: async (ctx, { project }) => {
      const library = libraryOf(ctx);
      await library.save(ctx.ws);
      await ctx.switchTo(project);
      return { summary: `Abriu ${library.current.name}` };
    },
  }),
  tool({
    name: 'rename_project',
    title: 'Renomear um projeto',
    description: 'Give a project another name. The open one when "project" is left out.',
    input: z.object({ name: projectName, project: projectRef.optional() }),
    run: async (ctx, { name, project }) => ({ summary: `Renomeou para ${await libraryOf(ctx).rename(name, project)}` }),
  }),
  tool({
    name: 'duplicate_project',
    title: 'Duplicar um projeto',
    description: 'Copy the circuit of a project into a new one, without opening it and without its versions. The open one when "project" is left out.',
    input: z.object({ project: projectRef.optional(), name: projectName.optional() }),
    run: async (ctx, { project, name }) => {
      const library = libraryOf(ctx);
      await library.save(ctx.ws);
      const copy = await library.duplicate(project, name);
      return { summary: `Criou a cópia ${copy.name}`, data: copy };
    },
  }),
  tool({
    name: 'delete_project',
    title: 'Apagar um projeto',
    description: 'Move a project to the trash.',
    input: z.object({ project: z.string() }),
    audience: ['human'],
    run: async (ctx, { project }) => {
      const library = libraryOf(ctx);
      await library.save(ctx.ws);
      const { current, projects } = await library.list();
      const target = projects.find((p) => p.id === project);
      if (!target) throw new ToolError(`There is no project "${project}".`, 'Esse projeto não existe mais.');
      if (target.id === current.id) {
        const next = projects.filter((p) => p.id !== target.id && !p.broken).sort((a, b) => b.updatedAt!.localeCompare(a.updatedAt!))[0];
        let name = 'Meu projeto';
        for (let n = 2; !next && projects.some((p) => p.name.toLocaleLowerCase('pt-BR') === name.toLocaleLowerCase('pt-BR')); n++) name = `Meu projeto (${n})`;
        await ctx.switchTo(next?.id ?? await library.create(name, emptyWorkspace()));
      }
      return { summary: `Mandou ${await library.remove(target.id)} para a lixeira` };
    },
  }),
  tool({
    name: 'restore_project',
    title: 'Recuperar um projeto',
    description: 'Bring a project back from the trash.',
    input: z.object({ project: projectRef }),
    run: async (ctx, { project }) => ({ summary: `Recuperou ${await libraryOf(ctx).restore(project)}` }),
  }),
  tool({
    name: 'save_version',
    title: 'Salvar versão',
    description: 'Keep a fixed point of the open project, with an optional short note, to come back to. Do it before a change you may want to take back.',
    input: z.object({ note: z.string().max(160).optional() }),
    run: async (ctx, { note }) => {
      const version = await libraryOf(ctx).saveVersion(ctx.ws, note);
      return { summary: version.note ? `Salvou uma versão: ${version.note}` : 'Salvou uma versão', data: version };
    },
  }),
  tool({
    name: 'view_version',
    title: 'Olhar uma versão',
    description: 'Read a saved version of the open project without changing anything. Ids come from list_projects.',
    input: z.object({ version: z.string() }),
    readOnly: true,
    run: async (ctx, { version }) => {
      const saved = await libraryOf(ctx).readVersion(version);
      // The whole diary would not fit in an answer to the model; its notes are what matter there.
      const workspace = ctx.actor === 'agent' ? { ...saved.workspace, feed: saved.workspace.feed.filter((e) => e.tool === 'add_note').slice(-20) } : saved.workspace;
      return { summary: 'Olhou uma versão', data: { version: saved.version, workspace } };
    },
  }),
  tool({
    name: 'restore_version',
    title: 'Restaurar uma versão',
    description: 'Put the circuit of a saved version back on the bench. The current state is saved as a version first, so there is always a way back. The diary is kept.',
    input: z.object({ version: z.string() }),
    edits: true,
    run: async (ctx, { version }) => {
      const library = libraryOf(ctx);
      const saved = await library.readVersion(version);
      await library.saveVersion(ctx.ws, 'Antes de restaurar');
      const { parts, wires, sketches, pinStatus } = saved.workspace;
      Object.assign(ctx.ws, { parts, wires, sketches, pinStatus, pointers: [] });
      return { summary: `Restaurou a versão de ${whenOf(saved.version.at)}` };
    },
  }),
];

export const TOOLS: Tool[] = [
  tool({
    name: 'get_selection',
    title: 'Ver a seleção',
    description: 'What the user has selected and which view they are on, in the tab they touched last. Call it when they say "this", "here" or "that pin".',
    input: z.object({}),
    readOnly: true,
    audience: ['agent'],
    run: ({ ws, host }) => {
      const screen = host.screen?.();
      if (!screen) return { summary: 'Olhou a seleção', data: { selection: null, message: 'No tab is open on the bench, so there is no selection.' } };
      // An old version has its own ids, so they are not looked up on the bench.
      const selection = screen.selection && (screen.viewingVersion ? screen.selection : selected(ws, screen.selection));
      return { summary: 'Olhou a seleção', data: { selection: selection ?? null, view: screen.view, viewingVersion: screen.viewingVersion } };
    },
  }),
  tool({
    name: 'get_workspace',
    title: 'Ler a bancada',
    description: 'Everything on the bench right now: parts, wires, pointers, sketches and the electrical nets. Call this before acting, since the user edits the same bench.',
    input: z.object({}),
    readOnly: true,
    run: ({ ws, library }) => {
      const index = terminalIndex(ws);
      const nets = buildNets(ws).nets
        .map((net) => net.terminals.filter((ref) => index.get(ref)!.terminal.role !== 'hole'))
        .filter((refs) => new Set(refs.map((r) => index.get(r)!.partId)).size > 1);
      return {
        summary: 'Leu a bancada',
        data: {
          name: ws.name,
          project: library?.current,
          parts: Object.values(ws.parts).map((p) => ({ ...p, name: defOf(p).name })),
          wires: Object.values(ws.wires),
          nets,
          pointers: ws.pointers,
          sketches: Object.values(ws.sketches),
          pinStatus: ws.pinStatus,
          view: ws.view.name,
          notes: ws.feed.filter((e) => e.tool === 'add_note').slice(-20).map((e) => e.summary),
        },
      };
    },
  }),
  tool({
    name: 'list_catalog',
    title: 'Ver as peças disponíveis',
    description: 'Part kinds that add_part accepts, with their terminals and default parameters.',
    input: z.object({}),
    readOnly: true,
    run: () => ({
      summary: 'Consultou o catálogo',
      data: Object.values(CATALOG).map((d) => ({
        kind: d.kind, name: d.name, size: d.size, mountable: d.mountable, defaults: d.defaults, confidence: d.confidence,
        terminals: d.kind === 'breadboard-400' ? 'a1..j30, L+1..L+25, L-1..L-25, R+1..R+25, R-1..R-25' : d.terminals.map((t) => t.id),
      })),
    }),
  }),
  tool({
    name: 'describe_part',
    title: 'Ver os pinos de uma peça',
    description: 'Terminals of one part with role, GPIO number, warnings and how sure we are of each pin. Pins whose status is not "verified" were never checked on the real board: say so when you point at them.',
    input: z.object({ part: z.string().describe('Part id, for example "board1".') }),
    readOnly: true,
    run: ({ ws }, { part: id }) => {
      const part = ws.parts[id];
      if (!part) throw new ToolError(`There is no part "${id}". Parts: ${Object.keys(ws.parts).join(', ')}.`);
      const def = defOf(part);
      return {
        summary: `Consultou os pinos de ${partLink(part)}`,
        touched: [id],
        data: {
          id, name: def.name, confidence: def.confidence, sources: def.sources,
          terminals: part.kind === 'breadboard-400'
            ? 'Rows 1 to 30. a-e of a row are joined, f-j are joined, each rail (L+, L-, R+, R-) runs the whole side.'
            : def.terminals.map((t) => pinInfo(ws, `${id}.${t.id}`)),
        },
      };
    },
  }),
  tool({
    name: 'add_part',
    title: 'Pôr uma peça',
    description: 'Put a part on the bench. Give "hole" to plug the first leg into a breadboard, or "position" in millimetres, or neither to use a free spot. Rotation is clockwise seen from above; on an upright breadboard, 90 lays a part along the rows so each leg gets its own row.',
    input: z.object({
      kind: z.enum(PART_KINDS),
      label: z.string().max(40).optional(),
      hole: z.string().optional().describe('Breadboard hole for the first leg, for example "bb1.c10".'),
      position: point.optional(),
      rotation: rotation.default(0),
      params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    }),
    edits: true,
    run: ({ ws }, input) => {
      const def = CATALOG[input.kind]!;
      const id = nextId(ID_PREFIX[input.kind]!, ws.parts);
      const same = Object.values(ws.parts).filter((p) => p.kind === input.kind).length;
      const part: Part = {
        id, kind: input.kind, x: 0, z: 0, rotation: input.rotation,
        label: input.label ?? (same ? `${def.short} ${same + 1}` : def.short),
        params: { ...def.defaults, ...input.params },
      };
      place(ws, part, input);
      ws.parts[id] = part;
      return { summary: `Pôs ${partLink(part)} na bancada`, touched: [id], data: part };
    },
  }),
  tool({
    name: 'move_part',
    title: 'Mover uma peça',
    description: 'Move or rotate a part. Wires follow it, and so does everything plugged into it when it is a breadboard.',
    input: z.object({
      part: z.string(),
      hole: z.string().optional().describe('Breadboard hole for the first leg.'),
      position: point.optional(),
      rotation: rotation.optional(),
    }),
    edits: true,
    run: ({ ws }, input) => {
      const part = ws.parts[input.part];
      if (!part) throw new ToolError(`There is no part "${input.part}".`);
      const riders = Object.values(ws.parts).filter((p) => p.mount?.board === part.id);
      if (riders.length && input.rotation !== undefined && input.rotation !== part.rotation) {
        throw new ToolError(`Take the parts out of ${part.id} before rotating it.`, 'Tire as peças da protoboard antes de girar.');
      }
      const before = { x: part.x, z: part.z };
      part.rotation = input.rotation ?? part.rotation;
      place(ws, part, { hole: input.hole, position: input.position ?? (input.hole ? undefined : [part.x, part.z]) });
      for (const rider of riders) {
        rider.x += part.x - before.x;
        rider.z += part.z - before.z;
      }
      return { summary: part.mount ? `Encaixou ${partLink(part)} na protoboard` : `Moveu ${partLink(part)}`, touched: [part.id], data: part };
    },
  }),
  tool({
    name: 'remove_part',
    title: 'Tirar uma peça',
    description: 'Take a part off the bench with its wires. Parts plugged into a removed breadboard go too.',
    input: z.object({ part: z.string() }),
    edits: true,
    run: ({ ws }, { part: id }) => {
      const part = ws.parts[id];
      if (!part) throw new ToolError(`There is no part "${id}".`);
      const gone = new Set([id, ...Object.values(ws.parts).filter((p) => p.mount?.board === id).map((p) => p.id)]);
      const touches = (ref: string) => gone.has(ref.slice(0, ref.indexOf('.')));
      for (const wire of Object.values(ws.wires)) if (touches(wire.from) || touches(wire.to)) delete ws.wires[wire.id];
      ws.pointers = ws.pointers.filter((p) => !touches(p.terminal));
      for (const key of Object.keys(ws.pinStatus)) if (touches(key)) delete ws.pinStatus[key];
      for (const g of gone) delete ws.parts[g];
      return { summary: `Tirou ${part.label}` };
    },
  }),
  tool({
    name: 'connect',
    title: 'Ligar um fio',
    description: 'Run a jumper wire between two terminals. The colour follows the net when you leave it out: red for supply, grey for ground, thick brown or blue for mains.',
    input: z.object({
      from: terminalRef,
      to: terminalRef,
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    }),
    edits: true,
    run: ({ ws, actor }, { from, to, color }) => {
      if (from === to) throw new ToolError('A wire needs two different terminals.');
      const ends = [findTerminal(ws, from), findTerminal(ws, to)];
      const taken = occupiedHoles(ws);
      for (const [i, ref] of [from, to].entries()) {
        if (ends[i]!.part.kind === 'breadboard-400' && taken.has(ref)) {
          throw new ToolError(`Hole ${ref} is already taken by ${taken.get(ref)}. Use another hole in the same row.`, 'Esse furo já está ocupado. Use outro da mesma linha.');
        }
      }
      if (Object.values(ws.wires).some((w) => (w.from === from && w.to === to) || (w.from === to && w.to === from))) {
        throw new ToolError(`${from} and ${to} are already wired together.`, 'Esses dois já estão ligados.');
      }
      const id = nextId('w', ws.wires);
      const { netOf } = buildNets(ws);
      const index = terminalIndex(ws);
      const roles = [from, to].flatMap((ref) => netOf(ref).terminals.map((t) => index.get(t)!.terminal.role));
      const auto = (['gnd', '12v', '5v', '3v3', 'vin'] as PinRole[]).find((r) => roles.includes(r));
      ws.wires[id] = {
        id, from, to, by: actor,
        color: color ?? (auto && WIRE_COLORS[auto]) ?? SIGNAL_COLORS[Object.keys(ws.wires).length % SIGNAL_COLORS.length]!,
      };
      const mains = mainsWires(ws).get(id);
      if (mains && !color) ws.wires[id].color = MAINS_COLORS[mains];
      const findings = checkCircuit(ws).filter((f) => f.severity !== 'info');
      return {
        summary: `Ligou ${pinLink(ws, from)} com ${pinLink(ws, to)}`,
        touched: [from, to],
        data: { wire: ws.wires[id], findings },
      };
    },
  }),
  tool({
    name: 'disconnect',
    title: 'Tirar um fio',
    description: 'Remove one wire by id.',
    input: z.object({ wire: z.string() }),
    edits: true,
    run: ({ ws }, { wire: id }) => {
      const wire = ws.wires[id];
      if (!wire) throw new ToolError(`There is no wire "${id}". Wires: ${Object.keys(ws.wires).join(', ') || 'none'}.`);
      delete ws.wires[id];
      return { summary: `Tirou o fio entre ${pinLink(ws, wire.from)} e ${pinLink(ws, wire.to)}`, touched: [wire.from, wire.to] };
    },
  }),
  tool({
    name: 'point_at',
    title: 'Apontar pinos',
    description: 'Point at one or more terminals in the 3D view, live, each with a short message beside it. Replaces what you were pointing at unless "keep" is true. Write messages in the language the user speaks, under 80 characters.',
    input: z.object({
      targets: z.array(z.object({ terminal: terminalRef, message: z.string().max(120).optional() })).min(1).max(12),
      keep: z.boolean().default(false),
      focus: z.boolean().default(false).describe('Also fly the camera to the first target.'),
    }),
    run: ({ ws, actor }, { targets, keep, focus }) => {
      targets.forEach((t) => findTerminal(ws, t.terminal));
      const refs = new Set(targets.map((t) => t.terminal));
      const kept = ws.pointers.filter((p) => !refs.has(p.terminal) && (keep || p.by !== actor));
      const added = targets.map((t) => ({ id: `${actor}:${t.terminal}`, terminal: t.terminal, message: t.message, by: actor }));
      ws.pointers = [...kept, ...added];
      if (focus) ws.view = { name: 'focus', target: targets[0]!.terminal, seq: ws.view.seq + 1 };
      return {
        summary: `Apontou ${targets.map((t) => pinLink(ws, t.terminal)).join(', ')}`,
        touched: [...refs],
        data: { pins: targets.map((t) => pinInfo(ws, t.terminal)) },
      };
    },
  }),
  tool({
    name: 'clear_pointers',
    title: 'Parar de apontar',
    description: 'Remove every pointer from the view, or only the ones on one terminal.',
    input: z.object({ terminal: terminalRef.optional() }),
    run: ({ ws }, { terminal }) => {
      ws.pointers = terminal ? ws.pointers.filter((p) => p.terminal !== terminal) : [];
      return { summary: terminal ? `Fechou o balão de ${pinLink(ws, terminal)}` : 'Limpou os apontamentos' };
    },
  }),
  tool({
    name: 'trace_net',
    title: 'Seguir a ligação',
    description: 'Everything electrically joined to a terminal, through wires, breadboard strips and legs. Highlights it in the view.',
    input: z.object({ terminal: terminalRef }),
    run: ({ ws, actor }, { terminal }) => {
      findTerminal(ws, terminal);
      const index = terminalIndex(ws);
      const net = buildNets(ws).netOf(terminal).terminals;
      const ends = net.filter((ref) => index.get(ref)!.terminal.role !== 'hole');
      const shown = [...new Set([terminal, ...ends])].slice(0, 12);
      // Like point_at, it replaces only your own pointers on the other pins.
      const kept = ws.pointers.filter((p) => p.by !== actor && !shown.includes(p.terminal));
      ws.pointers = [...kept, ...shown.map((ref) => ({ id: `${actor}:${ref}`, terminal: ref, by: actor }))];
      return { summary: `Seguiu a ligação de ${pinLink(ws, terminal)}`, touched: shown, data: { terminals: ends, holes: net.length - ends.length } };
    },
  }),
  tool({
    name: 'sketch',
    title: 'Desenhar na bancada',
    description: 'Draw on the bench surface with light: a freehand path, an arrow, a circle or a short text. Points are [x, z] millimetres. A circle takes its centre and a point on its edge. An arrow points at its last point. Text takes one point.',
    input: z.object({
      shape: z.enum(['path', 'arrow', 'circle', 'text']),
      points: z.array(point).min(1).max(400),
      text: z.string().max(60).optional(),
    }),
    edits: true,
    run: ({ ws, actor }, { shape, points, text }) => {
      if (shape !== 'text' && points.length < 2) throw new ToolError(`A ${shape} needs at least two points.`);
      if (shape === 'text' && !text) throw new ToolError('A text sketch needs "text".');
      const id = nextId('s', ws.sketches);
      ws.sketches[id] = { id, shape, points, text, by: actor };
      return { summary: text ? `Escreveu "${text}"` : 'Desenhou na bancada', touched: [id], data: { id } };
    },
  }),
  tool({
    name: 'erase_sketch',
    title: 'Apagar desenho',
    description: 'Erase one sketch by id, or all of them when no id is given.',
    input: z.object({ sketch: z.string().optional() }),
    edits: true,
    run: ({ ws }, { sketch }) => {
      if (sketch && !ws.sketches[sketch]) throw new ToolError(`There is no sketch "${sketch}".`);
      if (sketch) delete ws.sketches[sketch];
      else ws.sketches = {};
      return { summary: sketch ? 'Apagou um desenho' : 'Apagou os desenhos' };
    },
  }),
  tool({
    name: 'add_note',
    title: 'Anotar',
    description: 'Leave a note on the feed both of you read, saved with the bench. Use it for what is worth remembering, for example why A0 is an analog input and takes nothing digital. Write in the language the user speaks, short. Cite every pin, hole or part as a link inside the sentence, [text](ref): "[A0](board1.A0) é analógica", "o meio do [potenciômetro](pot1)", "o [furo j12](bb1.j12)". A link to something that is not on the bench is refused.',
    input: z.object({ text: z.string().trim().min(1).max(600) }),
    run: ({ ws }, { text }) => ({ summary: text, touched: checkRefs(ws, text) }),
  }),
  tool({
    name: 'check_circuit',
    title: 'Checar o circuito',
    description: 'Look for mistakes that damage parts: shorts, 5 V on a logic pin, a LED with no resistor, a motor on a pin, flash and boot pins, and mains wiring in every relay position. It is a list of known mistakes, not a simulation. Run it before you tell the user to power anything.',
    input: z.object({}),
    readOnly: true,
    run: ({ ws }) => {
      const findings = checkCircuit(ws);
      const bad = findings.filter((f) => f.severity !== 'info').length;
      return {
        summary: bad ? `Checou o circuito: ${bad} ${bad === 1 ? 'problema' : 'problemas'}` : 'Checou o circuito: nenhum erro conhecido',
        touched: findings.flatMap((f) => f.terminals),
        data: { findings },
      };
    },
  }),
  tool({
    name: 'set_pin_status',
    title: 'Conferir um pino',
    description: 'Record how a pin compares with the real board. "seen": its label was read in a photo. "mismatch": the real board disagrees, with a note on what it says. Only the user can mark a pin "verified".',
    input: z.object({
      terminal: terminalRef,
      status: z.enum(['source', 'seen', 'verified', 'mismatch']),
      note: z.string().max(160).optional(),
    }),
    edits: true,
    run: ({ ws, actor }, { terminal, status, note }) => {
      const { part } = findTerminal(ws, terminal);
      if (part.kind === 'breadboard-400') throw new ToolError('Breadboard holes have no status.');
      if (status === 'verified' && actor !== 'human') {
        throw new ToolError('Only the user can verify a pin, with the real board in hand. Ask them to read the label and press "Conferi" on the pin.');
      }
      ws.pinStatus[terminal] = { status, note, by: actor };
      const words = { source: 'voltou para não conferido', seen: 'foi visto em foto', verified: 'foi conferido na placa', mismatch: 'é diferente na placa' };
      return { summary: `${link(terminal, findTerminal(ws, terminal).terminal.label)} ${words[status]}`, touched: [terminal], data: pinInfo(ws, terminal) };
    },
  }),
  tool({
    name: 'set_view',
    title: 'Mudar a câmera',
    description: 'Move the camera: "top", "iso", "bottom" (the underside, mirrored as in real life) or "focus" on a terminal or part.',
    input: z.object({
      view: z.enum(['iso', 'top', 'bottom', 'focus']),
      target: z.string().optional().describe('Terminal or part id. Required for "focus".'),
    }),
    run: ({ ws }, { view, target }) => {
      if (view === 'focus' && !target) throw new ToolError('"focus" needs a target.');
      if (target) {
        if (target.includes('.')) terminalPoint(ws, target);
        else if (!ws.parts[target]) throw new ToolError(`There is no part "${target}".`);
      }
      ws.view = { name: view, target, seq: ws.view.seq + 1 };
      const words = { iso: 'em perspectiva', top: 'de cima', bottom: 'por baixo', focus: `de perto` };
      return { summary: `Olhou ${words[view]}` };
    },
  }),
  tool({
    name: 'set_hologram',
    title: 'Trocar entre sólido e holograma',
    description: 'How much of the scene is a see-through hologram, from 0 (solid) to 1 (all hologram). Values between cut the scene with a scan plane.',
    input: z.object({ amount: z.number().min(0).max(1) }),
    run: ({ ws }, { amount }) => {
      ws.hologram = amount;
      return { summary: amount > 0.5 ? 'Passou para holograma' : 'Voltou para sólido' };
    },
  }),
  tool({
    name: 'capture_view',
    title: 'Ver a tela',
    description: 'A picture of the 3D scene from the camera the user has now, without the side panels and with the terminal id beside each pointer. Needs the UI open in a browser.',
    input: z.object({}),
    readOnly: true,
    run: async ({ host }) => {
      if (!host.capture) throw new ToolError('No UI is open, so there is nothing to capture. Ask the user to open the bench in the browser.');
      return { summary: 'Olhou a tela', image: { data: await host.capture(), mimeType: 'image/png' } };
    },
  }),
  tool({
    name: 'undo',
    title: 'Desfazer',
    description: 'Undo the last change to the bench, whoever made it.',
    input: z.object({}),
    run: ({ history }) => {
      const what = history.undo();
      if (!what) throw new ToolError('Nothing to undo.', 'Nada para desfazer.');
      return { summary: `Desfez: ${what}` };
    },
  }),
  tool({
    name: 'redo',
    title: 'Refazer',
    description: 'Redo the change that was just undone.',
    input: z.object({}),
    run: ({ history }) => {
      const what = history.redo();
      if (!what) throw new ToolError('Nothing to redo.', 'Nada para refazer.');
      return { summary: `Refez: ${what}` };
    },
  }),
  tool({
    name: 'clear_workspace',
    title: 'Limpar a bancada',
    description: 'Start over with just the board. Can be undone. Ask the user first when the bench holds their work.',
    input: z.object({}),
    edits: true,
    run: ({ ws }) => {
      const board = Object.values(ws.parts).find((p) => p.kind === 'nodemcu-v3');
      ws.parts = board ? { [board.id]: board } : {};
      ws.wires = {};
      ws.sketches = {};
      ws.pointers = [];
      return { summary: 'Limpou a bancada' };
    },
  }),
  ...LIVE_TOOLS, ...SIM_TOOLS, ...REPLAY_TOOLS,
  ...PROJECT_TOOLS,
];

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
export const snapToGrid = snap;
