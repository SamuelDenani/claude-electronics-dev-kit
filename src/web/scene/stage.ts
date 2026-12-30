import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CATALOG, defOf, terminalPoint, baseHeight, snapPlacement, mainsWires, isUnbuilt, type Actor, type KitEvent, type Part, type Workspace } from '../../core/index.js';
import { GlassCompositor, type GlassPanel } from './glass.js';
import { fromMouseWheel, gestureOf } from './gestures.js';
import { PointerView, buildScanPlane, buildSketch } from './light.js';
import { buildMat, studioEnvironment } from './mat.js';
import { FONT, LIGHT, holoFill, setScan } from './materials.js';
import { cursorPlacement, nearestTerminal, onPlane, pick, project, type PickScene, type Selection } from './pick.js';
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
  /** A part from the menu is stuck to the cursor, or no longer is. */
  onPlacing(placing?: Placing): void;
  onPlace(kind: string, position: [number, number], rotation: Part['rotation']): void;
  onFrame(): void;
}

export type { Selection };
export interface Placing { kind: string; fits: boolean }

interface PartView { part: Part; key: string; group: THREE.Group; target: THREE.Vector3; settle: number }

const MOTION = typeof matchMedia === 'undefined' || !matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface PartShown {
  pressed?: boolean;
  /** A knob, from 0 to 1. */
  turn?: number;
  lit?: boolean[];
}

