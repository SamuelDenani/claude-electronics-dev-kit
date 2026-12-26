import { defOf } from './geometry.js';
import type { TerminalDef, Workspace } from './types.js';

export interface Net {
  terminals: string[];
}

export interface NetIndex {
  nets: Net[];
  netOf(ref: string): Net;
}

/** Union-find over wires, breadboard strips and legs in holes. */
export function buildNets(ws: Workspace): NetIndex {
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let root = a;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(a, root);
    return root;
  };
  const join = (a: string, b: string) => {
    if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b));
  };

  for (const part of Object.values(ws.parts)) {
    const def = defOf(part);
    for (const t of def.terminals) parent.set(`${part.id}.${t.id}`, `${part.id}.${t.id}`);
    for (const group of def.internalNets) {
      for (const id of group.slice(1)) join(`${part.id}.${group[0]}`, `${part.id}.${id}`);
    }
  }
  for (const part of Object.values(ws.parts)) {
    for (const [terminal, hole] of Object.entries(part.mount?.holes ?? {})) join(`${part.id}.${terminal}`, hole);
  }
  for (const wire of Object.values(ws.wires)) join(wire.from, wire.to);

  const byRoot = new Map<string, Net>();
  for (const ref of parent.keys()) {
    const root = find(ref);
    if (!byRoot.has(root)) byRoot.set(root, { terminals: [] });
    byRoot.get(root)!.terminals.push(ref);
  }
  return {
    nets: [...byRoot.values()],
    netOf: (ref) => byRoot.get(parent.has(ref) ? find(ref) : ref) ?? { terminals: [] },
  };
}

export function terminalIndex(ws: Workspace): Map<string, { kind: string; partId: string; terminal: TerminalDef }> {
  const index = new Map<string, { kind: string; partId: string; terminal: TerminalDef }>();
  for (const part of Object.values(ws.parts)) {
    for (const terminal of defOf(part).terminals) index.set(`${part.id}.${terminal.id}`, { kind: part.kind, partId: part.id, terminal });
  }
  return index;
}
