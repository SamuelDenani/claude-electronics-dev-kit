import * as THREE from 'three';
import { BREADBOARD_COLUMNS, BREADBOARD_RAILS, BREADBOARD_ROWS, BREADBOARD_TOP, CATALOG, PITCH, type Part } from '../../core/index.js';
import { buildNodeMcu } from './board.js';
import { PartBuilder } from './build.js';
import { FONT, blackPlastic, canvasTexture, epoxy, gold, holoLine, solid, steel, tin, write } from './materials.js';

const LED_COLORS: Record<string, number> = { red: 0xff3b30, yellow: 0xffc21a, green: 0x35d06a, blue: 0x3c8cff, white: 0xf4f6ff, clear: 0xf4f6ff };

function label(value: string, w: number, h: number, color = '#e8eceb', size = 0.62): THREE.CanvasTexture {
  return canvasTexture(w * 40, h * 40, (g) => {
    g.fillStyle = color;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `600 ${h * 40 * size}px ${FONT}`;
    g.fillText(value, w * 20, h * 20, w * 40);
  });
}

function buildBreadboard(): THREE.Group {
  const b = new PartBuilder();
  const { w, d } = CATALOG['breadboard-400']!.size;
  b.box(w, BREADBOARD_TOP, d, solid(0xaeb3b1, 0.6), 0, 0, 0, 0.7);
  const px = 26;
  const holes = CATALOG['breadboard-400']!.terminals;
  b.decal(w, d, canvasTexture(w * px, d * px, (g) => {
    g.scale(px, px);
    g.translate(w / 2, d / 2);
    g.fillStyle = 'rgba(0,0,0,0.13)';
    g.fillRect(-1.5, -d / 2, 3, d);
    g.fillStyle = 'rgba(0,0,0,0.22)';
    g.fillRect(-1.5, -d / 2, 0.35, d);
    for (const x of [-19.2, 19.2]) g.fillRect(x - 0.1, -d / 2, 0.2, d);
    for (const [rail, x] of Object.entries(BREADBOARD_RAILS)) {
      g.fillStyle = rail.endsWith('+') ? '#c93a34' : '#2f5fa8';
      const edge = x + (rail.startsWith('L') ? (rail.endsWith('+') ? -1.5 : 1.5) : rail.endsWith('+') ? -1.5 : 1.5);
      g.fillRect(edge - 0.14, -d / 2 + 4, 0.28, d - 8);
    }
    for (const h of holes) {
      g.fillStyle = '#8f918c';
      g.fillRect(h.x - 0.72, h.z - 0.72, 1.44, 1.44);
      g.fillStyle = '#17191a';
      g.fillRect(h.x - 0.5, h.z - 0.5, 1, 1);
    }
    g.fillStyle = '#6c706e';
    for (const [letter, x] of Object.entries(BREADBOARD_COLUMNS)) {
      write(g, letter, x, -d / 2 + 1.9, 1.6);
      write(g, letter, x, d / 2 - 1.9, 1.6);
    }
    for (let row = 1; row <= BREADBOARD_ROWS; row++) {
      if (row % 5 && row !== 1) continue;
      const z = (row - 1 - (BREADBOARD_ROWS - 1) / 2) * PITCH;
      write(g, String(row), -16.5, z, 1.5);
      write(g, String(row), 16.5, z, 1.5);
    }
  }), 0, BREADBOARD_TOP + 0.02, 0, { roughness: 0.7 });
  const group = b.finish();
  // In the hologram the strips inside show up: one bar per joined row.
  const strips: number[] = [];
  for (let row = 0; row < BREADBOARD_ROWS; row++) {
    const z = (row - (BREADBOARD_ROWS - 1) / 2) * PITCH;
    strips.push(BREADBOARD_COLUMNS.a!, 6, z, BREADBOARD_COLUMNS.e!, 6, z, BREADBOARD_COLUMNS.f!, 6, z, BREADBOARD_COLUMNS.j!, 6, z);
  }
  for (const x of Object.values(BREADBOARD_RAILS)) strips.push(x, 6, -36, x, 6, 36);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(strips, 3));
  const lines = new THREE.LineSegments(geometry, holoLine);
  lines.userData.ghost = true;
  group.add(lines);
  return group;
}

const legs = (b: PartBuilder, kind: string, up: number) => {
  for (const t of CATALOG[kind]!.terminals) b.cylinder(0.32, up + 5, tin(), t.x, -5, 0, 'y', 10);
};

