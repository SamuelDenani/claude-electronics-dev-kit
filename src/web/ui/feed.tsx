import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { citing, findTerminal, segments, type Actor, type KitEvent, type Workspace } from '../../core/index.js';

interface Props {
  ws: Workspace;
  /** A terminal picked in the scene: show only what cites it. */
  filter?: string;
  clear(): void;
  highlight(ref?: string, by?: Actor): void;
  focus(ref: string): void;
}

/** A part named long ago may be gone, and then its name is only a name. */
function onBench(ws: Workspace, ref: string): boolean {
  try {
    if (ref.includes('.')) findTerminal(ws, ref);
    return Object.hasOwn(ws.parts, ref.split('.')[0]!);
  } catch {
    return false;
  }
}

const who = (actor: Actor) => (actor === 'agent' ? 'Claude' : 'Você');

function when(at: string): string {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString('pt-BR', { hour: '2-digit', minute: '2-digit', ...(today ? {} : { day: '2-digit', month: '2-digit' }) });
}

function Cited({ ws, entry, highlight, focus }: Pick<Props, 'ws' | 'highlight' | 'focus'> & { entry: KitEvent }) {
  return segments(entry.summary).map((s, i) => {
    if (typeof s === 'string') return s;
    if (!onBench(ws, s.ref)) return s.text;
    const on = () => highlight(s.ref, entry.actor);
    const off = () => highlight();
    return (
      <a key={i} className="ref" href={`#${s.ref}`} onClick={(e) => { e.preventDefault(); focus(s.ref); }}
        onPointerEnter={on} onPointerLeave={off} onFocus={on} onBlur={off}>{s.text}</a>
    );
  });
}

export function Feed({ ws, filter, clear, highlight, focus }: Props) {
  const list = useRef<HTMLOListElement>(null);
  /** At the newest entry, so it follows. Someone reading further up is left alone. */
  const pinned = useRef(true);
  const [behind, setBehind] = useState(false);
  const picked = filter && onBench(ws, filter) ? filter : undefined;
  const entries = picked ? citing(ws.feed, picked) : ws.feed;
  const newest = entries.at(-1)?.seq;
  const label = picked && findTerminal(ws, picked).terminal.label;

  const stick = useCallback(() => {
    list.current!.scrollTop = list.current!.scrollHeight;
    pinned.current = true;
    setBehind(false);
  }, []);
  // A link that leaves the list under the mouse never says goodbye, so the light is put out here.
  useLayoutEffect(() => { stick(); highlight(); }, [picked]);
  useLayoutEffect(() => { if (pinned.current) stick(); else setBehind(true); }, [newest]);
  useEffect(() => {
    const observer = new ResizeObserver(() => { if (pinned.current) stick(); });
    observer.observe(list.current!);
    return () => observer.disconnect();
  }, [stick]);

  const scrolled = () => {
    const el = list.current!;
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    if (pinned.current) setBehind(false);
  };

  return (
    <section className="feed" data-glass="panel" aria-label="Diário da bancada">
      <header>
        <h2>{label ? `Sobre ${label}` : 'Diário'}</h2>
        {picked && <button onClick={clear}>Ver tudo</button>}
      </header>
      <ol ref={list} onScroll={scrolled} role="log" tabIndex={0}>
        {entries.map((e, i) => {
          const note = e.tool === 'add_note';
          const previous = entries[i - 1];
          return (
            <li key={e.seq} className={`by-${e.actor} ${note ? 'is-note' : ''}`}>
              {(note || previous?.actor !== e.actor || previous.tool === 'add_note') && (
                <small><b>{who(e.actor)}{note && ' anotou'}</b><time dateTime={e.at}>{when(e.at)}</time></small>
              )}
              <p><Cited ws={ws} entry={e} highlight={highlight} focus={focus} /></p>
            </li>
          );
        })}
        {!entries.length && <li><p>{label ? `Nada sobre ${label} ainda.` : 'Nada ainda.'}</p></li>}
      </ol>
      {behind && <button className="newest" onClick={stick}>Ir para o mais novo</button>}
    </section>
  );
}
