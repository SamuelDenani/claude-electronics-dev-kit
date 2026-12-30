/** Units are millimetres. x grows right, z grows toward the viewer, y is up. */

export type Actor = 'human' | 'agent';

export type PinRole =
  | '3v3' | '5v' | '12v' | 'vin' | 'gnd'
  | 'gpio' | 'adc' | 'flash' | 'control'
  | 'line' | 'neutral'
  | 'passive' | 'hole';

/**
 * How sure we are that a pin sits where the replica says it does.
 * source: published pinouts agree. seen: the label was read on the user's own board, its position was not.
 * verified: the user checked it on the real board. mismatch: the real board disagrees.
 */
export type PinStatus = 'source' | 'seen' | 'verified' | 'mismatch';

export interface TerminalDef {
  id: string;
  label: string;
  /** Position relative to the part's origin, before rotation. */
  x: number;
  z: number;
  y: number;
  role: PinRole;
  detail?: string;
  warning?: string;
  gpio?: string;
  status?: PinStatus;
}

export interface PartDef {
  kind: string;
  name: string;
  /** Short name shown in the tray. */
  short: string;
  size: { w: number; d: number; h: number };
  terminals: TerminalDef[];
  /** Groups of terminal ids that are the same electrical node inside the part. */
  internalNets: string[][];
  /** Legs fit a 2.54 mm breadboard. */
  mountable: boolean;
  /** Not on the real bench yet: drawn as such until the user verifies every pin. */
  planned?: boolean;
  defaults?: Record<string, string | number>;
  confidence?: string;
  sources?: string[];
}

export interface Part {
  id: string;
  kind: string;
  label: string;
  x: number;
  z: number;
  rotation: 0 | 90 | 180 | 270;
  params: Record<string, string | number>;
  /** For a board: the id of the real device it mirrors, as in its MQTT topics. */
  device?: string;
  /** Present when the legs are in a breadboard: terminal id -> "bb1.e10". */
  mount?: { board: string; holes: Record<string, string> };
}

export interface Wire {
  id: string;
  from: string;
  to: string;
  color: string;
  by: Actor;
}

export interface Pointer {
  id: string;
  terminal: string;
  message?: string;
  by: Actor;
}

export interface Sketch {
  id: string;
  shape: 'path' | 'arrow' | 'circle' | 'text';
  points: [number, number][];
  text?: string;
  by: Actor;
}

export type ViewName = 'iso' | 'top' | 'bottom' | 'focus';

/** What one open tab shows its person. It lives only while the tab does: no undo, no file. */
export interface Screen {
  selection?: { type: 'terminal' | 'part' | 'wire'; id: string };
  view: { name: ViewName; target?: string; movedByHand: boolean };
  /** The id of the old version being looked at, instead of the bench. */
  viewingVersion?: string;
}

export interface Workspace {
  version: 1;
  name: string;
  parts: Record<string, Part>;
  wires: Record<string, Wire>;
  sketches: Record<string, Sketch>;
  /** Overrides on top of the catalog's own pin status, keyed by "part.terminal". */
  pinStatus: Record<string, { status: PinStatus; note?: string; by: Actor }>;
  pointers: Pointer[];
  view: { name: ViewName; target?: string; seq: number };
  /** 0 is solid, 1 is hologram. */
  hologram: number;
  /** What happened and what the agent noted, oldest first. Undo leaves it alone. */
  feed: KitEvent[];
}

export interface ProjectInfo {
  id: string;
  name: string;
  updatedAt?: string;
  /** Its file cannot be read. */
  broken?: true;
}

export interface VersionInfo {
  id: string;
  at: string;
  note?: string;
  broken?: true;
}

/** The open project, every other one, and the open one's versions, newest first. */
export interface Shelf {
  current: { id: string; name: string };
  projects: ProjectInfo[];
  trash: ProjectInfo[];
  versions: VersionInfo[];
}

/** Where projects live. The server keeps them on disk; the demo has none. */
export interface Library {
  readonly current: { id: string; name: string };
  /** Grows whenever projects or versions change, so a screen knows to read the list again. */
  readonly revision: number;
  list(): Promise<Shelf>;
  /** Writes the open project. Rejects when the disk refuses, so nothing is switched away from unsaved. */
  save(ws: Workspace): Promise<void>;
  create(name: string, ws: Workspace): Promise<string>;
  open(project: string): Promise<Workspace>;
  rename(name: string, project?: string): Promise<string>;
  duplicate(project?: string, name?: string): Promise<{ id: string; name: string }>;
  remove(project: string): Promise<string>;
  restore(project: string): Promise<string>;
  saveVersion(ws: Workspace, note?: string): Promise<VersionInfo>;
  readVersion(id: string): Promise<{ version: VersionInfo; workspace: Workspace }>;
}

export interface Finding {
  rule: string;
  severity: 'danger' | 'warning' | 'info';
  message: string;
  terminals: string[];
}

export interface KitEvent {
  seq: number;
  at: string;
  actor: Actor;
  tool: string;
  /** May cite pins and parts as [text](ref). */
  summary: string;
  /** Terminals or parts the action touched, so the UI can follow it. */
  touched: string[];
}
