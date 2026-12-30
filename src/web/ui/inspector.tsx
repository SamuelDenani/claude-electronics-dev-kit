import { buildNets, checkCircuit, defOf, findTerminal, isUnbuilt, pinStatusOf, terminalIndex, type PinStatus, type Workspace } from '../../core/index.js';
import type { KitClient } from '../client/client.js';
import type { Selection } from '../scene/stage.js';
import { CloseIcon } from './icons.js';
import { DeviceSection, ModeSection, PinLive } from './live.js';

interface Props {
  client: KitClient;
  ws: Workspace;
  selection?: Selection;
  select(selection?: Selection): void;
  run(tool: string, input?: unknown): void;
}

const STATUS: Record<PinStatus, string> = {
  source: 'A posição vem de pinagem publicada. Ninguém conferiu na sua placa ainda.',
  seen: 'Esse rótulo foi lido na foto da sua placa. A posição ainda não foi conferida.',
  verified: 'Você conferiu este pino na sua placa.',
  mismatch: 'Na sua placa este pino é diferente. Não ligue nada aqui.',
};

const nameOf = (ws: Workspace, ref: string) => {
  const { part, terminal } = findTerminal(ws, ref);
  return `${terminal.label}, ${part.label}`;
};

/** A hole says little by itself, so name the leg that shares its row. */
const reaches = (ws: Workspace, ref: string) => {
  const { part, terminal } = findTerminal(ws, ref);
  if (part.kind !== 'breadboard-400') return nameOf(ws, ref);
  const strip = defOf(part).internalNets.find((net) => net.includes(terminal.id)) ?? [];
  for (const other of Object.values(ws.parts)) {
    for (const [leg, hole] of Object.entries(other.mount?.holes ?? {})) {
      if (hole.startsWith(`${part.id}.`) && strip.includes(hole.slice(part.id.length + 1))) return `${terminal.label}, ${findTerminal(ws, `${other.id}.${leg}`).terminal.label}`;
    }
  }
  return `furo ${terminal.label}`;
};

