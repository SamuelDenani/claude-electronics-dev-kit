import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CATALOG, POTENTIOMETER_SCRIPT, TOOL_BY_NAME, type KitEvent } from '../../core/index.js';
import type { KitClient, Snapshot } from '../client/client.js';
import { LocalClient } from '../client/local.js';
import { Stage, type Selection, type StageMode } from '../scene/stage.js';
import { readPanels } from './glass-panels.js';
import { Mark, PART_ICONS, PenIcon, RedoIcon, UndoIcon } from './icons.js';
import { Inspector } from './inspector.js';
import { Overlay, type OverlayHandle } from './overlay.js';

const TRAY = ['breadboard-400', 'potentiometer', 'resistor', 'led', 'ldr', 'relay-2ch', 'dc-motor', 'pc-psu', 'nodemcu-v3'];
const VIEWS = [['iso', '3D'], ['top', 'Cima'], ['bottom', 'Baixo']] as const;

/** Free area of the canvas, in CSS pixels, once the panels have taken theirs. */
function insets(width: number) {
  if (width < 760) return { left: 0, right: 0, top: 118, bottom: 236 };
  if (width < 1120) return { left: 0, right: 320, top: 84, bottom: 104 };
  return { left: 292, right: 344, top: 76, bottom: 112 };
}

function Activity({ events }: { events: KitEvent[] }) {
  const shown = events.filter((e) => !TOOL_BY_NAME.get(e.tool)?.readOnly || e.tool === 'check_circuit' || e.tool === 'capture_view').slice(-9).reverse();
  return (
    <aside className="activity" data-glass="panel" aria-label="O que aconteceu">
      <h2>Quem fez o quê</h2>
      <ol>
        {shown.map((e, i) => (
          <li key={e.seq} className={`by-${e.actor}`}>
            {shown[i - 1]?.actor !== e.actor && <b>{e.actor === 'agent' ? 'Claude' : 'Você'}</b>}
            <span>{e.summary}</span>
          </li>
        ))}
        {!shown.length && <li><span>Nada ainda.</span></li>}
      </ol>
    </aside>
  );
}

function ConnectHelp({ close }: { close(): void }) {
  const command = `claude mcp add --transport http electronics ${location.origin}/mcp`;
  const [copied, setCopied] = useState(false);
  return (
    <div className="help" data-glass="panel" role="dialog" aria-label="Conectar o Claude">
      <h2>Conectar o Claude</h2>
      <p>Rode no terminal e abra o Claude Code. Ele passa a ver e mexer nesta bancada.</p>
      <code>{command}</code>
      <div className="row">
        <button className="solid" onClick={() => { void navigator.clipboard.writeText(command).then(() => setCopied(true)); }}>{copied ? 'Copiado' : 'Copiar'}</button>
        <button onClick={close}>Fechar</button>
      </div>
    </div>
  );
}

export function App({ client }: { client: KitClient }) {
  const snapshot = useSyncExternalStore(useCallback((l) => client.subscribe(l), [client]), () => client.snapshot);
  if (!snapshot) return <p className="waiting">Procurando o servidor da bancada. Rode <code>npm run dev</code> no projeto.</p>;
  return <Bench client={client} snapshot={snapshot} />;
}

