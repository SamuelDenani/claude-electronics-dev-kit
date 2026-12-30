/**
 * What the boards say, real, simulated or replayed, on top of the bench. Everything here subscribes on its own, so a value
 * arriving does not draw the whole page again.
 */
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type Ref, type RefObject } from 'react';
import { DEVICE_ID, boundBoards, buildNets, findTerminal, type BoundBoard, type Reading, type ReplayDifference, type ReplayState, type SimInput, type SimState, type Workspace } from '../../core/index.js';
import type { KitClient, Snapshot } from '../client/client.js';
import type { PartShown, Stage } from '../scene/stage.js';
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

/** The simulation, when the Simulado mode is on. Then nothing real is shown: the two never mix. */
export function useSim(client: KitClient): SimState | undefined {
  const sim = useCallback(() => client.sim, [client]);
  return useSyncExternalStore(useCallback((l: () => void) => client.subscribeLive(l), [client]), sim, sim);
}

/** The recorded day on screen, when the Replay mode is on. It does not mix with the other two either. */
export function useReplay(client: KitClient): ReplayState | undefined {
  const replay = useCallback(() => client.replay, [client]);
  return useSyncExternalStore(useCallback((l: () => void) => client.subscribeLive(l), [client]), replay, replay);
}

const elapsed = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  return seconds < 3600 ? `${Math.floor(seconds / 60)}:${two(seconds % 60)}` : `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
};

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

const toTheSecond = (at: number) => new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
/** From the name of the day, which is the server's, so no time zone moves it. */
const dayText = (day: string) => day.split('-').slice(1).reverse().join('/');
const lasting = (ms: number) => {
  const minutes = Math.round(ms / 60_000);
  return minutes < 1 ? 'menos de 1 min' : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
};
const counted = (n: number) => (n === 1 ? '1 diferença' : `${n} diferenças`);
const verdictText = (replay: ReplayState) =>
  replay.verdict === 'different' ? counted(replay.provenDifferences) : replay.verdict === 'same' ? 'Igual à gravação' : 'Sem prova';
const LIMIT = 'O que foi gravado não reage à decisão nova.';

/** The recorded day as a line: where the replay agrees, where it does not, and where nothing is proven. */
function Timeline({ replay, run }: { replay: ReplayState; run: Run }) {
  const [dragged, setDragged] = useState<number>();
  const { from, to } = replay;
  const at = dragged ?? replay.at;
  const place = (a: number, b: number) => ({ left: `${((a - from) / Math.max(1, to - from)) * 100}%`, width: `${((b - a) / Math.max(1, to - from)) * 100}%` });
  const commit = () => {
    if (dragged !== undefined) run('seek_replay', { at: dragged });
    setDragged(undefined);
  };
  const earlier = replay.differences.findLast((d) => d.from < replay.at);
  const later = replay.differences.find((d) => d.from > replay.at);
  const jump = (to?: ReplayDifference) => to && run('seek_replay', { at: to.from });
  return (
    <div className="timeline">
      {replay.differences.length > 0 && <button className="icon" disabled={!earlier} onClick={() => jump(earlier)} aria-label="Diferença anterior" title="Diferença anterior">‹</button>}
      <div className="track">
        <div aria-hidden="true">
          {replay.stretches.map((s) => <i key={s.from} className={s.proven ? 'is-same' : 'is-unproven'} style={place(s.from, s.to)} />)}
          {replay.differences.map((d) => <i key={`${d.pin} ${d.from}`} className={d.proven ? 'is-different' : 'is-doubt'} style={place(d.from, d.to)} />)}
        </div>
        <input type="range" min={from} max={to} step={1000} value={at} aria-label="Hora da gravação" aria-valuetext={toTheSecond(at)}
          onChange={(e) => setDragged(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
      </div>
      {replay.differences.length > 0 && <button className="icon" disabled={!later} onClick={() => jump(later)} aria-label="Próxima diferença" title="Próxima diferença">›</button>}
      <time>{toTheSecond(at)}</time>
    </div>
  );
}

type Run = (tool: string, input?: unknown) => void | Promise<void>;

/** Where the values on the bench come from. Only one source at a time, so they never mix. */
export function SourceBar({ client, ws, snapshot, select, run }: {
  client: KitClient; ws: Workspace; snapshot: Snapshot; select(part: string): void; run: Run;
}) {
  const { heard, boards, now } = useBoards(client, ws);
  const sim = useSim(client);
  const replay = useReplay(client);
  /** A long day takes a moment. */
  const [working, setWorking] = useState(false);
  const start = (input: unknown = {}) => {
    setWorking(true);
    void Promise.resolve(run('start_replay', input)).finally(() => setWorking(false));
  };
  const board = Object.values(ws.parts).find((p) => p.kind === 'nodemcu-v3');
  const real = summary(snapshot.mode, snapshot.link, heard?.state.broker, boards, now);
  const text = sim ? `${elapsed(sim.now)} simulados` : working ? 'Repetindo o dia gravado' : real.text;
  return (
    <div className={`source ${sim ? 'is-sim' : replay ? 'is-replay' : ''}`} data-glass="bar" role="group" aria-label="Fonte dos valores">
      <div className="segments">
        <button aria-pressed={!sim && !replay} onClick={() => (sim ? run('stop_sim') : replay && run('stop_replay'))} title="O que a placa de verdade diz">Real</button>
        <button aria-pressed={Boolean(sim)} disabled={!sim && !board} onClick={() => !sim && run('start_sim')}
          title={board ? 'O firmware rodando com as peças da bancada' : 'Ponha uma placa na bancada'}>Simulado</button>
        <button aria-pressed={Boolean(replay)} disabled={snapshot.mode === 'demo' || working || (!replay && !board)} onClick={() => !replay && start()}
          title={snapshot.mode === 'demo' ? 'Precisa do servidor, que guarda as gravações' : board ? 'Um dia gravado, repetido num firmware' : 'Ponha uma placa na bancada'}>Replay</button>
      </div>
      {replay ? (
        <>
          <button className={`news ${replay.verdict === 'same' ? '' : 'is-bad'}`} onClick={() => select(replay.board)} title="Ver a comparação">
            {working ? text : verdictText(replay)}{!working && replay.unprovenMs > 0 && replay.verdict !== 'unproven' && ` · ${lasting(replay.unprovenMs)} sem prova`}
          </button>
          <span className="choices">
            <select value={`${replay.device} ${replay.day}`} disabled={working} aria-label="Gravação" onChange={(e) => {
              const [device, day] = e.target.value.split(' ');
              start({ device, day, part: replay.board });
            }}>
              {replay.days.map(({ device, day }) => <option key={`${device} ${day}`} value={`${device} ${day}`}>{device} {dayText(day)}</option>)}
            </select>
            {replay.available.length > 1 && (
              <select value={replay.firmware} disabled={working} aria-label="Firmware" onChange={(e) => start({ device: replay.device, day: replay.day, part: replay.board, firmware: e.target.value })}>
                {replay.available.map((name) => <option key={name}>{name}</option>)}
              </select>
            )}
          </span>
          <Timeline replay={replay} run={run} />
          <p className="limit">{LIMIT}</p>
        </>
      ) : sim ? (
        <>
          <button className="news" onClick={() => select(sim.board)} title={sim.notes.join(' ') || 'Ver a simulação'}>
            {text}{sim.notes.length > 0 && <b> · {sim.notes.length === 1 ? '1 aviso' : `${sim.notes.length} avisos`}</b>}
          </button>
          <span className="time">
            <button onClick={() => run('step_sim', { ms: 1000 })} title="Passar 1 segundo">+1 s</button>
            <button onClick={() => run('step_sim', { ms: 3_600_000 })} title="Passar 1 hora">+1 h</button>
          </span>
          {sim.available.length > 1 && (
            <select value={sim.firmware} aria-label="Firmware" onChange={(e) => run('start_sim', { part: sim.board, firmware: e.target.value })}>
              {sim.available.map((name) => <option key={name}>{name}</option>)}
            </select>
          )}
        </>
      ) : boards.length
        ? <button className={`news ${real.bad ? 'is-bad' : ''}`} onClick={() => select(boards[0]!.part)} title={text}>{text}</button>
        : <p className={`news ${real.bad ? 'is-bad' : ''}`} title={text}>{text}</p>}
    </div>
  );
}

export interface LiveHandle {
  /** Puts each value beside its pin, clear of `taken`. A pin under one of the `panels` shows no value. */
  place(stage: Stage, size: { width: number; height: number; top: number; bottom: number }, taken: Rect[], panels: Rect[]): void;
}

/** A value to write beside a pin, whatever its source. */
interface Shown extends Pick<Reading, 'pin' | 'dir' | 'signal' | 'at' | 'stale' | 'uncertain'> {
  ref: string;
  value: number;
  /** Replay only, where the board commanded something else that day. */
  recorded?: number;
}

type Source = 'real' | 'sim' | 'replay';

const readingsOf = (boards: BoundBoard[]): Shown[] =>
  boards.flatMap((b) => b.pins.filter((p): p is Reading & Shown => p.ref !== undefined && p.value !== undefined));

const simulated = (sim: SimState): Shown[] =>
  sim.pins.flatMap((p) => (p.ref ? [{ ...p, ref: p.ref, stale: false, uncertain: false }] : []));

/** At the moment on screen: what the board read, and what this firmware commands. */
const replayed = (replay: ReplayState): Shown[] => replay.pins.flatMap((p) => {
  const value = p.dir === 'in' ? p.recorded : p.replayed;
  if (!p.ref || value === undefined) return [];
  return [{ pin: p.pin, dir: p.dir, signal: p.signal, ref: p.ref, value, stale: false, uncertain: replay.moment === 'unproven', recorded: p.differs ? p.recorded : undefined }];
});

const words = (r: Shown, source: Source) => [
  `${r.pin} ${number(r.value)}${r.uncertain ? ' ?' : ''}`,
  r.dir === 'out' && source === 'real' ? 'comandado' : '',
  r.recorded !== undefined ? `gravado ${number(r.recorded)}` : '',
  r.stale && r.at !== undefined ? `às ${clock(r.at)}` : '',
].filter(Boolean);

const relayWords = (on: boolean[]) => (on.every(Boolean) ? 'K1 e K2 ligados' : on[0] ? 'K1 ligado' : on[1] ? 'K2 ligado' : 'relés soltos');

/** How the parts of the scene look in the simulation. */
function looks(sim: SimState | undefined): Record<string, PartShown> {
  const shown: Record<string, PartShown> = {};
  for (const { part, kind, value } of sim?.inputs ?? []) shown[part] = kind === 'push-button' ? { pressed: value === 1 } : kind === 'potentiometer' ? { turn: value } : {};
  for (const { part, on } of sim?.outputs ?? []) shown[part] = { lit: on };
  return shown;
}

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

/** The control of one simulated input, standing over its part. */
function Control({ input, run }: { input: SimInput; run(tool: string, input?: unknown): void }) {
  const set = (value: number) => run('set_input', { target: input.part, value });
  const [dragged, setDragged] = useState<number>();
  if (input.kind === 'potentiometer') {
    const commit = () => {
      if (dragged !== undefined) set(dragged / 100);
      setDragged(undefined);
    };
    const percent = dragged ?? Math.round(input.value * 100);
    return (
      <>
        <input type="range" min={0} max={100} value={percent} aria-label={`Girar ${input.part}`}
          onChange={(e) => setDragged(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
        <span>{percent}%</span>
      </>
    );
  }
  if (input.kind === 'slide-switch') return <button onClick={() => set(input.value ? 0 : 1)}>Chave no lado {input.value ? 2 : 1}</button>;
  // Held as a finger holds it, so letting go is a release.
  const holding = (e: { key: string; repeat: boolean; preventDefault(): void }, value: number) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat) set(value);
  };
  return (
    <button aria-pressed={input.value === 1}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); set(1); }}
      onPointerUp={() => set(0)} onPointerCancel={() => set(0)}
      onKeyDown={(e) => holding(e, 1)} onKeyUp={(e) => holding(e, 0)}>
      Apertar
    </button>
  );
}

export function LiveLayer({ client, ws, hidden, stage, handle, select, run }: {
  client: KitClient; ws: Workspace; hidden: boolean; stage: RefObject<Stage | null>; handle: Ref<LiveHandle>;
  select(terminal: string): void; run(tool: string, input?: unknown): void;
}) {
  const { boards } = useBoards(client, ws);
  const running = useSim(client);
  const repeating = useReplay(client);
  const sim = hidden ? undefined : running;
  const source: Source = sim ? 'sim' : repeating ? 'replay' : 'real';
  const readings = hidden ? [] : sim ? simulated(sim) : repeating ? replayed(repeating) : readingsOf(boards);
  const inputs = sim?.inputs.filter((i) => ws.parts[i.part]) ?? [];
  const outputs = sim?.outputs.filter((o) => ws.parts[o.part]) ?? [];
  const root = useRef<HTMLDivElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const drawn = JSON.stringify([readings.map((r) => [r.ref, words(r, source), r.stale, r.value]), inputs, outputs]);

  useLayoutEffect(() => {
    stage.current?.setSim(looks(sim));
    stage.current?.setLive(glowOf(ws, readings), readings.map((r) => ({ terminal: r.ref, text: `${words(r, source).join(', ')}${{ real: '', sim: ' (simulado)', replay: ' (replay)' }[source]}` })));
  }, [drawn, ws, stage]);

  useImperativeHandle(handle, () => ({
    place(stage, size, taken, panels) {
      const chips = [...root.current!.querySelectorAll<HTMLElement>('.reading')];
      const placed = [...panels, ...taken];
      const spots = chips
        .map((el, i) => ({ el, path: lines.current!.children[i] as SVGPathElement, p: el.dataset.part ? stage.projectPart(el.dataset.part) : stage.projectTerminal(el.dataset.terminal!) }))
        // Controls first: they are pressed, so they get the spot closest to their part.
        .sort((a, b) => Number(Boolean(b.el.dataset.part)) - Number(Boolean(a.el.dataset.part)) || (a.p?.y ?? 0) - (b.p?.y ?? 0));
      for (const { el, path, p } of spots) {
        if (!p || panels.some((o) => p.x > o.x && p.x < o.x + o.w && p.y > o.y && p.y < o.y + o.h)) {
          el.style.visibility = 'hidden';
          path.setAttribute('d', '');
          continue;
        }
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        // Over a part, or beside a pin, away from the middle of its part, so the chip does not cover it.
        const over = Boolean(el.dataset.part);
        const away = !over && p.x < stage.project({ x: ws.parts[findTerminal(ws, el.dataset.terminal!).part.id]!.x, y: 10, z: findTerminal(ws, el.dataset.terminal!).part.z }).x ? -1 : 1;
        const lowest = size.height - size.bottom - h - 4;
        const wanted = Math.min(Math.max(over ? p.y - h - 12 : p.y - h / 2, size.top), lowest);
        let best: { x: number; y: number; cost: number } | undefined;
        for (const side of over ? [0, -1, 1] : [away, -away]) {
          const at = side === 0 ? p.x - w / 2 : side < 0 ? p.x - 26 - w : p.x + 26;
          const x = Math.min(Math.max(at, 6), size.width - w - 6);
          const free = (top: number) => placed.every((o) => x >= o.x + o.w + 4 || x + w + 4 <= o.x || top >= o.y + o.h + 3 || top + h + 3 <= o.y);
          for (const y of [wanted, ...placed.flatMap((o) => [o.y - h - 4, o.y + o.h + 4])]) {
            if (y < size.top || y > lowest || !free(y)) continue;
            const cost = Math.abs(y - wanted) + (side === (over ? 0 : away) ? 0 : 40);
            if (!best || cost < best.cost) best = { x, y, cost };
          }
        }
        const { x, y } = best ?? { x: Math.min(Math.max(p.x - w / 2, 6), size.width - w - 6), y: wanted };
        placed.push({ x, y, w, h });
        el.style.transform = `translate(${x}px, ${y}px)`;
        el.style.visibility = 'visible';
        const from = p.x < x ? { x, y: y + h / 2 } : p.x > x + w ? { x: x + w, y: y + h / 2 } : { x: p.x, y: p.y > y ? y + h : y };
        path.setAttribute('d', `M${from.x} ${from.y}L${p.x} ${p.y}`);
      }
    },
  }));

  return (
    <div className={`overlay readings ${source === 'real' ? '' : 'is-sim'}`} ref={root}>
      <svg className="leaders" ref={lines} aria-hidden="true">
        {[...readings.map((r) => r.ref), ...inputs.map((i) => i.part), ...outputs.map((o) => o.part)].map((key) => <path key={key} />)}
      </svg>
      {readings.map((r) => {
        const [value, ...rest] = words(r, source);
        return (
          <button key={r.ref} className={`reading ${r.stale ? 'is-stale' : ''} ${r.recorded !== undefined ? 'is-different' : ''}`} data-terminal={r.ref} onClick={() => select(r.ref)}>
            <strong>{value}</strong>
            {rest.map((word) => <span key={word}>{word}</span>)}
          </button>
        );
      })}
      {inputs.map((input) => (
        <div key={input.part} className="reading control" data-part={input.part}>
          <strong>{input.part}</strong>
          <Control input={input} run={run} />
        </div>
      ))}
      {outputs.map((o) => (
        <div key={o.part} className={`reading ${o.on.some(Boolean) ? 'is-on' : ''}`} data-part={o.part}>
          <strong>{o.part}</strong>
          <span>{o.kind === 'led' ? (o.on[0] ? 'aceso' : 'apagado') : relayWords(o.on)}</span>
        </div>
      ))}
    </div>
  );
}

const DOUBTS = {
  hole: 'faltam eventos na gravação',
  start: 'a placa já estava ligada quando a gravação começou',
  memory: 'a placa pode ter lembrado algo de antes de ligar',
};
/** The panel is narrow: the line in the bar has them all. */
const LISTED = 6;

/** What the comparison found, and how far it can be trusted. */
function ReplaySection({ replay, run }: { replay: ReplayState; run: Run }) {
  const listed = replay.differences.filter((d) => d.proven).slice(0, LISTED);
  const doubts = replay.stretches.filter((s) => !s.proven).slice(0, LISTED);
  const seek = (at: number) => run('seek_replay', { at });
  return (
    <section className="device replay">
      <h3>Replay</h3>
      <p>
        <strong>{replay.device}</strong> em {dayText(replay.day)}, gravado com o firmware {replay.recordedVersions.join(' e ')} e repetido no{' '}
        <strong>{replay.firmware}</strong> {replay.version}{replay.sameVersion && ', a mesma versão'}.
      </p>
      <p>
        {replay.verdict === 'same' ? `Mesmas saídas em ${lasting(replay.provenMs)}.` : replay.verdict === 'different' ? `${counted(replay.provenDifferences)} em ${lasting(replay.provenMs)}.` : 'Nenhum trecho serve de prova.'}
      </p>
      {replay.sameVersion && replay.verdict === 'different' && <p className="warning">Com a mesma versão, a diferença vem da simulação ou de algo que a gravação não conta.</p>}
      {listed.length > 0 && (
        <ul className="events">
          {listed.map((d) => (
            <li key={`${d.pin} ${d.from}`}>
              <button onClick={() => seek(d.from)}><time>{toTheSecond(d.from)}</time> {d.pin}: {d.replayed === undefined ? 'nada' : number(d.replayed)}, gravado {d.recorded === undefined ? 'nada' : number(d.recorded)}</button>
            </li>
          ))}
        </ul>
      )}
      {replay.provenDifferences > listed.length && <p className="small">E mais {replay.provenDifferences - listed.length}, na linha do tempo.</p>}
      {doubts.map((s) => <p key={s.from} className="warning">Das {clock(s.from)} às {clock(s.to)} não conta: {DOUBTS[s.reason ?? 'hole']}.</p>)}
      {replay.notes.map((note) => <p key={note} className="warning">{note}</p>)}
      {replay.moment === 'off' ? <p>Às {toTheSecond(replay.at)} não há notícia da placa.</p> : replay.events.length > 0 && (
        <>
          <p>Até as {toTheSecond(replay.at)}:</p>
          <ul className="events">{replay.events.toReversed().map((e, i) => <li key={`${e.at} ${i}`}><time>{toTheSecond(e.at)}</time> {e.text}</li>)}</ul>
        </>
      )}
      <p className="small">{LIMIT} Serve para achar regressão, não para prever.</p>
    </section>
  );
}

/** In place of the real board while another source is on. */
export function ModeSection({ client, run }: { client: KitClient; run: Run }) {
  const replay = useReplay(client);
  return replay ? <ReplaySection replay={replay} run={run} /> : <SimSection client={client} />;
}

/** What the simulation cannot make sense of, and what changed in it lately. */
function SimSection({ client }: { client: KitClient }) {
  const sim = useSim(client);
  if (!sim) return null;
  return (
    <section className="device">
      <h3>Simulado</h3>
      <p>Firmware <strong>{sim.firmware}</strong> {sim.version} em {sim.board}, há {elapsed(sim.now)}. Nada chega à placa de verdade.</p>
      {sim.notes.map((note) => <p key={note} className="warning">{note}</p>)}
      {sim.log.length > 0 && (
        <ul className="events">
          {sim.log.slice(-5).reverse().map((e, i) => <li key={`${e.t} ${e.text} ${i}`}><time>{elapsed(e.t)}</time> {e.by === 'agent' && <b className="by-agent">Claude </b>}{e.text}</li>)}
        </ul>
      )}
    </section>
  );
}

/** In the details of a board: which real one it mirrors, and what that one says. */
export function DeviceSection({ client, ws, part, run }: { client: KitClient; ws: Workspace; part: string; run(tool: string, input?: unknown): void }) {
  const { heard, boards, now } = useBoards(client, ws);
  const sim = useSim(client);
  const replay = useReplay(client);
  const [typed, setTyped] = useState('');
  const device = ws.parts[part]!.device;
  const board = boards.find((b) => b.part === part);
  const bound = new Set(Object.values(ws.parts).map((p) => p.device));
  const seen = heard?.state.devices.filter((d) => d.status !== 'unseen' && !bound.has(d.id)) ?? [];
  const bind = (id: string) => { run('bind_device', { part, device: id }); setTyped(''); };
  // While simulating or replaying, nothing of the real board shows.
  if (sim || replay) return <ModeSection client={client} run={run} />;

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
  const sim = useSim(client);
  const replay = useReplay(client);
  const reading = (sim ? simulated(sim) : replay ? replayed(replay) : readingsOf(boards)).find((r) => r.ref === terminal);
  if (!reading) return null;
  if (replay) {
    return (
      <section className="device">
        <h3>Replay</h3>
        <p><strong>{number(reading.value)}</strong>{reading.dir === 'out' ? `, o que este firmware comanda às ${toTheSecond(replay.at)}.` : `, o que a placa leu até as ${toTheSecond(replay.at)}.`}</p>
        {reading.recorded !== undefined && <p className="warning">A placa comandou {number(reading.recorded)}.</p>}
        {reading.uncertain && <p className="warning">Este trecho não conta como prova.</p>}
      </section>
    );
  }
  if (sim) {
    return (
      <section className="device">
        <h3>Simulado</h3>
        <p><strong>{number(reading.value)}</strong>{reading.dir === 'out' ? ', o que o firmware comanda na simulação.' : ', o que o firmware lê das peças.'}</p>
      </section>
    );
  }
  return (
    <section className="device">
      <h3>Ao vivo</h3>
      <p><strong>{number(reading.value)}</strong>{reading.dir === 'out' ? ', comandado. A saída não é medida.' : ', lido pela placa.'}</p>
      {reading.at !== undefined && <p className="small">{reading.stale ? `Parado. Última leitura às ${clock(reading.at)}.` : `Recebido ${ago(now - reading.at)}.`}</p>}
      {reading.uncertain && <p className="warning">Houve eventos perdidos depois desta leitura. O valor pode ter mudado.</p>}
    </section>
  );
}
