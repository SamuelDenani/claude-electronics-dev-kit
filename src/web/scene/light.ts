import * as THREE from 'three';
import type { Actor, Sketch } from '../../core/index.js';
import { FONT, LIGHT, canvasTexture } from './materials.js';

const additive = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide } as const;
// Premultiplied "over": rgb adds light, alpha first dims what is behind, so the light still reads on a pale bench.
const glow = { ...additive, blending: THREE.NormalBlending, premultipliedAlpha: true } as const;
const SHADE = new THREE.Color(0.004, 0.012, 0.018);

const ringMaterial = (color: THREE.Color) => new THREE.ShaderMaterial({
  ...glow,
  uniforms: { uColor: { value: color }, uTime: { value: 0 }, uOpen: { value: 0 } },
  vertexShader: `varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: /* glsl */ `
    varying vec2 vP; uniform vec3 uColor; uniform float uTime, uOpen;
    float band(float r, float at, float w) { float e = fwidth(r); return smoothstep(w + e, w, abs(r - at)); }
    float arc(float a, float turn, float parts, float fill) { return step(fract((a / 6.2831853 + turn) * parts), fill); }
    void main() {
      float r = length(vP); float a = atan(vP.y, vP.x);
      float s = mix(2.2, 1.0, uOpen);
      float v = band(r, 1.75 * s, 0.13) * 1.3;
      v += band(r, 2.75 * s, 0.09) * arc(a, uTime * 0.12, 3.0, 0.62);
      v += band(r, 3.7 * s, 0.05) * 0.75;
      v += band(r, 3.95 * s, 0.17) * arc(a, -uTime * 0.05, 36.0, 0.2) * 0.8;
      v += band(r, 4.7 * s, 0.08) * arc(a, -uTime * 0.09, 2.0, 0.22);
      float wave = fract(uTime * 0.42);
      v += band(r, mix(1.8, 8.6, wave), 0.07) * (1.0 - wave) * 0.7;
      v += exp(-r * 0.75) * 0.32;
      float shade = 0.9 * smoothstep(6.2 * s, 3.4 * s, r);
      gl_FragColor = vec4(uColor * v * uOpen, shade * uOpen);
    }`,
});

const beamMaterial = (color: THREE.Color) => new THREE.ShaderMaterial({
  ...glow,
  uniforms: { uColor: { value: color }, uTime: { value: 0 }, uOpen: { value: 0 } },
  vertexShader: `varying vec2 vUv; varying vec3 vN, vV; void main(){ vUv = uv; vec4 p = modelViewMatrix * vec4(position,1.0); vN = normalMatrix * normal; vV = -p.xyz; gl_Position = projectionMatrix * p; }`,
  fragmentShader: /* glsl */ `
    varying vec2 vUv; varying vec3 vN, vV; uniform vec3 uColor; uniform float uTime, uOpen;
    void main() {
      float rim = pow(abs(dot(normalize(vN), normalize(vV))), 1.4);
      float fade = pow(max(1.0 - vUv.y, 0.0), 1.7); // MSAA can push vUv past 1; pow of a negative is NaN and bloom spreads it
      float dash = 0.72 + 0.28 * step(0.5, fract(vUv.y * 9.0 - uTime * 0.6));
      gl_FragColor = vec4(uColor * rim * fade * dash * 0.95 * uOpen, min(1.0, rim * fade * 1.1) * uOpen);
    }`,
});

/** The projection over a pin someone is pointing at. */
export class PointerView {
  readonly group = new THREE.Group();
  private ring: THREE.ShaderMaterial;
  private beam: THREE.ShaderMaterial;
  private open = 0;
  closing = false;

  constructor(readonly id: string, readonly by: Actor) {
    const color = LIGHT[by];
    this.ring = ringMaterial(color);
    this.beam = beamMaterial(color);
    const disc = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), this.ring);
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 1.1;
    disc.renderOrder = 5;
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.42, 26, 24, 1, true), this.beam);
    beam.position.y = 14;
    beam.renderOrder = 6;
    this.group.add(disc, beam);
  }

  /** Returns false once it has finished closing. */
  tick(dt: number, time: number, still: boolean): boolean {
    const target = this.closing ? 0 : 1;
    this.open = still ? target : this.open + (target - this.open) * Math.min(1, dt * 7);
    for (const m of [this.ring, this.beam]) {
      m.uniforms.uTime!.value = still ? 1.1 : time;
      m.uniforms.uOpen!.value = this.open;
    }
    return !(this.closing && this.open < 0.02);
  }

  dispose(): void {
    this.ring.dispose();
    this.beam.dispose();
    this.group.children.forEach((c) => (c as THREE.Mesh).geometry.dispose());
  }
}

/** The bright plane that sweeps between solid and hologram. */
export function buildScanPlane(): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
  const material = new THREE.ShaderMaterial({
    ...additive,
    uniforms: { uColor: { value: LIGHT.holo }, uOpen: { value: 0 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv; uniform vec3 uColor; uniform float uOpen;
      void main() {
        float side = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x);
        float foot = exp(-vUv.y * 60.0) * 2.4;
        float lines = 0.05 + 0.05 * step(0.8, fract(vUv.y * 26.0));
        gl_FragColor = vec4(uColor * (foot + lines * (1.0 - vUv.y)) * side * uOpen, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(130, 52), material);
  mesh.rotation.y = Math.PI / 2;
  mesh.position.y = 26.2;
  mesh.renderOrder = 7;
  return mesh;
}

function ribbon(points: [number, number][], width: number): THREE.BufferGeometry {
  const vertices: number[] = [];
  const index: number[] = [];
  points.forEach(([x, z], i) => {
    const [ax, az] = points[Math.max(0, i - 1)]!;
    const [bx, bz] = points[Math.min(points.length - 1, i + 1)]!;
    const length = Math.hypot(bx - ax, bz - az) || 1;
    const nx = (-(bz - az) / length) * width * 0.5;
    const nz = ((bx - ax) / length) * width * 0.5;
    vertices.push(x + nx, 0, z + nz, x - nx, 0, z - nz);
    if (i) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(index);
  return geometry;
}

export function buildSketch(sketch: Pick<Sketch, 'shape' | 'points' | 'text' | 'by'>): THREE.Group {
  const group = new THREE.Group();
  group.position.y = 0.35;
  const ink = { transparent: true, depthWrite: false, side: THREE.DoubleSide } as const;
  const material = new THREE.MeshBasicMaterial({ color: LIGHT[sketch.by], ...ink });
  const edge = new THREE.MeshBasicMaterial({ color: SHADE, opacity: 0.8, ...ink });
  const add = (points: [number, number][], width = 0.9) => {
    const under = new THREE.Mesh(ribbon(points, width + 1.3), edge);
    under.position.y = -0.05;
    const line = new THREE.Mesh(ribbon(points, width), material);
    line.renderOrder = 1;
    group.add(under, line);
  };
  const [first, second] = sketch.points as [[number, number], [number, number]?];
  if (sketch.shape === 'text') {
    const text = sketch.text ?? '';
    const px = 24;
    const measure = document.createElement('canvas').getContext('2d')!;
    measure.font = `600 6px ${FONT}`;
    const w = measure.measureText(text).width + 2;
    const map = canvasTexture(w * px, 9 * px, (g) => {
      g.scale(px, px);
      g.font = `600 6px ${FONT}`;
      g.fillStyle = '#fff';
      g.textBaseline = 'middle';
      g.lineJoin = 'round';
      g.lineWidth = 1.3;
      g.strokeStyle = 'rgba(2, 8, 10, 0.85)';
      g.strokeText(text, 1, 4.7);
      g.fillText(text, 1, 4.7);
    });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, 9), new THREE.MeshBasicMaterial({ map, color: LIGHT[sketch.by], ...ink }));
    plane.rotation.x = -Math.PI / 2;
    plane.position.set(first[0] + w / 2, 0, first[1]);
    group.add(plane);
  } else if (sketch.shape === 'circle' && second) {
    const r = Math.hypot(second[0] - first[0], second[1] - first[1]);
    add(Array.from({ length: 65 }, (_, i) => [first[0] + Math.cos((i / 64) * Math.PI * 2) * r, first[1] + Math.sin((i / 64) * Math.PI * 2) * r]));
  } else {
    add(sketch.points);
    if (sketch.shape === 'arrow') {
      const [tx, tz] = sketch.points.at(-1)!;
      const [px, pz] = sketch.points.at(-2)!;
      const a = Math.atan2(tz - pz, tx - px);
      const wing = (turn: number): [number, number] => [tx - Math.cos(a + turn) * 6, tz - Math.sin(a + turn) * 6];
      add([wing(0.5), [tx, tz]]);
      add([wing(-0.5), [tx, tz]]);
    }
  }
  return group;
}