function Bench({ client, snapshot }: { client: KitClient; snapshot: Snapshot }) {
  const { ws, events, last } = snapshot;
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<Stage>(null);
  const overlay = useRef<OverlayHandle>(null);
  const size = useRef({ width: 1, height: 1, ...insets(1) });
  const [selection, setSelection] = useState<Selection>();
  const [hover, setHover] = useState<string>();
  const [mode, setMode] = useState<StageMode>('select');
  const [error, setError] = useState<string>();
  const [help, setHelp] = useState(false);
  const [playing, setPlaying] = useState<AbortController>();

  const run = useCallback((tool: string, input?: unknown) => {
    client.call(tool, input).then(
      () => setError(undefined),
      (e: Error & { human?: string }) => setError(e.human ?? e.message),
    );
  }, [client]);
  const select = useCallback((next?: Selection) => {
    setSelection(next);
    stage.current!.selection = next;
    stage.current!.wake();
  }, []);

  useLayoutEffect(() => {
    const s = new Stage(canvas.current!, () => readPanels(root.current!), {
      onHover: setHover,
      onSelect: (next) => { setSelection(next); s.selection = next; },
      onConnect: (from, to) => run('connect', { from, to }),
      onMove: (part, x, z) => run('move_part', { part, position: [x, z] }),
      onSketch: (points) => run('sketch', { shape: 'path', points }),
      onFrame: () => overlay.current?.place(s, size.current),
    });
    stage.current = s;
    if (import.meta.env.DEV || new URLSearchParams(location.search).has('test')) {
      s.adaptive = false;
      Object.assign(window, { __stage: s, __client: client });
    }
    const fit = () => {
      const { clientWidth: width, clientHeight: height } = root.current!;
      size.current = { width, height, ...insets(width) };
      s.resize(width, height, insets(width));
    };
    const observer = new ResizeObserver(fit);
    observer.observe(root.current!);
    fit();
    client.setCapture(() => s.capture());
    // The silkscreen is drawn with the page's typeface, so textures wait for it.
    void document.fonts.load('700 20px "Instrument Sans Variable"').finally(() => {
      s.update(client.snapshot!.ws);
      setReady(true);
    });
    return () => { observer.disconnect(); s.dispose(); };
  }, [client, run]);

  const [ready, setReady] = useState(false);
  useEffect(() => { if (ready) stage.current!.update(ws, last); }, [ws, last, ready]);
  useEffect(() => { stage.current?.wake(); });
  useEffect(() => { stage.current!.mode = mode; }, [mode]);
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(undefined), 5000);
    return () => clearTimeout(timer);
  }, [error]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); run(e.shiftKey ? 'redo' : 'undo'); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selection?.type === 'wire') run('disconnect', { wire: selection.id });
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selection?.type === 'part') run('remove_part', { part: selection.id });
      else if (e.key === 'Escape') { select(undefined); setMode('select'); if (ws.pointers.length) run('clear_pointers'); }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [run, select, selection, ws.pointers.length]);

  const play = async () => {
    if (!(client instanceof LocalClient)) return;
    if (playing) { playing.abort(); setPlaying(undefined); return; }
    const controller = new AbortController();
    setPlaying(controller);
    select(undefined);
    await client.call('clear_workspace');
    await client.play(POTENTIOMETER_SCRIPT, controller.signal);
    setPlaying(undefined);
  };

  const view = ws.view.name === 'focus' ? undefined : ws.view.name;
  const latest = events.at(-1);
  return (
    <div className={`bench mode-${mode}`} ref={root}>
      <canvas ref={canvas} aria-label="Bancada em 3D. Arraste para girar, role para aproximar." />
      <Overlay ws={ws} hover={hover} handle={overlay} />

      <header className="brand" data-glass="bar">
        <Mark />
        <h1>Bancada</h1>
        <p className={`link is-${snapshot.link}`}>{snapshot.mode === 'demo' ? 'Demo, sem servidor' : snapshot.link === 'open' ? 'Servidor ligado' : 'Reconectando'}</p>
      </header>

      <nav className="views" data-glass="bar" aria-label="Vista">
        <div className="segments">
          {VIEWS.map(([id, text]) => <button key={id} aria-pressed={view === id} onClick={() => run('set_view', { view: id })}>{text}</button>)}
        </div>
        <button className="toggle" aria-pressed={ws.hologram > 0.5} onClick={() => run('set_hologram', { amount: ws.hologram > 0.5 ? 0 : 1 })}>Holograma</button>
        <span className="pair">
          <button className="icon" disabled={!snapshot.canUndo} onClick={() => run('undo')} aria-label="Desfazer"><UndoIcon /></button>
          <button className="icon" disabled={!snapshot.canRedo} onClick={() => run('redo')} aria-label="Refazer"><RedoIcon /></button>
        </span>
      </nav>

      <Activity events={events} />
      <Inspector ws={ws} selection={selection} select={select} run={run} />

      <footer className="dock" data-glass="bar">
        <div className="tray" role="toolbar" aria-label="Peças">
          {TRAY.map((kind) => (
            <button key={kind} onClick={() => run('add_part', { kind })} aria-label={`Pôr ${CATALOG[kind]!.short}`}>
              {PART_ICONS[kind]}
              <span>{CATALOG[kind]!.short}</span>
            </button>
          ))}
        </div>
        <div className="actions">
          <button className="pen" aria-pressed={mode === 'pen'} onClick={() => setMode(mode === 'pen' ? 'select' : 'pen')}><PenIcon /><span>Desenhar</span></button>
          {client instanceof LocalClient
            ? <button className="solid" onClick={() => void play()}>{playing ? 'Parar' : 'Ver o Claude montar'}</button>
            : <button className="solid" onClick={() => setHelp(!help)}>Conectar o Claude</button>}
        </div>
      </footer>

      {latest && <p key={latest.seq} className={`ticker by-${latest.actor}`} data-glass="callout"><b>{latest.actor === 'agent' ? 'Claude' : 'Você'}</b> {latest.summary}</p>}
      {help && <ConnectHelp close={() => setHelp(false)} />}
      {error && <p className="error" role="alert" data-glass="callout">{error}</p>}
    </div>
  );
}
