import { z } from 'zod';

/**
 * What a board and the bench say to each other over MQTT. docs/protocol.md is the same contract in words:
 * change both together. It runs in Node and in the browser, and the examples in protocol/examples are shared
 * with the firmware, so nothing here may depend on either one.
 */

export const SUPPORTED_PROTOCOLS: readonly number[] = [1];

/** The last levels of `ew/<id>/...`. */
export const MESSAGE_TYPES = ['hello', 'event', 'live', 'watch', 'ota/offer', 'ota/next', 'ota/chunk', 'ota/status'] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

export const DEVICE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const MAX_JSON_BYTES = 1024;
/** `hello` and `ota/offer`. */
export const MAX_LARGE_JSON_BYTES = 2048;
export const CHUNK_OFFSET_BYTES = 4;
export const MAX_CHUNK_BYTES = 1024;
export const SIGNATURE_BYTES = 256;
const UINT32_MAX = 0xffffffff;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const integer = (min: number, max: number) => {
  const error = `expected an integer from ${min} to ${max}`;
  return z.int({ error }).min(min, { error }).max(max, { error });
};
const uint32 = integer(0, UINT32_MAX);
/** Printable ASCII, so a length is the same number of bytes on the board. */
const text = (max: number, min = 1) => {
  const error = `expected ${min} to ${max} printable ASCII characters`;
  return z.string({ error }).regex(new RegExp(`^[ -~]{${min},${max}}$`), { error });
};
const oneOf = <const T extends readonly [string, ...string[]]>(values: T) =>
  z.enum(values, { error: `expected one of: ${values.join(', ')}` });
const list = <S extends z.ZodType>(item: S) => z.array(item, { error: 'expected a list' });
const object = <S extends z.ZodRawShape>(shape: S) => z.object(shape, { error: 'expected an object' });

const base64 = z
  .string({ error: 'expected base64 text' })
  .min(1, { error: 'expected base64 text' })
  .regex(BASE64, { error: 'expected base64 text' })
  .transform((value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0)));
const sha256 = z
  .string({ error: 'expected 64 lowercase hex characters' })
  .regex(/^[0-9a-f]{64}$/, { error: 'expected 64 lowercase hex characters' });

const pinName = text(16);
const direction = oneOf(['in', 'out']);
const version = text(32);
const value = z.number({ error: 'expected a finite number' });

export const helloSchema = object({
  proto: z.number(),
  kind: text(32),
  board: text(32),
  firmware: version,
  boot: uint32,
  pins: list(object({ pin: pinName, dir: direction, signal: oneOf(['digital', 'analog']) })),
});

const stamp = { boot: uint32, seq: uint32, t: uint32 };
/** An event without `type`: one pin. For an output, `value` is what the board commanded, not a measurement. */
export const pinEventSchema = object({ ...stamp, pin: pinName, dir: direction, value });
export const bootEventSchema = object({ ...stamp, type: z.literal('boot') });
export const commandEventSchema = object({ ...stamp, type: z.literal('command'), name: text(32), value: text(64, 0) });
export const linkEventSchema = object({ ...stamp, type: z.literal('link'), up: z.boolean({ error: 'expected true or false' }) });
const typedEvents = { boot: bootEventSchema, command: commandEventSchema, link: linkEventSchema };

export const liveSchema = object({
  boot: uint32,
  t: uint32,
  samples: list(object({ pin: pinName, value })).min(1, { error: 'expected at least one sample' }),
});

export const watchSchema = object({ lease_s: integer(1, 30) });

export const otaOfferSchema = object({
  /** The bytes of a JSON text that follows `manifestSchema`. The signature covers exactly these bytes. */
  manifest: base64,
  signature: base64.refine((bytes) => bytes.length === SIGNATURE_BYTES, { error: `expected ${SIGNATURE_BYTES} bytes` }),
});

export const manifestSchema = object({
  proto: z.number(),
  kind: text(32),
  board: text(32),
  version,
  size: integer(1, UINT32_MAX),
  bin_sha256: sha256,
  wasm_sha256: sha256,
});

export const otaNextSchema = object({ version, offset: uint32 });

const snakeCase = 'expected snake_case of up to 32 characters';
export const otaStatusSchema = object({
  state: oneOf(['downloading', 'rejected', 'installed', 'confirmed', 'rolled_back']),
  version,
  reason: z
    .string({ error: snakeCase })
    .max(32, { error: snakeCase })
    .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/, { error: snakeCase })
    .optional(),
}).refine((s) => s.reason !== undefined || (s.state !== 'rejected' && s.state !== 'rolled_back'), {
  path: ['reason'],
  error: 'missing, required when state is rejected or rolled_back',
});

export type Hello = z.infer<typeof helloSchema>;
export type PinEvent = z.infer<typeof pinEventSchema> & { type?: undefined };
export type DeviceEvent =
  | PinEvent
  | z.infer<typeof bootEventSchema>
  | z.infer<typeof commandEventSchema>
  | z.infer<typeof linkEventSchema>;
export type Live = z.infer<typeof liveSchema>;
export type Watch = z.infer<typeof watchSchema>;
export type Manifest = z.infer<typeof manifestSchema>;
export interface OtaOffer {
  manifest: Manifest;
  /** As received: check the signature against these, never against a rewritten `manifest`. */
  manifestBytes: Uint8Array;
  signature: Uint8Array;
}
export type OtaNext = z.infer<typeof otaNextSchema>;
export interface OtaChunk {
  offset: number;
  data: Uint8Array;
}
export type OtaStatus = z.infer<typeof otaStatusSchema>;

