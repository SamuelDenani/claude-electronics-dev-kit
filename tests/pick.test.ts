import { describe, expect, it } from 'vitest';
import { Engine, POTENTIOMETER_SCRIPT, emptyWorkspace, playScript, terminalPoint, type Point } from '../src/core/index.js';
import { pick, project, type PickScene } from '../src/web/scene/pick.js';
import { sceneOf } from './scene.js';

const bench = async () => {
  const engine = new Engine(emptyWorkspace());
  await playScript((t, i, a) => engine.call(t, i, a), POTENTIOMETER_SCRIPT);
  // A jumper the person laid across the breadboard, away from everything else.
  await engine.call('connect', { from: 'bb1.a22', to: 'bb1.e26' }, 'human');
  return engine;
};
const click = (scene: PickScene, p: Point) => {
  const at = project(scene, p);
  return pick(scene, at.x, at.y);
};
const above = (p: Point, up: number): Point => ({ x: p.x, y: p.y + up, z: p.z });

describe.each(['iso', 'top'] as const)('clicking on the bench, seen from %s', (view) => {
  const scene = async () => {
    const engine = await bench();
    return { engine, scene: sceneOf(engine.workspace, view) };
  };

  it('selects the potentiometer plugged in the breadboard, not the holes under it', async () => {
    const { scene: s, engine } = await scene();
    const pot = engine.workspace.parts.pot1!;
    // The can and the shaft, which a turned pot sticks out to one side.
    expect(click(s, { x: pot.x - 5, y: 8.5 + 16, z: pot.z })).toEqual({ type: 'part', id: 'pot1' });
    expect(click(s, { x: pot.x - 20, y: 8.5 + 15.6, z: pot.z })).toEqual({ type: 'part', id: 'pot1' });
  });

  it('selects a jumper lying over the holes, which can then be taken out', async () => {
    const { scene: s, engine } = await scene();
    const jumper = s.wires.find((w) => w.id === 'w4')!;
    for (const t of [0.25, 0.5, 0.75]) expect(click(s, jumper.curve.getPoint(t))).toEqual({ type: 'wire', id: 'w4' });
    // Its plug stands on the hole, so the hole is the wire now.
    expect(click(s, above(terminalPoint(engine.workspace, 'bb1.a22'), 6))).toEqual({ type: 'wire', id: 'w4' });
    await engine.call('disconnect', { wire: 'w4' }, 'human');
    expect(engine.workspace.wires.w4).toBeUndefined();
  });

  it('still reaches a free hole, a board pin and the breadboard itself', async () => {
    const { scene: s, engine } = await scene();
    const ws = engine.workspace;
    expect(click(s, terminalPoint(ws, 'bb1.c28'))).toEqual({ type: 'terminal', id: 'bb1.c28' });
    expect(click(s, terminalPoint(ws, 'board1.D6'))).toEqual({ type: 'terminal', id: 'board1.D6' });
    // The gap between the two halves and the strip beside the rails have no holes.
    expect(click(s, { x: ws.parts.bb1!.x, y: 8.5, z: 33 })).toEqual({ type: 'part', id: 'bb1' });
    expect(click(s, { x: ws.parts.bb1!.x - 18, y: 8.5, z: 25 })).toEqual({ type: 'part', id: 'bb1' });
    expect(click(s, { x: 0, y: 0, z: 55 })).toBeUndefined();
  });
});
