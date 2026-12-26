import { describe, expect, it } from 'vitest';
import { CATALOG, Engine, POTENTIOMETER_SCRIPT, buildNets, checkCircuit, citing, emptyWorkspace, playScript, terminalPoint, TOOLS, type Actor } from '../src/core/index.js';

const bench = async (script = POTENTIOMETER_SCRIPT) => {
  const engine = new Engine(emptyWorkspace());
  await playScript((t, i, a) => engine.call(t, i, a), script);
  return engine;
};
const rules = (engine: Engine) => checkCircuit(engine.workspace).map((f) => f.rule);
const call = (engine: Engine, tool: string, input: unknown = {}, actor: Actor = 'agent') => engine.call(tool, input, actor);

describe('NodeMCU V3 pinout', () => {
  const pins = CATALOG['nodemcu-v3']!.terminals;
  it('keeps the published order, USB toward the viewer', () => {
    const column = (side: number) => pins.filter((p) => Math.sign(p.x) === side).sort((a, b) => a.z - b.z).map((p) => p.label);
    expect(column(-1)).toEqual(['A0', 'G', 'VU', 'S3', 'S2', 'S1', 'SC', 'S0', 'SK', 'G', '3V', 'EN', 'RST', 'G', 'VIN']);
    expect(column(1)).toEqual(['D0', 'D1', 'D2', 'D3', 'D4', '3V', 'G', 'D5', 'D6', 'D7', 'D8', 'RX', 'TX', 'G', '3V']);
  });
  it('maps D labels to the right GPIO', () => {
    const map = Object.fromEntries(pins.filter((p) => p.label.startsWith('D')).map((p) => [p.label, p.gpio]));
    expect(map).toEqual({ D0: 'GPIO16', D1: 'GPIO5', D2: 'GPIO4', D3: 'GPIO0', D4: 'GPIO2', D5: 'GPIO14', D6: 'GPIO12', D7: 'GPIO13', D8: 'GPIO15' });
  });
  it('has unique ids and never starts verified', () => {
    // 30 header pins and the USB connector.
    expect(new Set(pins.map((p) => p.id)).size).toBe(31);
    expect(pins.some((p) => p.status === 'verified')).toBe(false);
  });
});

describe('the potentiometer circuit', () => {
  it('joins each leg to the right pin and has no known mistake', async () => {
    const engine = await bench();
    const { netOf } = buildNets(engine.workspace);
    expect(netOf('pot1.W').terminals).toContain('board1.A0');
    expect(netOf('pot1.1').terminals).toContain('board1.3V_1');
    expect(netOf('pot1.2').terminals).toContain('board1.G_1');
    expect(netOf('pot1.W').terminals).not.toContain('board1.G_1');
    expect(rules(engine)).toEqual(['unverified-pins']);
  });
  it('keeps legs in their holes when the breadboard moves', async () => {
    const engine = await bench();
    await call(engine, 'move_part', { part: 'bb1', position: [-60, 10] });
    const ws = engine.workspace;
    for (const [leg, hole] of Object.entries(ws.parts.pot1!.mount!.holes)) {
      const a = terminalPoint(ws, `pot1.${leg}`);
      const b = terminalPoint(ws, hole);
      expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(0.01);
    }
  });
});

describe('checks', () => {
  const wire = (from: string, to: string) => ({ tool: 'connect', input: { from, to } });
  const add = (kind: string, input = {}) => ({ tool: 'add_part', input: { kind, ...input } });
  it.each([
    ['short', [wire('board1.3V_1', 'board1.G_1')]],
    ['overvoltage', [wire('board1.VU', 'board1.A0')]],
    ['mixed-supplies', [wire('board1.VU', 'board1.3V_2')]],
    ['flash-pin', [add('resistor'), wire('board1.S1', 'r1.1')]],
    ['strapping-pin', [add('resistor'), wire('board1.D8', 'r1.1')]],
    ['led-without-resistor', [add('led'), wire('board1.D1', 'led1.A'), wire('board1.G_1', 'led1.K')]],
    ['motor-on-pin', [add('dc-motor'), wire('board1.D1', 'motor1.M+')]],
    ['motor-on-board-supply', [add('dc-motor'), wire('board1.VU', 'motor1.M+')]],
    ['pot-wiper-short', [add('potentiometer'), wire('board1.3V_1', 'pot1.W'), wire('board1.G_1', 'pot1.2')]],
    ['no-common-ground', [add('relay-2ch'), wire('board1.D1', 'relay1.IN1')]],
    ['relay-undervoltage', [add('relay-2ch'), wire('board1.3V_1', 'relay1.JD-VCC')]],
    ['relay-overvoltage', [add('relay-2ch'), add('pc-psu'), wire('psu1.12V', 'relay1.JD-VCC')]],
    ['relay-overvoltage', [add('relay-2ch'), add('pc-psu'), wire('psu1.12V', 'relay1.VCC')]],
    ['relay-jumper', [add('relay-2ch'), wire('board1.3V_1', 'relay1.VCC'), wire('relay1.JD-VCC', 'relay1.VCC_2')]],
  ])('finds %s', async (rule, script) => {
    expect(rules(await bench(script))).toContain(rule);
  });
  it('accepts a LED behind a resistor', async () => {
    const engine = await bench([add('led'), add('resistor'), wire('board1.D1', 'r1.1'), wire('r1.2', 'led1.A'), wire('led1.K', 'board1.G_1')]);
    expect(rules(engine)).toEqual(['unverified-pins']);
  });
  it('accepts the motor behind the relay with its own supply', async () => {
    const engine = await bench([
      add('relay-2ch'), add('pc-psu'), add('dc-motor'),
      wire('board1.VU', 'relay1.JD-VCC'), wire('board1.G_1', 'relay1.GND'), wire('board1.D1', 'relay1.IN1'),
      wire('psu1.12V', 'relay1.COM1'), wire('relay1.NO1', 'motor1.M+'), wire('motor1.M-', 'psu1.GND'),
    ]);
    expect(rules(engine)).toEqual(['unverified-pins']);
  });
});

