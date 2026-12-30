/**
 * What real boards report, on top of the bench. Everything here subscribes on its own, so a value arriving does not
 * draw the whole page again.
 */
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type Ref, type RefObject } from 'react';
import { DEVICE_ID, boundBoards, buildNets, findTerminal, type BoundBoard, type Reading, type Workspace } from '../../core/index.js';
import type { KitClient, Snapshot } from '../client/client.js';
import type { Stage } from '../scene/stage.js';
import type { Rect } from './overlay.js';

const number = (value: number) => value.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const clock = (at: number) => new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const ago = (ms: number) => (ms < 60_000 ? `há ${Math.max(0, Math.round(ms / 1000))} s` : ms < 3_600_000 ? `há ${Math.round(ms / 60_000)} min` : `há ${Math.round(ms / 3_600_000)} h`);
const lostText = (lost: number) => (lost === 1 ? '1 evento perdido' : `${lost} eventos perdidos`);

/** The boards of the bench as they are now, by the server's clock, looked at again every second. */
function useBoards(client: KitClient, ws: Workspace) {
  const heard = useSyncExternalStore(useCallback((l: () => void) => client.subscribeLive(l), [client]), () => client.live, () => client.live);
  const [, setBeat] = useState(0);
  const listening = Boolean(heard);
  useEffect(() => {
    if (!listening) return;
    const timer = setInterval(() => setBeat((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [listening]);
  const now = Date.now() + (heard?.offset ?? 0);
  return { heard, now, boards: heard ? boundBoards(ws, heard.state, now) : [] };
}

/** One line about one board. */
function news(board: BoundBoard, now: number): string {
  if (board.status === 'refused') return 'versão recusada';
  if (board.status === 'unseen') return 'ainda sem notícias';
  if (board.online === false) return board.heardAt ? `fora do ar · última às ${clock(board.heardAt)}` : 'fora do ar';
  if (board.heardAt === undefined) return 'ainda sem leitura';
  if (board.stale) return `parado desde ${clock(board.heardAt)}`;
  return `no ar · ${ago(now - board.heardAt)}`;
}

function summary(mode: Snapshot['mode'], link: Snapshot['link'], broker: string | undefined, boards: BoundBoard[], now: number): { text: string; bad: boolean } {
  if (mode === 'demo') return { text: 'Real precisa do servidor', bad: false };
  if (link !== 'open') return { text: 'Sem o servidor', bad: true };
  if (!broker || broker === 'none') return { text: 'Broker não configurado', bad: false };
  if (broker === 'connecting') return { text: 'Ligando ao broker', bad: false };
  if (broker === 'down') return { text: 'Broker fora do ar', bad: true };
  if (!boards.length) return { text: 'Nenhum aparelho ligado', bad: false };
  const lost = boards.reduce((sum, b) => sum + (b.gap?.lost ?? 0), 0);
  const gap = lost ? ` · ${lostText(lost)}` : '';
  if (boards.length === 1) {
    const [board] = boards as [BoundBoard];
    return { text: `${board.device}: ${news(board, now)}${gap}`, bad: board.stale || board.status === 'refused' || lost > 0 };
  }
  const up = boards.filter((b) => !b.stale).length;
  return { text: `${boards.length} aparelhos, ${up} no ar${gap}`, bad: up < boards.length || lost > 0 };
}

const SOURCES = [['real', 'Real'], ['sim', 'Simulado'], ['replay', 'Replay']] as const;

/** Where the values on the bench come from. Only one source at a time, so they never mix. */
export function SourceBar({ client, ws, snapshot, select }: { client: KitClient; ws: Workspace; snapshot: Snapshot; select(part: string): void }) {
  const { heard, boards, now } = useBoards(client, ws);
  const { text, bad } = summary(snapshot.mode, snapshot.link, heard?.state.broker, boards, now);
  return (
    <div className="source" data-glass="bar" role="group" aria-label="Fonte dos valores">
      <div className="segments">
        {SOURCES.map(([id, label]) => (
          <button key={id} aria-pressed={id === 'real'} disabled={id !== 'real'} title={id === 'real' ? 'O que a placa de verdade diz' : 'Ainda não disponível'}>{label}</button>
        ))}
      </div>
      {boards.length
        ? <button className={`news ${bad ? 'is-bad' : ''}`} onClick={() => select(boards[0]!.part)} title={text}>{text}</button>
        : <p className={`news ${bad ? 'is-bad' : ''}`} title={text}>{text}</p>}
    </div>
  );
}

export interface LiveHandle {
  /** Puts each value beside its pin, clear of `taken`. A pin under one of the `panels` shows no value. */
  place(stage: Stage, size: { width: number; height: number; top: number; bottom: number }, taken: Rect[], panels: Rect[]): void;
}

interface Shown extends Reading {
  ref: string;
  value: number;
}

const readingsOf = (boards: BoundBoard[]): Shown[] =>
  boards.flatMap((b) => b.pins.filter((p): p is Shown => p.ref !== undefined && p.value !== undefined));

const words = (r: Shown) => [
  `${r.pin} ${number(r.value)}${r.uncertain ? ' ?' : ''}`,
  r.dir === 'out' ? 'comandado' : '',
  r.stale && r.at !== undefined ? `às ${clock(r.at)}` : '',
].filter(Boolean);

/** How bright the wires of each live net are, from 0 to 1. */
function glowOf(ws: Workspace, readings: Shown[]): Map<string, number> {
  const glow = new Map<string, number>();
  const nets = buildNets(ws);
  for (const r of readings) {
    if (!r.value) continue;
    const full = r.signal === 'digital' ? 1 : Math.min(1, Math.max(0.25, r.value / 1023));
    const level = r.stale ? Math.min(full, 0.25) : full;
    const net = new Set(nets.netOf(r.ref).terminals);
    for (const wire of Object.values(ws.wires)) {
      if (net.has(wire.from)) glow.set(wire.id, Math.max(level, glow.get(wire.id) ?? 0));
    }
  }
  return glow;
}

export function LiveLayer({ client, ws, hidden, stage, handle, select }: {
  client: KitClient; ws: Workspace; hidden: boolean; stage: RefObject<Stage | null>; handle: Ref<LiveHandle>; select(terminal: string): void;
}) {
  const { boards } = useBoards(client, ws);
  const readings = hidden ? [] : readingsOf(boards);
  const root = useRef<HTMLDivElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const drawn = JSON.stringify(readings.map((r) => [r.ref, words(r), r.stale, r.value]));

  useLayoutEffect(() => {
    stage.current?.setLive(glowOf(ws, readings), readings.map((r) => ({ terminal: r.ref, text: words(r).join(', ') })));
  }, [drawn, ws, stage]);

  useImperativeHandle(handle, () => ({
    place(stage, size, taken, panels) {
      const chips = [...root.current!.querySelectorAll<HTMLElement>('.reading')];
      const placed = [...panels, ...taken];
      const spots = chips
        .map((el, i) => ({ el, path: lines.current!.children[i] as SVGPathElement, p: stage.projectTerminal(el.dataset.terminal!) }))
        .sort((a, b) => (a.p?.y ?? 0) - (b.p?.y ?? 0));
      for (const { el, path, p } of spots) {
        if (!p || panels.some((o) => p.x > o.x && p.x < o.x + o.w && p.y > o.y && p.y < o.y + o.h)) {
          el.style.visibility = 'hidden';
          path.setAttribute('d', '');
          continue;
        }
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        const { part } = findTerminal(ws, el.dataset.terminal!);
        // Away from the middle of the part, so the chip does not cover it. The other side if that one is taken.
        const away = p.x < stage.project({ x: part.x, y: 10, z: part.z }).x ? -1 : 1;
        const lowest = size.height - size.bottom - h - 4;
        const wanted = Math.min(Math.max(p.y - h / 2, size.top), lowest);
        let best: { x: number; y: number; cost: number } | undefined;
        for (const side of [away, -away]) {
          const x = Math.min(Math.max(side < 0 ? p.x - 26 - w : p.x + 26, 6), size.width - w - 6);
          const free = (at: number) => placed.every((o) => x >= o.x + o.w + 4 || x + w + 4 <= o.x || at >= o.y + o.h + 3 || at + h + 3 <= o.y);
          for (const y of [wanted, ...placed.flatMap((o) => [o.y - h - 4, o.y + o.h + 4])]) {
            if (y < size.top || y > lowest || !free(y)) continue;
            const cost = Math.abs(y - wanted) + (side === away ? 0 : 40);
            if (!best || cost < best.cost) best = { x, y, cost };
          }
        }
        const { x, y } = best ?? { x: Math.min(Math.max(p.x - w / 2, 6), size.width - w - 6), y: wanted };
        placed.push({ x, y, w, h });
        el.style.transform = `translate(${x}px, ${y}px)`;
        el.style.visibility = 'visible';
        path.setAttribute('d', `M${x + w / 2 < p.x ? x + w : x} ${y + h / 2}L${p.x} ${p.y}`);
      }
    },
  }));

  return (
    <div className="overlay readings" ref={root}>
      <svg className="leaders" ref={lines} aria-hidden="true">
        {readings.map((r) => <path key={r.ref} />)}
      </svg>
      {readings.map((r) => {
        const [value, ...rest] = words(r);
        return (
          <button key={r.ref} className={`reading ${r.stale ? 'is-stale' : ''}`} data-terminal={r.ref} onClick={() => select(r.ref)}>
            <strong>{value}</strong>
            {rest.map((word) => <span key={word}>{word}</span>)}
          </button>
        );
      })}
    </div>
  );
}

/** In the details of a board: which real one it mirrors, and what that one says. */
export function DeviceSection({ client, ws, part, run }: { client: KitClient; ws: Workspace; part: string; run(tool: string, input?: unknown): void }) {
  const { heard, boards, now } = useBoards(client, ws);
  const [typed, setTyped] = useState('');
  const device = ws.parts[part]!.device;
  const board = boards.find((b) => b.part === part);
  const bound = new Set(Object.values(ws.parts).map((p) => p.device));
  const seen = heard?.state.devices.filter((d) => d.status !== 'unseen' && !bound.has(d.id)) ?? [];
  const bind = (id: string) => { run('bind_device', { part, device: id }); setTyped(''); };

  if (device) {
    return (
      <section className="device">
        <h3>Aparelho</h3>
        <p><strong>{device}</strong>{board && `: ${news(board, now)}`}{board?.firmware && ` · firmware ${board.firmware}`}</p>
        {!heard && <p className="small">O espelho ao vivo precisa do servidor.</p>}
        {board?.reason && <p className="warning">{board.reason}</p>}
        {board?.gap && <p className="warning">{lostText(board.gap.lost)}, o último notado às {clock(board.gap.at)}. O buraco não é preenchido.</p>}
        {board && board.events.length > 0 && (
          <ul className="events">
            {board.events.slice(-4).reverse().map((e) => <li key={e.seq}><time>{clock(e.at)}</time> {e.text}</li>)}
          </ul>
        )}
        <div className="row"><button onClick={() => bind('')}>Desligar do aparelho</button></div>
      </section>
    );
  }
  return (
    <section className="device">
      <h3>Aparelho</h3>
      <p className="small">Ligue esta placa à de verdade para ver os valores dela aqui. Nada é enviado como comando.</p>
      {seen.length > 0 && (
        <div className="row">{seen.map((d) => <button key={d.id} onClick={() => bind(d.id)}>Ligar a {d.id}</button>)}</div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); bind(typed); }}>
        <input value={typed} onChange={(e) => setTyped(e.target.value.trim())} placeholder="id do aparelho" aria-label="Id do aparelho" maxLength={32}
          autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        <button type="submit" disabled={!DEVICE_ID.test(typed)}>Ligar</button>
      </form>
    </section>
  );
}

/** In the details of a pin: the last value its board told. */
export function PinLive({ client, ws, terminal }: { client: KitClient; ws: Workspace; terminal: string }) {
  const { boards, now } = useBoards(client, ws);
  const reading = readingsOf(boards).find((r) => r.ref === terminal);
  if (!reading) return null;
  return (
    <section className="device">
      <h3>Ao vivo</h3>
      <p><strong>{number(reading.value)}</strong>{reading.dir === 'out' ? ', comandado. A saída não é medida.' : ', lido pela placa.'}</p>
      {reading.at !== undefined && <p className="small">{reading.stale ? `Parado. Última leitura às ${clock(reading.at)}.` : `Recebido ${ago(now - reading.at)}.`}</p>}
      {reading.uncertain && <p className="warning">Houve eventos perdidos depois desta leitura. O valor pode ter mudado.</p>}
    </section>
  );
}
