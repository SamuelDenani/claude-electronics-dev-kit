import * as THREE from 'three';
import { defOf, snapPlacement, terminalPoint, type Part, type Point, type Workspace } from '../../core/index.js';

export type Selection = { type: 'terminal' | 'part' | 'wire'; id: string };

/** What is on screen right now, enough to tell what is under the cursor. */
export interface PickScene {
  ws: Workspace;
  camera: THREE.PerspectiveCamera;
  width: number;
  height: number;
  /** Every mesh under a group carries `userData.part` or `userData.wire`. */
  parts: THREE.Object3D[];
  wires: { id: string; group: THREE.Object3D; curve: THREE.Curve<THREE.Vector3> }[];
}

/** How close, in pixels, a thin wire is still the one that was meant. */
const WIRE_REACH = 4;
/** A hole only wins this close to its centre, in mm, so the body of the breadboard can be picked too. */
const HOLE_REACH = 1.6;
/** On any other part a pin wins only near where it is drawn, in mm: headers stand above their contact point. */
const PIN_REACH = 5.2;

export function project(scene: PickScene, p: Point): { x: number; y: number; visible: boolean } {
  const v = new THREE.Vector3(p.x, p.y, p.z).project(scene.camera);
  return { x: ((v.x + 1) / 2) * scene.width, y: ((1 - v.y) / 2) * scene.height, visible: v.z < 1 };
}

export function ray(scene: PickScene, x: number, y: number): THREE.Raycaster {
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(new THREE.Vector2((x / scene.width) * 2 - 1, 1 - (y / scene.height) * 2), scene.camera);
  return raycaster;
}

export function onPlane(scene: PickScene, x: number, y: number, height = 0): THREE.Vector3 | undefined {
  return ray(scene, x, y).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -height), new THREE.Vector3()) ?? undefined;
}

export function nearestTerminal(scene: PickScene, x: number, y: number, radius: number, options: { except?: string; only?: string } = {}): string | undefined {
  let best: string | undefined;
  let bestScore = radius;
  const right = new THREE.Vector3().setFromMatrixColumn(scene.camera.matrixWorld, 0).multiplyScalar(HOLE_REACH);
  for (const part of Object.values(scene.ws.parts)) {
    if (options.only && part.id !== options.only) continue;
    const isBreadboard = part.kind === 'breadboard-400';
    for (const t of defOf(part).terminals) {
      const ref = `${part.id}.${t.id}`;
      if (ref === options.except) continue;
      const at = terminalPoint(scene.ws, ref);
      const p = project(scene, at);
      const distance = Math.hypot(p.x - x, p.y - y);
      // Only a click meant for one part is strict about holes. A wire being dropped takes the nearest one.
      if (options.only && isBreadboard) {
        const edge = project(scene, { x: at.x + right.x, y: at.y + right.y, z: at.z + right.z });
        if (distance > Math.max(5, Math.hypot(edge.x - p.x, edge.y - p.y))) continue;
      }
      const score = distance + (isBreadboard ? 2 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = ref;
      }
    }
  }
  return best;
}

function wireNear(scene: PickScene, x: number, y: number): string | undefined {
  let best: string | undefined;
  let bestDistance = WIRE_REACH;
  const at = new THREE.Vector2(x, y);
  const line = new THREE.Line3();
  const on = new THREE.Vector3();
  for (const { id, curve } of scene.wires) {
    const points = curve.getPoints(48).map((p) => project(scene, p));
    for (let i = 1; i < points.length; i++) {
      line.start.set(points[i - 1]!.x, points[i - 1]!.y, 0);
      line.end.set(points[i]!.x, points[i]!.y, 0);
      const distance = line.closestPointToPoint(new THREE.Vector3(at.x, at.y, 0), true, on).distanceTo(new THREE.Vector3(at.x, at.y, 0));
      if (distance < bestDistance) {
        bestDistance = distance;
        best = id;
      }
    }
  }
  return best;
}

/** The pin of a part next to the very point that was hit. Screen distance would change with the zoom. */
function pinAt(scene: PickScene, part: string, point: THREE.Vector3): string | undefined {
  let best: string | undefined;
  let bestDistance = PIN_REACH;
  for (const t of defOf(scene.ws.parts[part]!).terminals) {
    const p = terminalPoint(scene.ws, `${part}.${t.id}`);
    const distance = point.distanceTo(new THREE.Vector3(p.x, p.y, p.z));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = `${part}.${t.id}`;
    }
  }
  return best;
}

/**
 * What a click at x, y means: whatever is visibly in front. A wire or a part hides the holes and pins behind it.
 */
export function pick(scene: PickScene, x: number, y: number, radius = 15): Selection | undefined {
  const hit = ray(scene, x, y)
    .intersectObjects([...scene.parts, ...scene.wires.map((w) => w.group)], true)
    .find((h) => h.object instanceof THREE.Mesh && h.object.visible && !h.object.userData.ghost);
  const wire = hit?.object.userData.wire as string | undefined;
  if (wire) return { type: 'wire', id: wire };
  const id = hit?.object.userData.part as string | undefined;
  const kind = id ? scene.ws.parts[id]?.kind : undefined;
  // The breadboard and the board are fields of pins: a wire lying over them still wins.
  const field = !kind || kind === 'breadboard-400' || kind === 'nodemcu-v3';
  const near = field ? wireNear(scene, x, y) : undefined;
  if (near) return { type: 'wire', id: near };
  const terminal = field ? nearestTerminal(scene, x, y, radius, { only: id }) : pinAt(scene, id!, hit!.point);
  if (terminal) return { type: 'terminal', id: terminal };
  return id ? { type: 'part', id } : undefined;
}

/** Where a part held by the cursor would land: on the breadboard when the cursor is over one, else on the mat. */
export function cursorPlacement(scene: PickScene, part: Part, x: number, y: number): ReturnType<typeof snapPlacement> | undefined {
  if (defOf(part).mountable) {
    for (const board of Object.values(scene.ws.parts)) {
      if (board.kind !== 'breadboard-400') continue;
      const { w, d, h } = defOf(board).size;
      const p = onPlane(scene, x, y, h);
      const turned = board.rotation % 180 !== 0;
      if (p && Math.abs(p.x - board.x) <= (turned ? d : w) / 2 && Math.abs(p.z - board.z) <= (turned ? w : d) / 2) {
        return snapPlacement(scene.ws, part, p);
      }
    }
  }
  const p = onPlane(scene, x, y);
  return p && snapPlacement(scene.ws, part, p);
}
