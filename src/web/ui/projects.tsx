import { useEffect, useState, type FormEvent } from 'react';
import type { Shelf, VersionInfo, Workspace } from '../../core/index.js';
import type { KitClient, Snapshot } from '../client/client.js';
import { TrashIcon } from './icons.js';

/** An old version on screen, to look at. */
export interface Viewing {
  project: string;
  version: VersionInfo;
  ws: Workspace;
}

export const dateOf = (at: string) => new Date(at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const NAMING = {
  create_project: { label: 'Novo', placeholder: 'Nome do projeto novo' },
  save_project_as: { label: 'Salvar como', placeholder: 'Salvar a bancada com o nome' },
  rename_project: { label: 'Renomear', placeholder: 'Novo nome' },
} as const;

interface Props {
  client: KitClient;
  project: NonNullable<Snapshot['project']>;
  close(): void;
  look(viewing: Viewing): void;
  /** Redraws the glass under the menu after it changes size. */
  wake(): void;
}

export function ProjectsMenu({ client, project, close, look, wake }: Props) {
  const [shelf, setShelf] = useState<Shelf>();
  const [tab, setTab] = useState<'projects' | 'versions'>('projects');
  const [naming, setNaming] = useState<{ tool: keyof typeof NAMING; name: string }>();
  const [deleting, setDeleting] = useState<string>();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string>();

  /** Runs one action and says in the menu why it did not work. */
  const act = (tool: string, input: unknown, then?: (data: unknown) => void) => {
    setError(undefined);
    client.call(tool, input).then((result) => then?.(result.data), (e: Error & { human?: string }) => setError(e.human ?? e.message));
  };
  useEffect(() => act('list_projects', {}, (data) => setShelf(data as Shelf)), [project.revision]);
  useEffect(() => wake());

  const submitName = (e: FormEvent) => {
    e.preventDefault();
    // Renaming stays on the menu; the other two land on another project.
    act(naming!.tool, { name: naming!.name }, () => (naming!.tool === 'rename_project' ? setNaming(undefined) : close()));
  };
  const saveVersion = (e: FormEvent) => {
    e.preventDefault();
    act('save_version', { note }, () => setNote(''));
  };

  return (
    <div className="projects" data-glass="panel" role="dialog" aria-label="Projetos e versões">
      <div className="segments">
        <button aria-pressed={tab === 'projects'} onClick={() => setTab('projects')}>Projetos</button>
        <button aria-pressed={tab === 'versions'} onClick={() => setTab('versions')}>Versões</button>
      </div>
      {error && <p className="failed" role="alert">{error}</p>}

      {tab === 'projects' && shelf && (
        <>
          <ul>
            {shelf.projects.map((p) => (
              <li key={p.id}>
                {deleting === p.id ? (
                  <>
                    <p>Apagar “{p.name}”? Ele vai para a lixeira.</p>
                    <button className="solid" onClick={() => act('delete_project', { project: p.id }, () => setDeleting(undefined))}>Apagar</button>
                    <button onClick={() => setDeleting(undefined)}>Cancelar</button>
                  </>
                ) : (
                  <>
                    <button className="name" aria-pressed={p.id === project.id} disabled={p.broken}
                      onClick={() => (p.id === project.id ? close() : act('open_project', { project: p.id }, close))}>
                      {p.name}
                      {p.broken && <small>Arquivo danificado</small>}
                    </button>
                    <button className="icon" onClick={() => setDeleting(p.id)} aria-label={`Apagar ${p.name}`} title="Apagar"><TrashIcon /></button>
                  </>
                )}
              </li>
            ))}
          </ul>
          {naming ? (
            <form onSubmit={submitName}>
              <input autoFocus required maxLength={60} value={naming.name} placeholder={NAMING[naming.tool].placeholder} aria-label={NAMING[naming.tool].placeholder}
                onChange={(e) => setNaming({ ...naming, name: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Escape') setNaming(undefined); }} />
              <button className="solid" type="submit">{NAMING[naming.tool].label}</button>
              <button type="button" onClick={() => setNaming(undefined)}>Cancelar</button>
            </form>
          ) : (
            <div className="row">
              {(Object.keys(NAMING) as (keyof typeof NAMING)[]).map((tool) => (
                <button key={tool} onClick={() => setNaming({ tool, name: tool === 'rename_project' ? project.name : '' })}>{NAMING[tool].label}</button>
              ))}
              <button onClick={() => act('duplicate_project', {})}>Duplicar</button>
            </div>
          )}
          {shelf.trash.length > 0 && (
            <details onToggle={wake}>
              <summary>Lixeira ({shelf.trash.length})</summary>
              <ul>
                {shelf.trash.map((p) => (
                  <li key={p.id}>
                    <span className="name">{p.name}</span>
                    <button onClick={() => act('restore_project', { project: p.id })}>Recuperar</button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {tab === 'versions' && shelf && (
        <>
          <form onSubmit={saveVersion}>
            <input value={note} maxLength={160} placeholder="Nota (opcional)" aria-label="Nota da versão" onChange={(e) => setNote(e.target.value)} />
            <button className="solid" type="submit">Salvar versão</button>
          </form>
          <ul>
            {shelf.versions.map((v) => (
              <li key={v.id}>
                <span className="name">
                  {v.broken ? 'Arquivo danificado' : dateOf(v.at)}
                  {v.note && <small>{v.note}</small>}
                </span>
                {!v.broken && (
                  <>
                    <button onClick={() => act('view_version', { version: v.id }, (data) => {
                      const { version, workspace } = data as { version: VersionInfo; workspace: Workspace };
                      look({ project: project.id, version, ws: workspace });
                      close();
                    })}>Olhar</button>
                    <button onClick={() => act('restore_version', { version: v.id }, close)}>Restaurar</button>
                  </>
                )}
              </li>
            ))}
          </ul>
          {!shelf.versions.length && <p className="empty">Nenhuma versão ainda. “Salvar versão” guarda o projeto como está agora.</p>}
        </>
      )}
    </div>
  );
}
