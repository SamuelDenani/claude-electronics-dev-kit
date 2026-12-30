/**
 * What level each point of the bench is at: high, low or nothing. It follows wires, breadboard strips and the
 * contacts of switches, buttons and relays. It computes no current and no voltage.
 */
import { buildNets, terminalIndex } from './nets.js';
import type { Workspace } from './types.js';

export type Level = 0 | 1;

export interface Contacts {
  /** Buttons held down and, for a slide switch, the side it rests on (0 is side 1). */
  inputs: Record<string, number>;
  /** Which channels of each relay module are pulled in. */
  relays: Record<string, [boolean, boolean]>;
  /** The level each output of the board commands, by terminal. */
  driven: Map<string, Level>;
}

export interface Solved {
  /** What drives a point, straight or through a resistor. Undefined when nothing does. */
  level(ref: string): Level | undefined;
  /** What a digital input reads there, floating or not. */
  read(ref: string): Level;
  /** Points that share a node with this one. */
  node(ref: string): string[];
  /** Nodes driven high and low at once. */
  shorts: string[][];
}

/** Parts that give power. A relay module has pins named GND too, and it only takes it. */
const SOURCES = ['nodemcu-v3', 'pc-psu', 'usb-charger'];

/** The pairs a switching part joins as it stands. */
function closed(ws: Workspace, contacts: Contacts): [string, string][] {
  const pairs: [string, string][] = [];
  for (const { id, kind } of Object.values(ws.parts)) {
    if (kind === 'push-button' && contacts.inputs[id]) pairs.push([`${id}.1a`, `${id}.2a`]);
    else if (kind === 'slide-switch') pairs.push([`${id}.C`, `${id}.${contacts.inputs[id] ? 2 : 1}`]);
    else if (kind === 'relay-2ch') {
      const on = contacts.relays[id] ?? [false, false];
      pairs.push([`${id}.COM1`, `${id}.${on[0] ? 'NO1' : 'NC1'}`], [`${id}.COM2`, `${id}.${on[1] ? 'NO2' : 'NC2'}`]);
    }
  }
  return pairs;
}

export function solve(ws: Workspace, contacts: Contacts): Solved {
  const nets = buildNets(ws);
  const index = terminalIndex(ws);
  const root = new Map<string, string>();
  const nodes = new Map<string, string[]>();
  for (const net of nets.nets) {
    for (const ref of net.terminals) root.set(ref, net.terminals[0]!);
    nodes.set(net.terminals[0]!, net.terminals);
  }
  const rootOf = (ref: string) => root.get(ref) ?? ref;
  for (const [a, b] of closed(ws, contacts)) {
    const [ra, rb] = [rootOf(a), rootOf(b)];
    if (ra === rb) continue;
    const moved = nodes.get(rb) ?? [rb];
    for (const ref of moved) root.set(ref, ra);
    nodes.set(ra, [...(nodes.get(ra) ?? [ra]), ...moved]);
    nodes.delete(rb);
  }

  const strong = new Map<string, Level>();
  const shorts: string[][] = [];
  for (const [node, refs] of nodes) {
    const levels = new Set<Level>();
    for (const ref of refs) {
      const hit = index.get(ref);
      const role = hit && SOURCES.includes(hit.kind) ? hit.terminal.role : undefined;
      if (role === 'gnd') levels.add(0);
      else if (role === '3v3' || role === '5v' || role === '12v') levels.add(1);
      const driven = contacts.driven.get(ref);
      if (driven !== undefined) levels.add(driven);
    }
    if (levels.size > 1) shorts.push(refs);
    // Ground wins, as it would by pulling the voltage down.
    if (levels.size) strong.set(node, levels.has(0) ? 0 : 1);
  }

  // Through resistors a level still arrives, weaker: it never fights a straight wire.
  const through = new Map<string, string[]>();
  for (const part of Object.values(ws.parts)) {
    if (part.kind !== 'resistor') continue;
    const [a, b] = [rootOf(`${part.id}.1`), rootOf(`${part.id}.2`)];
    through.set(a, [...(through.get(a) ?? []), b]);
    through.set(b, [...(through.get(b) ?? []), a]);
  }
  const weak = new Map<string, Level>();
  let edge = [...strong];
  while (edge.length) {
    const next = new Map<string, Level>();
    for (const [node, level] of edge) {
      for (const other of through.get(node) ?? []) {
        if (strong.has(other) || weak.has(other)) continue;
        // Pulled both ways as hard, it reads low.
        next.set(other, next.has(other) && next.get(other) !== level ? 0 : level);
      }
    }
    for (const [node, level] of next) weak.set(node, level);
    edge = [...next];
  }

  const level = (ref: string) => strong.get(rootOf(ref)) ?? weak.get(rootOf(ref));

  /**
   * A floating input reads high, as with the board's own pull-up, unless a button on it leads to power: that one
   * only makes sense with a pull-down.
   */
  const idle = (ref: string): Level => {
    const node = rootOf(ref);
    const reached = new Set<Level>();
    for (const part of Object.values(ws.parts)) {
      if (part.kind !== 'push-button') continue;
      const ends = [`${part.id}.1a`, `${part.id}.2a`];
      ends.forEach((end, i) => {
        const other = rootOf(end) === node ? level(ends[1 - i]!) : undefined;
        if (other !== undefined) reached.add(other);
      });
    }
    return reached.size === 1 && reached.has(1) ? 0 : 1;
  };

  return {
    level,
    read: (ref) => level(ref) ?? idle(ref),
    node: (ref) => nodes.get(rootOf(ref)) ?? [ref],
    shorts,
  };
}
