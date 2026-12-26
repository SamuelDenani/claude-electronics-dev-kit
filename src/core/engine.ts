import { ToolError } from './geometry.js';
import { TOOL_BY_NAME, type Host, type ToolResult } from './tools.js';
import type { Actor, KitEvent, Workspace } from './types.js';

type Doc = Pick<Workspace, 'name' | 'parts' | 'wires' | 'sketches' | 'pinStatus'>;
interface Step { doc: Doc; summary: string }

const docOf = (ws: Workspace): Doc =>
  structuredClone({ name: ws.name, parts: ws.parts, wires: ws.wires, sketches: ws.sketches, pinStatus: ws.pinStatus });

export type Listener = (event: KitEvent, ws: Workspace) => void;

/**
 * The only way to change a workspace. The UI and the MCP server both end up in `call`, so they can never
 * do different things. Runs unchanged in Node and in the browser.
 */
export class Engine {
  readonly events: KitEvent[] = [];
  host: Host = {};
  private seq = 0;
  private past: Step[] = [];
  private future: Step[] = [];
  private listeners = new Set<Listener>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private ws: Workspace) {}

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
    const result = await tool.run(
      { ws: draft, actor, host: this.host, history: { undo: travel(this.past, this.future), redo: travel(this.future, this.past) } },
      parsed.data,
    );

    if (tool.edits) {
      this.past.push({ doc: docOf(this.ws), summary: result.summary });
      if (this.past.length > 200) this.past.shift();
      this.future = [];
    }
    if (!tool.readOnly) this.ws = draft;

    const event: KitEvent = {
      seq: ++this.seq, at: new Date().toISOString(), actor, tool: name, summary: result.summary, touched: result.touched ?? [],
    };
    this.events.push(event);
    if (this.events.length > 200) this.events.shift();
    for (const listener of this.listeners) listener(event, this.ws);
    return result;
  }
}
