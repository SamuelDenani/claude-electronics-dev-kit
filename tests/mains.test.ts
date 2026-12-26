import { describe, expect, it } from 'vitest';
import { Engine, checkCircuit, emptyWorkspace, mainsWires, relayStates, FAN_SPEEDS } from '../src/core/index.js';

type Pair = [from: string, to: string];
/** The fan wiring of the bench: R1 picks speed A, at rest it hands the line to R2, which picks B. */
const FAN: Pair[] = [
  ['plug1.L', 'relay1.COM1'], ['relay1.NO1', 'fan1.A'], ['relay1.NC1', 'relay1.COM2'], ['relay1.NO2', 'fan1.B'], ['plug1.N', 'fan1.N'],
];

async function bench(wires: Pair[]) {
  const engine = new Engine(emptyWorkspace());
  for (const [kind, position] of [['relay-2ch', [45, -68]], ['mains-plug', [-20, -75]], ['ac-fan-motor', [120, -65]], ['breadboard-400', [-60, 30]]] as const) {
    await engine.call('add_part', { kind, position }, 'human');
  }
  for (const [from, to] of wires) await engine.call('connect', { from, to }, 'human');
  return engine;
}
const findings = async (wires: Pair[]) => checkCircuit((await bench(wires)).workspace);
const rules = async (wires: Pair[]) => (await findings(wires)).map((f) => f.rule);

describe('the fan on the 2-channel relay', () => {
  it('passes, with speed C left loose', async () => {
    expect(await rules(FAN)).toEqual(['loose-lead', 'unverified-pins']);
  });
  it('powers at most one speed, and only A with both relays on', async () => {
    const powered = relayStates((await bench(FAN)).workspace).map(({ on, live }) => [
      on.map((c) => c.channel).join(''),
      FAN_SPEEDS.filter((id) => live.some((g) => g.line && g.terminals.includes(`fan1.${id}`))).join(''),
    ]);
    expect(Object.fromEntries(powered)).toEqual({ '': '', '1': 'A', '2': 'B', '12': 'A' });
  });
  it('draws every mains wire apart from the low voltage ones', async () => {
    const engine = await bench([...FAN, ['board1.D1', 'relay1.IN1']]);
    const { workspace } = engine;
    expect([...mainsWires(workspace).values()].sort()).toEqual(['line', 'line', 'line', 'line', 'neutral']);
    const colors = Object.values(workspace.wires).map((w) => w.color);
    expect(colors.slice(0, 5).filter((c) => c === '#7a3b12')).toHaveLength(4);
    expect(colors[4]).toBe('#1f4fc4');
    expect(colors[5]).not.toMatch(/#7a3b12|#1f4fc4/);
  });
  it.each<[string, Pair[]]>([
    ['direct', [['plug1.L', 'plug1.N']]],
    ['through a relay that pulls in', [['plug1.L', 'relay1.COM1'], ['plug1.N', 'relay1.NO1']]],
  ])('finds the mains short, %s', async (_, wires) => {
    expect(await rules(wires)).toContain('mains-short');
  });
  it.each<[string, Pair[]]>([
    ['a board pin', [['plug1.L', 'board1.D1']]],
    ['the neutral on the board ground', [['plug1.N', 'board1.G_1']]],
    ['a relay header pin', [['plug1.L', 'relay1.IN1']]],
    ['a breadboard hole', [['plug1.L', 'bb1.a1']]],
    ['a contact that only closes when pulled in', [['plug1.L', 'relay1.COM1'], ['relay1.NO1', 'board1.D1']]],
    ['a loose speed lead, live through the winding', [['fan1.C', 'board1.D5']]],
  ])('finds mains on %s', async (_, wires) => {
    expect(await rules(wires)).toContain('mains-on-low-voltage');
  });
  it.each([['NC', 'NC'], ['NC', 'NO'], ['NO', 'NC'], ['NO', 'NO']])('finds two speeds powered with %s1 and %s2', async (first, second) => {
    // Each channel closes onto one speed in one position only, so only that combination powers both.
    const found = await findings([
      ['plug1.L', 'relay1.COM1'], ['plug1.L', 'relay1.COM2'], [`relay1.${first}1`, 'fan1.A'], [`relay1.${second}2`, 'fan1.B'],
    ]);
    expect(found.filter((f) => f.rule === 'fan-two-speeds')).toHaveLength(1);
  });
  it('warns when the neutral goes through a relay', async () => {
    const found = await findings([['plug1.N', 'relay1.COM1'], ['relay1.NO1', 'fan1.N']]);
    expect(found.find((f) => f.rule === 'neutral-through-relay')?.severity).toBe('warning');
    expect(found.filter((f) => f.severity === 'danger')).toEqual([]);
  });
});
