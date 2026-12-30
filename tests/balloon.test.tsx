import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Engine, POTENTIOMETER_SCRIPT, emptyWorkspace, playScript } from '../src/core/index.js';
import type { KitClient } from '../src/web/client/client.js';
import { Inspector } from '../src/web/ui/inspector.js';
import { Callout } from '../src/web/ui/overlay.js';

const client = { live: undefined, subscribeLive: () => () => {} } as unknown as KitClient;

const bench = async () => {
  const engine = new Engine(emptyWorkspace());
  await playScript((t, i, a) => engine.call(t, i, a), POTENTIOMETER_SCRIPT);
  return engine;
};

/** Presses the button with this class in an element tree, the way a click would. */
function press(node: ReactNode, className: string): void {
  const find = (n: ReactNode): ReactElement<{ onClick(): void }> | undefined => {
    if (Array.isArray(n)) return n.map(find).find(Boolean);
    if (!isValidElement<{ className?: string; children?: ReactNode }>(n)) return undefined;
    return n.props.className === className ? (n as ReactElement<{ onClick(): void }>) : find(n.props.children);
  };
  find(node)!.props.onClick();
}

describe('a balloon', () => {
  it('opens its pin in the details, which say who pointed, why, and how to close it', async () => {
    const engine = await bench();
    const ws = engine.workspace;
    const pointer = ws.pointers.find((p) => p.terminal === 'pot1.W')!;
    const open = vi.fn();
    press(Callout({ ws, pointer, compact: false, open, close: vi.fn() }), 'open');
    expect(open).toHaveBeenCalledWith('pot1.W');

    const details = renderToStaticMarkup(<Inspector client={client} ws={ws} selection={{ type: 'terminal', id: open.mock.calls[0]![0] }} select={vi.fn()} run={vi.fn()} />);
    expect(details).toContain('Claude apontou este pino');
    expect(details).toContain('O meio vai no A0');
    expect(details).toContain('Fechar balão');
  });

  it('closes alone, through the engine, and leaves the others', async () => {
    const engine = await bench();
    const ws = engine.workspace;
    const close = vi.fn((terminal: string) => void engine.call('clear_pointers', { terminal }, 'human'));
    press(Callout({ ws, pointer: ws.pointers[0]!, compact: false, open: vi.fn(), close }), 'close');
    await engine.call('get_workspace', {}, 'human');
    expect(engine.workspace.pointers.map((p) => p.terminal)).toEqual(['pot1.W']);
  });

  it('stays when the person follows a connection elsewhere', async () => {
    const engine = await bench();
    await engine.call('trace_net', { terminal: 'board1.D1' }, 'human');
    expect(engine.workspace.pointers.map((p) => p.id)).toEqual(['agent:board1.A0', 'agent:pot1.W', 'human:board1.D1']);
  });
});