/** `id` comes from the topic. */
export type DeviceMessage = { id: string } & (
  | { type: 'hello'; body: Hello }
  | { type: 'event'; body: DeviceEvent }
  | { type: 'live'; body: Live }
  | { type: 'watch'; body: Watch }
  | { type: 'ota/offer'; body: OtaOffer }
  | { type: 'ota/next'; body: OtaNext }
  | { type: 'ota/chunk'; body: OtaChunk }
  | { type: 'ota/status'; body: OtaStatus }
);

export type Parsed = { ok: true; message: DeviceMessage } | { ok: false; error: string };

class Refusal extends Error {}

function refuse(field: string, reason: string): never {
  throw new Refusal(`${field}: ${reason}`);
}

function validate<S extends z.ZodType>(schema: S, input: unknown, prefix = ''): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  let found = input;
  for (const key of issue.path) found = (found as Record<PropertyKey, unknown>)[key];
  const reason = found === undefined && issue.code !== 'custom' ? 'missing' : issue.message;
  return refuse(prefix + (issue.path.join('.') || 'payload'), reason);
}

function readObject(bytes: Uint8Array, field: string): Record<string, unknown> {
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return refuse(field, 'invalid UTF-8');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    return refuse(field, 'invalid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return refuse(field, 'expected a JSON object');
  return parsed as Record<string, unknown>;
}

/** Comes before the other fields: another version may have other fields. */
function checkProtocol(proto: unknown, field: string, sender: string): void {
  if (typeof proto === 'number' && SUPPORTED_PROTOCOLS.includes(proto)) return;
  const got = proto === undefined ? '(missing)' : typeof proto === 'number' ? String(proto) : JSON.stringify(proto).slice(0, 40);
  refuse(field, `Unsupported protocol version ${got} from ${sender}. Supported: ${SUPPORTED_PROTOCOLS.join(', ')}.`);
}

function readEvent(input: Record<string, unknown>): DeviceEvent {
  const type = input.type;
  if (type === undefined) return validate(pinEventSchema, input);
  if (type !== 'boot' && type !== 'command' && type !== 'link') {
    return refuse('type', `expected one of: ${Object.keys(typedEvents).join(', ')}, or no type for a pin`);
  }
  return validate(typedEvents[type], input);
}

function readChunk(payload: Uint8Array): OtaChunk {
  const size = payload.byteLength - CHUNK_OFFSET_BYTES;
  if (size < 0) refuse('offset', `the payload is shorter than the ${CHUNK_OFFSET_BYTES} bytes of the offset`);
  if (size === 0) refuse('data', 'empty chunk');
  if (size > MAX_CHUNK_BYTES) refuse('data', `chunk of ${size} bytes is over the limit of ${MAX_CHUNK_BYTES}`);
  const offset = new DataView(payload.buffer, payload.byteOffset, CHUNK_OFFSET_BYTES).getUint32(0);
  // A copy: an MQTT client may reuse the buffer it handed over.
  return { offset, data: new Uint8Array(payload.subarray(CHUNK_OFFSET_BYTES)) };
}

function read(topic: string, payload: Uint8Array): DeviceMessage {
  const [, id = '', rest] = /^ew\/([^/]*)\/(.+)$/.exec(topic) ?? [];
  const type = MESSAGE_TYPES.find((t) => t === rest);
  if (!type) return refuse('topic', 'not a topic of this protocol');
  if (!DEVICE_ID.test(id)) return refuse('id', `invalid device id ${JSON.stringify(id)}, expected ${DEVICE_ID.source}`);
  if (type === 'ota/chunk') return { id, type, body: readChunk(payload) };

  const limit = type === 'hello' || type === 'ota/offer' ? MAX_LARGE_JSON_BYTES : MAX_JSON_BYTES;
  if (payload.byteLength > limit) return refuse('payload', `${payload.byteLength} bytes is over the limit of ${limit}`);
  const input = readObject(payload, 'payload');

  switch (type) {
    case 'hello':
      checkProtocol(input.proto, 'proto', `"${id}"`);
      return { id, type, body: validate(helloSchema, input) };
    case 'event':
      return { id, type, body: readEvent(input) };
    case 'live':
      return { id, type, body: validate(liveSchema, input) };
    case 'watch':
      return { id, type, body: validate(watchSchema, input) };
    case 'ota/offer': {
      const offer = validate(otaOfferSchema, input);
      const manifest = readObject(offer.manifest, 'manifest');
      checkProtocol(manifest.proto, 'manifest.proto', `the server to "${id}"`);
      return {
        id,
        type,
        body: { manifest: validate(manifestSchema, manifest, 'manifest.'), manifestBytes: offer.manifest, signature: offer.signature },
      };
    }
    case 'ota/next':
      return { id, type, body: validate(otaNextSchema, input) };
    case 'ota/status':
      return { id, type, body: validate(otaStatusSchema, input) };
  }
}

/** Never throws. The error starts with the topic and names the field. */
export function parseMessage(topic: string, payload: Uint8Array): Parsed {
  try {
    return { ok: true, message: read(topic, payload) };
  } catch (error) {
    return { ok: false, error: `${topic}: ${error instanceof Refusal ? error.message : 'payload: could not be read'}` };
  }
}