export class Stage {
  private shown: Record<string, PartShown> = {};
  readonly camera = new THREE.PerspectiveCamera(30, 1, 10, 3000);
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private glass: GlassCompositor;
  private controls: OrbitControls;
  private mat = buildMat();
  private scan = buildScanPlane();
  private parts = new Map<string, PartView>();
  private wires = new Map<string, WireView>();
  /** What the real boards say: how bright each wire is, and the words beside each pin. */
  private live: { glow: Map<string, number>; readings: { terminal: string; text: string }[] } = { glow: new Map(), readings: [] };
  private sketches = new Map<string, THREE.Group>();
  private pointers = new Map<string, PointerView>();
  private ws?: Workspace;
  private hologram = 1;
  private viewSeq = -1;
  /** The user moved the camera, so it stays where they left it. */
  /** The camera is where the person left it, not where the view put it. */
  steered = false;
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
  private wheel = { at: 0, mouse: false };
  /** Last place the pointer was seen on the canvas. */
  private pointer?: { x: number; y: number };
  private drag?: { kind: 'camera' | 'wire' | 'part' | 'pen' | 'place'; startX: number; startY: number; moved: boolean; from?: string; offset?: THREE.Vector3; target?: Selection; line?: THREE.Mesh; points?: [number, number][]; preview?: THREE.Object3D; over?: string };
  selection?: Selection;
  mode: StageMode = 'select';
  hover?: string;
  private placing?: { part: Part; group: THREE.Group; fits: boolean; at?: [number, number] };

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
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.09, minDistance: 70, maxDistance: 620, zoomSpeed: 0.8, rotateSpeed: 0.75, zoomToCursor: true });
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.addEventListener('start', () => {
      this.flight = undefined;
      this.steered = true;
    });
    this.controls.addEventListener('change', () => this.wake(400));
    this.bindInput();
    this.bindGestures();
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
    const moved = width !== this.width || height !== this.height || inset.bottom !== this.inset.bottom;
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

    // A loose speed lead of the fan wears its cap.
    const wired = new Set(Object.values(ws.wires).flatMap((w) => [w.from, w.to]));
    for (const [id, view] of this.parts) {
      const tag = view.group.getObjectByName('unbuilt');
      if (tag) tag.visible = isUnbuilt(ws, view.part);
      for (const t of defOf(view.part).terminals) {
        const cap = view.group.getObjectByName(`cap-${t.id}`);
        if (cap) cap.visible = !wired.has(`${id}.${t.id}`);
      }
    }

    const mains = mainsWires(ws);
    for (const [id, view] of this.wires) {
      const wire = ws.wires[id];
      const stale = !wire || mains.has(id) !== view.mains || wire.from !== view.wire.from || wire.to !== view.wire.to || wire.color !== view.wire.color
        || JSON.stringify([terminalPoint(ws, wire.from), terminalPoint(ws, wire.to)]) !== view.group.userData.ends;
      if (stale) {
        this.scene.remove(view.group);
        view.dispose();
        this.wires.delete(id);
      }
    }
    for (const wire of Object.values(ws.wires)) {
      if (this.wires.has(wire.id)) continue;
      const view = new WireView(ws, wire, mains.has(wire.id));
      view.group.userData.ends = JSON.stringify([terminalPoint(ws, wire.from), terminalPoint(ws, wire.to)]);
      const isNew = !first && MOTION && event?.tool === 'connect';
      view.setGrowth(isNew ? 0 : 1);
      this.scene.add(view.group);
      this.wires.set(wire.id, view);
    }
    this.light();
    this.dress();

    for (const [id, group] of this.sketches) {
      if (JSON.stringify(ws.sketches[id]) !== group.userData.drawn) {
        this.scene.remove(group);
        this.sketches.delete(id);
      }
    }
    for (const sketch of Object.values(ws.sketches)) {
      if (this.sketches.has(sketch.id)) continue;
      const group = buildSketch(sketch);
      group.userData.drawn = JSON.stringify(sketch);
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

  setLive(glow: Map<string, number>, readings: { terminal: string; text: string }[]): void {
    this.live = { glow, readings };
    this.light();
    this.wake();
  }

  private light(): void {
    for (const [id, view] of this.wires) view.glow(this.live.glow.get(id) ?? 0);
  }

  /** How simulated parts look: a button held down, a knob turned, a light on. */
  setSim(shown: Record<string, PartShown>): void {
    this.shown = shown;
    this.dress();
    this.wake();
  }

  private dress(): void {
    for (const [id, view] of this.parts) {
      const state = this.shown[id];
      view.group.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        if (o.name === 'cap') {
          const rest = (o.userData.rest ??= o.position.y) as number;
          o.position.y = rest - (state?.pressed ? 1 : 0);
        } else if (o.name === 'slot') o.rotation.z = state?.turn === undefined ? 0 : (0.5 - state.turn) * 1.5 * Math.PI;
        else if (o.userData.lit) {
          const plain = (o.userData.plain ??= o.material) as THREE.Material;
          o.material = state?.lit?.[o.userData.channel as number] ? (o.userData.lit as THREE.Material) : plain;
        }
      });
    }
  }

  /** Where the top of a part is on screen. */
  projectPart(id: string): ScreenPoint | undefined {
    const view = this.parts.get(id);
    if (!view) return undefined;
    const { x, y, z } = view.group.position;
    return this.project({ x, y: y + defOf(view.part).size.h, z });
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

  private get pickScene(): PickScene {
    return {
      ws: this.ws!, camera: this.camera, width: this.width, height: this.height,
      parts: [...this.parts.values()].map((v) => v.group),
      wires: [...this.wires].map(([id, v]) => ({ id, group: v.group, curve: v.curve })),
    };
  }

  project(point: { x: number; y: number; z: number }): ScreenPoint {
    return project(this.pickScene, point);
  }

  projectTerminal(ref: string): ScreenPoint | undefined {
    if (!this.ws?.parts[ref.split('.')[0]!]) return undefined;
    return this.project(terminalPoint(this.ws, ref));
  }

  /** What a click at x, y on the canvas would select. */
  pickAt(x: number, y: number, radius = 15): Selection | undefined {
    return this.ws ? pick(this.pickScene, x, y, radius) : undefined;
  }

  // --- camera by gesture -------------------------------------------------------------------------------------

  private bindGestures(): void {
    // Capture phase: a two finger swipe is taken here, a zoom goes on to OrbitControls.
    this.canvas.addEventListener('wheel', (e) => {
      // A gesture keeps what its first event said, so a fast swipe never turns into a zoom halfway.
      if (e.timeStamp - this.wheel.at > 200) this.wheel.mouse = fromMouseWheel(e as WheelEvent & { wheelDeltaY?: number });
      this.wheel.at = e.timeStamp;
      const gesture = gestureOf(e, this.wheel.mouse);
      if (gesture === 'zoom') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const unit = e.deltaMode === 1 ? 16 : 1;
      this.swipe(e.deltaX * unit, e.deltaY * unit, gesture === 'pan');
    }, { capture: true, passive: false });

    // Safari sends a pinch as its own events instead of a wheel with Ctrl.
    let scale = 1;
    const pinch = (e: Event) => {
      e.preventDefault();
      const next = (e as Event & { scale: number }).scale;
      if (e.type === 'gesturechange') {
        const offset = this.camera.position.clone().sub(this.controls.target).multiplyScalar(scale / next);
        offset.clampLength(this.controls.minDistance, this.controls.maxDistance);
        this.camera.position.copy(this.controls.target).add(offset);
        this.moved();
      }
      scale = next;
    };
    this.canvas.addEventListener('gesturestart', pinch);
    this.canvas.addEventListener('gesturechange', pinch);
  }

  /** Scroll distances in pixels. Both orbit and pan move as if the scene were dragged by the fingers. */
  private swipe(dx: number, dy: number, pan: boolean): void {
    const offset = this.camera.position.clone().sub(this.controls.target);
    if (pan) {
      const perPixel = (2 * offset.length() * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / this.height;
      const move = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0).multiplyScalar(dx * perPixel)
        .addScaledVector(new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1), -dy * perPixel);
      this.camera.position.add(move);
      this.controls.target.add(move);
    } else {
      const around = new THREE.Spherical().setFromVector3(offset);
      const perPixel = (2 * Math.PI * this.controls.rotateSpeed) / this.height;
      around.theta += dx * perPixel;
      around.phi = THREE.MathUtils.clamp(around.phi + dy * perPixel, 0.001, Math.PI - 0.001);
      this.camera.position.setFromSpherical(around).add(this.controls.target);
    }
    this.moved();
  }

  /** The person moved the camera: any flight stops and it stays where they left it. */
  private moved(): void {
    this.flight = undefined;
    this.steered = true;
    this.controls.update();
    if (this.placing && this.pointer) this.movePlacing(this.pointer.x, this.pointer.y);
    this.wake(400);
  }

  // --- placing -----------------------------------------------------------------------------------------------

  /** Holds a new part to the cursor until a click lets it go. `from` is where the pointer is now. */
  startPlacing(kind: string, from?: { clientX: number; clientY: number }): void {
    this.cancelPlacing();
    const part: Part = { id: 'held', kind, label: '', x: 0, z: 0, rotation: 0, params: { ...CATALOG[kind]!.defaults } };
    const group = buildPart(part);
    group.visible = false;
    this.scene.add(group);
    this.placing = { part, group, fits: true };
    this.canvas.style.cursor = 'copy';
    this.on.onPlacing({ kind, fits: true });
    if (from) {
      const r = this.canvas.getBoundingClientRect();
      this.movePlacing(from.clientX - r.left, from.clientY - r.top);
    }
  }

  cancelPlacing(): void {
    if (!this.placing) return;
    this.scene.remove(this.placing.group);
    this.placing = undefined;
    this.canvas.style.cursor = 'grab';
    this.on.onPlacing(undefined);
    this.wake();
  }

  rotatePlacing(): void {
    const held = this.placing;
    if (!held) return;
    held.part.rotation = ((held.part.rotation + 90) % 360) as Part['rotation'];
    held.group.rotation.y = -THREE.MathUtils.degToRad(held.part.rotation);
    if (this.pointer) this.movePlacing(this.pointer.x, this.pointer.y);
    this.wake();
  }

  private movePlacing(x: number, y: number): void {
    this.pointer = { x, y };
    const held = this.placing;
    const landing = held && this.ws && cursorPlacement(this.pickScene, held.part, x, y);
    if (!held || !landing) return;
    const { part, fits } = landing;
    held.at = [part.x, part.z];
    // Held up in the air while it has nowhere to go.
    held.group.position.set(part.x, baseHeight(this.ws!, part) + (fits ? 0 : 12), part.z);
    held.group.visible = true;
    this.canvas.style.cursor = fits ? 'copy' : 'not-allowed';
    if (fits !== held.fits) {
      held.fits = fits;
      this.on.onPlacing({ kind: held.part.kind, fits });
    }
    this.wake();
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
      this.drag = { kind: 'camera', startX: x, startY: y, moved: false };
      // A modifier always means the camera (Shift turns it), whatever is under the pointer.
      const camera = e.shiftKey || e.altKey || e.metaKey || e.ctrlKey;
      if (this.placing) {
        this.drag.kind = 'place';
      } else if (this.mode === 'pen') {
        this.drag.kind = 'pen';
        this.drag.points = [];
      } else if (!camera) {
        const target = this.pickAt(x, y, radius);
        this.drag.target = target;
        if (target?.type === 'terminal') {
          this.drag.kind = 'wire';
          this.drag.from = target.id;
          if (e.pointerType === 'touch') this.setHover(target.id, true);
        } else if (target?.type === 'part') {
          const view = this.parts.get(target.id)!;
          const p = onPlane(this.pickScene, x, y, view.target.y);
          this.drag.kind = 'part';
          this.drag.from = target.id;
          this.drag.offset = p ? new THREE.Vector3(view.part.x - p.x, 0, view.part.z - p.z) : new THREE.Vector3();
        }
      }
      this.controls.enabled = this.drag.kind === 'camera' || this.drag.kind === 'place';
      if (!this.controls.enabled) this.canvas.setPointerCapture(e.pointerId);
      this.wake();
    }, { capture: true });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!e.isPrimary) return;
      const { x, y } = at(e);
      const drag = this.drag;
      this.pointer = { x, y };
      if (this.placing) this.movePlacing(x, y);
      if (!drag) {
        if (this.placing) return;
        if (e.pointerType !== 'touch' && this.mode === 'select') this.pointAt(x, y);
        return;
      }
      if (!drag.moved && Math.hypot(x - drag.startX, y - drag.startY) < 5) return;
      if (!drag.moved && drag.kind === 'part') this.on.onSelect({ type: 'part', id: drag.from! });
      drag.moved = true;
      this.wake();
      if (drag.kind === 'camera') this.setHover(undefined, false);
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
        if (drag.kind === 'place') {
          this.movePlacing(x, y);
          const held = this.placing!;
          if (!held.fits || !held.at) return;
          this.cancelPlacing();
          this.on.onPlace(held.part.kind, held.at, held.part.rotation);
        } else if (drag.kind !== 'pen') this.on.onSelect(drag.target);
        return;
      }
      if (drag.kind === 'wire' && drag.over) this.on.onConnect(drag.from!, drag.over);
      if (drag.kind === 'part') {
        const { part, target } = this.parts.get(drag.from!)!;
        if (part.x !== target.x || part.z !== target.z) this.on.onMove(drag.from!, target.x, target.z);
      }
      if (drag.kind === 'pen' && drag.points!.length > 2) this.on.onSketch(drag.points!);
    };
    this.canvas.addEventListener('pointerup', (e) => finish(e, false));
    this.canvas.addEventListener('pointercancel', (e) => finish(e, true));
    this.canvas.addEventListener('pointerleave', () => { if (!this.drag) this.setHover(undefined, false); });
  }

  /** The cursor says what a press would do here; only a pin that would be hit gets the lens. */
  private pointAt(x: number, y: number): void {
    const target = this.pickAt(x, y);
    this.setHover(target?.type === 'terminal' ? target.id : undefined, false);
    this.canvas.style.cursor = target ? { terminal: 'crosshair', part: 'move', wire: 'pointer' }[target.type] : 'grab';
  }

  private setHover(terminal: string | undefined, touch: boolean): void {
    if (terminal === this.hover) return;
    this.hover = terminal;
    this.on.onHover(terminal, touch);
    this.wake(500);
  }

  private previewWire(x: number, y: number, radius: number): void {
    const drag = this.drag!;
    drag.over = nearestTerminal(this.pickScene, x, y, radius, { except: drag.from });
    this.setHover(drag.over ?? drag.from, false);
    const a = terminalPoint(this.ws!, drag.from!);
    const start = new THREE.Vector3(a.x, a.y + 2, a.z);
    const o = drag.over && terminalPoint(this.ws!, drag.over);
    const end = o ? new THREE.Vector3(o.x, o.y + 2, o.z) : onPlane(this.pickScene, x, y, 10);
    if (!end) return;
    if (drag.preview) this.scene.remove(drag.preview);
    const geometry = new THREE.TubeGeometry(wireCurve(start, end), 48, 0.6, 8);
    drag.preview = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: LIGHT.human, transparent: true, opacity: drag.over ? 0.95 : 0.5, blending: THREE.AdditiveBlending }));
    this.scene.add(drag.preview);
  }

  private previewMove(x: number, y: number): void {
    const drag = this.drag!;
    const view = this.parts.get(drag.from!)!;
    const p = onPlane(this.pickScene, x, y, view.target.y);
    if (!p || !this.ws) return;
    const landing = snapPlacement(this.ws, view.part, { x: p.x + drag.offset!.x, z: p.z + drag.offset!.z });
    if (landing.fits) view.target = new THREE.Vector3(landing.part.x, baseHeight(this.ws, landing.part), landing.part.z);
  }

  private previewPen(x: number, y: number): void {
    const p = onPlane(this.pickScene, x, y, 0.35);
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
    g.font = `600 12px ${FONT}`;
    // Pins sit 2.54 mm apart, closer than a label is tall, so a label moves down until it is clear of the others.
    const drawn: { x: number; y: number; w: number }[] = [];
    const spots = this.live.readings.flatMap((reading) => {
      const p = this.projectTerminal(reading.terminal);
      return p ? [{ reading, p }] : [];
    });
    for (const { reading, p } of spots.sort((a, b) => a.p.y - b.p.y)) {
      const w = g.measureText(reading.text).width + 14;
      const x = Math.min(Math.max(p.x + 10, 4), this.width - w - 4);
      let y = p.y - 10;
      for (const o of drawn) if (x < o.x + o.w && o.x < x + w && y < o.y + 22 && o.y < y + 22) y = o.y + 22;
      drawn.push({ x, y, w });
      g.fillStyle = 'rgba(4, 14, 17, 0.88)';
      g.fillRect(x, y, w, 20);
      g.fillStyle = '#eaf6f5';
      g.fillText(reading.text, x + 7, y + 11);
    }
    g.font = `600 15px ${FONT}`;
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
