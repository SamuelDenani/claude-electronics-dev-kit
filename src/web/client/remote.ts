import type { ReplayState, Screen, SimState, ToolResult } from '../../core/index.js';
import type { ServerMessage } from '../../server/protocol.js';
import type { Heard, KitClient, Snapshot } from './client.js';

/** Talks to the server over one WebSocket and reconnects by itself. */
export class RemoteClient implements KitClient {
  snapshot: Snapshot | undefined;
  live: Heard | undefined;
  sim: SimState | undefined;
  replay: ReplayState | undefined;
  private liveListeners = new Set<() => void>();
  private socket?: WebSocket;
  private listeners = new Set<() => void>();
  private pending = new Map<number, { resolve(r: ToolResult): void; reject(e: Error): void }>();
  private nextId = 1;
  private capture?: () => string;
  private screen?: Screen;

  constructor(private url: string) {
    this.connect();
  }

  private connect(): void {
    const socket = new WebSocket(this.url);
    this.socket = socket;
    // A restarted server has forgotten every tab.
    socket.onopen = () => this.screen && this.report(this.screen, false);
    socket.onmessage = (message) => this.receive(JSON.parse(String(message.data)) as ServerMessage);
    socket.onclose = () => {
      for (const p of this.pending.values()) p.reject(new Error('A conexão com o servidor caiu.'));
      this.pending.clear();
      if (this.snapshot) this.snapshot = { ...this.snapshot, link: 'lost' };
      this.emit();
      setTimeout(() => this.connect(), 1200);
    };
  }

  private receive(message: ServerMessage): void {
    if (message.type === 'state') {
      this.snapshot = { ...message.state, mode: 'live', link: 'open' };
      this.emit();
    } else if (message.type === 'live') {
      this.live = { state: message.live, offset: message.live.now - Date.now() };
      this.liveListeners.forEach((l) => l());
    } else if (message.type === 'sim') {
      this.sim = message.sim ?? undefined;
      this.liveListeners.forEach((l) => l());
    } else if (message.type === 'replay') {
      this.replay = message.replay ?? undefined;
      this.liveListeners.forEach((l) => l());
    } else if (message.type === 'result') {
      const waiting = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.ok) waiting?.resolve(message.result);
      else waiting?.reject(new Error(message.error));
    } else if (message.type === 'capture') {
      this.socket?.send(JSON.stringify({ type: 'captured', id: message.id, data: this.capture?.() ?? '' }));
    }
  }

  private emit(): void {
    this.listeners.forEach((l) => l());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeLive(listener: () => void): () => void {
    this.liveListeners.add(listener);
    return () => this.liveListeners.delete(listener);
  }

  call(tool: string, input: unknown = {}): Promise<ToolResult> {
    if (this.socket?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Sem conexão com o servidor.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket!.send(JSON.stringify({ type: 'call', id, tool, input }));
    });
  }

  report(screen: Screen, touched: boolean): void {
    this.screen = screen;
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: 'screen', screen, touched }));
  }

  setCapture(capture: () => string): void {
    this.capture = capture;
  }
}
