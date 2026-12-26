import { buildNets, terminalIndex, type Net } from './nets.js';
import type { Workspace } from './types.js';

export const FAN_SPEEDS = ['A', 'B', 'C'];
const MAINS_KINDS = ['mains-plug', 'ac-fan-motor'];
const SCREW = /^(NO|COM|NC)[12]$/;

export interface LiveGroup {
  terminals: string[];
  line: boolean;
  neutral: boolean;
}

export interface RelayState {
  /** Contacts pulled in: relay part id and channel. */
  on: { part: string; channel: 1 | 2 }[];
  /** Everything joined in this position that reaches the plug or the fan motor. */
  live: LiveGroup[];
}

export const isRelayScrew = (kind: string, terminal: string) => kind === 'relay-2ch' && SCREW.test(terminal);

/** Terminals made to carry mains. Anywhere else it is a mistake. */
export const takesMains = (kind: string, terminal: string) =>
  MAINS_KINDS.includes(kind) || kind === 'fuse' || (kind === 'usb-charger' && terminal !== 'USB') || isRelayScrew(kind, terminal);

/**
 * The nets in every position the relays can take: COM meets NC at rest and NO when pulled in.
 * A fuse always conducts, unless `fuses` is false to find what reaches the plug around it.
 * The fan's windings and the charger are loads, so they join nothing.
 */
export function relayStates(ws: Workspace, fuses = true): RelayState[] {
  if (!Object.values(ws.parts).some((p) => MAINS_KINDS.includes(p.kind))) return [];
  const index = terminalIndex(ws);
  const { nets, netOf } = buildNets(ws);
  const wired = new Set(Object.values(ws.wires).flatMap((w) => [w.from, w.to]));
  // shortcut: 2^n positions for n wired contacts, fine up to a handful of relay modules.
  const contacts = Object.values(ws.parts)
    .filter((p) => p.kind === 'relay-2ch')
    .flatMap((p) => ([1, 2] as const).map((channel) => ({ part: p.id, channel })))
    .filter(({ part, channel }) => ['NO', 'COM', 'NC'].some((c) => wired.has(`${part}.${c}${channel}`)));

  return Array.from({ length: 2 ** contacts.length }, (_, bits) => {
    const parent = new Map<Net, Net>();
    const find = (net: Net): Net => (parent.has(net) ? find(parent.get(net)!) : net);
    const join = (from: string, to: string) => {
      const a = find(netOf(from));
      const b = find(netOf(to));
      if (a !== b) parent.set(a, b);
    };
    contacts.forEach(({ part, channel }, i) => join(`${part}.COM${channel}`, `${part}.${bits & (1 << i) ? 'NO' : 'NC'}${channel}`));
    if (fuses) for (const p of Object.values(ws.parts)) if (p.kind === 'fuse') join(`${p.id}.1`, `${p.id}.2`);
    const groups = new Map<Net, string[]>();
    for (const net of nets) {
      const root = find(net);
      groups.set(root, [...(groups.get(root) ?? []), ...net.terminals]);
    }
    const live = [...groups.values()]
      .filter((terminals) => terminals.some((ref) => MAINS_KINDS.includes(index.get(ref)!.kind)))
      .map((terminals) => ({
        terminals,
        line: terminals.some((ref) => index.get(ref)!.terminal.role === 'line'),
        neutral: terminals.some((ref) => index.get(ref)!.terminal.role === 'neutral'),
      }));
    return { on: contacts.filter((_, i) => bits & (1 << i)), live };
  });
}

/** Wires that can carry mains in some position, for drawing and colouring them apart. */
export function mainsWires(ws: Workspace): Map<string, 'line' | 'neutral'> {
  const found = new Map<string, 'line' | 'neutral'>();
  for (const { live } of relayStates(ws)) {
    for (const group of live) {
      for (const wire of Object.values(ws.wires)) {
        if (group.terminals.includes(wire.from)) found.set(wire.id, group.neutral && !group.line ? 'neutral' : 'line');
      }
    }
  }
  return found;
}
