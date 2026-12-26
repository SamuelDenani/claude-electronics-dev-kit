import * as THREE from 'three';
import { PITCH } from '../../core/index.js';
import { FONT, canvasTexture } from './materials.js';

/** The mat under everything. Its dots are 2.54 mm apart, the pitch every hole and header on the bench shares. */
export const MAT = { w: 330.2, d: 228.6 };
const INCH = PITCH * 10;

export function buildMat(): THREE.Group {
  const group = new THREE.Group();
  const tile = canvasTexture(1024, 1024, (g) => {
    g.fillStyle = '#464e52';
    g.fillRect(0, 0, 1024, 1024);
    const step = 102.4;
    g.fillStyle = '#97a2a6';
    for (let i = 0; i < 10; i++) {
      for (let j = 0; j < 10; j++) {
        g.beginPath();
        g.arc((i + 0.5) * step, (j + 0.5) * step, i === 0 || j === 0 ? 0 : 6.5, 0, 7);
        g.fill();
      }
    }
    g.fillStyle = '#6f7a7f';
    g.fillRect(0, step / 2 - 2, 1024, 4);
    g.fillRect(step / 2 - 2, 0, 4, 1024);
  });
  tile.wrapS = tile.wrapT = THREE.RepeatWrapping;

  const { w, d } = MAT;
  const r = 9;
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2 + r, -d / 2);
  shape.lineTo(w / 2 - r, -d / 2).quadraticCurveTo(w / 2, -d / 2, w / 2, -d / 2 + r);
  shape.lineTo(w / 2, d / 2 - r).quadraticCurveTo(w / 2, d / 2, w / 2 - r, d / 2);
  shape.lineTo(-w / 2 + r, d / 2).quadraticCurveTo(-w / 2, d / 2, -w / 2, d / 2 - r);
  shape.lineTo(-w / 2, -d / 2 + r).quadraticCurveTo(-w / 2, -d / 2, -w / 2 + r, -d / 2);
  const geometry = new THREE.ShapeGeometry(shape, 12);
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  // Dots land on multiples of the pitch, so snapped parts sit exactly on them.
  for (let i = 0; i < position.count; i++) uv.setXY(i, position.getX(i) / INCH + 0.05, position.getY(i) / INCH + 0.95);
  const surface = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map: tile, roughness: 0.82, emissive: 0xffffff, emissiveMap: tile, emissiveIntensity: 0 }));
  surface.name = 'surface';
  surface.rotation.x = -Math.PI / 2;
  surface.receiveShadow = true;
  group.add(surface);

  const print = canvasTexture(3302, 2286, (g) => {
    g.scale(10, 10);
    g.fillStyle = '#c3ccce';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `600 4.2px ${FONT}`;
    for (let mm = -140; mm <= 140; mm += 10) {
      const long = mm % 50 === 0;
      g.fillRect(w / 2 + mm - 0.12, d - 7, 0.24, long ? 4.6 : 2.6);
      if (long) g.fillText(String(mm + 150), w / 2 + mm + (mm === -150 ? 3 : 0), d - 11);
    }
    g.textAlign = 'left';
    g.font = `600 13px ${FONT}`;
    g.fillText('ESP8266', 13, 18);
    g.font = `500 4.4px ${FONT}`;
    g.fillText('58 × 31 mm, passo de 2,54 mm', 13.6, 28.5);
  });
  const printed = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d),
    new THREE.MeshStandardMaterial({ map: print, transparent: true, roughness: 0.82, polygonOffset: true, polygonOffsetFactor: -1 }),
  );
  printed.rotation.x = -Math.PI / 2;
  printed.position.y = 0.02;
  printed.receiveShadow = true;
  printed.name = 'print';
  group.add(printed);

  const desk = new THREE.Mesh(new THREE.CircleGeometry(1400, 64), new THREE.MeshStandardMaterial({ color: 0x8d9296, roughness: 1 }));
  desk.rotation.x = -Math.PI / 2;
  desk.position.y = -1.6;
  desk.receiveShadow = true;
  group.add(desk);
  return group;
}

/** Softboxes, so metal and clear coat have something to reflect. */
export function studioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x4a4e52);
  const box = (w: number, h: number, color: THREE.Color, position: [number, number, number]) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
    mesh.position.set(...position);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
  };
  // Big and gentle rather than small and hot: metal shows broad highlights instead of glare.
  box(18, 14, new THREE.Color(2.6, 2.55, 2.45), [-3, 10, 3]);
  box(18, 6, new THREE.Color(3.2, 3.3, 3.4), [1, 4, -10]);
  box(4, 9, new THREE.Color(1.5, 1.8, 2), [10, 3, 1]);
  box(4, 4, new THREE.Color(1.5, 1.2, 0.9), [-10, 2, 4]);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const texture = pmrem.fromScene(scene, 0.03).texture;
  pmrem.dispose();
  return texture;
}
