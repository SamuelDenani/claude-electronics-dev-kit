import type { ToolResult, KitEvent, LiveState, ReplayState, Screen, SimState, Workspace } from '../core/index.js';

export interface WireState {
  ws: Workspace;
  last?: KitEvent;
  canUndo: boolean;
  canRedo: boolean;
  /** The open project, and a number that grows when the list of projects or versions changes. */
  project?: { id: string; name: string; revision: number };
}

export type ServerMessage =
  | { type: 'state'; state: WireState }
  /** What boards say. On its own, so a value never drags the whole bench along. */
  | { type: 'live'; live: LiveState }
  /** The simulation, or null when the Simulado mode is off. */
  | { type: 'sim'; sim: SimState | null }
  /** The recorded day on screen, or null when the Replay mode is off. */
  | { type: 'replay'; replay: ReplayState | null }
  | { type: 'result'; id: number; ok: true; result: ToolResult }
  | { type: 'result'; id: number; ok: false; error: string }
  | { type: 'capture'; id: number };

export type ClientMessage =
  | { type: 'call'; id: number; tool: string; input: unknown }
  | { type: 'captured'; id: number; data: string }
  /** `touched` says the person just did something in this tab, which makes it the one Claude reads. */
  | { type: 'screen'; screen: Screen; touched: boolean };
