import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { EXAMPLES, buildDevice } from '../scripts/firmware.mjs';
import { loadFirmware, parseMessage, type Effect, type Firmware, type Saved } from '../src/core/index.js';

const out = mkdtempSync(join(tmpdir(), 'ew-'));
const fixtures = fileURLToPath(new URL('firmware/', import.meta.url));
let lamp: Awaited<ReturnType<typeof buildDevice>>;
let desk: typeof lamp;
let pot: typeof lamp;
let doorbell: typeof lamp;

beforeAll(async () => {
  [lamp, desk, pot, doorbell] = await Promise.all([
    buildDevice(join(EXAMPLES, 'led-button'), out),
    buildDevice(join(fixtures, 'desk-lamp'), out, { host: false }),
    buildDevice(join(fixtures, 'plant-pot'), out, { host: false }),
    buildDevice(join(fixtures, 'doorbell'), out, { host: false }),
  ]);
}, 300_000);

const load = (built: { wasm: string }) => loadFirmware(readFileSync(built.wasm));

const number = (value: number) => {
  const size = Math.round(Math.abs(value) * 1000) / 1000;
  return String(value < 0 && size ? -size : size);
};
const printed = (effect: Effect) =>
  effect.type === 'set' ? `set ${effect.pin} ${number(effect.value)}`
    : effect.type === 'publish' ? `publish ${effect.topic} ${effect.qos} ${effect.retain ? 1 : 0} ${effect.payload}`
      : `save ${effect.saved.boot} ${Buffer.from(effect.saved.data).toString('hex')}`;

/** The script of shells/host.h, answered by the WebAssembly build. */
function replay(device: Firmware, script: string[]): string[] {
  let flash: Saved | undefined;
  return script.flatMap((line) => {
    const [call, a = '', b = '', c = '', ...rest] = line.split(' ');
    const effects = call === 'boot' ? device.boot(Number(a) ? { boot: Number(a), data: flash?.data ?? new Uint8Array() } : flash, Number(b))
      : call === 'pin' ? device.pin(a, Number(b), Number(c))
        : call === 'command' ? device.command(a, b, Number(c))
          : call === 'link' ? device.link(a === 'up', Number(b))
            : call === 'message' ? device.message(a, rest.join(' '), b === '1', Number(c))
              : device.tick(Number(a));
    for (const effect of effects) if (effect.type === 'save') flash = effect.saved;
    return effects.map(printed);
  });
}

const watch = (at: number, id = 'led-button') => `message ew/${id}/watch 0 ${at} {"lease_s":30}`;

/** A press that bounces, a command, an outage, a reboot that remembers the LED. */
const SCRIPT = [
  'boot 0 10', 'pin D2 0 12', 'link up 500',
  'pin D2 1 1000', 'pin D2 0 1005', 'pin D2 1 1010', 'tick 1020', 'tick 1045', 'pin D2 0 1200', 'tick 1300',
  'command led off 2000', 'command led on 2100', 'command other 1 2200',
  watch(2300), 'tick 2400',
  'link down 3000', 'pin D2 1 3100', 'tick 3200', 'pin D2 0 3300', 'tick 3400', 'link up 9000',
  'boot 0 40', 'pin D2 0 41', 'link up 60', 'tick 100000',
];

