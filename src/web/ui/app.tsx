import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CATALOG, POTENTIOMETER_SCRIPT, checkCircuit, type Actor } from '../../core/index.js';
import type { KitClient, Snapshot } from '../client/client.js';
import { store, stored } from '../client/storage.js';
import { LocalClient } from '../client/local.js';
import { Stage, type Placing, type Selection, type StageMode } from '../scene/stage.js';
import { Feed } from './feed.js';
import { readPanels } from './glass-panels.js';
import { ChevronIcon, CircuitIcon, CloseIcon, DetailsIcon, FeedIcon, Mark, PART_ICONS, PenIcon, PlayIcon, PlugIcon, RedoIcon, UndoIcon } from './icons.js';
import { Inspector } from './inspector.js';
import { LiveLayer, SourceBar, type LiveHandle } from './live.js';
import { Overlay, type OverlayHandle } from './overlay.js';
import { ProjectsMenu, dateOf, type Viewing } from './projects.js';

const MENU = [
  { id: 'proto', name: 'Prototipagem', icon: PART_ICONS['breadboard-400'], kinds: ['breadboard-400', 'pc-psu'] },
  { id: 'components', name: 'Componentes', icon: PART_ICONS.resistor, kinds: ['resistor', 'potentiometer', 'led', 'ldr', 'relay-2ch', 'dc-motor', 'mains-plug', 'ac-fan-motor', 'slide-switch', 'push-button', 'fuse', 'usb-charger'] },
  { id: 'circuits', name: 'Circuitos', icon: <CircuitIcon />, kinds: [] },
  { id: 'boards', name: 'Placas', icon: PART_ICONS['nodemcu-v3'], kinds: ['nodemcu-v3'] },
];
const GESTURES = [
  ['Girar', 'Dois dedos, ou arraste com o botão direito'],
  ['Deslocar', 'Arraste o fundo, ou Shift e dois dedos'],
  ['Zoom', 'Pinça, ou roda do mouse'],
  ['Mover peça', 'Arraste a peça'],
  ['Puxar fio', 'Arraste de um pino até outro'],
  ['Apagar', 'Clique e tecle Delete'],
];
const VIEWS = [['iso', '3D'], ['top', 'Cima'], ['bottom', 'Baixo']] as const;

/** A half screen: one column, one panel at a time. The same numbers are in styles.css. */
const COMPACT = matchMedia('(min-width: 600px) and (max-width: 819px)');
const onCompact = (listener: () => void) => {
  COMPACT.addEventListener('change', listener);
  return () => COMPACT.removeEventListener('change', listener);
};

