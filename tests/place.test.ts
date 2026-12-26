import { describe, expect, it } from 'vitest';
import { CATALOG, Engine, emptyWorkspace, terminalPoint, type Part, type Point } from '../src/core/index.js';
import { cursorPlacement, project, type PickScene } from '../src/web/scene/pick.js';
import { sceneOf } from './scene.js';

const held = (kind: string, rotation: Part['rotation'] = 0): Part =>
  ({ id: 'held', kind, label: '', x: 0, z: 0, rotation, params: { ...CATALOG[kind]!.defaults } });
const over = (scene: PickScene, part: Part, p: Point) => {
  const at = project(scene, p);
  return cursorPlacement(scene, part, at.x, at.y)!;
};

const bench = async () => {
  const engine = new Engine(emptyWorkspace());
  await engine.call('add_part', { kind: 'breadboard-400', position: [-35.56, 0] }, 'human');
  return engine;
};

describe('placing a part with the cursor', () => {
  it('snaps the legs into the holes under it, and add_part lands it there', async () => {
    const engine = await bench();
    const scene = sceneOf(engine.workspace);
    const hole = terminalPoint(engine.workspace, 'bb1.f10');
    // A little off the hole, as a hand would be.
    const { part, fits } = over(scene, held('potentiometer', 90), { x: hole.x + 0.6, y: hole.y, z: hole.z - 0.5 });
    expect(fits).toBe(true);
    // The cursor holds the part by its middle.
    expect(part.mount?.holes).toEqual({ '1': 'bb1.f8', W: 'bb1.f10', '2': 'bb1.f12' });
    const { data } = await engine.call('add_part', { kind: part.kind, position: [part.x, part.z], rotation: part.rotation }, 'human');
    expect((data as Part).mount).toEqual(part.mount);
  });

  it('will not drop a part onto another one or into taken holes', async () => {
    const engine = await bench();
    await engine.call('add_part', { kind: 'resistor', hole: 'bb1.a5' }, 'human');
    const scene = sceneOf(engine.workspace);
    expect(over(scene, held('resistor'), terminalPoint(engine.workspace, 'bb1.a5')).fits).toBe(false);
    const board = engine.workspace.parts.board1!;
    expect(over(scene, held('dc-motor'), { x: board.x, y: 0, z: board.z }).fits).toBe(false);
    expect(over(scene, held('dc-motor'), { x: -35, y: 0, z: 90 }).fits).toBe(true);
  });
});