describe('the 2-channel relay module', () => {
  const pins = CATALOG['relay-2ch']!.terminals;
  const add = { tool: 'add_part', input: { kind: 'relay-2ch' } };
  const wire = (from: string, to: string) => ({ tool: 'connect', input: { from, to } });

  it('has the 7 pins in the order of the real module', () => {
    const header = pins.filter((p) => p.z > 0).sort((a, b) => a.x - b.x);
    expect(header.map((p) => p.label)).toEqual(['JD-VCC', 'VCC', 'GND', 'GND', 'IN1', 'IN2', 'VCC']);
    expect(header.map((p) => p.id)).toEqual(['JD-VCC', 'VCC_2', 'GND_2', 'GND', 'IN1', 'IN2', 'VCC']);
    // The wider step is the space between the two groups.
    const steps = header.slice(1).map((p, i) => Math.round((p.x - header[i]!.x) * 100) / 100);
    expect(steps).toEqual([2.54, 2.54, 5.08, 2.54, 2.54, 2.54]);
  });
  it('marks the screw order as not checked', () => {
    expect(pins.filter((p) => p.z < 0).map((p) => p.status)).toEqual(Array(6).fill('source'));
  });
  it('accepts 5 V on JD-VCC with VCC on the 3V of the board', async () => {
    const engine = await bench([
      add, wire('board1.VU', 'relay1.JD-VCC'), wire('board1.G_1', 'relay1.GND_2'), wire('board1.3V_1', 'relay1.VCC'),
      wire('board1.D1', 'relay1.IN1'), wire('board1.D2', 'relay1.IN2'),
    ]);
    expect(rules(engine)).toEqual(['unverified-pins']);
  });
  it('keeps the usual jumper with everything on 5 V', async () => {
    const engine = await bench([add, wire('board1.VU', 'relay1.JD-VCC'), wire('relay1.JD-VCC', 'relay1.VCC_2')]);
    expect(rules(engine)).toEqual(['unverified-pins']);
  });
  it('opens a bench saved with the 4-pin module', async () => {
    const old = (await bench([add])).workspace;
    old.wires = Object.fromEntries(['GND', 'IN1', 'IN2', 'VCC', 'NO1', 'COM1', 'NC1', 'NO2', 'COM2', 'NC2'].map((id, i) => [
      `w${i}`, { id: `w${i}`, from: `board1.D${i % 9}`, to: `relay1.${id}`, color: '#ffffff', by: 'human' as const },
    ]));
    for (const w of Object.values(old.wires)) expect(() => terminalPoint(old, w.to)).not.toThrow();
    expect(() => checkCircuit(old)).not.toThrow();
  });
});

