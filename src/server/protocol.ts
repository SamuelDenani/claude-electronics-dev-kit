import type { ToolResult, KitEvent, Workspace } from '../core/index.js';

export interface WireState {
  ws: Workspace;
  events: KitEvent[];
  last?: KitEvent;
  canUndo: boolean;
  canRedo: boolean;
}

export type ServerMessage =
  | { type: 'state'; state: WireState }
  | { type: 'result'; id: number; ok: true; result: ToolResult }
  | { type: 'result'; id: number; ok: false; error: string }
  | { type: 'capture'; id: number };

export type ClientMessage =
  | { type: 'call'; id: number; tool: string; input: unknown }
  | { type: 'captured'; id: number; data: string };
