import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MESSAGE_TYPES, parseMessage, type DeviceMessage } from '../src/core/index.js';

interface Example {
  topic: string;
  payload?: unknown;
  payload_base64?: string;
  error?: string;
}

const root = new URL('../protocol/examples/', import.meta.url);
const examples = (folder: 'valid' | 'invalid') =>
  readdirSync(new URL(`${folder}/`, root))
    .filter((name) => name.endsWith('.json'))
    .map((name) => [name, JSON.parse(readFileSync(new URL(`${folder}/${name}`, root), 'utf8')) as Example] as const);

const utf8 = (text: string) => new TextEncoder().encode(text);
const bytes = (example: Example) =>
  example.payload_base64 !== undefined
    ? new Uint8Array(Buffer.from(example.payload_base64, 'base64'))
    : utf8(JSON.stringify(example.payload));
const parse = (example: Example) => parseMessage(example.topic, bytes(example));

const send = (topic: string, payload: unknown) => parseMessage(topic, utf8(JSON.stringify(payload)));
const accepted = (topic: string, payload: Uint8Array): DeviceMessage => {
  const parsed = parseMessage(topic, payload);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.message;
};
const refusal = (topic: string, payload: Uint8Array) => {
  const parsed = parseMessage(topic, payload);
  return parsed.ok ? 'accepted' : parsed.error;
};

const RFC_EVENT = '{"boot": 17, "seq": 842, "t": 91234, "pin": "D1", "dir": "out", "value": 0}';

describe('the examples', () => {
  it('has both kinds', () => {
    expect(examples('valid').length).toBeGreaterThan(0);
    expect(examples('invalid').length).toBeGreaterThan(0);
  });

  it.each(examples('valid'))('accepts %s', (_name, example) => {
    expect(parse(example)).toMatchObject({ ok: true });
    expect(example.error).toBeUndefined();
  });

  it.each(examples('invalid'))('refuses %s', (_name, example) => {
    expect(example.error, 'an invalid example says what to expect').toBeTruthy();
    const parsed = parse(example);
    expect(parsed).toMatchObject({ ok: false, error: expect.stringContaining(example.error!) });
    expect(parsed).toMatchObject({ error: expect.stringContaining(`${example.topic}: `) });
  });

  it('has a valid one for each of the eight messages', () => {
    expect(MESSAGE_TYPES).toEqual(['hello', 'event', 'live', 'watch', 'ota/offer', 'ota/next', 'ota/chunk', 'ota/status']);
    const covered = new Set(examples('valid').map(([, e]) => accepted(e.topic, bytes(e)).type));
    expect([...covered].sort()).toEqual([...MESSAGE_TYPES].sort());
  });

  it('has each topic written in the document', () => {
    const doc = readFileSync(new URL('../docs/protocol.md', import.meta.url), 'utf8');
    for (const type of MESSAGE_TYPES) expect(doc).toContain(`ew/<id>/${type}`);
  });
});

describe('what comes out', () => {
  it('takes the event of the RFC exactly as written', () => {
    expect(accepted('ew/desk-lamp/event', utf8(RFC_EVENT))).toEqual({
      id: 'desk-lamp',
      type: 'event',
      body: { boot: 17, seq: 842, t: 91234, pin: 'D1', dir: 'out', value: 0 },
    });
  });

  it('drops a field it does not know', () => {
    const extra = { ...(JSON.parse(RFC_EVENT) as object), rssi: -60 };
    expect(send('ew/desk-lamp/event', extra)).toMatchObject({ ok: true });
    expect(send('ew/desk-lamp/event', extra)).not.toHaveProperty('message.body.rssi');
  });

  it('keeps the signed bytes of an offer as they came', () => {
    const [, offer] = examples('valid').find(([name]) => name === 'ota-offer.json')!;
    const message = accepted(offer.topic, bytes(offer));
    if (message.type !== 'ota/offer') throw new Error(message.type);
    const sent = (offer.payload as { manifest: string }).manifest;
    expect(Buffer.from(message.body.manifestBytes).toString('base64')).toBe(sent);
    expect(message.body.manifest.version).toBe('1.4.0');
    expect(message.body.signature).toHaveLength(256);
  });

  it('reads a chunk from the middle of a larger buffer and copies it', () => {
    const buffer = Buffer.from([9, 9, 0, 0, 0x10, 0, 1, 2, 3, 9]);
    const message = accepted('ew/desk-lamp/ota/chunk', buffer.subarray(2, 9));
    buffer.fill(0);
    expect(message).toMatchObject({ body: { offset: 4096, data: new Uint8Array([1, 2, 3]) } });
  });
});