describe('engine', () => {
  it('undoes and redoes across actors', async () => {
    const engine = await bench();
    await call(engine, 'undo', {}, 'human');
    expect(Object.keys(engine.workspace.wires)).toHaveLength(2);
    await call(engine, 'redo', {}, 'human');
    expect(Object.keys(engine.workspace.wires)).toHaveLength(3);
  });
  it('leaves the bench untouched when a tool fails', async () => {
    const engine = await bench();
    const before = JSON.stringify(engine.workspace);
    await expect(call(engine, 'connect', { from: 'board1.A0', to: 'bb1.j12' })).rejects.toThrow(/already taken/);
    await expect(call(engine, 'add_part', { kind: 'led', hole: 'bb1.f10' })).rejects.toThrow();
    await expect(call(engine, 'connect', { from: 'board1.G', to: 'bb1.a1' })).rejects.toThrow(/Pick one/);
    expect(JSON.stringify(engine.workspace)).toBe(before);
  });
  it('lets only the human verify a pin', async () => {
    const engine = await bench();
    const input = { terminal: 'board1.A0', status: 'verified' };
    await expect(call(engine, 'set_pin_status', input)).rejects.toThrow(/Only the user/);
    await call(engine, 'set_pin_status', input, 'human');
    expect(engine.workspace.pinStatus['board1.A0']!.status).toBe('verified');
  });
  it('removes a breadboard with everything plugged into it', async () => {
    const engine = await bench();
    await call(engine, 'remove_part', { part: 'bb1' });
    expect(Object.keys(engine.workspace.parts)).toEqual(['board1']);
    expect(engine.workspace.wires).toEqual({});
    // What pointed at the potentiometer goes, what points at the board stays.
    expect(engine.workspace.pointers.map((p) => p.terminal)).toEqual(['board1.A0']);
  });
  it('gives every tool a unique snake_case name', () => {
    expect(new Set(TOOLS.map((t) => t.name)).size).toBe(TOOLS.length);
    for (const t of TOOLS) expect(t.name).toMatch(/^[a-z_]+$/);
  });
});

describe('feed and notes', () => {
  const note = (engine: Engine, text: string) => call(engine, 'add_note', { text });

  it('keeps a note with its links, apart from undo', async () => {
    const engine = await bench();
    const text = '[A0](board1.A0) é analógica, não ligue nada digital. Vai no [meio](pot1.W) do [potenciômetro](pot1), pelo [furo j12](bb1.j12) e não pelo [trilho](bb1.L+3).';
    await note(engine, text);
    expect(engine.workspace.feed.at(-1)).toMatchObject({ tool: 'add_note', actor: 'agent', summary: text, touched: ['board1.A0', 'pot1.W', 'pot1', 'bb1.j12', 'bb1.L+3'] });
    await call(engine, 'undo', {}, 'human');
    expect(engine.workspace.feed.map((e) => e.summary)).toContain(text);
  });

  it.each([
    ['[D9](board1.D9)', /board1 has no terminal "D9"/],
    ['[x](board7.A0)', /There is no part "board7"/],
    ['[x](led1)', /There is no part "led1"/],
    ['[x](constructor)', /There is no part "constructor"/],
    ['[furo](bb1.z99)', /bb1 has no terminal "z99"/],
    ['[A0](board1 A0)', /Malformed link/],
    ['[A0](board1.A0) e [D9](board1.D9)', /no terminal "D9"/],
  ])('refuses %s', async (text, error) => {
    const engine = await bench();
    const before = engine.workspace.feed.length;
    await expect(note(engine, text)).rejects.toThrow(error);
    expect(engine.workspace.feed).toHaveLength(before);
  });

  it('filters by the pin that was clicked, notes and actions alike', async () => {
    const engine = await bench();
    await note(engine, 'Sobre o [A0](board1.A0)');
    await note(engine, 'Sobre o [VU](board1.VU)');
    await note(engine, 'A0 sem link não conta');
    const about = citing(engine.workspace.feed, 'board1.A0').map((e) => e.tool);
    expect(about).toEqual(['point_at', 'connect', 'point_at', 'add_note']);
    expect(citing(engine.workspace.feed, 'board1.D1')).toEqual([]);
  });

  it('leaves out reading and the camera moves of the person', async () => {
    const engine = await bench([]);
    await call(engine, 'get_workspace');
    await call(engine, 'set_view', { view: 'top' }, 'human');
    await call(engine, 'set_hologram', { amount: 1 }, 'human');
    expect(engine.workspace.feed).toEqual([]);
    await call(engine, 'set_view', { view: 'iso' }, 'agent');
    expect(engine.workspace.feed).toHaveLength(1);
  });

  it('drops old actions before old notes when it is full', async () => {
    const engine = await bench([]);
    await note(engine, 'primeira');
    for (let i = 0; i < 520; i++) await call(engine, 'clear_pointers');
    expect(engine.workspace.feed).toHaveLength(500);
    expect(engine.workspace.feed[0]!.summary).toBe('primeira');
  });

  it('opens a bench saved before there was a feed', async () => {
    const { feed: _, ...old } = (await bench()).workspace;
    const engine = new Engine(old as never);
    expect(engine.workspace.feed).toEqual([]);
    expect(engine.workspace).toMatchObject({ parts: old.parts, wires: old.wires });
    await note(engine, 'Oi');
    expect(engine.workspace.feed).toHaveLength(1);
  });
});
