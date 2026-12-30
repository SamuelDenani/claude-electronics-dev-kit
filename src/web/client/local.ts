import { Engine, POTENTIOMETER_SCRIPT, emptyWorkspace, playScript, type Actor, type ScriptStep, type SimState, type Workspace } from '../../core/index.js';
import { bundledFirmware } from './bundled-firmware.js';
import type { KitClient, Snapshot } from './client.js';
import { store, stored } from './storage.js';

const load = (): Workspace | undefined => {
  try {
    const raw = stored('workspace');
    const ws = raw ? (JSON.parse(raw) as Workspace) : undefined;
    return ws?.version === 1 ? ws : undefined;
  } catch {
    return undefined;
  }
};

/** Runs the core in the page. Same engine, same tools, no server. */
export class LocalClient implements KitClient {
  private engine: Engine;
  private listeners = new Set<() => void>();
  snapshot: Snapshot | undefined;
  sim: SimState | undefined;
  private liveListeners = new Set<() => void>();

  private constructor(ws: Workspace) {
    this.engine = new Engine(ws);
    this.engine.host = { firmware: bundledFirmware };
    this.engine.subscribe(() => this.publish());
    this.publish();
  }

  static async open(): Promise<LocalClient> {
    const saved = load();
    if (saved) return new LocalClient({ ...saved, hologram: 0 });
    const client = new LocalClient(emptyWorkspace());
    await playScript((tool, input, actor) => client.engine.call(tool, input, actor), POTENTIOMETER_SCRIPT);
    return client;
  }

  private publish(): void {
    const { engine } = this;
    this.snapshot = {
      ws: engine.workspace, last: engine.last,
      canUndo: engine.canUndo, canRedo: engine.canRedo, mode: 'demo', link: 'open',
    };
    try {
      store('workspace', JSON.stringify(engine.workspace));
    } catch { /* private window: the bench just is not remembered */ }
    this.listeners.forEach((l) => l());
    const sim = engine.sim?.state(engine.workspace);
    if (sim || this.sim) {
      this.sim = sim;
      this.liveListeners.forEach((l) => l());
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  call(tool: string, input: unknown = {}, actor: Actor = 'human') {
    return this.engine.call(tool, input, actor);
  }

  setCapture(capture: () => string): void {
    this.engine.host = { capture: async () => capture(), firmware: bundledFirmware };
  }

  /** No server, so no broker to listen to. */
  readonly live = undefined;
  /** And nothing is recorded. */
  readonly replay = undefined;
  subscribeLive(listener: () => void): () => void {
    this.liveListeners.add(listener);
    return () => this.liveListeners.delete(listener);
  }

  /** No Claude is on the other end of the demo. */
  report() {}

  play(script: ScriptStep[], signal: AbortSignal): Promise<void> {
    return playScript((tool, input, actor) => this.engine.call(tool, input, actor), script, { pause: true, signal });
  }
}
