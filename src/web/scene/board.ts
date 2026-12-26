import * as THREE from 'three';
import { CATALOG, NODEMCU_PCB_TOP, NODEMCU_ROW_SPACING, PITCH } from '../../core/index.js';
import { PartBuilder } from './build.js';
import { FONT, blackPlastic, canvasTexture, epoxy, gold, solid, steel, tin, write } from './materials.js';

const W = 31;
const D = 58;
const TOP = NODEMCU_PCB_TOP;
const THICKNESS = 1.6;
const PX = 44;
const HEADER_PINS = CATALOG['nodemcu-v3']!.terminals.filter((t) => t.id !== 'USB');

/**
 * The printed side, as a canvas. For the underside the canvas is turned half a circle and x changes sign, which is
 * what you see when you turn the real board over sideways with the USB still toward you.
 */
function silkscreen(under: boolean): THREE.CanvasTexture {
  return canvasTexture(W * PX, D * PX, (g) => {
    g.scale(PX, PX);
    g.translate(W / 2, D / 2);
    if (under) g.rotate(Math.PI);
    g.fillStyle = g.strokeStyle = '#eef1ee';
    g.lineWidth = 0.16;
    const half = NODEMCU_ROW_SPACING / 2;
    for (const pin of HEADER_PINS) {
      const x = under ? -pin.x : pin.x;
      const side = Math.sign(x);
      write(g, pin.label, x - side * 1.75, pin.z + 0.08, 1.72, { align: side < 0 ? 'left' : 'right', weight: 700 });
    }
    for (const side of [-1, 1]) g.strokeRect(side * half - 1.35, -7 * PITCH - 1 - 1.35, 2.7, 14 * PITCH + 2.7);
    if (under) {
      write(g, 'NodeMCU V3', 0, -4, 2.6);
      write(g, 'Réplica. Confira na sua placa', 0, -0.4, 1.12, { weight: 500 });
    } else {
      write(g, 'RST', -9.4, 18.6, 1.5);
      write(g, 'FLASH', 9.4, 18.6, 1.5);
      g.strokeRect(-3, 5, 6, 11);
      g.beginPath();
      g.arc(-2.1, 5.9, 0.35, 0, 7);
      g.fill();
    }
  });
}

