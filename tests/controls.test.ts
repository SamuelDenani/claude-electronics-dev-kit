import { describe, expect, it } from 'vitest';
import { Engine, buildNets, checkCircuit, emptyWorkspace, isUnbuilt, mainsWires } from '../src/core/index.js';

type Pair = [from: string, to: string];
/** The fan bench with its switch, button and supply, as add_part ids name them. */
const PARTS = [
  { kind: 'relay-2ch', position: [45, -68] }, { kind: 'mains-plug', position: [-20, -75], rotation: 270 },
  { kind: 'ac-fan-motor', position: [120, -65], rotation: 90 }, { kind: 'breadboard-400', position: [101.6, 15.24] },
  { kind: 'push-button', hole: 'bb1.e6' }, { kind: 'slide-switch', hole: 'bb1.c18', rotation: 90 },
  { kind: 'fuse', position: [-5.08, -50.8] }, { kind: 'usb-charger', position: [-20.32, -17.78] },
];
const CONTROLS: Pair[] = [['board1.D3', 'bb1.a6'], ['board1.G_4', 'bb1.j8'], ['board1.D5', 'bb1.a19'], ['board1.G_5', 'bb1.a18']];
const MOTOR: Pair[] = [['relay1.NO1', 'fan1.A'], ['relay1.NC1', 'relay1.COM2'], ['relay1.NO2', 'fan1.B'], ['plug1.N', 'fan1.N']];
const SUPPLY: Pair[] = [
  ['plug1.L', 'fuse1.1'], ['fuse1.2', 'relay1.COM1'], ['fuse1.2', 'charger1.L'], ['plug1.N', 'charger1.N'], ['charger1.USB', 'board1.USB'],
];
const ALL = [...CONTROLS, ...MOTOR, ...SUPPLY];

async function bench(wires: Pair[]) {
  const engine = new Engine(emptyWorkspace());
  for (const part of PARTS) await engine.call('add_part', part, 'human');
  for (const [from, to] of wires) await engine.call('connect', { from, to }, 'human');
  return engine;
}
const findings = async (wires: Pair[]) => checkCircuit((await bench(wires)).workspace);
const rules = async (wires: Pair[]) => (await findings(wires)).map((f) => f.rule);
const without = (wires: Pair[], to: string) => wires.filter((w) => w[1] !== to);

describe('the fan with its switch, button and supply', () => {
  it('has no error: only the D3 boot warning', async () => {
    const found = (await findings(ALL)).filter((f) => f.severity !== 'info');
    expect(found.map((f) => [f.rule, f.severity])).toEqual([['strapping-pin', 'warning']]);
  });
  it('plugs the button across the gap and takes two diagonal legs', async () => {
    const { workspace } = await bench(ALL);
    expect(workspace.parts.btn1!.mount!.holes).toEqual({ '1a': 'bb1.e6', '1b': 'bb1.f6', '2a': 'bb1.e8', '2b': 'bb1.f8' });
    const { netOf } = buildNets(workspace);
    expect(netOf('board1.D3').terminals).toContain('btn1.1a');
    expect(netOf('board1.G_4').terminals).toContain('btn1.2b');
    expect(netOf('board1.D3')).not.toBe(netOf('board1.G_4'));
    expect(netOf('board1.D5').terminals).toContain('sw1.C');
    expect(netOf('board1.G_5').terminals).toContain('sw1.1');
    expect(netOf('sw1.2').terminals.every((ref) => ref === 'sw1.2' || ref.startsWith('bb1.'))).toBe(true);
  });
  it('carries mains through the fuse, never on the USB cable', async () => {
    const { workspace } = await bench(ALL);
    const mains = mainsWires(workspace);
    const kindOf = (from: string, to: string) => mains.get(Object.values(workspace.wires).find((w) => w.from === from && w.to === to)!.id);
    expect(SUPPLY.map(([from, to]) => kindOf(from, to))).toEqual(['line', 'line', 'line', 'neutral', undefined]);
  });
  it.each(['sw1.1', 'sw1.C', 'sw1.2', 'btn1.1a', 'btn1.2b', 'bb1.a1', 'board1.D5', 'board1.USB', 'charger1.USB'])('finds mains on %s', async (pin) => {
    const found = await findings([['fuse1.1', 'plug1.L'], ['fuse1.2', pin]]);
    expect(found.find((f) => f.rule === 'mains-on-low-voltage')?.severity).toBe('danger');
  });
  it.each<Pair>([['relay1.NO1', 'charger1.L'], ['relay1.NC1', 'charger1.L'], ['relay1.NO1', 'charger1.N']])('warns when the charger hangs on %s', async (...wire) => {
    const found = await findings([...without(ALL, 'charger1.L'), wire]);
    expect(found.find((f) => f.rule === 'charger-switched')?.severity).toBe('warning');
  });
  it('warns when the charger has no fuse before it', async () => {
    const found = await findings([...without(ALL, 'charger1.L'), ['plug1.L', 'charger1.L']]);
    expect(found.find((f) => f.rule === 'charger-unfused')?.severity).toBe('warning');
    expect(found.filter((f) => f.severity === 'danger')).toEqual([]);
    expect(await rules(ALL)).not.toContain('charger-switched');
    expect(await rules(ALL)).not.toContain('charger-unfused');
  });
  it('calls the fuse and the charger not mounted until every pin is verified', async () => {
    const engine = await bench([]);
    const unbuilt = () => Object.values(engine.workspace.parts).filter((p) => isUnbuilt(engine.workspace, p)).map((p) => p.id);
    expect(unbuilt()).toEqual(['fuse1', 'charger1']);
    for (const terminal of ['fuse1.1', 'fuse1.2']) await engine.call('set_pin_status', { terminal, status: 'verified' }, 'human');
    expect(unbuilt()).toEqual(['charger1']);
  });
});