function buildPotentiometer(part: Part): THREE.Group {
  const b = new PartBuilder();
  for (const t of CATALOG.potentiometer!.terminals) b.box(1.1, 10, 0.4, tin(), t.x, -5, 0);
  b.box(14, 6, 1.4, solid(0x6b3f22, 0.7), 0, 3.4, 0.6, 0.3);
  b.cylinder(8.4, 7.6, steel(), 0, 12.6, 5, 'z', 56);
  b.cylinder(3.5, 7, tin(), 0, 12.6, 12, 'z', 32);
  b.cylinder(5.6, 1.6, gold(), 0, 12.6, 9.6, 'z', 6);
  b.cylinder(3, 13, solid(0xd8dcde, 0.25, 1), 0, 12.6, 20, 'z', 32);
  b.box(0.5, 5, 5, solid(0x2b2f32, 0.6, 0.6), 0, 10.1, 24.2, 0, false).name = 'slot';
  const stamp = b.decal(10, 4, label(String(part.params.value ?? ''), 10, 4, '#3a4043', 0.7), 0, 13, 1.16);
  stamp.rotation.set(0, Math.PI, 0);
  return b.finish();
}

const BAND = ['#111', '#6b3b1f', '#c5302b', '#e0722a', '#e5c23b', '#3b8a4a', '#2f5fa8', '#7b4b94', '#8b8f92', '#f1f1ee'];
function buildResistor(part: Part): THREE.Group {
  const b = new PartBuilder();
  legs(b, 'resistor', 4);
  b.cylinder(0.32, 10.16, tin(), 0, 4, 0, 'x', 10);
  b.cylinder(1.15, 6.2, solid(0xd7bd8f, 0.5), 0, 4, 0, 'x', 28);
  for (const x of [-2.6, 2.6]) b.add(new THREE.SphereGeometry(1.35, 24, 16), solid(0xd7bd8f, 0.5), x, 4, 0, { holo: false });
  const ohms = Math.max(1, Number(part.params.ohms) || 220);
  const digits = ohms.toPrecision(2).replace(/[^0-9]/g, '').padEnd(2, '0');
  const power = Math.max(0, Math.floor(Math.log10(ohms)) - 1);
  [Number(digits[0]), Number(digits[1]), power].forEach((n, i) => {
    b.cylinder(1.22, 0.55, solid(new THREE.Color(BAND[n] ?? '#111').getHex(), 0.5), -1.7 + i * 1.15, 4, 0, 'x', 28);
  });
  b.cylinder(1.22, 0.5, gold(), 2, 4, 0, 'x', 28);
  return b.finish();
}

function buildLed(part: Part): THREE.Group {
  const b = new PartBuilder();
  legs(b, 'led', 6);
  const color = LED_COLORS[String(part.params.color)] ?? LED_COLORS.red!;
  const lens = solid(color, 0.12, 0, { transparent: true, opacity: 0.82, clearcoat: 1, emissive: color, emissiveIntensity: 0.16 });
  const bright = solid(color, 0.12, 0, { transparent: true, opacity: 0.95, clearcoat: 1, emissive: color, emissiveIntensity: 2.2 });
  for (const mesh of [
    b.cylinder(2.9, 1, lens, 0, 6, 0),
    b.cylinder(2.5, 5, lens, 0, 7, 0),
    b.add(new THREE.SphereGeometry(2.5, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2), lens, 0, 12, 0),
  ]) Object.assign(mesh.userData, { lit: bright, channel: 0 });
  b.box(1.5, 4, 0.5, tin(), 0.7, 6.4, 0, 0, false);
  return b.finish();
}

function buildLdr(): THREE.Group {
  const b = new PartBuilder();
  legs(b, 'ldr', 9);
  b.cylinder(2.55, 1.8, solid(0xc9563c, 0.35, 0, { clearcoat: 0.8 }), 0, 9, 0);
  b.decal(4.6, 4.6, canvasTexture(256, 256, (g) => {
    g.strokeStyle = '#3a1710';
    g.lineWidth = 16;
    g.lineJoin = 'round';
    g.beginPath();
    for (let i = 0; i <= 6; i++) {
      const y = 44 + i * 28;
      g.lineTo(i % 2 ? 200 : 56, y);
      g.lineTo(i % 2 ? 56 : 200, y);
    }
    g.stroke();
  }), 0, 10.84, 0, { roughness: 0.3 });
  return b.finish();
}

