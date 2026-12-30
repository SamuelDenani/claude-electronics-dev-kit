import { randomBytes } from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';
import { LiveTracker, type DeviceEvent, type LiveDevice, type LiveState } from '../core/index.js';

export interface BrokerOptions {
  url: string;
  username?: string;
  password?: string;
}

const WATCH_EVERY_MS = 10_000;
const LEASE_S = 30;
/** How long `fresh` waits for a board that was just asked to speak. */
const ANSWER_MS = 1500;

/**
 * The server's ear on the broker. It reads what boards say and writes only `ew/<id>/watch`: it never commands
 * a board.
 */
export class Mirror {
  private client: MqttClient;
  private tracker: LiveTracker;
  private broker: LiveState['broker'] = 'connecting';
  private watched = new Set<string>();
  private timer: ReturnType<typeof setInterval>;
  private listeners = new Set<() => void>();
  private lastError = '';

  constructor(options: BrokerOptions, onEvent?: (device: LiveDevice, event: DeviceEvent, at: number) => void) {
    this.tracker = new LiveTracker(onEvent);
    this.client = mqtt.connect(options.url, {
      username: options.username, password: options.password, clientId: `electrowright-${randomBytes(4).toString('hex')}`,
      reconnectPeriod: 2000, resubscribe: false, queueQoSZero: false,
    });
    this.client.on('connect', () => {
      this.broker = 'up';
      this.lastError = '';
      this.client.subscribe(['ew/+/hello', 'ew/+/event', 'home/+/availability'], { qos: 1 });
      this.client.subscribe('ew/+/live', { qos: 0 });
      for (const id of this.watched) this.ask(id);
      this.changed();
    });
    this.client.on('close', () => {
      if (this.broker === 'down') return;
      this.broker = 'down';
      this.changed();
    });
    // The message never carries the password, and each different one is told once.
    this.client.on('error', (error) => {
      if (error.message === this.lastError) return;
      this.lastError = error.message;
      console.error(`Broker: ${error.message}`);
    });
    this.client.on('message', (topic, payload, packet) => {
      if (!this.tracker.receive(topic, payload, packet.retain, Date.now())) return;
      // A board that just connected does not know anyone is looking.
      const [, id = ''] = /^ew\/([^/]+)\/hello$/.exec(topic) ?? [];
      if (this.watched.has(id)) this.ask(id);
      this.changed();
    });
    this.timer = setInterval(() => { for (const id of this.watched) this.ask(id); }, WATCH_EVERY_MS);
  }

  private ask(id: string): void {
    if (this.client.connected) this.client.publish(`ew/${id}/watch`, JSON.stringify({ lease_s: LEASE_S }), { qos: 0, retain: false });
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The boards someone is looking at. The others are left to their own pace. */
  watch(ids: string[]): void {
    const fresh = ids.filter((id) => !this.watched.has(id));
    this.watched = new Set(ids);
    for (const id of fresh) this.ask(id);
  }

  /** The state, after giving boards that had not been heard lately a moment to answer. */
  async fresh(ids: string[]): Promise<LiveState> {
    const start = Date.now();
    const quiet = this.state().devices.filter((d) => ids.includes(d.id) && d.status === 'ok' && d.online !== false
      && (d.heardAt === undefined || start - d.heardAt > WATCH_EVERY_MS)).map((d) => d.id);
    if (quiet.length && this.client.connected) {
      for (const id of quiet) this.ask(id);
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); stop(); resolve(); };
        const timer = setTimeout(done, ANSWER_MS);
        const stop = this.subscribe(() => {
          const { devices } = this.state();
          if (quiet.every((id) => (devices.find((d) => d.id === id)?.heardAt ?? 0) >= start)) done();
        });
      });
    }
    return this.state();
  }

  state(): LiveState {
    return this.tracker.state(this.broker, Date.now());
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    this.listeners.clear();
    await this.client.endAsync(true);
  }
}
