/**
 * A board that does not exist: the real firmware core, as WebAssembly, on a test broker. It does what the shell of
 * a board would do, with the pins read from whoever calls `pin`.
 */
import mqtt, { type MqttClient } from 'mqtt';
import { loadFirmware, type Effect, type Firmware } from '../src/core/index.js';

export class FakeBoard {
  /** How many of the next events never leave, as when the network eats them. */
  lose = 0;
  private constructor(private firmware: Firmware, private client: MqttClient, private since: number, private timer: ReturnType<typeof setInterval>) {}

  /** `readings` is what the inputs read when the board turns on. */
  static async start(wasm: Uint8Array, url: string, readings: Record<string, number> = {}): Promise<FakeBoard> {
    const firmware = await loadFirmware(wasm);
    const { id } = firmware.info;
    const availability = `home/${id}/availability`;
    const client = mqtt.connect(url, { reconnectPeriod: 0, will: { topic: availability, payload: Buffer.from('offline'), qos: 1, retain: true } });
    await new Promise<void>((resolve, reject) => { client.once('connect', () => resolve()); client.once('error', reject); });
    const since = Date.now();
    let board: FakeBoard;
    client.on('message', (topic, payload, packet) => board.apply(firmware.message(topic, payload.toString(), packet.retain, board.now())));
    await client.subscribeAsync(`ew/${id}/watch`);
    board = new FakeBoard(firmware, client, since, setInterval(() => board.apply(firmware.tick(board.now())), 50));
    board.apply(firmware.boot(undefined, 0));
    for (const [name, value] of Object.entries(readings)) board.pin(name, value);
    client.publish(availability, 'online', { qos: 1, retain: true });
    board.apply(firmware.link(true, board.now()));
    return board;
  }

  private now(): number {
    return Date.now() - this.since;
  }

  private apply(effects: Effect[]): void {
    for (const effect of effects) {
      if (effect.type !== 'publish') continue;
      if (this.lose && effect.topic.endsWith('/event')) {
        this.lose--;
        continue;
      }
      this.client.publish(effect.topic, effect.payload, { qos: effect.qos as 0 | 1, retain: effect.retain });
    }
  }

  pin(name: string, value: number): void {
    this.apply(this.firmware.pin(name, value, this.now()));
  }

  /** The power is cut: the board says nothing, and the broker says its last will. */
  unplug(): void {
    clearInterval(this.timer);
    this.client.stream.destroy();
    this.client.end(true);
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.client.endAsync();
  }
}
