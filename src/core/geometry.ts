import { CATALOG, PITCH } from './catalog.js';
import type { Part, PartDef, TerminalDef, Workspace } from './types.js';

/** `message` is for the model, in English. `human` is the same thing for the person at the screen. */
export class ToolError extends Error {
  constructor(message: string, readonly human: string = message) {
    super(message);
  }
}

export interface Point { x: number; y: number; z: number }

export const defOf = (part: Part): PartDef => {
  const def = CATALOG[part.kind];
  if (!def) throw new ToolError(`Unknown part kind "${part.kind}".`);
  return def;
};

/** Clockwise quarter turns seen from above. */
export function rotate(x: number, z: number, rotation: number): { x: number; z: number } {
  switch (rotation) {
    case 90: return { x: -z, z: x };
    case 180: return { x: -x, z: -z };
    case 270: return { x: z, z: -x };
    default: return { x, z };
  }
}

export const snap = (v: number) => Math.round(v / PITCH) * PITCH;

export function splitRef(ref: string): { partId: string; terminalId: string } {
  const dot = ref.indexOf('.');
  if (dot < 1) throw new ToolError(`"${ref}" is not a terminal. Use "part.terminal", for example "board1.A0".`);
  return { partId: ref.slice(0, dot), terminalId: ref.slice(dot + 1) };
}

export function findTerminal(ws: Workspace, ref: string): { part: Part; terminal: TerminalDef } {
  const { partId, terminalId } = splitRef(ref);
  const part = ws.parts[partId];
  if (!part) throw new ToolError(`There is no part "${partId}". Parts on the bench: ${Object.keys(ws.parts).join(', ') || 'none'}.`);
  const terminals = defOf(part).terminals;
  const terminal = terminals.find((t) => t.id === terminalId);
  if (terminal) return { part, terminal };
  const sameLabel = terminals.filter((t) => t.label === terminalId);
  if (sameLabel.length) {
    throw new ToolError(`"${terminalId}" is printed on ${sameLabel.length} pins of ${partId}. Pick one: ${sameLabel.map((t) => `${partId}.${t.id}`).join(', ')}.`);
  }
  const known = part.kind === 'breadboard-400' ? 'a1 to j30, L+1 to L+25, L-1, R+1, R-1' : terminals.map((t) => t.id).join(', ');
  throw new ToolError(`${partId} has no terminal "${terminalId}". It has: ${known}.`);
}

/** Height the part's origin sits at: on the bench, or in a breadboard. */
export function baseHeight(ws: Workspace, part: Part): number {
  if (!part.mount) return 0;
  const board = ws.parts[part.mount.board];
  return board ? defOf(board).size.h : 0;
}

export function terminalPoint(ws: Workspace, ref: string): Point {
  const { part, terminal } = findTerminal(ws, ref);
  const p = rotate(terminal.x, terminal.z, part.rotation);
  return { x: part.x + p.x, y: baseHeight(ws, part) + terminal.y, z: part.z + p.z };
}

/** Half extents on the bench, after rotation. */
export function footprint(part: Part): { hw: number; hd: number } {
  const { w, d } = defOf(part).size;
  return part.rotation % 180 === 0 ? { hw: w / 2, hd: d / 2 } : { hw: d / 2, hd: w / 2 };
}

export function overlapping(ws: Workspace, part: Part, gap = 1): Part | undefined {
  const a = footprint(part);
  return Object.values(ws.parts).find((other) => {
    if (other.id === part.id || other.mount) return false;
    const b = footprint(other);
    return Math.abs(other.x - part.x) < a.hw + b.hw + gap && Math.abs(other.z - part.z) < a.hd + b.hd + gap;
  });
}

/** Every hole already taken by a leg or a wire. */
export function occupiedHoles(ws: Workspace, ignorePart?: string): Map<string, string> {
  const taken = new Map<string, string>();
  for (const part of Object.values(ws.parts)) {
    if (part.id === ignorePart || !part.mount) continue;
    for (const [terminal, hole] of Object.entries(part.mount.holes)) taken.set(hole, `${part.id}.${terminal}`);
  }
  for (const wire of Object.values(ws.wires)) {
    for (const end of [wire.from, wire.to]) {
      const { partId } = splitRef(end);
      if (ws.parts[partId]?.kind === 'breadboard-400') taken.set(end, wire.id);
    }
  }
  return taken;
}