export function buildNodeMcu(): THREE.Group {
  const b = new PartBuilder();
  const pcb = solid(0x08121a, 0.46, 0, { clearcoat: 0.35, clearcoatRoughness: 0.3 });

  const outline = new THREE.Shape();
  const r = 1.4;
  outline.moveTo(-W / 2 + r, -D / 2);
  outline.lineTo(W / 2 - r, -D / 2).quadraticCurveTo(W / 2, -D / 2, W / 2, -D / 2 + r);
  outline.lineTo(W / 2, D / 2 - r).quadraticCurveTo(W / 2, D / 2, W / 2 - r, D / 2);
  outline.lineTo(-W / 2 + r, D / 2).quadraticCurveTo(-W / 2, D / 2, -W / 2, D / 2 - r);
  outline.lineTo(-W / 2, -D / 2 + r).quadraticCurveTo(-W / 2, -D / 2, -W / 2 + r, -D / 2);
  const corners: [number, number][] = [[-13, -26.4], [13, -26.4], [-13, 26.4], [13, 26.4]];
  for (const [x, z] of corners) {
    const hole = new THREE.Path();
    hole.absarc(x, z, 1.5, 0, Math.PI * 2);
    outline.holes.push(hole);
  }
  const plate = new THREE.ExtrudeGeometry(outline, { depth: THICKNESS, bevelEnabled: false, curveSegments: 20 });
  plate.rotateX(Math.PI / 2);
  b.add(plate, pcb, 0, TOP, 0);
  for (const [x, z] of corners) {
    b.add(new THREE.RingGeometry(1.5, 2.15, 36), gold(), x, TOP + 0.02, z, { rotate: [-Math.PI / 2, 0, 0], holo: false });
  }
  b.decal(W, D, silkscreen(false), 0, TOP + 0.03, 0, { ghost: true });
  b.decal(W, D, silkscreen(true), 0, TOP - THICKNESS - 0.03, 0, { down: true, ghost: true });

  // Headers: plastic under the board, pins through it, solder on top.
  const pins = HEADER_PINS.map((t) => [t.x, t.z] as const);
  for (const side of [-1, 1]) {
    b.box(2.5, 2.5, 15 * PITCH, blackPlastic(), (side * NODEMCU_ROW_SPACING) / 2, TOP - THICKNESS - 2.5, -1);
  }
  b.repeat(new THREE.BoxGeometry(0.64, 11, 0.64), gold(), pins.map(([x, z]) => [x, TOP - 4.7, z]));
  b.repeat(new THREE.CylinderGeometry(0.98, 0.98, 0.06, 28), gold(), pins.map(([x, z]) => [x, TOP + 0.05, z]));
  b.repeat(new THREE.CylinderGeometry(0.36, 0.86, 0.72, 20), tin(), pins.map(([x, z]) => [x, TOP + 0.38, z]));

  // ESP-12 module.
  const mz = -15.6;
  b.box(16, 0.8, 24, solid(0x0b2230, 0.4, 0, { clearcoat: 0.4 }), 0, TOP, mz);
  b.box(12.4, 2.5, 15.4, steel(), 0, TOP + 0.8, mz + 3.6, 0.45);
  b.decal(12, 15, canvasTexture(960, 1200, (g) => {
    g.fillStyle = '#4c5256';
    g.textAlign = 'center';
    g.font = `600 128px ${FONT}`;
    g.fillText('ESP8266', 480, 520);
    g.font = `500 84px ${FONT}`;
    g.fillText('Wi-Fi 2,4 GHz', 480, 650);
    g.beginPath();
    g.arc(110, 110, 26, 0, 7);
    g.fill();
  }), 0, TOP + 3.33, mz + 3.6, { roughness: 0.5 });
  const trace = (w: number, d: number, x: number, z: number) => b.box(w, 0.09, d, gold(), x, TOP + 0.8, z, 0, false);
  for (let i = 0; i < 6; i++) {
    trace(0.5, 4.2, -5 + i * 2, mz - 8.6);
    if (i < 5) trace(2.5, 0.5, -4 + i * 2, mz - 8.6 + (i % 2 ? 2.1 : -2.1));
  }
  trace(0.5, 5.2, 6.6, mz - 8.1);
  const pads: [number, number, number][] = [];
  for (let i = 0; i < 8; i++) for (const side of [-1, 1]) pads.push([side * 7.75, TOP + 0.42, mz - 3.4 + i * 2]);
  b.repeat(new THREE.BoxGeometry(0.75, 0.9, 1.05), gold(), pads);
  b.box(1.6, 0.6, 0.8, solid(0x9fd4ff, 0.2, 0, { emissive: 0x2b7fff, emissiveIntensity: 0.9 }), -6.6, TOP + 0.8, mz - 3.9, 0, false);

  // USB-serial chip, crystal, regulator and passives.
  b.box(4, 1.5, 9.9, epoxy(), 0, TOP + 0.12, 10.5, 0.12);
  const legs: [number, number, number][] = [];
  for (let i = 0; i < 8; i++) for (const side of [-1, 1]) legs.push([side * 2.55, TOP + 0.3, 6.05 + i * 1.27]);
  b.repeat(new THREE.BoxGeometry(1.3, 0.32, 0.45), tin(), legs);
  b.box(3.6, 1.7, 6.5, epoxy(), 8, TOP + 0.1, 11, 0.12);
  b.box(1.6, 0.35, 3, tin(), 10.4, TOP + 0.05, 11);
  b.repeat(new THREE.BoxGeometry(1.5, 0.35, 0.75), tin(), [[5.6, TOP + 0.2, 8.7], [5.6, TOP + 0.2, 11], [5.6, TOP + 0.2, 13.3]]);
  b.box(3.4, 1.2, 9.6, steel(), -7.2, TOP, 9, 1.1);
  const caps: [number, number, number][] = [[-4.4, TOP + 0.45, 16.6], [-1.6, TOP + 0.45, 18], [1.6, TOP + 0.45, 18], [4.6, TOP + 0.45, 16.8], [-10, TOP + 0.45, 1.4], [-7, TOP + 0.45, 1.4], [7, TOP + 0.45, 1.4], [10, TOP + 0.45, 1.4], [0, TOP + 0.45, 1.6], [3, TOP + 0.45, 1.6]];
  b.repeat(new THREE.BoxGeometry(1.15, 0.8, 0.85), solid(0xa58a63, 0.6), caps, true);
  b.repeat(new THREE.BoxGeometry(1.75, 0.76, 0.8), tin(), caps);

  // Micro USB toward the viewer, RST on its left and FLASH on its right.
  b.box(7.8, 2.8, 5.8, steel(), 0, TOP, 27.2, 0.55);
  b.box(6.6, 1.7, 0.5, solid(0x050607, 0.9), 0, TOP + 0.55, 29.95, 0, false);
  b.box(4.4, 0.6, 0.6, solid(0x2b2d30, 0.6), 0, TOP + 1.1, 30, 0, false);
  for (const x of [-9.4, 9.4]) {
    b.box(6, 1.9, 3.6, steel(), x, TOP, 23, 0.3);
    b.box(2.9, 1.1, 1.6, solid(0xe9e7e0, 0.5), x, TOP + 1.9, 23, 0.3);
  }
  return b.finish();
}
