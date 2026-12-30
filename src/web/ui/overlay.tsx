import { useImperativeHandle, useRef, type Ref } from 'react';
import { findTerminal, pinStatusOf, terminalPoint, type Pointer, type Workspace } from '../../core/index.js';
import type { Stage } from '../scene/stage.js';
import { CloseIcon } from './icons.js';

export interface Rect { x: number; y: number; w: number; h: number }

export interface OverlayHandle {
  /** Called once per drawn frame, before the glass is read. Returns what is now covered, `taken` included. */
  place(stage: Stage, size: { width: number; height: number; left: number; right: number; top: number; bottom: number }, taken: Rect[], panels: Rect[]): Rect[];
}

const LENS = 144;

function unchecked(ws: Workspace, ref: string): boolean {
  const { part, terminal } = findTerminal(ws, ref);
  return part.kind === 'nodemcu-v3' && ['source', 'seen'].includes(pinStatusOf(ws, ref, terminal.status) ?? '');
}

interface BalloonActions {
  /** Show what the balloon is about in the details panel. */
  open(terminal: string): void;
  close(terminal: string): void;
}

export function Callout({ ws, pointer, compact, open, close }: { ws: Workspace; pointer: Pointer; compact: boolean } & BalloonActions) {
  const { part, terminal } = findTerminal(ws, pointer.terminal);
  const onBoard = part.kind === 'nodemcu-v3';
  return (
    <div className={`callout by-${pointer.by} ${compact ? 'is-compact' : ''}`} data-glass="callout" data-opacity="0" data-terminal={pointer.terminal}>
      <button className="open" onClick={() => open(pointer.terminal)} title="Ver detalhes">
        <small>{pointer.by === 'agent' ? 'Claude apontou' : 'Você apontou'}</small>
        <strong>{onBoard ? terminal.label : `${part.label}, ${terminal.label}`}</strong>
        {pointer.message && <span>{pointer.message}</span>}
        {unchecked(ws, pointer.terminal) && <em>{compact ? 'Falta conferir' : 'Falta conferir na sua placa'}</em>}
      </button>
      <button className="close" onClick={() => close(pointer.terminal)} aria-label="Fechar balão" title="Fechar balão"><CloseIcon /></button>
    </div>
  );
}

