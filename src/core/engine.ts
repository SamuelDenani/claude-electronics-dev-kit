import type { Replay } from './replay.js';
import type { Simulation } from './sim.js';
import { ToolError } from './geometry.js';
import { TOOL_BY_NAME, type Host, type Tool, type ToolResult } from './tools.js';
import type { Actor, KitEvent, Library, Workspace } from './types.js';

type Doc = Pick<Workspace, 'name' | 'parts' | 'wires' | 'sketches' | 'pinStatus'>;
interface Step { doc: Doc; summary: string }

const docOf = (ws: Workspace): Doc =>
  structuredClone({ name: ws.name, parts: ws.parts, wires: ws.wires, sketches: ws.sketches, pinStatus: ws.pinStatus });

const FEED_LIMIT = 500;

/** What happens in the Simulado and Replay modes is no part of the bench, so it stays out of the diary. */
const SIMULATING = ['start_sim', 'set_input', 'step_sim', 'stop_sim', 'start_replay', 'seek_replay', 'stop_replay', 'save_scenario'];
/** Shuffling projects around is not part of any circuit's story. */
const SHELVING = ['create_project', 'save_project_as', 'open_project', 'rename_project', 'duplicate_project', 'delete_project', 'restore_project'];

/** Reading is not news, and neither is the person moving their own camera. */
const isNews = (tool: Tool, actor: Actor) =>
  SHELVING.includes(tool.name) || SIMULATING.includes(tool.name) ? false : tool.readOnly ? ['check_circuit', 'capture_view'].includes(tool.name)
    : !(actor === 'human' && ['set_view', 'set_hologram'].includes(tool.name));

export type Listener = (event: KitEvent, ws: Workspace) => void;

/**
 * The only way to change a workspace. The UI and the MCP server both end up in `call`, so they can never
 * do different things. Runs unchanged in Node and in the browser.
 */
export class Engine {
  /** The latest call, of any kind. */
  last?: KitEvent;
  /** The running simulation, when the Simulado mode is on. */
  sim?: Simulation;
  /** The recorded day on screen, when the Replay mode is on. Never together with a simulation. */
  replay?: Replay;
  host: Host = {};
  private seq: number;
  private ws: Workspace;
  private past: Step[] = [];
  private future: Step[] = [];
  private listeners = new Set<Listener>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(ws: Workspace, readonly library?: Library) {
    // Benches saved before the feed existed have none.
    this.ws = { ...ws, feed: ws.feed ?? [] };
    this.seq = this.ws.feed.at(-1)?.seq ?? 0;
  }

  get workspace(): Workspace {
    return this.ws;
  }

  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Calls run one at a time, in order. */
  call(name: string, input: unknown, actor: Actor): Promise<ToolResult> {
    const run = this.queue.then(() => this.execute(name, input, actor));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Another project takes the bench. The camera frames it anew, and undo never reaches into another project. */
  private load(ws: Workspace): void {
    const name = ws.view.name === 'focus' ? 'iso' : ws.view.name;
    this.ws = { ...ws, feed: ws.feed ?? [], hologram: this.ws.hologram, view: { name, seq: this.ws.view.seq + 1 } };
    this.past = [];
    this.future = [];
    this.seq = Math.max(this.seq, this.ws.feed.at(-1)?.seq ?? 0);
  }

  private async execute(name: string, input: unknown, actor: Actor): Promise<ToolResult> {
    const tool = TOOL_BY_NAME.get(name);
    if (!tool || !tool.audience.includes(actor)) throw new ToolError(`There is no tool "${name}".`);
    const parsed = tool.input.safeParse(input ?? {});
    if (!parsed.success) {
      throw new ToolError(parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
    }

    const draft = structuredClone(this.ws);
    const travel = (from: Step[], to: Step[]) => () => {
      const step = from.pop();
      if (!step) return undefined;
      to.push({ doc: docOf(this.ws), summary: step.summary });
      Object.assign(draft, structuredClone(step.doc));
      draft.pointers = draft.pointers.filter((p) => draft.parts[p.terminal.split('.')[0]!]);
      return step.summary;
    };
    let switched = false;
    const switchTo = async (project: string) => {
      this.load(await this.library!.open(project));
      switched = true;
    };
    let result: ToolResult;
    try {
      result = await tool.run(
        {
          ws: draft, actor, host: this.host, library: this.library, switchTo,
          sim: { current: () => this.sim, set: (sim) => { this.sim = sim; this.replay = undefined; } },
          replay: { current: () => this.replay, set: (replay) => { this.replay = replay; this.sim = undefined; } },
          history: { undo: travel(this.past, this.future), redo: travel(this.future, this.past) },
        },
        parsed.data,
      );
    } catch (error) {
      // The bench already changed, so the screens have to hear of it even though the call failed.
      if (switched) for (const listener of this.listeners) listener(this.last!, this.ws);
      throw error;
    }

    if (tool.edits) {
      this.past.push({ doc: docOf(this.ws), summary: result.summary });
      if (this.past.length > 200) this.past.shift();
      this.future = [];
    }
    if (!tool.readOnly && !switched) this.ws = draft;
    if (switched || (this.replay && !this.ws.parts[this.replay.board])) this.replay = undefined;
    // Another project, or a bench without that board, ends the simulation. A new wire changes what it reads.
    if (switched || (this.sim && !this.ws.parts[this.sim.board])) this.sim = undefined;
    else if (this.sim && !tool.readOnly && !SIMULATING.includes(tool.name)) this.sim.rewire(this.ws);

    const event: KitEvent = {
      seq: ++this.seq, at: new Date().toISOString(), actor, tool: name, summary: result.summary, touched: result.touched ?? [],
    };
    this.last = event;
    if (isNews(tool, actor)) {
      const feed = [...this.ws.feed, event];
      // Actions make room first, so notes outlive them.
      if (feed.length > FEED_LIMIT) feed.splice(Math.max(0, feed.findIndex((old) => old.tool !== 'add_note')), 1);
      this.ws = { ...this.ws, feed };
    }
    for (const listener of this.listeners) listener(event, this.ws);
    return result;
  }
}
