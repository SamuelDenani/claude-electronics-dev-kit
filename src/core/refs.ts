import { ToolError, findTerminal } from './geometry.js';
import type { Workspace } from './types.js';

/** A feed text cites pins, holes and parts as "[A0](board1.A0)". */
const LINK = /\[([^\[\]]+)\]\(([^()\s]+)\)/g;

export type Segment = string | { text: string; ref: string };

export function segments(text: string): Segment[] {
  const parts = text.split(LINK);
  const out: Segment[] = [];
  for (let i = 0; i < parts.length; i += 3) {
    if (parts[i]) out.push(parts[i]!);
    if (i + 2 < parts.length) out.push({ text: parts[i + 1]!, ref: parts[i + 2]! });
  }
  return out;
}

export const plain = (text: string) => text.replace(LINK, '$1');
export const refsIn = (text: string) => segments(text).flatMap((s) => (typeof s === 'string' ? [] : [s.ref]));
export const link = (ref: string, text: string) => `[${text.replace(/[\[\]]/g, '')}](${ref})`;

/** The feed entries that cite this pin, hole or part. */
export const citing = <T extends { summary: string }>(feed: T[], ref: string): T[] => feed.filter((e) => refsIn(e.summary).includes(ref));

/** Throws unless every link in the text points at something on the bench. */
export function checkRefs(ws: Workspace, text: string): string[] {
  if (text.replace(LINK, '').includes('](')) {
    throw new ToolError('Malformed link. Write it as [text](ref), with no spaces in ref: "[A0](board1.A0)", "[o potenciômetro](pot1)".');
  }
  const refs = refsIn(text);
  for (const ref of refs) {
    if (ref.includes('.')) findTerminal(ws, ref);
    else if (!Object.hasOwn(ws.parts, ref)) {
      throw new ToolError(`There is no part "${ref}". Parts on the bench: ${Object.keys(ws.parts).join(', ') || 'none'}. A pin is "part.terminal", for example "board1.A0".`);
    }
  }
  return refs;
}
