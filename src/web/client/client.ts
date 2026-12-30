import type { KitEvent, LiveState, ReplayState, Screen, SimState, ToolResult, Workspace } from '../../core/index.js';

export interface Snapshot {
  ws: Workspace;
  canUndo: boolean;
  canRedo: boolean;
  /** live: a server is on the other end. demo: the core runs in this page. */
  mode: 'live' | 'demo';
  link: 'connecting' | 'open' | 'lost';
  last?: KitEvent;
  /** The demo keeps no projects. */
  project?: { id: string; name: string; revision: number };
}

export interface Heard {
  state: LiveState;
  /** The server's clock minus this page's, so ages are right on a machine with a wrong clock. */
  offset: number;
}

/** What the UI needs from whatever runs the core. There are two: the server, and this very page. */
export interface KitClient {
  readonly snapshot: Snapshot | undefined;
  subscribe(listener: () => void): () => void;
  call(tool: string, input?: unknown): Promise<ToolResult>;
  /** What real boards say, apart from the snapshot. Undefined where there is no server to listen. */
  readonly live: Heard | undefined;
  /** The simulation, while the Simulado mode is on. */
  readonly sim: SimState | undefined;
  /** The recorded day on screen, while the Replay mode is on. */
  readonly replay: ReplayState | undefined;
  /** Hears of all three. */
  subscribeLive(listener: () => void): () => void;
  /** Lets the host answer capture_view with what this page is showing. */
  setCapture(capture: () => string): void;
  /** Tells the host what this tab shows, so Claude can read it. */
  report(screen: Screen, touched: boolean): void;
}
