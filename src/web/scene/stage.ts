import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { defOf, holesUnder, overlapping, snap, terminalPoint, baseHeight, type Actor, type KitEvent, type Part, type Workspace } from '../../core/index.js';
import { GlassCompositor, type GlassPanel } from './glass.js';
import { PointerView, buildScanPlane, buildSketch } from './light.js';
import { buildMat, studioEnvironment } from './mat.js';
import { FONT, LIGHT, holoFill, setScan } from './materials.js';
import { buildPart } from './parts.js';
import { WireView, wireCurve } from './wires.js';

export type StageMode = 'select' | 'pen';

export interface ScreenPoint { x: number; y: number; visible: boolean }

export interface StageCallbacks {
  onHover(terminal: string | undefined, touch: boolean): void;
  onSelect(target: Selection | undefined): void;
  onConnect(from: string, to: string): void;
  onMove(part: string, x: number, z: number): void;
  onSketch(points: [number, number][]): void;
  onFrame(): void;
}

export type Selection = { type: 'terminal' | 'part' | 'wire'; id: string };

interface PartView { part: Part; key: string; group: THREE.Group; target: THREE.Vector3; settle: number }

const MOTION = typeof matchMedia === 'undefined' || !matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Stage {
  readonly camera = new THREE.PerspectiveCamera(30, 1, 10, 3000);
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private glass: GlassCompositor;
  private controls: OrbitControls;
  private mat = buildMat();
  private scan = buildScanPlane();
  private parts = new Map<string, PartView>();
  private wires = new Map<string, WireView>();
  private sketches = new Map<string, THREE.Group>();
  private pointers = new Map<string, PointerView>();
  private ws?: Workspace;
  private hologram = 1;
  private viewSeq = -1;
  /** The user moved the camera, so it stays where they left it. */
  private steered = false;
  /** Share of the full resolution. Drops by itself when the machine cannot keep up. */
  private quality = 1;
  private slow = { frames: 0, total: 0, last: 0 };
  adaptive = true;
  private crowd = '';
  private flight?: { from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3]; t: number };
  private clock = new THREE.Clock();
  private time = 0;
  private awakeUntil = 0;
  private frame = 0;
  private width = 1;
  private height = 1;
  private inset = { left: 0, right: 0, top: 0, bottom: 0 };
  private drag?: { kind: 'wire' | 'part' | 'pen' | 'orbit' | 'idle'; startX: number; startY: number; moved: boolean; from?: string; offset?: THREE.Vector3; line?: THREE.Mesh; points?: [number, number][]; preview?: THREE.Object3D; over?: string };
  private raycaster = new THREE.Raycaster();
  selection?: Selection;
  mode: StageMode = 'select';
  hover?: string;

  constructor(private canvas: HTMLCanvasElement, private panels: () => GlassPanel[], private on: StageCallbacks) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.localClippingEnabled = true;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.VSMShadowMap;
    this.glass = new GlassCompositor(this.renderer, 4);

    this.scene.background = new THREE.Color(0xa9adb1);
    this.scene.environment = studioEnvironment(this.renderer);
    this.scene.environmentIntensity = 0.5;
    // One huge softbox up front, with wide soft shadows.
    const key = new THREE.DirectionalLight(0xfff3e2, 2.15);
    key.position.set(-120, 320, 90);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    Object.assign(key.shadow.camera, { left: -230, right: 230, top: 230, bottom: -230, near: 100, far: 650 });
    key.shadow.bias = -0.0005;
    key.shadow.radius = 14;
    key.shadow.blurSamples = 24;
    // The reflector behind: draws a bright edge around everything on the bench.
    const back = new THREE.DirectionalLight(0xffffff, 2.4);
    back.position.set(150, 70, -240);
    const fill = new THREE.DirectionalLight(0x8fd6e0, 0.32);
    fill.position.set(200, 120, 160);
    // Seen from below, the board still needs light on its underside.
    const under = new THREE.DirectionalLight(0xcfe6ea, 1.1);
    under.position.set(40, -200, 60);
    this.scene.add(key, back, fill, under, this.mat, this.scan);

    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.09, minDistance: 70, maxDistance: 620, zoomSpeed: 0.8, rotateSpeed: 0.75 });
    this.controls.addEventListener('start', () => {
      this.flight = undefined;
      this.steered = true;
    });
    this.controls.addEventListener('change', () => this.wake(400));
    this.bindInput();
    this.frame = requestAnimationFrame(this.loop);
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.controls.dispose();
    this.glass.dispose();
    this.renderer.dispose();
  }

  wake(ms = 1200): void {
    this.awakeUntil = Math.max(this.awakeUntil, performance.now() + ms);
  }

  resize(width: number, height: number, inset: Stage['inset']): void {
    const moved = width !== this.width || height !== this.height;
    this.width = width;
    this.height = height;
    this.inset = inset;
    const ratio = Math.min(window.devicePixelRatio || 1, 2) * this.quality;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    this.glass.resize(width, height, ratio);
    this.camera.aspect = width / height;
    // Centre the scene in the part of the screen the panels leave free.
    this.camera.setViewOffset(width, height, (inset.right - inset.left) / 2, (inset.bottom - inset.top) / 2, width, height);
    this.camera.updateProjectionMatrix();
    if (this.ws && !this.steered && moved) this.goTo(this.ws, true);
    this.wake();
  }

  // --- workspace -> scene ------------------------------------------------------------------------------------

  update(ws: Workspace, event?: KitEvent): void {
    const first = !this.ws;
    this.ws = ws;
    for (const part of Object.values(ws.parts)) {
      const key = `${part.kind}|${JSON.stringify(part.params)}`;
      let view = this.parts.get(part.id);
      const target = new THREE.Vector3(part.x, baseHeight(ws, part), part.z);
      if (!view || view.key !== key) {
        if (view) this.scene.remove(view.group);
        const group = buildPart(part);
        group.position.copy(target);
        group.traverse((o) => { o.userData.part = part.id; });
        view = { part, key, group, target, settle: first || !MOTION ? 1 : 0 };
        if (!first && MOTION) group.position.y += 34;
        this.scene.add(group);
        this.parts.set(part.id, view);
      }
      view.part = part;
      view.target = target;
      view.group.rotation.y = -THREE.MathUtils.degToRad(part.rotation);
    }
    for (const [id, view] of this.parts) {
      if (!ws.parts[id]) {
        this.scene.remove(view.group);
        this.parts.delete(id);
      }
    }

    for (const [id, view] of this.wires) {
      const wire = ws.wires[id];
      const stale = !wire || wire.from !== view.wire.from || wire.to !== view.wire.to || wire.color !== view.wire.color
        || JSON.stringify([terminalPoint(ws, wire.from), terminalPoint(ws, wire.to)]) !== view.group.userData.ends;
      if (stale) {
        this.scene.remove(view.group);
        view.dispose();
        this.wires.delete(id);
      }
    }
    for (const wire of Object.values(ws.wires)) {
      if (this.wires.has(wire.id)) continue;
      const view = new WireView(ws, wire);
      view.group.userData.ends = JSON.stringify([terminalPoint(ws, wire.from), terminalPoint(ws, wire.to)]);
      const isNew = !first && MOTION && event?.tool === 'connect';
      view.setGrowth(isNew ? 0 : 1);
      this.scene.add(view.group);
      this.wires.set(wire.id, view);
    }

    for (const [id, group] of this.sketches) {
      if (!ws.sketches[id]) {
        this.scene.remove(group);
        this.sketches.delete(id);
      }
    }
    for (const sketch of Object.values(ws.sketches)) {
      if (this.sketches.has(sketch.id)) continue;
      const group = buildSketch(sketch);
      this.scene.add(group);
      this.sketches.set(sketch.id, group);
    }

    const wanted = new Set(ws.pointers.map((p) => p.id));
    // The feed's own light stays until the mouse leaves, unless what it shines on is gone.
    for (const [id, view] of this.pointers) if (!wanted.has(id) && !(id.startsWith('preview:') && this.spot(id.split(':')[2]!))) view.closing = true;
    for (const pointer of ws.pointers) this.shine(pointer.id, pointer.by, terminalPoint(ws, pointer.terminal));

    const crowd = Object.values(ws.parts).map((p) => `${p.id}:${p.x},${p.z}`).join() + (ws.pointers.length > 2);
    if (ws.view.seq !== this.viewSeq) {
      this.steered = false;
      this.goTo(ws, first);
    } else if (crowd !== this.crowd && !this.steered && ws.view.name !== 'focus') this.goTo(ws, false);
    this.crowd = crowd;
    if (this.selection && !this.exists(this.selection)) this.on.onSelect(undefined);
    this.wake(2600);
  }

  private shine(id: string, by: Actor, at: { x: number; y: number; z: number }): void {
    let view = this.pointers.get(id);
    if (!view) {
      view = new PointerView(id, by);
      this.pointers.set(id, view);
      this.scene.add(view.group);
    }
    view.closing = false;
    view.group.position.set(at.x, at.y, at.z);
  }

  /** Where a terminal is, or the top of a part. */
  private spot(ref: string): { x: number; y: number; z: number } | undefined {
    const part = this.ws?.parts[ref.split('.')[0]!];
    if (!part) return undefined;
    return ref.includes('.') ? terminalPoint(this.ws!, ref) : { x: part.x, y: baseHeight(this.ws!, part) + defOf(part).size.h, z: part.z };
  }

  /** Lights a pin or part named in the feed, on this screen only. */
  highlight(ref?: string, by: Actor = 'agent'): void {
    for (const [id, view] of this.pointers) if (id.startsWith('preview:')) view.closing = true;
    const at = ref ? this.spot(ref) : undefined;
    if (at) this.shine(`preview:${by}:${ref}`, by, at);
    this.setHover(at && ref!.includes('.') ? ref : undefined, false);
    this.wake();
  }

  private exists(s: Selection): boolean {
    const ws = this.ws!;
    return s.type === 'wire' ? Boolean(ws.wires[s.id]) : Boolean(ws.parts[s.id.split('.')[0]!]);
  }

  // --- camera ------------------------------------------------------------------------------------------------

  private goTo(ws: Workspace, instant: boolean): void {
    this.viewSeq = ws.view.seq;
    const { name, target: ref } = ws.view;
    const box = new THREE.Box3();
    let direction = new THREE.Vector3(0.16, 1.02, 0.92);
    let up = 0;
    const include = (part: Part) => {
      const { w, d, h } = defOf(part).size;
      const turned = part.rotation % 180 !== 0;
      const y = baseHeight(ws, part);
      box.expandByPoint(new THREE.Vector3(part.x - (turned ? d : w) / 2, y, part.z - (turned ? w : d) / 2));
      box.expandByPoint(new THREE.Vector3(part.x + (turned ? d : w) / 2, y + h, part.z + (turned ? w : d) / 2));
    };
    if (name === 'focus' && ref) {
      if (ref.includes('.')) {
        const p = terminalPoint(ws, ref);
        const c = new THREE.Vector3(p.x, p.y, p.z);
        box.setFromCenterAndSize(c, new THREE.Vector3(34, 14, 34));
      } else include(ws.parts[ref]!);
      direction = new THREE.Vector3(-0.2, 1, 0.75);
    } else {
      Object.values(ws.parts).forEach(include);
      if (name === 'top') direction = new THREE.Vector3(0, 1, 0.0008);
      if (name === 'bottom') direction = new THREE.Vector3(0, -1, -0.0008);
      up = name === 'iso' ? 4 : 0;
    }
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(80, 10, 80));
    const centre = box.getCenter(new THREE.Vector3());
    centre.y += up;

    // Distance that fits every corner inside the free area.
    direction.normalize();
    // A row of callouts needs room on both sides of the board.
    const margin = ws.pointers.length > 2 && this.width > 760 ? 300 : 0;
    const free = { w: Math.max(160, this.width - this.inset.left - this.inset.right - margin), h: Math.max(160, this.height - this.inset.top - this.inset.bottom) };
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const tanV = tan * (free.h / this.height);
    const tanH = tan * (free.w / this.height);
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), direction).normalize();
    if (name === 'top' || name === 'bottom') right.set(1, 0, 0);
    const rise = new THREE.Vector3().crossVectors(direction, right).normalize();
    let distance = 0;
    for (let i = 0; i < 8; i++) {
      const corner = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(centre);
      const depth = corner.dot(direction);
      distance = Math.max(distance, depth + Math.abs(corner.dot(right)) / tanH, depth + Math.abs(corner.dot(rise)) / tanV);
    }
    distance = THREE.MathUtils.clamp(distance * (name === 'iso' ? 0.98 : 1.1), 80, 600);
    const position = centre.clone().addScaledVector(direction, distance);
    if (instant || !MOTION) {
      this.camera.position.copy(position);
      this.controls.target.copy(centre);
      this.controls.update();
      this.flight = undefined;
    } else {
      this.flight = { from: [this.camera.position.clone(), this.controls.target.clone()], to: [position, centre], t: 0 };
    }
    this.wake(1800);
  }

  // --- screen <-> scene --------------------------------------------------------------------------------------

  project(point: { x: number; y: number; z: number }): ScreenPoint {
    const v = new THREE.Vector3(point.x, point.y, point.z).project(this.camera);
    return { x: ((v.x + 1) / 2) * this.width, y: ((1 - v.y) / 2) * this.height, visible: v.z < 1 };
  }

  projectTerminal(ref: string): ScreenPoint | undefined {
    if (!this.ws?.parts[ref.split('.')[0]!]) return undefined;
    return this.project(terminalPoint(this.ws, ref));
  }

  private nearestTerminal(x: number, y: number, radius: number, except?: string): string | undefined {
    if (!this.ws) return undefined;
    let best: string | undefined;
    let bestScore = radius;
    for (const part of Object.values(this.ws.parts)) {
      const isBreadboard = part.kind === 'breadboard-400';
      for (const t of defOf(part).terminals) {
        const ref = `${part.id}.${t.id}`;
        if (ref === except) continue;
        const p = this.project(terminalPoint(this.ws, ref));
        const distance = Math.hypot(p.x - x, p.y - y) + (isBreadboard ? 2 : 0);
        if (distance < bestScore) {
          bestScore = distance;
          best = ref;
        }
      }
    }
    return best;
  }

  private nearestWire(x: number, y: number): string | undefined {
    let best: string | undefined;
    let bestDistance = 9;
    for (const [id, view] of this.wires) {
      for (let i = 0; i <= 40; i++) {
        const p = this.project(view.curve.getPoint(i / 40));
        const distance = Math.hypot(p.x - x, p.y - y);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = id;
        }
      }
    }
    return best;
  }

  private ray(x: number, y: number): THREE.Raycaster {
    this.raycaster.setFromCamera(new THREE.Vector2((x / this.width) * 2 - 1, 1 - (y / this.height) * 2), this.camera);
    return this.raycaster;
  }

  private partAt(x: number, y: number): string | undefined {
    const hits = this.ray(x, y).intersectObjects([...this.parts.values()].map((v) => v.group), true);
    return hits.find((h) => h.object instanceof THREE.Mesh)?.object.userData.part as string | undefined;
  }

  private onPlane(x: number, y: number, height = 0): THREE.Vector3 | undefined {
    return this.ray(x, y).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -height), new THREE.Vector3()) ?? undefined;
  }

  // --- input -------------------------------------------------------------------------------------------------

  private bindInput(): void {
    const at = (e: PointerEvent) => {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    // Capture phase, so OrbitControls sees `enabled` already decided.
    this.canvas.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      const { x, y } = at(e);
      const radius = e.pointerType === 'touch' ? 24 : 15;
      this.drag = { kind: 'orbit', startX: x, startY: y, moved: false };
      if (this.mode === 'pen') {
        this.drag.kind = 'pen';
        this.drag.points = [];
      } else {
        const terminal = this.nearestTerminal(x, y, radius);
        const part = this.partAt(x, y);
        if (terminal) {
          this.drag.kind = 'wire';
          this.drag.from = terminal;
          if (e.pointerType === 'touch') this.setHover(terminal, true);
        } else if (part && this.selection?.type === 'part' && this.selection.id === part) {
          this.drag.kind = 'part';
          const p = this.onPlane(x, y, this.parts.get(part)!.target.y);
          const v = this.parts.get(part)!.part;
          this.drag.from = part;
          this.drag.offset = p ? new THREE.Vector3(v.x - p.x, 0, v.z - p.z) : new THREE.Vector3();
        }
      }
      this.controls.enabled = this.drag.kind === 'orbit';
      if (!this.controls.enabled) this.canvas.setPointerCapture(e.pointerId);
      this.wake();
    }, { capture: true });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!e.isPrimary) return;
      const { x, y } = at(e);
      const drag = this.drag;
      if (!drag) {
        if (e.pointerType !== 'touch' && this.mode === 'select') this.setHover(this.nearestTerminal(x, y, 15), false);
        return;
      }
      if (!drag.moved && Math.hypot(x - drag.startX, y - drag.startY) < 5) return;
      drag.moved = true;
      this.wake();
      if (drag.kind === 'orbit') this.setHover(undefined, false);
      if (drag.kind === 'wire') this.previewWire(x, y, e.pointerType === 'touch' ? 30 : 20);
      if (drag.kind === 'part') this.previewMove(x, y);
      if (drag.kind === 'pen') this.previewPen(x, y);
    });

    const finish = (e: PointerEvent, cancelled: boolean) => {
      const drag = this.drag;
      if (!drag || !e.isPrimary) return;
      this.drag = undefined;
      this.controls.enabled = true;
      if (drag.preview) this.scene.remove(drag.preview);
      this.wake();
      const { x, y } = at(e);
      if (cancelled) {
        if (drag.kind === 'part' && this.ws) this.update(this.ws);
        return;
      }
      if (!drag.moved) {
        if (drag.kind === 'pen') return;
        const wire = drag.kind === 'wire' ? undefined : this.nearestWire(x, y);
        const part = drag.kind === 'wire' || wire ? undefined : this.partAt(x, y);
        this.on.onSelect(
          drag.kind === 'wire' ? { type: 'terminal', id: drag.from! } : wire ? { type: 'wire', id: wire } : part ? { type: 'part', id: part } : undefined,
        );
        return;
      }
      if (drag.kind === 'wire' && drag.over) this.on.onConnect(drag.from!, drag.over);
      if (drag.kind === 'part') {
        const view = this.parts.get(drag.from!)!;
        this.on.onMove(drag.from!, view.target.x, view.target.z);
      }
      if (drag.kind === 'pen' && drag.points!.length > 2) this.on.onSketch(drag.points!);
    };
    this.canvas.addEventListener('pointerup', (e) => finish(e, false));
    this.canvas.addEventListener('pointercancel', (e) => finish(e, true));
    this.canvas.addEventListener('pointerleave', () => { if (!this.drag) this.setHover(undefined, false); });
  }

  private setHover(terminal: string | undefined, touch: boolean): void {
    if (terminal === this.hover) return;
    this.hover = terminal;
    this.canvas.style.cursor = this.mode === 'pen' ? 'crosshair' : terminal ? 'pointer' : 'grab';
    this.on.onHover(terminal, touch);
    this.wake(500);
  }

  private previewWire(x: number, y: number, radius: number): void {
    const drag = this.drag!;
    drag.over = this.nearestTerminal(x, y, radius, drag.from);
    this.setHover(drag.over ?? drag.from, false);
    const a = terminalPoint(this.ws!, drag.from!);
    const start = new THREE.Vector3(a.x, a.y + 2, a.z);
    const o = drag.over && terminalPoint(this.ws!, drag.over);
    const end = o ? new THREE.Vector3(o.x, o.y + 2, o.z) : this.onPlane(x, y, 10);
    if (!end) return;
    if (drag.preview) this.scene.remove(drag.preview);
    const geometry = new THREE.TubeGeometry(wireCurve(start, end), 48, 0.6, 8);
    drag.preview = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: LIGHT.human, transparent: true, opacity: drag.over ? 0.95 : 0.5, blending: THREE.AdditiveBlending }));
    this.scene.add(drag.preview);
  }

  private previewMove(x: number, y: number): void {
    const drag = this.drag!;
    const view = this.parts.get(drag.from!)!;
    const p = this.onPlane(x, y, view.target.y);
    if (!p || !this.ws) return;
    // Legs snap to the holes under them; everything else snaps to the mat's dots.
    const ghost: Part = { ...view.part, x: p.x + drag.offset!.x, z: p.z + drag.offset!.z, mount: undefined };
    const snapped = this.snapToHoles(ghost) ?? { ...ghost, x: snap(ghost.x), z: snap(ghost.z) };
    const mount = holesUnder(this.ws, snapped);
    if (!mount && overlapping(this.ws, snapped, 0)) return;
    view.target = new THREE.Vector3(snapped.x, mount ? 8.5 : 0, snapped.z);
  }

  private snapToHoles(part: Part): Part | undefined {
    const def = defOf(part);
    if (!def.mountable || !this.ws) return undefined;
    const probe: Workspace = { ...this.ws, parts: { ...this.ws.parts, [part.id]: part } };
    const leg = terminalPoint(probe, `${part.id}.${def.terminals[0]!.id}`);
    for (const board of Object.values(this.ws.parts)) {
      if (board.kind !== 'breadboard-400') continue;
      let best: { x: number; z: number } | undefined;
      let bestDistance = 2.2;
      for (const t of defOf(board).terminals) {
        const hole = terminalPoint(this.ws, `${board.id}.${t.id}`);
        const distance = Math.hypot(hole.x - leg.x, hole.z - leg.z);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = hole;
        }
      }
      if (best) {
        const moved = { ...part, x: part.x + best.x - leg.x, z: part.z + best.z - leg.z };
        if (holesUnder(this.ws, moved)) return moved;
      }
    }
    return undefined;
  }

  private previewPen(x: number, y: number): void {
    const p = this.onPlane(x, y, 0.35);
    const points = this.drag!.points!;
    if (!p || points.length >= 400) return;
    const last = points.at(-1);
    if (last && Math.hypot(last[0] - p.x, last[1] - p.z) < 1.2) return;
    points.push([Math.round(p.x * 10) / 10, Math.round(p.z * 10) / 10]);
    if (points.length < 2) return;
    if (this.drag!.preview) this.scene.remove(this.drag!.preview);
    this.drag!.preview = buildSketch({ shape: 'path', points, by: 'human' });
    this.scene.add(this.drag!.preview);
  }

  // --- frame -------------------------------------------------------------------------------------------------

  private loop = () => {
    this.frame = requestAnimationFrame(this.loop);
    const dt = Math.min(this.clock.getDelta(), 0.06);
    const pointing = MOTION && this.pointers.size > 0;
    if (performance.now() > this.awakeUntil && !pointing && !this.flight) return;
    this.step(dt);
    this.draw();
    if (this.adaptive) this.watchSpeed();
  };

  /** Consecutive frames only: a pause between two animations says nothing about speed. */
  private watchSpeed(): void {
    const now = performance.now();
    const gap = now - this.slow.last;
    this.slow.last = now;
    if (gap > 250 || document.hidden) return;
    this.slow.frames++;
    this.slow.total += gap;
    if (this.slow.frames < 45) return;
    const average = this.slow.total / this.slow.frames;
    this.slow.frames = this.slow.total = 0;
    if (average < 27 || this.quality <= 0.5) return;
    this.quality = Math.max(0.5, this.quality * 0.8);
    this.resize(this.width, this.height, this.inset);
  }

  private step(dt: number): void {
    this.time += dt;
    const ease = (rate: number) => (MOTION ? 1 - Math.exp(-dt * rate) : 1);
    if (this.flight) {
      this.flight.t = Math.min(1, this.flight.t + dt / 1.15);
      const t = this.flight.t;
      const k = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.camera.position.lerpVectors(this.flight.from[0], this.flight.to[0], k);
      this.controls.target.lerpVectors(this.flight.from[1], this.flight.to[1], k);
      if (t === 1) this.flight = undefined;
    }
    this.controls.update();

    const wanted = this.ws?.hologram ?? 0;
    const gap = wanted - this.hologram;
    if (Math.abs(gap) > 0.0005) {
      this.hologram = MOTION ? this.hologram + Math.sign(gap) * Math.min(Math.abs(gap), dt * 0.42) : wanted;
      this.wake(200);
    }
    this.scan.position.x = setScan(this.hologram);
    const open = Math.min(1, Math.min(this.hologram, 1 - this.hologram) * 14);
    this.scan.material.uniforms.uOpen!.value = open;
    this.scan.visible = open > 0.001;
    holoFill.opacity = 0.2 + Math.sin(this.time * 1.3) * 0.02;

    for (const view of this.parts.values()) {
      if (view.group.position.distanceToSquared(view.target) > 0.0004) {
        view.group.position.lerp(view.target, ease(9));
        this.wake(200);
      } else view.group.position.copy(view.target);
    }
    for (const view of this.wires.values()) {
      if (view.growth < 1) {
        view.setGrowth(Math.min(1, view.growth + dt / 0.75));
        this.wake(200);
      }
    }
    for (const [id, view] of this.pointers) {
      if (!view.tick(dt, this.time, !MOTION)) {
        this.scene.remove(view.group);
        view.dispose();
        this.pointers.delete(id);
      }
    }
    // Looking from below, the mat turns into a ceiling, so there is still something behind the glass.
    const below = this.camera.position.y < 0;
    this.mat.rotation.x = below ? Math.PI : 0;
    this.mat.position.y = below ? 70 : 0;
    this.mat.getObjectByName('print')!.visible = !below;
  }

  private draw(): void {
    this.on.onFrame();
    this.glass.render(this.scene, this.camera, this.panels());
  }

  /** PNG of the scene from the user's camera, without the panels and with a label on each pointer. */
  capture(): string {
    this.on.onFrame();
    this.glass.render(this.scene, this.camera, []);
    const picture = document.createElement('canvas');
    picture.width = this.width;
    picture.height = this.height;
    const g = picture.getContext('2d')!;
    g.drawImage(this.canvas, 0, 0, this.width, this.height);
    this.draw();
    g.font = `600 15px ${FONT}`;
    g.textBaseline = 'middle';
    for (const pointer of this.ws?.pointers ?? []) {
      const p = this.projectTerminal(pointer.terminal);
      if (!p) continue;
      const text = `${pointer.terminal}${pointer.message ? `: ${pointer.message}` : ''}`;
      const w = g.measureText(text).width + 20;
      const x = Math.min(Math.max(p.x - w / 2, 4), this.width - w - 4);
      g.fillStyle = 'rgba(4, 14, 17, 0.88)';
      g.fillRect(x, p.y - 58, w, 28);
      g.fillRect(p.x - 1, p.y - 30, 2, 20);
      g.fillStyle = '#eaf6f5';
      g.fillText(text, x + 10, p.y - 43);
    }
    return picture.toDataURL('image/png').split(',')[1]!;
  }

  /** Jump past every animation. Used by the screenshot tests. */
  settle(): void {
    this.hologram = this.ws?.hologram ?? 0;
    if (this.flight) this.flight.t = 1;
    for (const view of this.parts.values()) view.group.position.copy(view.target);
    for (const view of this.wires.values()) view.setGrowth(1);
    for (let i = 0; i < 40; i++) this.step(0.05);
    this.draw();
    this.awakeUntil = 0;
  }
}