describe('the LED and button example', () => {
  it('builds for this computer and for WebAssembly, and both answer the same script the same way', async () => {
    const native = execFileSync(lamp.program!, { input: `${SCRIPT.join('\n')}\n` }).toString().trimEnd().split('\n');
    expect(replay(await load(lamp), SCRIPT)).toEqual(native);
    expect(native.length).toBeGreaterThan(30);
  });

  it('asks for nothing from its host', () => {
    expect(WebAssembly.Module.imports(new WebAssembly.Module(readFileSync(lamp.wasm)))).toEqual([]);
  });

  it('turns the LED on and off with the button, not with its bounces', async () => {
    const device = await load(lamp);
    const sets = (effects: Effect[]) => effects.filter((e) => e.type === 'set').map(printed);
    expect(sets(device.boot(undefined, 0))).toEqual(['set D1 0']);
    device.pin('D2', 0, 0);
    const press = (at: number) => [
      ...device.pin('D2', 1, at), ...device.pin('D2', 0, at + 3), ...device.pin('D2', 1, at + 6),
      ...device.tick(at + 20), ...device.tick(at + 40),
      ...device.pin('D2', 0, at + 100), ...device.tick(at + 140),
    ];
    expect(sets(press(1000))).toEqual(['set D1 1']);
    expect(sets(press(2000))).toEqual(['set D1 0']);
  });

  it('comes back after a power cut with the LED as it was', async () => {
    const device = await load(lamp);
    device.boot(undefined, 0);
    const saved = device.command('led', 'on', 5).find((e) => e.type === 'save')!;
    const again = await load(lamp);
    expect(again.boot(saved.type === 'save' ? saved.saved : undefined, 0).map(printed)).toEqual(['set D1 1', 'save 2 01']);
  });

  it('keeps running when the clock wraps around', async () => {
    const device = await load(lamp);
    const start = 2 ** 32 - 20;
    device.boot(undefined, start);
    device.pin('D2', 1, start);
    expect(device.tick((start + 40) >>> 0).map(printed)).toContain('set D1 1');
  });
});

type Example = { topic: string; payload: Record<string, unknown> };
const example = (name: string, folder = 'valid') =>
  JSON.parse(readFileSync(new URL(`../protocol/examples/${folder}/${name}.json`, import.meta.url), 'utf8')) as Example;

const published = (effects: Effect[]) => effects.flatMap((e) => (e.type === 'publish' ? [e] : []));
/** Everything a device publishes has to get past the bench's own reader. */
function messages(effects: Effect[]) {
  return published(effects).map((e) => {
    const parsed = parseMessage(e.topic, new TextEncoder().encode(e.payload));
    if (!parsed.ok) throw new Error(`${parsed.error}: ${e.payload}`);
    return { ...e, body: JSON.parse(e.payload) as Record<string, unknown> };
  });
}
/** The same message as the example's, down to the last field. */
function expectExample(effects: Effect[], name: string) {
  const wanted = example(name);
  const sent = messages(effects).find((m) => m.topic === wanted.topic && m.body.seq === wanted.payload.seq);
  expect(sent?.body, name).toEqual(wanted.payload);
  return sent!;
}

/** Events 0 to 840: the boot, the link, the lamp's state and the wall switch going on and off. */
async function busyLamp() {
  const device = await load(desk);
  const all: Effect[] = [...device.boot({ boot: 16, data: new Uint8Array() }, 0), ...device.link(true, 1)];
  // Boot 0, link 1, lamp 2; each change of the switch is two events, the switch and the lamp.
  for (let i = 0; i < 419; i++) all.push(...device.pin('D2', i % 2 ? 0 : 1, 100 + i * 100));
  return { device, all };
}

