import type { Actor, Workspace } from './types.js';

export const emptyWorkspace = (): Workspace => ({
  version: 1,
  name: 'Bancada',
  parts: {
    board1: { id: 'board1', kind: 'nodemcu-v3', label: 'ESP8266', x: 43.18, z: 0, rotation: 0, params: {} },
  },
  wires: {},
  sketches: {},
  pinStatus: {},
  pointers: [],
  view: { name: 'iso', seq: 0 },
  hologram: 0,
  feed: [],
});

export interface ScriptStep {
  tool: string;
  input: Record<string, unknown>;
  /** Pause after the step when it is played for someone to watch. */
  hold?: number;
}

/** The circuit that already works on the user's bench: a B1K potentiometer read on A0. */
export const POTENTIOMETER_SCRIPT: ScriptStep[] = [
  { tool: 'point_at', input: { targets: [{ terminal: 'board1.A0', message: 'A leitura entra aqui' }], focus: true }, hold: 2600 },
  { tool: 'add_part', input: { kind: 'breadboard-400', position: [-35.56, 0] }, hold: 900 },
  { tool: 'set_view', input: { view: 'iso' }, hold: 700 },
  { tool: 'add_part', input: { kind: 'potentiometer', hole: 'bb1.f10', rotation: 90, label: 'Potenciômetro B1K' }, hold: 1100 },
  { tool: 'connect', input: { from: 'board1.3V_1', to: 'bb1.j10' }, hold: 1000 },
  { tool: 'connect', input: { from: 'board1.A0', to: 'bb1.j12' }, hold: 1000 },
  { tool: 'connect', input: { from: 'board1.G_1', to: 'bb1.j14' }, hold: 1000 },
  { tool: 'check_circuit', input: {}, hold: 500 },
  {
    tool: 'point_at',
    input: { targets: [{ terminal: 'board1.A0', message: 'A leitura entra aqui' }, { terminal: 'pot1.W', message: 'O meio vai no A0' }] },
    hold: 0,
  },
];

export async function playScript(
  call: (tool: string, input: unknown, actor: Actor) => Promise<unknown>,
  script: ScriptStep[],
  options: { pause?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  for (const step of script) {
    if (options.signal?.aborted) return;
    await call(step.tool, step.input, 'agent');
    if (options.pause && step.hold) await new Promise((r) => setTimeout(r, step.hold));
  }
}
