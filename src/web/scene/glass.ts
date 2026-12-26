import * as THREE from 'three';

export const MAX_PANELS = 20;

/** One piece of glass on screen, in CSS pixels. */
export interface GlassPanel {
  x: number; y: number; w: number; h: number;
  radius: number;
  /** Width of the curved rim, where the bending happens. */
  bezel: number;
  /** Mip level of the frost in the middle. */
  frost: number;
  /** How dark the glass is, 0 to 1. */
  tint: number;
  opacity: number;
  /** A lens shows a magnified piece of the scene from somewhere else on screen. */
  lens?: { x: number; y: number; zoom: number };
}

const fullscreenVertex = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const brightFragment = /* glsl */ `
uniform sampler2D tScene;
varying vec2 vUv;
void main() {
  vec3 c = textureLod(tScene, vUv, 1.0).rgb;
  float peak = max(c.r, max(c.g, c.b));
  // Only drawn light should glow. The cap keeps a glint on bare metal from turning into a white cloud.
  gl_FragColor = vec4(c * smoothstep(1.4, 1.9, peak) * min(1.0, 1.9 / max(peak, 0.0001)), 1.0);
}`;

/**
 * Glass panels are not a CSS filter. They are part of the picture: every pixel under a panel is looked up in the
 * rendered scene through a curved rim, once per wavelength, so the bench bends and splits into colour at the edges.
 */
const compositeFragment = /* glsl */ `
#define COUNT ${MAX_PANELS}
uniform sampler2D tScene;
uniform sampler2D tBright;
uniform vec2 uSize;
uniform int uCount;
uniform vec4 uRect[COUNT];
uniform vec4 uShape[COUNT];
uniform vec4 uLens[COUNT];
varying vec2 vUv;

float roundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
vec2 outward(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  vec2 s = vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
  if (q.x > 0.0 && q.y > 0.0) return normalize(q) * s;
  return q.x > q.y ? vec2(s.x, 0.0) : vec2(0.0, s.y);
}
float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

vec3 scene(vec2 px, float lod) {
  return textureLod(tScene, vec2(px.x, uSize.y - px.y) / uSize, lod).rgb;
}
vec3 frosted(vec2 px, float lod) {
  if (lod < 0.6) return scene(px, lod);
  vec3 sum = vec3(0.0);
  float reach = exp2(lod) * 0.8;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.399963;
    float r = sqrt((float(i) + 0.5) / 12.0) * reach;
    sum += scene(px + vec2(cos(a), sin(a)) * r, max(lod - 1.0, 0.0));
  }
  return sum / 12.0;
}
vec3 spectrum(float w) {
  return max(vec3(1.0 - abs(w - 0.12) * 2.6, 1.0 - abs(w - 0.5) * 2.8, 1.0 - abs(w - 0.88) * 2.6), 0.0);
}

vec3 glass(vec2 px, vec2 local, vec4 rect, vec4 shape, vec4 lens, float d, float seed) {
  float bezel = shape.y;
  float t = clamp(-d / bezel, 0.0, 1.0);
  float k = 1.0 - t;
  float bend = (1.0 - sqrt(max(1.0 - k * k, 0.0))) * bezel * 1.8;
  vec2 n = outward(local, rect.zw, shape.x);
  vec2 base = lens.z > 0.0 ? lens.xy + local / lens.z : px;
  float lod = mix(0.4, shape.z, smoothstep(0.0, 0.85, t));

  vec3 sum = vec3(0.0);
  vec3 weight = vec3(0.0);
  if (k > 0.02) {
    for (int i = 0; i < 9; i++) {
      float w = (float(i) + seed * 0.9) / 9.0;
      vec3 s = spectrum(w);
      float spread = 1.0 + (w - 0.5) * 1.05;
      float jitter = shape.z > 0.5 ? exp2(lod) * 0.55 : 0.0;
      vec2 off = vec2(cos(w * 40.0 + seed * 6.28), sin(w * 40.0 + seed * 6.28)) * jitter * t;
      sum += scene(base - n * bend * spread + off, lod) * s;
      weight += s;
    }
    sum /= weight;
  } else {
    sum = frosted(base, shape.z);
  }
  if (k <= 0.35 && k > 0.02 && shape.z > 0.5) sum = mix(frosted(base, shape.z), sum, smoothstep(0.02, 0.35, k));

  float tint = shape.w;
  float luma = dot(sum, vec3(0.2126, 0.7152, 0.0722));
  sum = mix(vec3(luma), sum, 1.25);
  sum = mix(sum, sum / (1.0 + luma * 3.0), min(tint * 1.3, 1.0));
  sum = mix(sum, vec3(0.012, 0.024, 0.028) + sum * 0.1, tint * smoothstep(0.0, 0.7, t));

  // Whatever is underneath, words on the glass stay readable: the middle never gets brighter than this.
  float bright = dot(sum, vec3(0.2126, 0.7152, 0.0722));
  float ceiling = mix(2.0, 0.05, smoothstep(0.0, 0.45, tint));
  sum *= mix(1.0, min(1.0, ceiling / max(bright, 0.0001)), smoothstep(0.25, 0.8, t));

  // Light catches the rim from the upper left and leaves through the lower right.
  float facing = dot(n, normalize(vec2(-0.55, -0.83)));
  float edge = smoothstep(-1.7, -0.5, d);
  float glow = pow(k, 5.0);
  float lit = pow(max(facing, 0.0), 1.6) + 0.55 * pow(max(-facing, 0.0), 2.4);
  vec3 iris = 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + facing * 0.55 + (local.x - local.y) * 0.0022));
  sum += edge * (0.05 + lit * 0.85) * mix(vec3(1.0), iris, 0.42);
  sum += glow * lit * 0.12 * mix(vec3(1.0), iris, 0.6);
  return sum;
}

void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uSize;
  float seed = noise(gl_FragCoord.xy);

  // The whole view is seen through one big lens: colours part slightly toward the corners.
  vec2 fromCentre = (px - uSize * 0.5) / uSize.y;
  vec2 fringe = fromCentre * dot(fromCentre, fromCentre) * 3.2;
  vec3 col = vec3(scene(px + fringe, 0.0).r, scene(px, 0.0).g, scene(px - fringe, 0.0).b);

  for (int i = 0; i < COUNT; i++) {
    if (i >= uCount) break;
    vec2 local = px - uRect[i].xy;
    float d = roundBox(local - vec2(0.0, 9.0), uRect[i].zw, uShape[i].x);
    col *= 1.0 - 0.34 * exp(-max(d, 0.0) / 20.0) * step(0.0, roundBox(local, uRect[i].zw, uShape[i].x)) * min(uLens[i].w, 1.0);
  }
  float covered = 0.0;
  for (int i = 0; i < COUNT; i++) {
    if (i >= uCount) break;
    vec2 local = px - uRect[i].xy;
    float d = roundBox(local, uRect[i].zw, uShape[i].x);
    if (d > 1.0) continue;
    covered = max(covered, smoothstep(0.6, -0.6, d) * uLens[i].w * step(0.01, uShape[i].w));
    vec3 g = glass(px, local, uRect[i], uShape[i], uLens[i], d, seed);
    col = mix(col, g, smoothstep(0.6, -0.6, d) * uLens[i].w);
  }

  vec3 bloom = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    float lod = float(i);
    vec2 o = exp2(lod) * 3.0 / uSize;
    vec3 soft = textureLod(tBright, vUv + o * vec2(0.5, 1.0), lod).rgb + textureLod(tBright, vUv + o * vec2(-1.0, 0.5), lod).rgb
      + textureLod(tBright, vUv + o * vec2(-0.5, -1.0), lod).rgb + textureLod(tBright, vUv + o * vec2(1.0, -0.5), lod).rgb;
    bloom += soft * 0.25 * (0.34 - lod * 0.045);
  }
  col += bloom * 0.62 * (1.0 - 0.85 * covered);

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor.rgb += (seed - 0.5) / 255.0;
}`;

