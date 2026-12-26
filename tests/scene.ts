// The real part and wire geometry, seen by a real camera, without a browser.
import * as THREE from 'three';
import { baseHeight, type Workspace } from '../src/core/index.js';
import type { PickScene } from '../src/web/scene/pick.js';

// Textures are painted on a canvas, which Node lacks. Their pixels do not matter to a ray.
const brush: unknown = new Proxy(() => brush, {
  get: (_, key) => (key === 'width' ? 0 : key === Symbol.toPrimitive ? () => 0 : brush),
  set: () => true,
});
Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => brush }) } });
const { buildPart } = await import('../src/web/scene/parts.js');
const { WireView } = await import('../src/web/scene/wires.js');

export function sceneOf(ws: Workspace, view: 'top' | 'iso' = 'iso'): PickScene {
  const [width, height] = [1200, 800];
  const camera = new THREE.PerspectiveCamera(30, width / height, 10, 3000);
  const direction = view === 'top' ? new THREE.Vector3(0, 1, 0.0008) : new THREE.Vector3(0.16, 1.02, 0.92);
  camera.position.set(-35, 0, 0).addScaledVector(direction.normalize(), 210);
  camera.lookAt(-35, 0, 0);
  camera.updateMatrixWorld(true);
  const parts = Object.values(ws.parts).map((part) => {
    const group = buildPart(part);
    group.position.set(part.x, baseHeight(ws, part), part.z);
    group.rotation.y = -THREE.MathUtils.degToRad(part.rotation);
    group.traverse((o) => { o.userData.part = part.id; });
    group.updateMatrixWorld(true);
    return group;
  });
  const wires = Object.values(ws.wires).map((wire) => {
    const { group, curve } = new WireView(ws, wire);
    group.updateMatrixWorld(true);
    return { id: wire.id, group, curve };
  });
  return { ws, camera, width, height, parts, wires };
}
