import type { KitEvent, ToolResult, Workspace } from '../../core/index.js';

export interface Snapshot {
  ws: Workspace;
  events: KitEvent[];
  canUndo: boolean;
  canRedo: boolean;
  /** live: a server is on the other end. demo: the core runs in this page. */
  mode: 'live' | 'demo';
  link: 'connecting' | 'open' | 'lost';
  last?: KitEvent;
}

/** What the UI needs from whatever runs the core. There are two: the server, and this very page. */
export interface KitClient {
  readonly snapshot: Snapshot | undefined;
  subscribe(listener: () => void): () => void;
  call(tool: string, input?: unknown): Promise<ToolResult>;
  /** Lets the host answer capture_view with what this page is showing. */
  setCapture(capture: () => string): void;
}