export class GlassCompositor {
  private sceneTarget: THREE.WebGLRenderTarget;
  private brightTarget: THREE.WebGLRenderTarget;
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private bright: THREE.ShaderMaterial;
  private composite: THREE.ShaderMaterial;

  constructor(private renderer: THREE.WebGLRenderer, samples: number) {
    const options = { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter };
    this.sceneTarget = new THREE.WebGLRenderTarget(4, 4, { ...options, samples });
    this.brightTarget = new THREE.WebGLRenderTarget(4, 4, { ...options, depthBuffer: false });
    const vec4s = () => Array.from({ length: MAX_PANELS }, () => new THREE.Vector4());
    this.bright = new THREE.ShaderMaterial({
      vertexShader: fullscreenVertex, fragmentShader: brightFragment, depthTest: false, depthWrite: false,
      uniforms: { tScene: { value: this.sceneTarget.texture } },
    });
    this.composite = new THREE.ShaderMaterial({
      vertexShader: fullscreenVertex, fragmentShader: compositeFragment, depthTest: false, depthWrite: false,
      uniforms: {
        tScene: { value: this.sceneTarget.texture }, tBright: { value: this.brightTarget.texture },
        uSize: { value: new THREE.Vector2() }, uCount: { value: 0 },
        uRect: { value: vec4s() }, uShape: { value: vec4s() }, uLens: { value: vec4s() },
      },
    });
    this.quad.frustumCulled = false;
  }

  resize(width: number, height: number, ratio: number): void {
    this.sceneTarget.setSize(Math.round(width * ratio), Math.round(height * ratio));
    this.brightTarget.setSize(Math.max(2, Math.round((width * ratio) / 4)), Math.max(2, Math.round((height * ratio) / 4)));
    (this.composite.uniforms.uSize!.value as THREE.Vector2).set(width, height);
  }

  render(scene: THREE.Scene, camera: THREE.Camera, panels: GlassPanel[]): void {
    const u = this.composite.uniforms;
    const count = Math.min(panels.length, MAX_PANELS);
    u.uCount!.value = count;
    for (let i = 0; i < count; i++) {
      const p = panels[i]!;
      (u.uRect!.value as THREE.Vector4[])[i]!.set(p.x + p.w / 2, p.y + p.h / 2, p.w / 2, p.h / 2);
      (u.uShape!.value as THREE.Vector4[])[i]!.set(Math.min(p.radius, p.w / 2, p.h / 2), Math.min(p.bezel, p.w / 2, p.h / 2), p.frost, p.tint);
      (u.uLens!.value as THREE.Vector4[])[i]!.set(p.lens?.x ?? 0, p.lens?.y ?? 0, p.lens?.zoom ?? 0, p.opacity);
    }
    const { renderer } = this;
    renderer.setRenderTarget(this.sceneTarget);
    renderer.render(scene, camera);
    this.quad.material = this.bright;
    renderer.setRenderTarget(this.brightTarget);
    renderer.render(this.quad, this.camera);
    this.quad.material = this.composite;
    renderer.setRenderTarget(null);
    renderer.render(this.quad, this.camera);
  }

  dispose(): void {
    this.sceneTarget.dispose();
    this.brightTarget.dispose();
    this.bright.dispose();
    this.composite.dispose();
  }
}