describe('the messages the core writes', () => {
  it('are the hello, the boot and the live of the examples', async () => {
    const device = await load(desk);
    const effects = [...device.boot({ boot: 16, data: new Uint8Array() }, 0), ...device.pin('D2', 0, 0), ...device.pin('A0', 300, 0), ...device.link(true, 1)];
    const hello = messages(effects)[0]!;
    expect(hello).toMatchObject({ topic: example('hello').topic, qos: 1, retain: true });
    expect(hello.body).toEqual(example('hello').payload);
    expect(messages(effects).slice(1).every((m) => m.topic === 'ew/desk-lamp/event' && m.qos === 1 && !m.retain)).toBe(true);

    device.message('ew/desk-lamp/watch', JSON.stringify(example('watch').payload), false, 91200);
    const live = messages(device.pin('A0', 512, 91300)).find((m) => m.topic === 'ew/desk-lamp/live')!;
    expect(live).toMatchObject({ qos: 0, retain: false, body: example('live').payload });

    const other = await load(desk);
    expectExample([...other.boot({ boot: 17, data: new Uint8Array() }, 850), ...other.link(true, 900)], 'event-boot');
  });

  it('are the pin, command and link events of the examples', async () => {
    const { device, all } = await busyLamp();
    all.push(...device.pin('D2', 0, 91234));
    expectExample(all, 'event-pin');
    expectExample(device.command('brightness', '2', 91250), 'event-command');

    const second = await busyLamp();
    second.device.pin('D2', 0, 91234);
    // With the link down nothing goes out. The event waits, with the time it happened.
    expect(published(second.device.link(false, 91250))).toEqual([]);
    expectExample(second.device.link(true, 99000), 'event-link');
  });

  it('are the hello and the decimal reading of the other example device', async () => {
    const device = await load(pot);
    const effects = [...device.boot({ boot: 2, data: new Uint8Array() }, 0), ...device.link(true, 0), ...device.pin('A0', 40, 0)];
    const reader = parseMessage(example('hello-extra-field').topic, new TextEncoder().encode(JSON.stringify(example('hello-extra-field').payload)));
    expect(messages(effects)[0]!.body).toEqual(reader.ok && reader.message.type === 'hello' && reader.message.body);
    for (let at = 60000; at < 600000; at += 60000) device.tick(at);
    device.pin('A0', 41.5, 599000);
    expectExample(device.tick(600000), 'event-pin-decimal');
  });

  it('take the text of a command as it is safe to send', async () => {
    const device = await load(lamp);
    device.boot(undefined, 0);
    device.link(true, 1);
    const [event] = messages(device.command('say "hi"\\', `é${'x'.repeat(100)}`, 2));
    expect(event!.body).toMatchObject({ type: 'command', name: 'say "hi"\\', value: `??${'x'.repeat(62)}` });
  });
});

describe('the watch of the bench', () => {
  const looked = async (payload: string, retained = false, topic = 'ew/desk-lamp/watch') => {
    const device = await load(desk);
    device.boot(undefined, 0);
    device.link(true, 1);
    device.pin('A0', 1, 2);
    device.message(topic, payload, retained, 1000);
    return published(device.pin('A0', 2, 1200)).some((e) => e.topic.endsWith('/live'));
  };
  const read = (payload: string) => parseMessage('ew/desk-lamp/watch', new TextEncoder().encode(payload)).ok;

  it('is judged by the core as the bench reads it', async () => {
    const payloads = [
      JSON.stringify(example('watch').payload), JSON.stringify(example('watch-lease-out-of-range', 'invalid').payload),
      '{"lease_s":1}', '{"lease_s":0}', '{"lease_s":30.0}', '{"lease_s":3e1}', '{"lease_s":1.5}', '{"lease_s":-1}', '{"lease_s":"30"}',
      '{"lease_s":030}', '{"lease_s":+30}', '{}', '[]', '30', '', '{"lease_s":30', '{"lease_s":30}x', '{"lease_s":30,}',
      ' { "lease_s" : 30 } ', '{"lease_s":5,"extra":{"a":[1,"}",true,null,-2.5e-3]},"b":"\\u00e9\\n"}',
      '{"lease_s":30,"lease_s":"x"}', '{"lease_s":"x","lease_s":30}', `{"lease_s":30,"pad":"${'x'.repeat(1100)}"}`,
    ];
    const core = await Promise.all(payloads.map(async (p) => [p, await looked(p)]));
    expect(core).toEqual(payloads.map((p) => [p, read(p)]));
  });

  it('ignores a retained one and one for another device', async () => {
    expect(await looked('{"lease_s":30}', true)).toBe(false);
    expect(await looked('{"lease_s":30}', false, 'ew/plant-pot/watch')).toBe(false);
  });

  it('runs out, and no more than ten lives go in a second', async () => {
    const device = await load(desk);
    device.boot(undefined, 0);
    device.link(true, 1);
    const live = (effects: Parameters<typeof published>[0]) => published(effects).filter((e) => e.topic.endsWith('/live')).length;
    let lives = live(device.message('ew/desk-lamp/watch', '{"lease_s":2}', false, 1000));
    for (let at = 1000; at < 5000; at += 10) lives += live(device.pin('A0', at, at));
    expect(lives).toBe(20);
  });

  it('tells every pin when someone starts looking and then every 10 s, so a quiet board is not taken for gone', async () => {
    const device = await load(desk);
    device.boot(undefined, 0);
    device.pin('D2', 1, 1);
    device.pin('A0', 40, 1);
    device.link(true, 2);
    const samples = (effects: Parameters<typeof published>[0]) => messages(effects).filter((m) => m.topic === 'ew/desk-lamp/live')
      .map((m) => (m.body as { samples: { pin: string; value: number }[] }).samples);
    const all = [{ pin: 'D1', value: 1 }, { pin: 'D2', value: 1 }, { pin: 'A0', value: 40 }];
    const renew = (at: number) => device.message('ew/desk-lamp/watch', '{"lease_s":30}', false, at);
    expect(samples(renew(1000))).toEqual([all]);
    expect(samples(device.tick(10_900))).toEqual([]);
    expect(samples(device.tick(11_000))).toEqual([all]);
    renew(12_000);
    expect(samples(device.tick(21_000))).toEqual([all]);
    // Nobody renews: the beat stops with the lease.
    expect(samples(device.tick(45_000))).toEqual([]);
  });
});