function buildMotor(): THREE.Group {
  const b = new PartBuilder();
  const y = 14;
  b.cylinder(13.85, 34, solid(0xb9bec1, 0.36, 1), 0, y, -2, 'z', 72);
  b.cylinder(12.6, 2, solid(0xb9bec1, 0.4, 1), 0, y, -20, 'z', 72);
  b.cylinder(5, 3, steel(), 0, y, -22, 'z', 40);
  b.cylinder(1.6, 14, solid(0xe2e5e7, 0.18, 1), 0, y, -28, 'z', 24);
  b.cylinder(13.2, 4, blackPlastic(), 0, y, 17, 'z', 72);
  b.cylinder(4, 3, steel(), 0, y, 20, 'z', 40);
  for (const x of [-7.5, 7.5]) b.box(0.6, 6, 2.6, gold(), x, y + 4.5, 20.4);
  for (const x of [-11, 11]) b.box(4, 1.4, 34, blackPlastic(), x, 0, -2, 0.4);
  return b.finish();
}

function buildRelay(): THREE.Group {
  const b = new PartBuilder();
  b.box(39, 1.6, 50, solid(0x0c0d0f, 0.42, 0, { clearcoat: 0.5 }), 0, 3, 0, 0.5);
  for (const x of [-17, 17]) for (const z of [-22.6, 22.6]) b.cylinder(1.6, 3, steel(), x, 0, z, 'y', 6);
  const printed = canvasTexture(13 * 40, 14 * 40, (g) => {
    g.scale(40, 40);
    g.fillStyle = '#e9f2ff';
    ['TONGLING', 'JQC-3FF-S-Z', '5 VDC', '10 A 250 VAC'].forEach((line, i) => write(g, line, 6.5, 2.2 + i * 3.2, 1.7, { weight: 700 }));
  });
  for (const x of [-9.8, 9.8]) {
    b.box(15.4, 15.2, 19, solid(0x2470c9, 0.38, 0, { clearcoat: 0.35 }), x, 4.6, -5, 0.5);
    b.decal(13, 14, printed, x, 19.86, -5);
  }
  for (const x of [-10, 10]) {
    b.box(15.6, 9, 7.6, solid(0x1d5fae, 0.45), x, 4.6, -20.8, 0.3);
    for (const dx of [-5, 0, 5]) b.cylinder(1.8, 0.5, steel(), x + dx, 13.4, -20.8, 'y', 24);
  }
  // One housing for the group of 3 and one for the group of 4.
  b.box(7.8, 2.5, 2.5, blackPlastic(), -6.35, 4.6, 22.5);
  b.box(10.3, 2.5, 2.5, blackPlastic(), 5.08, 4.6, 22.5);
  const pins = CATALOG['relay-2ch']!.terminals.filter((t) => t.z > 0);
  for (const t of pins) b.box(0.64, 7, 0.64, gold(), t.x, 5, t.z);
  const text = canvasTexture(39 * 32, 50 * 32, (g) => {
    g.scale(32, 32);
    g.translate(19.5, 25);
    for (const x of [-16.3, 16.3]) {
      g.fillStyle = '#c9ccc8';
      g.beginPath();
      g.arc(x, 21.8, 2.1, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#05070a';
      g.beginPath();
      g.arc(x, 21.8, 1.4, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = '#eef1ee';
    for (const t of CATALOG['relay-2ch']!.terminals) {
      if (t.z > 0) write(g, t.label, t.x, 20.6, 1.7, { align: 'left', weight: 700, angle: -Math.PI / 2 });
      else write(g, t.label.replace(/\d/, ''), t.x, -15.9, 1.6, { weight: 700 });
    }
    for (const x of [-3, 3]) write(g, '817C', x, 7.9, 1.5, { weight: 700 });
  });
  b.decal(39, 50, text, 0, 4.63, 0, { ghost: true });
  [-9.8, 9.8].forEach((x, channel) => {
    const lamp = b.box(1.6, 0.8, 0.9, solid(0xff5a4d, 0.3, 0, { emissive: 0xff2a1a, emissiveIntensity: 0.25 }), x, 4.6, 9);
    Object.assign(lamp.userData, { lit: solid(0xff5a4d, 0.3, 0, { emissive: 0xff2a1a, emissiveIntensity: 2.5 }), channel });
  });
  for (const x of [-3, 3]) b.box(4.4, 3, 6.4, epoxy(), x, 4.6, 12.5, 0.2);
  return b.finish();
}

/** A tag on the mat beside each stripped end, since the cable colours are not known. */
function leadTags(b: PartBuilder, kind: string, short: Record<string, string>, side: (x: number) => number): void {
  for (const t of CATALOG[kind]!.terminals) {
    const x = t.x + side(t.x) * 5.6;
    b.box(7, 1, 7, solid(0xe9ebe6, 0.7), x, 0, t.z - 5, 0.3, false);
    b.decal(7, 7, label(short[t.id]!, 7, 7, '#15171a', 0.8), x, 1.05, t.z - 5);
  }
}

const insulation = () => solid(0x55595e, 0.6);

function buildPlug(): THREE.Group {
  const b = new PartBuilder();
  const body = solid(0x222427, 0.5);
  b.box(28, 16, 20, body, 0, 0, -12, 3);
  for (const x of [-9.5, 9.5]) b.cylinder(2, 14, tin(), x, 8, -28, 'z', 24);
  b.cylinder(4.5, 7, body, 0, 8, 1, 'z', 24);
  b.box(10, 5, 14, insulation(), 0, 1.5, 9, 1.5);
  for (const t of CATALOG['mains-plug']!.terminals) {
    b.cylinder(1.6, 14, insulation(), t.x, t.y, 22, 'z', 16);
    b.cylinder(0.7, 3, tin(), t.x, t.y, t.z, 'z', 12);
  }
  leadTags(b, 'mains-plug', { L: 'F', N: 'N' }, Math.sign);
  return b.finish();
}

function buildFan(): THREE.Group {
  const b = new PartBuilder();
  const y = 33;
  // Laminated stator between two die cast caps, shaft to the back.
  b.cylinder(32, 24, solid(0x6d7378, 0.55, 0.8), 0, y, -13, 'z', 64);
  for (const z of [-28, 2]) b.cylinder(27, 6, solid(0xb9bec1, 0.45, 1), 0, y, z, 'z', 64);
  b.cylinder(7, 5, steel(), 0, y, -33.5, 'z', 32);
  b.cylinder(3, 12, solid(0xe2e5e7, 0.18, 1), 0, y, -40, 'z', 24);
  for (const x of [-20, 20]) b.box(8, 12, 30, blackPlastic(), x, 0, -13, 0.8);
  for (const t of CATALOG['ac-fan-motor']!.terminals) {
    b.cylinder(1.5, 32, insulation(), t.x, t.y, 21, 'z', 16);
    b.cylinder(1.5, y - t.y - 26, insulation(), t.x, t.y, 5, 'y', 16);
    b.cylinder(0.7, 3, tin(), t.x, t.y, t.z, 'z', 12);
    if (t.id === 'N') continue;
    // Heat shrink over an end with no wire. The stage hides it once something is connected.
    const cap = b.cylinder(2.3, 9, solid(0xf2c14e, 0.5), t.x, t.y, t.z - 1, 'z', 20);
    cap.userData.holo = false;
    cap.name = `cap-${t.id}`;
  }
  leadTags(b, 'ac-fan-motor', { N: 'N', A: 'A', B: 'B', C: 'C' }, () => 1);
  return b.finish();
}

function buildSwitch(): THREE.Group {
  const b = new PartBuilder();
  for (const t of CATALOG['slide-switch']!.terminals) b.box(0.6, 6.4, 0.4, tin(), t.x, -5, 0);
  b.box(9, 0.4, 4.5, blackPlastic(), 0, 1, 0);
  b.box(8.6, 3.2, 4.3, steel(), 0, 1.4, 0, 0.25);
  b.box(5, 0.1, 1.9, solid(0x050607, 0.9), 0, 4.6, 0, 0, false);
  // The knob rests at one end: the switch stays where it is left.
  b.box(2.2, 3.8, 1.7, blackPlastic(), -1.3, 4.6, 0, 0.2);
  return b.finish();
}

function buildButton(): THREE.Group {
  const b = new PartBuilder();
  // Each leg leaves the side of the body and bends down into its hole.
  for (const t of CATALOG['push-button']!.terminals) {
    b.box(0.7, 7.2, 0.5, gold(), t.x, -5, t.z);
    b.box(1.3, 0.5, 0.8, gold(), t.x - Math.sign(t.x) * 0.55, 1.7, t.z);
  }
  b.box(6, 2.8, 6.4, blackPlastic(), 0, 1, 0, 0.3);
  b.box(5.8, 0.4, 6.2, steel(), 0, 3.8, 0, 0.15);
  b.cylinder(1.8, 2.6, solid(0xe5484d, 0.45), 0, 4.2, 0).name = 'cap';
  return b.finish();
}

/** Said on the part itself. The stage hides it once every pin is verified. */
function unbuiltTag(b: PartBuilder, x: number, y: number, z: number): void {
  const tag = canvasTexture(26 * 40, 6 * 40, (g) => {
    g.scale(40, 40);
    g.fillStyle = '#f2c14e';
    g.fillRect(0, 0, 26, 6);
    g.fillStyle = '#15171a';
    write(g, 'não montado', 13, 3.1, 3.6, { weight: 700 });
  });
  b.decal(26, 6, tag, x, y, z).name = 'unbuilt';
}

function buildFuse(): THREE.Group {
  const b = new PartBuilder();
  b.cylinder(5.2, 24, blackPlastic(), 0, 5.4, 0, 'x', 40);
  b.cylinder(5.6, 5, solid(0x2b2f32, 0.5), 7, 5.4, 0, 'x', 12);
  for (const t of CATALOG.fuse!.terminals) {
    b.cylinder(1.6, 6, insulation(), Math.sign(t.x) * 15, t.y, 0, 'x', 16);
    b.cylinder(0.7, 3, tin(), t.x, t.y, 0, 'x', 12);
  }
  unbuiltTag(b, 0, 11.1, 0);
  return b.finish();
}

function buildCharger(): THREE.Group {
  const b = new PartBuilder();
  b.box(30, 18, 36, solid(0xe9ebe6, 0.45), 0, 0, 0, 3);
  b.box(13, 5.5, 0.6, steel(), 0, 6.2, 18, 0, false);
  b.box(11.5, 4, 0.7, solid(0x050607, 0.9), 0, 7, 18.1, 0, false);
  for (const t of CATALOG['usb-charger']!.terminals.filter((t) => t.z < 0)) {
    b.cylinder(1.6, 4, insulation(), t.x, t.y, -19, 'z', 16);
    b.cylinder(0.7, 3, tin(), t.x, t.y, t.z, 'z', 12);
    b.decal(6, 6, label(t.id === 'L' ? 'F' : 'N', 6, 6, '#15171a', 0.8), t.x, 18.05, -12);
  }
  b.decal(26, 7, label('5 V USB', 26, 7, '#15171a', 0.7), 0, 18.05, 11);
  unbuiltTag(b, 0, 18.1, 0);
  return b.finish();
}

function buildPsu(): THREE.Group {
  const b = new PartBuilder();
  b.box(46, 22, 30, solid(0x8d9396, 0.45, 0.85), 0, 0, 0, 1);
  b.cylinder(9, 0.6, solid(0x24282a, 0.7), 0, 22, -2, 'y', 56);
  for (const r of [3, 5.5, 8]) b.add(new THREE.TorusGeometry(r, 0.28, 8, 56), steel(), 0, 22.7, -2, { rotate: [Math.PI / 2, 0, 0] });
  const colors: Record<string, number> = { '12V': 0xf2c14e, GND: 0x1c1e21, '5V': 0xe5484d };
  for (const t of CATALOG['pc-psu']!.terminals) {
    b.box(7, 7, 4, blackPlastic(), t.x, 9.5, 15, 0.5);
    b.cylinder(1.7, 1.2, solid(colors[t.id]!, 0.45), t.x, 13, 17.2, 'z', 24);
    b.decal(9, 4, label(t.label, 9, 4, '#1b2326'), t.x, 22.05, 11.6);
  }
  return b.finish();
}

export function buildPart(part: Part): THREE.Group {
  switch (part.kind) {
    case 'nodemcu-v3': return buildNodeMcu();
    case 'breadboard-400': return buildBreadboard();
    case 'potentiometer': return buildPotentiometer(part);
    case 'resistor': return buildResistor(part);
    case 'led': return buildLed(part);
    case 'ldr': return buildLdr();
    case 'dc-motor': return buildMotor();
    case 'relay-2ch': return buildRelay();
    case 'pc-psu': return buildPsu();
    case 'mains-plug': return buildPlug();
    case 'ac-fan-motor': return buildFan();
    case 'slide-switch': return buildSwitch();
    case 'push-button': return buildButton();
    case 'fuse': return buildFuse();
    case 'usb-charger': return buildCharger();
    default: return new THREE.Group();
  }
}
