import * as THREE from 'three';

/**
 * The scan plane. Solid geometry is kept on one side and hologram geometry on the other, so sliding the plane
 * turns one into the other.
 */
export const solidPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
export const holoPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);

export const SCAN_RANGE = 170;
export function setScan(amount: number): number {
  const x = -SCAN_RANGE + amount * SCAN_RANGE * 2;
  solidPlane.constant = -x;
  holoPlane.constant = x;
  return x;
}

/** Light the two hands draw with. Values above 1 bloom. */
export const LIGHT = {
  agent: new THREE.Color(0.55, 1.5, 1.75),
  human: new THREE.Color(1.9, 1.05, 0.38),
  holo: new THREE.Color(0.3, 0.86, 1.0),
};

const cache = new Map<string, THREE.Material>();

export function solid(color: number, roughness = 0.6, metalness = 0, extra: THREE.MeshPhysicalMaterialParameters = {}): THREE.MeshPhysicalMaterial {
  const key = JSON.stringify([color, roughness, metalness, extra]);
  let material = cache.get(key) as THREE.MeshPhysicalMaterial | undefined;
  if (!material) {
    material = new THREE.MeshPhysicalMaterial({ color, roughness, metalness, clippingPlanes: [solidPlane], clipShadows: true, ...extra });
    cache.set(key, material);
  }
  return material;
}

export const gold = () => solid(0xd9a441, 0.28, 1);
export const steel = () => solid(0xc9ced2, 0.32, 1);
export const tin = () => solid(0xaeb4b8, 0.42, 1);
export const blackPlastic = () => solid(0x15171a, 0.55);
export const epoxy = () => solid(0x1c1e21, 0.42);

export const holoLine = new THREE.LineBasicMaterial({
  color: LIGHT.holo, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, clippingPlanes: [holoPlane],
});
export const holoFill = new THREE.MeshBasicMaterial({
  color: new THREE.Color(0.05, 0.2, 0.26), transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false,
  side: THREE.DoubleSide, clippingPlanes: [holoPlane],
  // Bottom faces lie exactly on the mat; without this they z-fight into blocks.
  polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
});

export function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d')!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 16;
  return texture;
}

export const FONT = '"Instrument Sans Variable", "Helvetica Neue", Arial, sans-serif';

/** Text in the canvas's own units. Browsers round glyphs set below a few pixels, so it is set large and scaled down. */
export function write(
  g: CanvasRenderingContext2D, value: string, x: number, y: number, size: number,
  options: { align?: CanvasTextAlign; weight?: number; angle?: number } = {},
): void {
  g.save();
  g.translate(x, y);
  g.rotate(options.angle ?? 0);
  g.scale(size / 100, size / 100);
  g.font = `${options.weight ?? 600} 100px ${FONT}`;
  g.textAlign = options.align ?? 'center';
  g.textBaseline = 'middle';
  g.fillText(value, 0, 0);
  g.restore();
}