describe('the reading behind a decision', () => {
  it('is told before the output it moved, even between two samples', async () => {
    const porch = await buildDevice(join(fixtures, 'porch-light'), out, { host: false });
    const device = await load(porch);
    device.boot(undefined, 0);
    device.link(true, 1);
    device.pin('A0', 392, 1000);
    // Less than a second later, so by itself this reading would wait.
    const told = messages(device.pin('A0', 250, 1005)).map((m) => [m.body.t, m.body.pin, m.body.value]);
    expect(told).toEqual([[1005, 'A0', 250], [1005, 'D5', 1]]);
    // One that moves nothing still waits.
    expect(messages(device.pin('A0', 270, 1010))).toEqual([]);
  }, 60_000);
});

describe('a long outage', () => {
  it('loses samples before the button, and shows the loss as a gap', async () => {
    const device = await load(desk);
    device.boot(undefined, 0);
    for (let i = 0; i < 10; i++) device.pin('D2', i % 2 ? 0 : 1, i + 1);
    for (let i = 1; i <= 100; i++) device.pin('A0', i * 100, i * 2000);
    const events = messages(device.link(true, 300_000)).filter((m) => m.topic.endsWith('/event'));
    const seqs = events.map((m) => m.body.seq as number);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(seqs.some((seq, i) => i && seq !== seqs[i - 1]! + 1)).toBe(true);
    // Every press and every turn of the lamp is still there.
    expect(events.filter((m) => m.body.pin === 'D2' && (m.body.t as number) <= 10)).toHaveLength(10);
    expect(events.filter((m) => m.body.pin === 'D1' && (m.body.t as number) <= 10)).toHaveLength(10);
  });

  it('keeps the pins ahead of the telling', async () => {
    const device = await load(desk);
    device.boot(undefined, 0);
    device.link(true, 1);
    const effects = device.pin('D2', 1, 5);
    expect(effects[0]).toEqual({ type: 'set', pin: 'D1', value: 1 });
  });
});

describe('a device with a channel of its own', () => {
  it('has its own exports called by name, and no others', async () => {
    const device = await load(doorbell);
    device.boot(undefined, 0);
    device.pin('D2', 1, 1);
    expect(device.call('doorbell_rings')).toBe(1);
    expect(() => device.call('ew_tick', 5)).toThrow('no export "ew_tick"');
    expect(() => device.call('nothing')).toThrow('no export "nothing"');
    expect(() => device.call('memory')).toThrow('no export "memory"');
  });

  it('acts at once and keeps its messages while the shell has no room to send', async () => {
    const device = await load(doorbell);
    device.boot(undefined, 0);
    device.link(true, 1);
    expect(device.call('doorbell_press_unsent', 5)).toBe(0);
    expect(device.value('D1')).toBe(1);
    // The pin already went out with the press, so only the telling is left.
    const later = device.tick(900);
    expect(later.every((e) => e.type === 'publish')).toBe(true);
    expect(messages(later).map((m) => [m.body.pin, m.body.value, m.body.t])).toEqual([['D2', 1, 5], ['D1', 1, 5]]);
  });
});
