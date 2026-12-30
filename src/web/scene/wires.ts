import * as THREE from 'three';
import { splitRef, terminalPoint, type Wire, type Workspace } from '../../core/index.js';
import { blackPlastic, gold, holoLine, solid, tin } from './materials.js';

const HOUSING = 9;
const SEGMENTS = 72;

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);

interface End { point: THREE.Vector3; exit: THREE.Vector3; housing: boolean; usb: boolean }

function endFor(ws: Workspace, ref: string): End {
  const p = terminalPoint(ws, ref);
  const { partId, terminalId } = splitRef(ref);
  const kind = ws.parts[partId]!.kind;
  const usb = terminalId === 'USB';
  const housing = (kind === 'nodemcu-v3' && !usb) || kind === 'breadboard-400' || (kind === 'relay-2ch' && p.y < 10);
  const point = new THREE.Vector3(p.x, p.y, p.z);
  return { point, housing, usb, exit: point.clone().add(new THREE.Vector3(0, housing ? HOUSING + 0.6 : usb ? 1.7 : 1.4, 0)) };
}

export function wireCurve(a: THREE.Vector3, b: THREE.Vector3, seed = 0): THREE.CubicBezierCurve3 {
  const flat = Math.hypot(b.x - a.x, b.z - a.z);
  const lift = 9 + flat * 0.3 + (Math.abs(seed) % 5) * 1.6;
  const lean = new THREE.Vector3().subVectors(b, a).multiplyScalar(0.12);
  const side = new THREE.Vector3(-(b.z - a.z), 0, b.x - a.x).normalize().multiplyScalar(((Math.abs(seed) % 7) - 3) * 0.7);
  return new THREE.CubicBezierCurve3(
    a,
    a.clone().add(lean).add(side).setY(a.y + lift),
    b.clone().sub(lean).add(side).setY(b.y + lift),
    b,
  );
}

export class WireView {
  readonly group = new THREE.Group();
  readonly curve: THREE.CubicBezierCurve3;
  private tube: THREE.Mesh<THREE.TubeGeometry>;
  private far: THREE.Object3D[] = [];
  /** 0 to 1 while the wire is being laid. */
  growth = 1;

  constructor(ws: Workspace, readonly wire: Wire, readonly mains = false) {
    const from = endFor(ws, wire.from);
    const to = endFor(ws, wire.to);
    this.curve = wireCurve(from.exit, to.exit, hash(wire.id));
    const geometry = new THREE.TubeGeometry(this.curve, SEGMENTS, mains ? 1.5 : 0.78, 12);
    this.tube = new THREE.Mesh(geometry, solid(new THREE.Color(wire.color).getHex(), 0.42, 0, { clearcoat: 0.3 }));
    this.tube.castShadow = this.tube.receiveShadow = true;
    this.group.add(this.tube);
    const centre = new THREE.BufferGeometry().setFromPoints(this.curve.getPoints(60));
    const ghost = new THREE.Line(centre, holoLine);
    this.group.add(ghost);
    [from, to].forEach((end, i) => {
      const parts = end.usb
        ? [this.piece(new THREE.BoxGeometry(7, 3.4, 4.6), blackPlastic(), end.point, 0)]
        : end.housing
        ? [this.piece(new THREE.BoxGeometry(2.4, HOUSING, 2.4), blackPlastic(), end.point, HOUSING / 2 + 0.5), this.piece(new THREE.BoxGeometry(0.64, 2.4, 0.64), gold(), end.point, 0)]
        : [this.piece(new THREE.CylinderGeometry(mains ? 1.1 : 0.62, mains ? 1.1 : 0.62, 3, 12), tin(), end.point, 0.6)];
      if (i === 1) this.far = parts;
    });
    this.group.traverse((o) => { o.userData.wire = wire.id; });
  }

  private piece(geometry: THREE.BufferGeometry, material: THREE.Material, at: THREE.Vector3, dy: number): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(at.x, at.y + dy, at.z);
    mesh.castShadow = true;
    this.group.add(mesh);
    return mesh;
  }

  /** Lights the wire from 0, plain, to 1. Materials are shared, so it swaps to another and never changes one. */
  glow(level: number): void {
    const color = new THREE.Color(this.wire.color);
    const step = Math.ceil(level * 4) / 4;
    const lit = step ? { emissive: color.clone().lerp(new THREE.Color(1, 1, 1), 0.25).getHex(), emissiveIntensity: step * 0.9 } : {};
    this.tube.material = solid(color.getHex(), 0.42, 0, { clearcoat: 0.3, ...lit });
  }

  setGrowth(value: number): void {
    this.growth = value;
    const total = this.tube.geometry.index!.count;
    this.tube.geometry.setDrawRange(0, Math.floor((total * value) / 72) * 72);
    for (const o of this.far) o.visible = value > 0.97;
  }

  tip(): THREE.Vector3 {
    return this.curve.getPoint(this.growth);
  }

  dispose(): void {
    this.group.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.Line) o.geometry.dispose(); });
  }
}