describe('the protocol version', () => {
  const hello = { kind: 'desk-lamp', board: 'esp32-c3', firmware: '1.3.0', boot: 1, pins: [] };
  it.each([
    ['absent', {}, '(missing)'],
    ['text', { proto: '1' }, '"1"'],
    ['not accepted', { proto: 2 }, '2'],
    ['not an integer', { proto: 1.5 }, '1.5'],
    ['null', { proto: null }, 'null'],
  ])('refuses one that is %s', (_name, proto, got) => {
    expect(send('ew/desk-lamp/hello', { ...hello, ...proto })).toEqual({
      ok: false,
      error: `ew/desk-lamp/hello: proto: Unsupported protocol version ${got} from "desk-lamp". Supported: 1.`,
    });
  });
});

describe('the limits', () => {
  const event = (size: number) => {
    const body = { ...(JSON.parse(RFC_EVENT) as object), filler: '' };
    body.filler = 'x'.repeat(size - JSON.stringify(body).length);
    return utf8(JSON.stringify(body));
  };

  it('counts a JSON payload in bytes', () => {
    expect(refusal('ew/desk-lamp/event', event(1024))).toBe('accepted');
    expect(refusal('ew/desk-lamp/event', event(1025))).toContain('payload: 1025 bytes is over the limit of 1024');
  });

  it('takes a chunk of 1 to 1024 bytes', () => {
    const chunk = (size: number) => new Uint8Array(4 + size);
    expect(refusal('ew/desk-lamp/ota/chunk', chunk(1))).toBe('accepted');
    expect(refusal('ew/desk-lamp/ota/chunk', chunk(1024))).toBe('accepted');
    expect(refusal('ew/desk-lamp/ota/chunk', chunk(0))).toContain('empty chunk');
    expect(refusal('ew/desk-lamp/ota/chunk', chunk(1025))).toContain('over the limit of 1024');
  });

  it('takes the ends of a 32-bit number', () => {
    expect(send('ew/desk-lamp/ota/next', { version: '1', offset: 0 })).toMatchObject({ ok: true });
    expect(send('ew/desk-lamp/ota/next', { version: '1', offset: 4294967295 })).toMatchObject({ ok: true });
    expect(send('ew/desk-lamp/ota/next', { version: '1', offset: 4294967296 })).toMatchObject({ ok: false });
  });
});

describe('random input', () => {
  /** mulberry32, so a failure comes back the same. */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const next = random(20261230);
  const below = (n: number) => Math.floor(next() * n);
  const settles = (topic: string, payload: Uint8Array) => {
    const parsed = parseMessage(topic, payload);
    if (parsed.ok) return;
    expect(parsed.error).not.toContain('could not be read');
  };

  it('never throws on random bytes', () => {
    for (const type of MESSAGE_TYPES) {
      for (let i = 0; i < 500; i++) {
        const payload = Uint8Array.from({ length: below(i % 2 ? 64 : 3000) }, () => below(256));
        expect(() => settles(`ew/desk-lamp/${type}`, payload)).not.toThrow();
      }
    }
  });

  it('never throws on a damaged example', () => {
    for (const [, example] of examples('valid')) {
      const original = bytes(example);
      for (let i = 0; i < 500; i++) {
        const damaged = original.slice(0, i % 5 ? original.length : below(original.length));
        for (let n = below(4) + 1; n > 0 && damaged.length; n--) damaged[below(damaged.length)] = below(256);
        expect(() => settles(example.topic, damaged)).not.toThrow();
      }
    }
  });

  it('never throws on a random topic', () => {
    const letters = 'ew/ota+#-abcXYZ 0\n\u0000é';
    for (let i = 0; i < 500; i++) {
      const topic = Array.from({ length: below(40) }, () => letters[below(letters.length)]).join('');
      expect(() => settles(topic, utf8('{}'))).not.toThrow();
    }
  });
});