/** Which holes the legs land in when the part sits at x, z. Undefined unless every leg lands in one. */
/** A planned part stops being one once the user has checked all its pins. */
export const isUnbuilt = (ws: Workspace, part: Part): boolean =>
  Boolean(defOf(part).planned) && defOf(part).terminals.some((t) => ws.pinStatus[`${part.id}.${t.id}`]?.status !== 'verified');

export function holesUnder(ws: Workspace, part: Part): Part['mount'] | undefined {
  const def = defOf(part);
  if (!def.mountable) return undefined;
  for (const board of Object.values(ws.parts)) {
    if (board.kind !== 'breadboard-400') continue;
    const boardTerminals = defOf(board).terminals.map((t) => ({ t, p: rotate(t.x, t.z, board.rotation) }));
    const holes: Record<string, string> = {};
    const complete = def.terminals.every((leg) => {
      const l = rotate(leg.x, leg.z, part.rotation);
      const hit = boardTerminals.find(({ p }) => Math.hypot(board.x + p.x - part.x - l.x, board.z + p.z - part.z - l.z) < 0.6);
      if (hit) holes[leg.id] = `${board.id}.${hit.t.id}`;
      return Boolean(hit);
    });
    if (complete) return { board: board.id, holes };
  }
  return undefined;
}

/** Position that puts the part's first leg in the given hole. */
export function positionForHole(ws: Workspace, part: Part, holeRef: string): { x: number; z: number } {
  const hole = terminalPoint(ws, holeRef);
  const first = defOf(part).terminals[0]!;
  const l = rotate(first.x, first.z, part.rotation);
  return { x: hole.x - l.x, z: hole.z - l.z };
}

export function freeSpot(ws: Workspace, part: Part): { x: number; z: number } {
  for (let ring = 0; ring < 14; ring++) {
    for (let step = 0; step < Math.max(1, ring * 8); step++) {
      const angle = (step / Math.max(1, ring * 8)) * Math.PI * 2;
      const candidate = { ...part, x: snap(Math.cos(angle) * ring * 14), z: snap(Math.sin(angle) * ring * 14) };
      if (!overlapping(ws, candidate, 6)) return { x: candidate.x, z: candidate.z };
    }
  }
  return { x: 0, z: 0 };
}

/**
 * Where a part lands when it is let go near x, z: legs snap to the holes under them, anything else to the mat's dots.
 * `fits` is false when something is already there.
 */
export function snapPlacement(ws: Workspace, part: Part, at: { x: number; z: number }): { part: Part; fits: boolean } {
  const free: Part = { ...part, x: at.x, z: at.z, mount: undefined };
  const snapped = snapToHoles(ws, free) ?? { ...free, x: snap(at.x), z: snap(at.z) };
  const mount = holesUnder(ws, snapped);
  if (!mount) return { part: snapped, fits: !overlapping(ws, snapped, 0) };
  const taken = occupiedHoles(ws, part.id);
  return { part: { ...snapped, mount }, fits: !Object.values(mount.holes).some((hole) => taken.has(hole)) };
}

function snapToHoles(ws: Workspace, part: Part): Part | undefined {
  const def = defOf(part);
  if (!def.mountable) return undefined;
  const probe: Workspace = { ...ws, parts: { ...ws.parts, [part.id]: part } };
  const leg = terminalPoint(probe, `${part.id}.${def.terminals[0]!.id}`);
  for (const board of Object.values(ws.parts)) {
    if (board.kind !== 'breadboard-400') continue;
    let best: Point | undefined;
    let bestDistance = 2.2;
    for (const t of defOf(board).terminals) {
      const hole = terminalPoint(ws, `${board.id}.${t.id}`);
      const distance = Math.hypot(hole.x - leg.x, hole.z - leg.z);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = hole;
      }
    }
    if (best) {
      const moved = { ...part, x: part.x + best.x - leg.x, z: part.z + best.z - leg.z };
      if (holesUnder(ws, moved)) return moved;
    }
  }
  return undefined;
}