function Header({ title, sub, close }: { title: string; sub?: string; close?: () => void }) {
  return (
    <header>
      <div>
        <h2>{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
      {close && <button className="icon" onClick={close} aria-label="Fechar"><CloseIcon /></button>}
    </header>
  );
}

function Pin({ client, ws, id, select, run }: Props & { id: string }) {
  const { part, terminal } = findTerminal(ws, id);
  const status = pinStatusOf(ws, id, terminal.status);
  const index = terminalIndex(ws);
  const joined = buildNets(ws).netOf(id).terminals.filter((ref) => {
    const hit = index.get(ref)!;
    return ref !== id && hit.terminal.role !== 'hole' && hit.partId !== part.id;
  });
  const onBoard = part.kind === 'nodemcu-v3';
  return (
    <>
      <Header title={terminal.label} sub={onBoard ? terminal.gpio ?? 'Alimentação e controle' : part.label} close={() => select(undefined)} />
      {ws.pointers.filter((p) => p.terminal === id).map((p) => (
        <section key={p.id} className={`balloon by-${p.by}`}>
          <h3>{p.by === 'agent' ? 'Claude apontou este pino' : 'Você apontou este pino'}</h3>
          {p.message && <p>{p.message}</p>}
          <div className="row"><button onClick={() => run('clear_pointers', { terminal: id })}>Fechar balão</button></div>
        </section>
      ))}
      <PinLive client={client} ws={ws} terminal={id} />
      {terminal.detail && <p className="lead">{terminal.detail}</p>}
      {terminal.warning && <p className="warning">{terminal.warning}</p>}
      {joined.length > 0 && (
        <section>
          <h3>Ligado em</h3>
          <ul className="links">
            {joined.map((ref) => <li key={ref}><button onClick={() => select({ type: 'terminal', id: ref })}>{nameOf(ws, ref)}</button></li>)}
          </ul>
        </section>
      )}
      {status && (
        <section className={`status is-${status}`}>
          <h3>{status === 'verified' ? 'Conferido' : status === 'mismatch' ? 'Diferente' : 'Falta conferir'}</h3>
          <p>{status === 'source' && !onBoard ? 'Ninguém conferiu isto na peça real ainda.' : STATUS[status]}</p>
          <div className="row">
            {status !== 'verified' && <button className="solid" onClick={() => run('set_pin_status', { terminal: id, status: 'verified' })}>Conferi na placa</button>}
            {status !== 'mismatch' && <button onClick={() => run('set_pin_status', { terminal: id, status: 'mismatch' })}>É diferente</button>}
            {(status === 'verified' || status === 'mismatch') && <button onClick={() => run('set_pin_status', { terminal: id, status: 'source' })}>Voltar</button>}
          </div>
        </section>
      )}
      <div className="row">
        <button onClick={() => run('trace_net', { terminal: id })}>Seguir a ligação</button>
        <button onClick={() => run('set_view', { view: 'focus', target: id })}>Ver de perto</button>
      </div>
    </>
  );
}

function PartDetails({ client, ws, id, select, run }: Props & { id: string }) {
  const part = ws.parts[id]!;
  const def = defOf(part);
  const next = ((part.rotation + 90) % 360) as 0 | 90 | 180 | 270;
  return (
    <>
      <Header title={part.label} sub={def.name === part.label ? undefined : def.name} close={() => select(undefined)} />
      {isUnbuilt(ws, part) && <p className="warning">Ainda não montado. Depois de montar, confira cada pino.</p>}
      {def.confidence && <p className="lead">{def.confidence}</p>}
      <p className="lead">{part.mount ? 'Encaixada na protoboard. Arraste para outro furo.' : 'Arraste para mover. Os fios vão junto.'}</p>
      {part.kind === 'nodemcu-v3' && <DeviceSection key={id} client={client} ws={ws} part={id} run={run} />}
      {part.kind !== 'breadboard-400' && (
        <section>
          <h3>Pinos</h3>
          <ul className="pins">
            {def.terminals.map((t) => <li key={t.id}><button onClick={() => select({ type: 'terminal', id: `${id}.${t.id}` })}>{t.label}</button></li>)}
          </ul>
        </section>
      )}
      <div className="row">
        <button onClick={() => run('move_part', { part: id, rotation: next })}>Girar</button>
        <button onClick={() => run('set_view', { view: 'focus', target: id })}>Ver de perto</button>
        <button onClick={() => run('remove_part', { part: id })}>Tirar</button>
      </div>
    </>
  );
}

function WireDetails({ ws, id, select, run }: Props & { id: string }) {
  const wire = ws.wires[id]!;
  return (
    <>
      <Header title="Fio" sub={wire.by === 'agent' ? 'Ligado pelo Claude' : 'Ligado por você'} close={() => select(undefined)} />
      <ul className="links ends">
        {[wire.from, wire.to].map((ref) => <li key={ref}><button onClick={() => select({ type: 'terminal', id: ref })}><i style={{ background: wire.color }} />{nameOf(ws, ref)}</button></li>)}
      </ul>
      <div className="row"><button onClick={() => run('disconnect', { wire: id })}>Tirar o fio</button></div>
    </>
  );
}

function Circuit({ client, ws, select, run }: Props) {
  const findings = checkCircuit(ws);
  const wires = Object.values(ws.wires);
  const problems = findings.filter((f) => f.severity !== 'info');
  const sub = !wires.length ? 'Arraste de um pino até outro para ligar um fio' : problems.length ? undefined : 'Nenhum erro conhecido';
  return (
    <>
      <Header title="Circuito" sub={sub} />
      <ModeSection client={client} run={run} />
      {findings.length > 0 && (
        <ul className="findings">
          {findings.map((f) => (
            <li key={f.rule + f.terminals.join()} className={`is-${f.severity}`}>
              <button onClick={() => run('point_at', { targets: f.terminals.slice(0, 6).map((terminal) => ({ terminal })) })}>{f.message}</button>
            </li>
          ))}
        </ul>
      )}
      {ws.pointers.length > 0 && (
        <div className="row"><button onClick={() => run('clear_pointers')}>{ws.pointers.length === 1 ? 'Fechar o balão' : `Fechar os ${ws.pointers.length} balões`}</button></div>
      )}
      {wires.length > 0 && (
        <section>
          <h3>{wires.length === 1 ? '1 fio' : `${wires.length} fios`}</h3>
          <ul className="wires">
            {wires.map((w) => (
              <li key={w.id}>
                <button onClick={() => select({ type: 'wire', id: w.id })}>
                  <i style={{ background: w.color }} />
                  <span>{findTerminal(ws, w.from).terminal.label}</span>
                  <span className="to">{reaches(ws, w.to)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function Inspector(props: Props) {
  const { ws, selection } = props;
  const valid = selection && (selection.type === 'wire' ? ws.wires[selection.id] : ws.parts[selection.id.split('.')[0]!]);
  return (
    <aside className={`inspector ${valid ? 'is-open' : ''}`} data-glass="panel" aria-label="Detalhes">
      {!valid ? <Circuit {...props} />
        : selection.type === 'terminal' ? <Pin {...props} id={selection.id} />
          : selection.type === 'part' ? <PartDetails {...props} id={selection.id} />
            : <WireDetails {...props} id={selection.id} />}
    </aside>
  );
}
