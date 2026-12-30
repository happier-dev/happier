import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { AttentionPreviewBehaviorSchema } from '../account/settings/attentionDeliveryPolicy.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { ACCOUNT_NOTICE_DATA_KEY_PURPOSE } from '../crypto/keyDerivation.js';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import {
  decodeEncryptedDataKeyEnvelopeV1Base64,
  openEncryptedDataKeyEnvelopeV1,
  readEncryptedDataKeyEnvelopeV1Tag,
  sealEncryptedDataKeyEnvelopeV1,
} from '../crypto/encryptedDataKeyEnvelopeV1.js';
import {
  ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1,
  EncryptedPushContentV1Schema,
  PUSH_CONTENT_RECIPIENT_BINDING_KEYS_V1,
  type EncryptedPushContentV1,
} from './encryptedPushContentSchemaV1.js';
import { readPushTapRouteKeysV1 } from './pushTapRouteDataV1.js';

/**
 * Encrypted presentation for a push notification.
 *
 * The push keeps routing ids, the action category and generic visible text in
 * clear. Everything the person would read (title, body, subtitle and content
 * data such as answer choices) travels in this one field, encrypted to the
 * Account's own devices:
 * - `account_notice`: a fresh data key wrapped SELF under the `account-notice`
 *   purpose key (`ACCOUNT_NOTICE_DATA_KEY_PURPOSE`). SELF is authenticated (only Account devices hold the key), so
 *   carrying the envelope inline cannot be forged by someone who knows only a
 *   public key. A LEGACY or OTHER envelope is never accepted here.
 * - `session`: the Session's data key, for senders without the Account content
 *   root. The device obtains that key from its Home, as server alerts do.
 * The AES-GCM additional data binds the ciphertext to the clear routing ids.
 */
export { ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1 };

/** Ids a device needs before it can decrypt; also the order of the additional data. */
const PUSH_CONTENT_BOUND_KEYS_V1 = ['serverId', 'accountId', 'sessionId', 'requestId', 'turnId', 'runId', 'kind', 'type', 'topic'] as const;
/** Navigation-only facts that stay readable so a tap still opens the right place without decryption. */
const PUSH_CLEAR_NAVIGATION_KEYS_V1 = ['url', 'page', 'machineId', 'artifactId', 'permissionId', 'primarySessionId', 'updateKind', 'pluginNotification', 'activityEvent'] as const;
const PUSH_CONTENT_RECIPIENT_KEYS_V1 = [...PUSH_CONTENT_RECIPIENT_BINDING_KEYS_V1, 'serverUrl'] as const;
const PUSH_CLEAR_KEYS_V1: ReadonlySet<string> = new Set([
  ...PUSH_CONTENT_BOUND_KEYS_V1, ...PUSH_CONTENT_RECIPIENT_KEYS_V1, ...PUSH_CLEAR_NAVIGATION_KEYS_V1,
]);

const AES_GCM_NONCE_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;
const DATA_KEY_BYTES = 32;

const EncryptedPushContentPlaintextV1Schema = lazyZodSchema(() => z.strictObject({
  title: z.string(),
  body: z.string(),
  subtitle: z.optional(z.string()),
  previewBehavior: z.optional(AttentionPreviewBehaviorSchema),
  data: z.optional(z.record(z.string(), z.unknown())),
}));
export type EncryptedPushContentPlaintextV1 = z.infer<typeof EncryptedPushContentPlaintextV1Schema>;

export { EncryptedPushContentV1Schema, type EncryptedPushContentV1 };

export type EncryptedPushContentSealKeyV1 =
  | Readonly<{ kind: 'account_notice'; contentRoot: Uint8Array }>
  | Readonly<{ kind: 'session'; dataKey: Uint8Array }>;
export type EncryptedPushContentOpenKeyV1 =
  | Readonly<{ kind: 'account_notice'; selfWrappingKey: Uint8Array }>
  | Readonly<{ kind: 'session'; dataKey: Uint8Array }>;

/**
 * Splits push data into what stays readable and what is encrypted. Unknown fields are encrypted,
 * except the keys the tap route table reads for this topic (`pushTapRouteDataV1.ts`), so a tap
 * routes without decrypting.
 */
export function splitPushDataForEncryptionV1(data: Readonly<Record<string, unknown>>): Readonly<{
  clear: Record<string, unknown>;
  sealed: Record<string, unknown>;
}> {
  const clear: Record<string, unknown> = {};
  const sealed: Record<string, unknown> = {};
  const routeKeys = readPushTapRouteKeysV1(data.topic);
  const hasRequestRoute = (data.kind === 'permission' || data.kind === 'user_action')
    && typeof data.requestId === 'string' && data.requestId.length > 0
    && typeof data.turnId === 'string' && data.turnId.length > 0;
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    (PUSH_CLEAR_KEYS_V1.has(key) || routeKeys?.has(key)
      || (key === 'requestCreatedAt' && hasRequestRoute && typeof value === 'number' && Number.isFinite(value))
      ? clear : sealed)[key] = value;
  }
  return { clear, sealed };
}

/**
 * What the ciphertext holds. The domain is the first line of the additional data,
 * so a Live Activity state can never be opened as alert content or the reverse.
 */
export type EncryptedPushPayloadDomainV1 = 'push-content' | 'live-activity-content';

/** One line per bound id, in fixed order; a missing or non-string id is empty. Native readers rebuild the same text. */
export function buildEncryptedPushContentAadV1(
  routing: Readonly<Record<string, unknown>>,
  domain: EncryptedPushPayloadDomainV1 = 'push-content',
): string {
  const fields = domain === 'push-content'
    ? [...PUSH_CONTENT_BOUND_KEYS_V1, ...PUSH_CONTENT_RECIPIENT_KEYS_V1]
    : PUSH_CONTENT_BOUND_KEYS_V1;
  return [`happier:${domain}:v1`, ...fields.map((key) => {
    const value = routing[key];
    return `${key}=${typeof value === 'string' ? value : ''}`;
  })].join('\n');
}

function bufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes as Uint8Array<ArrayBuffer>
    : new Uint8Array(bytes);
}

async function importAesKey(keyBytes: Uint8Array, usage: 'encrypt' | 'decrypt') {
  if (keyBytes.byteLength !== DATA_KEY_BYTES) throw new RangeError('Expected a 32-byte key');
  return await globalThis.crypto.subtle.importKey('raw', bufferBytes(keyBytes), { name: 'AES-GCM' }, false, [usage]);
}

/** Seals one JSON value under the given key. Shared by alert content and Live Activity state. */
export async function sealEncryptedPushPayloadV1(params: Readonly<{
  domain: EncryptedPushPayloadDomainV1;
  plaintext: unknown;
  routing: Readonly<Record<string, unknown>>;
  key: EncryptedPushContentSealKeyV1;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<EncryptedPushContentV1> {
  const plaintext = new TextEncoder().encode(JSON.stringify(params.plaintext));
  const additionalData = new TextEncoder().encode(buildEncryptedPushContentAadV1(params.routing, params.domain));
  const dataKey = params.key.kind === 'session' ? params.key.dataKey : params.randomBytes(DATA_KEY_BYTES);
  try {
    const envelope = params.key.kind === 'account_notice'
      ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({
        suite: 'self', purpose: ACCOUNT_NOTICE_DATA_KEY_PURPOSE, contentRoot: params.key.contentRoot, dataKey, randomBytes: params.randomBytes,
      }))
      : null;
    const iv = bufferBytes(params.randomBytes(AES_GCM_NONCE_BYTES));
    const ciphertext = new Uint8Array(await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData }, await importAesKey(dataKey, 'encrypt'), plaintext,
    ));
    const payload = new Uint8Array(iv.length + ciphertext.length);
    payload.set(iv, 0);
    payload.set(ciphertext, iv.length);
    return envelope === null
      ? { v: 1, key: 'session', payload: encodeBase64(payload) }
      : { v: 1, key: 'account_notice', envelope, payload: encodeBase64(payload) };
  } finally {
    if (params.key.kind === 'account_notice') dataKey.fill(0);
  }
}

/** Returns the decrypted JSON value, or null on any mismatch so a reader shows its generic state instead. */
export async function openEncryptedPushPayloadV1(params: Readonly<{
  domain: EncryptedPushPayloadDomainV1;
  sealed: unknown;
  routing: Readonly<Record<string, unknown>>;
  key: EncryptedPushContentOpenKeyV1;
}>): Promise<unknown> {
  const parsed = EncryptedPushContentV1Schema.safeParse(params.sealed);
  if (!parsed.success || parsed.data.key !== params.key.kind) return null;
  let dataKey: Uint8Array | null = null;
  try {
    if (parsed.data.key === 'account_notice' && params.key.kind === 'account_notice') {
      const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(parsed.data.envelope);
      if (!envelope || readEncryptedDataKeyEnvelopeV1Tag(envelope) !== ENCRYPTED_DATA_KEY_SELF_TAG) return null;
      dataKey = openEncryptedDataKeyEnvelopeV1({ envelope, selfWrappingKey: params.key.selfWrappingKey });
    } else if (params.key.kind === 'session') {
      dataKey = new Uint8Array(params.key.dataKey);
    }
    if (dataKey?.byteLength !== DATA_KEY_BYTES) return null;
    const payload = decodeBase64(parsed.data.payload);
    if (payload.byteLength < AES_GCM_NONCE_BYTES + AES_GCM_TAG_BYTES) return null;
    const plaintext = await globalThis.crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: payload.subarray(0, AES_GCM_NONCE_BYTES),
        additionalData: new TextEncoder().encode(buildEncryptedPushContentAadV1(params.routing, params.domain)),
      },
      await importAesKey(dataKey, 'decrypt'),
      payload.subarray(AES_GCM_NONCE_BYTES),
    );
    return JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
  } catch {
    return null;
  } finally {
    dataKey?.fill(0);
  }
}

export async function sealEncryptedPushContentV1(params: Readonly<{
  content: EncryptedPushContentPlaintextV1;
  routing: Readonly<Record<string, unknown>>;
  key: EncryptedPushContentSealKeyV1;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<EncryptedPushContentV1> {
  return await sealEncryptedPushPayloadV1({
    domain: 'push-content', plaintext: EncryptedPushContentPlaintextV1Schema.parse(params.content),
    routing: params.routing, key: params.key, randomBytes: params.randomBytes,
  });
}

/** Returns null on any mismatch, so a reader shows its generic text instead. */
export async function openEncryptedPushContentV1(params: Readonly<{
  sealed: unknown;
  routing: Readonly<Record<string, unknown>>;
  key: EncryptedPushContentOpenKeyV1;
}>): Promise<EncryptedPushContentPlaintextV1 | null> {
  const opened = await openEncryptedPushPayloadV1({ domain: 'push-content', ...params });
  if (opened === null) return null;
  const content = EncryptedPushContentPlaintextV1Schema.safeParse(opened);
  return content.success ? content.data : null;
}

/** Visible text when content is encrypted or must not be shown. Own Sessions, so no Follow wording. */
export function resolveGenericPushTextV1(topic: string | undefined): Readonly<{ title: string; body: string }> {
  const body = topic === 'ready' ? 'A session is ready.'
    : topic === 'permission_request' ? 'A session needs permission.'
    : topic === 'user_action_request' ? 'A session needs your input.'
    : 'You have a new notification.';
  return { title: 'Happier', body };
}