/** Everything that floats over the scene and follows it: callouts, their leader lines and the lens. */
export function Overlay({ ws, hover, handle, open, close }: { ws: Workspace; hover?: string; handle: Ref<OverlayHandle> } & BalloonActions) {
  const root = useRef<HTMLDivElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const lens = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLDivElement>(null);

  useImperativeHandle(handle, () => ({
    place(stage, size, taken, panels) {
      const callouts = [...root.current!.querySelectorAll<HTMLElement>('.callout')];
      const middle = size.left + (size.width - size.left - size.right) / 2;
      const placed: Rect[] = [...taken];
      const spots = callouts
        .map((el) => ({ el, p: stage.projectTerminal(el.dataset.terminal!) }))
        .sort((a, b) => (a.p?.y ?? 0) - (b.p?.y ?? 0));
      let d = '';
      const crowded = callouts.length > 2;
      const flat = crowded || ws.view.name === 'top' || ws.view.name === 'bottom';
      // Flat views keep the callout on the pin's own side of the part, so it never covers the other labels.
      const sideOf = (el: HTMLElement, p: { x: number }) => {
        const owner = ws.parts[el.dataset.terminal!.split('.')[0]!]!;
        return p.x < (flat ? stage.project({ x: owner.x, y: 10, z: owner.z }).x : middle) ? -1 : 1;
      };
      // Three or more line up on each side in the order of their pins, centred on them.
      const row = new Map<HTMLElement, number>();
      for (const side of crowded ? [-1, 1] : []) {
        const mine = spots.filter(({ el, p }) => p && sideOf(el, p) === side);
        const height = mine.reduce((sum, { el }) => sum + el.offsetHeight + 12, -12);
        let next = mine.reduce((sum, { p }) => sum + p!.y / mine.length, 0) - height / 2;
        for (const { el } of mine) {
          row.set(el, next);
          next += el.offsetHeight + 12;
        }
      }
      let i = 0;
      for (const { el, p } of spots) {
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        const path = lines.current!.children[i++] as SVGPathElement | undefined;
        if (!p) {
          el.dataset.opacity = el.style.opacity = '0';
          path?.setAttribute('d', '');
          continue;
        }
        const narrow = size.width < 700;
        const side = sideOf(el, p);
        const reach = narrow ? 34 : crowded ? 46 : 86;
        const min = size.left + 12;
        const max = size.width - size.right - w - 12;
        let x = side < 0 ? p.x - reach - w : p.x + reach;
        let y = row.get(el) ?? p.y - (narrow ? 128 : flat ? 0 : 124) - h / 2;
        if (max < min) x = (size.width - w) / 2;
        else x = Math.min(Math.max(x, min), max);
        const lowest = size.height - size.bottom - h - 8;
        y = Math.min(Math.max(y, size.top + 8), lowest);
        // Nearest free spot straight above or below, so callouts never cover each other.
        const free = (at: number) => placed.every((o) => x >= o.x + o.w + 8 || x + w + 8 <= o.x || at >= o.y + o.h + 10 || at + h + 10 <= o.y);
        const wanted = y;
        y = [wanted, ...placed.flatMap((o) => [o.y - h - 12, o.y + o.h + 12])]
          .filter((at) => at >= size.top && at <= lowest && free(at))
          .sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted))[0] ?? wanted;
        // A phone's open details lie over the scene. Two texts on top of each other are read by no one.
        const covered = panels.some((o) => x < o.x + o.w && x + w > o.x && y < o.y + o.h && y + h > o.y);
        el.style.visibility = covered ? 'hidden' : '';
        if (covered) {
          el.dataset.opacity = el.style.opacity = '0';
          path?.setAttribute('d', '');
          continue;
        }
        placed.push({ x, y, w, h });
        el.style.transform = `translate(${x}px, ${y}px)`;
        el.dataset.opacity = el.style.opacity = '1';
        const from = p.x < x ? x : p.x > x + w ? x + w : Math.min(Math.max(p.x, x + 18), x + w - 18);
        const inside = p.x >= x && p.x <= x + w;
        const fy = inside ? (p.y > y ? y + h : y) : y + h / 2;
        const elbow = inside ? p.x : from + (p.x < x ? -18 : 18);
        d = `M${from} ${fy}L${elbow} ${inside ? fy + 6 : fy}L${p.x} ${p.y}`;
        path?.setAttribute('d', d);
        path?.setAttribute('class', el.classList.contains('by-human') ? 'by-human' : 'by-agent');
      }

      const target = stage.hover && stage.projectTerminal(stage.hover);
      const showLens = Boolean(target) && !stage.hover!.includes('bb') && stage.mode === 'select';
      lens.current!.dataset.opacity = lens.current!.style.opacity = showLens ? '1' : '0';
      tag.current!.style.opacity = tag.current!.dataset.opacity = target ? '1' : '0';
      if (target) {
        const below = target.y < size.top + LENS + 40;
        const cx = Math.min(Math.max(target.x, LENS / 2 + 8), size.width - LENS / 2 - 8);
        const cy = below ? target.y + LENS / 2 + 34 : target.y - LENS / 2 - 34;
        lens.current!.style.transform = `translate(${cx - LENS / 2}px, ${cy - LENS / 2}px)`;
        // Look slightly inward of the pin, so its printed label is inside the lens too.
        const { part } = findTerminal(ws, stage.hover!);
        const pin = terminalPoint(ws, stage.hover!);
        const shift = part.kind === 'nodemcu-v3' ? 1.3 : 0;
        const across = part.rotation % 180 === 0;
        const eye = stage.project({
          x: pin.x + (across ? Math.sign(part.x - pin.x) * shift : 0),
          y: pin.y,
          z: pin.z + (across ? 0 : Math.sign(part.z - pin.z) * shift),
        });
        lens.current!.dataset.lens = `${eye.x},${eye.y},2`;
        const w = tag.current!.offsetWidth;
        const ty = showLens ? (below ? cy + LENS / 2 + 10 : cy - LENS / 2 - tag.current!.offsetHeight - 10) : target.y - 44;
        tag.current!.style.transform = `translate(${Math.min(Math.max(cx - w / 2, 8), size.width - w - 8)}px, ${ty}px)`;
      }
      return placed;
    },
  }));

  const hovered = hover ? findTerminalSafe(ws, hover) : undefined;
  return (
    <div className="overlay" ref={root} aria-live="polite">
      <svg className="leaders" ref={lines} aria-hidden="true">
        {ws.pointers.map((p) => <path key={p.id} />)}
      </svg>
      {ws.pointers.map((p) => <Callout key={p.id} ws={ws} pointer={p} compact={ws.pointers.length > 2} open={open} close={close} />)}
      <div className="lens" data-glass="lens" data-opacity="0" ref={lens} aria-hidden="true" />
      <div className="tag" data-glass="callout" data-opacity="0" ref={tag} aria-hidden="true">
        {hovered && (
          <>
            <strong>{hovered.terminal.label}</strong>
            {hovered.terminal.role !== 'hole' && <span>{hovered.terminal.gpio ?? hovered.terminal.detail}</span>}
          </>
        )}
      </div>
    </div>
  );
}

function findTerminalSafe(ws: Workspace, ref: string) {
  try {
    return findTerminal(ws, ref);
  } catch {
    return undefined;
  }
}