/** Free area of the canvas, in CSS pixels, measured from where the panels sit. */
function insets(root: HTMLElement) {
  const box = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
  const { clientWidth: width, clientHeight: height } = root;
  // The source bar, on its own row under these, does not push the scene: it was framed without it.
  const top = { bottom: Math.max(box('.brand').bottom, box('.views').bottom) };
  const dock = box('.dock');
  // On a phone the tray lies along the bottom and the panels stack above it.
  // A phone keeps room for the feed; a half screen keeps it closed.
  if (dock.width > dock.height) return { left: 0, right: 0, top: top.bottom + 8, bottom: height - dock.top + (COMPACT.matches ? 8 : Math.min(height * 0.18, 150)) };
  // The scene is framed above the legend, so it does not start out covering the bench.
  const legend = root.querySelector('.legend')?.getBoundingClientRect();
  return { left: dock.right + 8, right: width - box('.side').left + 8, top: top.bottom + 4, bottom: legend?.height ? height - legend.top + 4 : 24 };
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
  const { ws: live, last, project } = snapshot;
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [picked, setViewing] = useState<Viewing>();
  // A switch of project on any screen ends the look at an old version.
  const viewing = picked && picked.project === project?.id ? picked : undefined;
  /** What the screen shows: the bench, or an old version seen through the live camera. */
  const ws = useMemo(() => (viewing ? { ...viewing.ws, view: live.view, hologram: live.hologram, pointers: [] } : live), [viewing, live]);
  const looking = useRef<typeof ws>(undefined);
  looking.current = viewing ? ws : undefined;
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<Stage>(null);
  const overlay = useRef<OverlayHandle>(null);
  const liveLayer = useRef<LiveHandle>(null);
  const refit = useRef(() => {});
  const size = useRef({ width: 1, height: 1, left: 0, right: 0, top: 0, bottom: 0 });
  const [selection, setSelection] = useState<Selection>();
  const [hover, setHover] = useState<string>();
  const [mode, setMode] = useState<StageMode>('select');
  const [error, setError] = useState<string>();
  const [help, setHelp] = useState(false);
  const [playing, setPlaying] = useState<AbortController>();
  const [menu, setMenu] = useState<string>();
  const [placing, setPlacing] = useState<Placing>();
  const compact = useSyncExternalStore(onCompact, () => COMPACT.matches);
  /** Only a half screen uses it: there one panel shows, or none. */
  const [panel, setPanel] = useState<'details' | 'feed'>();
  const toggle = (next: NonNullable<typeof panel>) => setPanel(panel === next ? undefined : next);
  useEffect(() => setPanel((open) => (selection ? 'details' : open === 'details' ? undefined : open)), [selection]);
  const problems = useMemo(() => checkCircuit(ws).filter((f) => f.severity !== 'info').length, [ws]);
  const [wideLegend, setWideLegend] = useState(() => { try { return stored('controls') !== 'hidden'; } catch { return true; } });
  /** A half screen starts with it closed and leaves the full screen's choice alone. */
  const [compactLegend, setCompactLegend] = useState(false);
  const legend = compact ? compactLegend : wideLegend;
  const showLegend = (show: boolean) => {
    if (compact) return setCompactLegend(show);
    setWideLegend(show);
    try { store('controls', show ? 'shown' : 'hidden'); } catch { /* private window */ }
  };

  const run = useCallback((tool: string, input?: unknown): Promise<void> | void => {
    if (looking.current && !['set_view', 'set_hologram'].includes(tool)) {
      // Drawn again, so a part dragged in the old version goes back to its place.
      stage.current!.update(looking.current);
      setError('Você está olhando uma versão. Toque em Voltar para editar.');
      return;
    }
    return client.call(tool, input).then(
      () => setError(undefined),
      (e: Error & { human?: string }) => setError(e.human ?? e.message),
    );
  }, [client]);
  const select = useCallback((next?: Selection) => {
    setSelection(next);
    stage.current!.selection = next;
    stage.current!.wake();
  }, []);

  const highlight = useCallback((ref?: string, by?: Actor) => stage.current?.highlight(ref, by), []);

  useLayoutEffect(() => {
    const s = new Stage(canvas.current!, () => readPanels(root.current!), {
      onHover: setHover,
      onSelect: (next) => { setSelection(next); s.selection = next; },
      onConnect: (from, to) => run('connect', { from, to }),
      onMove: (part, x, z) => run('move_part', { part, position: [x, z] }),
      onSketch: (points) => run('sketch', { shape: 'path', points }),
      onPlacing: setPlacing,
      onPlace: (kind, position, rotation) => run('add_part', { kind, position, rotation }),
      onFrame: () => {
        // On a half screen the open panel lies over the scene, so balloons stay above it.
        const sheet = COMPACT.matches && root.current!.querySelector<HTMLElement>('.side');
        const bottom = sheet && sheet.offsetHeight ? size.current.height - sheet.getBoundingClientRect().top + 8 : size.current.bottom;
        const rects = (selector: string) => [...root.current!.querySelectorAll<HTMLElement>(selector)]
          .map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.height).map((r) => ({ x: r.left, y: r.top, w: r.width, h: r.height }));
        const frame = { ...size.current, bottom };
        const taken = overlay.current?.place(s, frame, rects('.source'), rects('.inspector.is-open'));
        liveLayer.current?.place(s, frame, taken ?? [], rects('.top [data-glass], .side > [data-glass], .dock, .toasts > [data-glass], .bench > .projects'));
      },
    });
    stage.current = s;
    if (import.meta.env.DEV || new URLSearchParams(location.search).has('test')) {
      s.adaptive = false;
      Object.assign(window, { __stage: s, __client: client });
    }
    // The source bar grows with a recorded day, and what hangs under it moves along. The scene stays put.
    const below = () => {
      const el = root.current!;
      el.style.setProperty('--top-end', `${el.querySelector('.top')!.getBoundingClientRect().bottom + 8}px`);
    };
    const fit = () => {
      const el = root.current!;
      const { clientWidth: width, clientHeight: height } = el;
      const free = insets(el);
      size.current = { width, height, ...free };
      el.style.setProperty('--free-left', `${free.left}px`);
      el.style.setProperty('--free-right', `${free.right}px`);
      el.style.setProperty('--free-top', `${free.top}px`);
      el.style.setProperty('--free-bottom', `${free.bottom}px`);
      below();
      s.resize(width, height, free);
    };
    refit.current = fit;
    const observer = new ResizeObserver(fit);
    observer.observe(root.current!);
    const hanging = new ResizeObserver(below);
    hanging.observe(root.current!.querySelector('.top')!);
    fit();
    // Claude must not take an old version for the bench, so there is nothing to capture while looking at one.
    client.setCapture(() => (looking.current ? '' : s.capture()));
    // The silkscreen is drawn with the page's typeface, so textures wait for it.
    void document.fonts.load('700 20px "Instrument Sans Variable"').finally(() => {
      s.update(looking.current ?? client.snapshot!.ws);
      setReady(true);
    });
    return () => { observer.disconnect(); hanging.disconnect(); s.dispose(); };
  }, [client, run]);

  const [ready, setReady] = useState(false);
  useEffect(() => { if (ready) stage.current!.update(ws, last); }, [ws, last, ready]);
  useEffect(() => { stage.current?.wake(); });

  const tell = useRef((_touched: boolean) => {});
  tell.current = (touched) => client.report({
    selection,
    view: { name: ws.view.name, target: ws.view.target, movedByHand: stage.current!.steered },
    viewingVersion: viewing?.version.id,
  }, touched);
  useEffect(() => tell.current(false), [selection, ws.view.seq, viewing?.version.id]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    // Waits for the gesture to settle, so a turn of the wheel is one message.
    const touched = () => { clearTimeout(timer); timer = setTimeout(() => tell.current(true), 150); };
    const kinds = ['pointerdown', 'pointerup', 'keydown', 'wheel'];
    kinds.forEach((kind) => addEventListener(kind, touched, { capture: true, passive: true }));
    return () => { clearTimeout(timer); kinds.forEach((kind) => removeEventListener(kind, touched, { capture: true })); };
  }, []);
  // Ids start over in each project, so what was picked in one must not carry to another.
  useEffect(() => { select(undefined); stage.current!.cancelPlacing(); }, [project?.id, viewing?.version.id, select]);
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
      else if (e.key.toLowerCase() === 'r' && !mod) stage.current!.rotatePlacing();
      else if (e.key === 'Escape') {
        if (placing) stage.current!.cancelPlacing();
        else if (menu) setMenu(undefined);
        else if (projectsOpen) setProjectsOpen(false);
        else { select(undefined); setPanel(undefined); setMode('select'); }
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [run, select, selection, menu, placing, projectsOpen]);

  // Balloons and panels sit over the canvas, so a gesture on them is handed on, and a pinch never zooms the page.
  useEffect(() => {
    const el = root.current!;
    const pass = (e: WheelEvent) => {
      if (e.target === canvas.current) return;
      const balloon = (e.target as Element).closest('.callout, .reading');
      if (balloon || e.ctrlKey) e.preventDefault();
      if (balloon) canvas.current!.dispatchEvent(new WheelEvent('wheel', e));
    };
    // The right button turns the camera, so the browser menu stays off the scene.
    const noMenu = (e: MouseEvent) => {
      if (e.target === canvas.current || (e.target as Element).closest('.callout, .reading')) e.preventDefault();
    };
    el.addEventListener('wheel', pass, { passive: false });
    el.addEventListener('contextmenu', noMenu);
    return () => { el.removeEventListener('wheel', pass); el.removeEventListener('contextmenu', noMenu); };
  }, []);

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

  useEffect(() => refit.current(), [legend]);

  const hold = (kind: string, e: React.MouseEvent) => {
    setMenu(undefined);
    setMode('select');
    // From the keyboard there is no cursor to stick to, so the part goes to a free spot.
    if (e.detail === 0) run('add_part', { kind });
    else stage.current!.startPlacing(kind, e);
  };

  const view = ws.view.name === 'focus' ? undefined : ws.view.name;
  return (
    <div className={`bench mode-${mode} ${help ? 'has-help' : ''}`} ref={root}
      onPointerDown={(e) => {
        const target = e.target as HTMLElement;
        if (!target.closest('.tray')) setMenu(undefined);
        if (!target.closest('.projects, .project')) setProjectsOpen(false);
      }}>
      <canvas ref={canvas} aria-label="Bancada em 3D. Dois dedos giram, arrastar o fundo desloca, pinça aproxima." />
      <LiveLayer client={client} ws={ws} hidden={Boolean(viewing)} stage={stage} handle={liveLayer}
        select={(id) => select({ type: 'terminal', id })} run={run} />
      <Overlay ws={ws} hover={hover} handle={overlay}
        open={(id) => select({ type: 'terminal', id })} close={(terminal) => run('clear_pointers', { terminal })} />

      <div className="top">
        <header className="brand" data-glass="bar">
          <Mark />
          <h1>
            {project ? (
              <button className="project" aria-haspopup="dialog" aria-expanded={projectsOpen} aria-label={`Projeto ${project.name}. Abrir projetos e versões`}
                onClick={() => setProjectsOpen(!projectsOpen)}>
                <span>{project.name}</span>
                <ChevronIcon />
              </button>
            ) : 'Electrowright'}
          </h1>
          <p className={`link is-${snapshot.link}`}>{snapshot.mode === 'demo' ? 'Demo, sem servidor' : snapshot.link === 'open' ? 'Servidor ligado' : 'Reconectando'}</p>
        </header>

        <nav className="views" data-glass="bar" aria-label="Vista">
          <div className="segments">
            {VIEWS.map(([id, text]) => <button key={id} aria-pressed={view === id} onClick={() => run('set_view', { view: id })}>{text}</button>)}
          </div>
          <button className="toggle" aria-pressed={ws.hologram > 0.5} onClick={() => run('set_hologram', { amount: ws.hologram > 0.5 ? 0 : 1 })}>Holograma</button>
          <button className="controls-toggle" aria-pressed={legend} onClick={() => showLegend(!legend)}>Controles</button>
          <span className="pair">
            <button className="icon" disabled={!snapshot.canUndo || Boolean(viewing)} onClick={() => run('undo')} aria-label="Desfazer" title="Desfazer"><UndoIcon /></button>
            <button className="icon" disabled={!snapshot.canRedo || Boolean(viewing)} onClick={() => run('redo')} aria-label="Refazer" title="Refazer"><RedoIcon /></button>
          </span>
        </nav>

        <div className="source-row">
          <SourceBar client={client} ws={ws} snapshot={snapshot} run={run} select={(id) => select({ type: 'part', id })} />
        </div>
      </div>

      {project && projectsOpen && (
        <ProjectsMenu client={client} project={project} wake={() => stage.current?.wake()}
          close={() => setProjectsOpen(false)} look={setViewing} />
      )}

      <div className={`side ${panel ? `shows-${panel}` : ''}`}>
        <Inspector client={client} ws={ws} selection={selection} select={select} run={run} />
        <Feed ws={ws} filter={selection?.type === 'terminal' ? selection.id : undefined} clear={() => select(undefined)}
          highlight={highlight} focus={(target) => run('set_view', { view: 'focus', target })} />
      </div>

      <footer className="dock" data-glass="bar">
        <div className="tray" role="toolbar" aria-label="Peças">
          {MENU.map((group) => (
            <div key={group.id} className="group">
              <button className="cat" aria-expanded={menu === group.id} aria-haspopup="true" title={group.name} aria-label={group.name}
                onClick={() => { stage.current!.cancelPlacing(); setPanel(undefined); setMenu(menu === group.id ? undefined : group.id); }}>
                {group.icon}
                <span>{group.name}</span>
              </button>
              {menu === group.id && (
                <div className="flyout" data-glass="panel" role="group" aria-label={group.name}>
                  <h2>{group.name}</h2>
                  {group.kinds.length === 0 ? <p>Ainda não há circuitos aqui.</p> : (
                    <div className="kinds">
                      {group.kinds.map((kind) => (
                        <button key={kind} onClick={(e) => hold(kind, e)} aria-label={`Pôr ${CATALOG[kind]!.short}`}>
                          {PART_ICONS[kind]}
                          <span>{CATALOG[kind]!.short}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="panels">
          <button aria-pressed={panel === 'details'} onClick={() => toggle('details')}>
            <DetailsIcon /><span>{selection ? 'Detalhes' : `Circuito${problems ? ` (${problems})` : ''}`}</span>
          </button>
          <button aria-pressed={panel === 'feed'} onClick={() => toggle('feed')}><FeedIcon /><span>Diário</span></button>
        </div>
        <div className="actions">
          <button className="pen" aria-pressed={mode === 'pen'} onClick={() => { stage.current!.cancelPlacing(); setMode(mode === 'pen' ? 'select' : 'pen'); }} title="Desenhar"><PenIcon /><span>Desenhar</span></button>
          {client instanceof LocalClient
            ? <button className="solid" onClick={() => void play()} title={playing ? 'Parar' : 'Ver o Claude montar'}><PlayIcon /><span>{playing ? 'Parar' : 'Ver o Claude montar'}</span></button>
            : <button className="solid" onClick={() => setHelp(!help)} title="Conectar o Claude"><PlugIcon /><span>Conectar o Claude</span></button>}
        </div>
      </footer>

      <div className="toasts">
        {viewing && (
          <div className="viewing" role="status" data-glass="callout">
            <p>Olhando a versão de {dateOf(viewing.version.at)}{viewing.version.note && `: ${viewing.version.note}`}</p>
            <button className="solid" onClick={() => {
              client.call('restore_version', { version: viewing.version.id }).then(() => setViewing(undefined), (e: Error) => setError(e.message));
            }}>Restaurar</button>
            <button onClick={() => setViewing(undefined)}>Voltar</button>
          </div>
        )}
        {placing && (
          <p className="placing" role="status" data-glass="callout">
            {placing.fits ? `Clique para pôr ${CATALOG[placing.kind]!.short}. R gira, Esc cancela.` : 'Aí não cabe. Escolha outro lugar, R gira, Esc cancela.'}
          </p>
        )}
        {error && <p className="error" role="alert" data-glass="callout">{error}</p>}
        {help && <ConnectHelp close={() => setHelp(false)} />}
        {legend && !help && !placing && (
          <div className="legend" data-glass="bar" role="note" aria-label="Controles">
            <dl>{GESTURES.map(([what, how]) => <div key={what}><dt>{what}</dt><dd>{how}</dd></div>)}</dl>
            <button className="icon" onClick={() => showLegend(false)} aria-label="Fechar os controles"><CloseIcon /></button>
          </div>
        )}
      </div>
    </div>
  );
}
