import { exactAnswerPart, createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { AccountRecipientEnvelopeUnavailableReasonSchema } from '../../account/encryptionMode.js';

import {
  ACCOUNT_CONTENT_KEY_BINDING_SIGNATURE_BYTES_V1,
  ACCOUNT_CONTENT_PUBLIC_KEY_BYTES_V1,
  ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1,
} from '../../crypto/accountContentKeyBindingFormatV1.js';
import {
  decodeBase64,
  encodeBase64,
  readCanonicalPaddedBase64DecodedLength,
} from '../../crypto/base64.js';
import {
  ENCRYPTED_DATA_KEY_ENVELOPE_V1_BASE64_LENGTH,
  ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES,
  ENCRYPTED_DATA_KEY_LEGACY_TAG,
  ENCRYPTED_DATA_KEY_OTHER_TAG,
  ENCRYPTED_DATA_KEY_SELF_TAG,
  readEncryptedDataKeyEnvelopeV1Base64Tag,
  type EncryptedDataKeyEnvelopeTag,
} from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { ContentPublicKeyFingerprintSchema } from '../../machines/identity/contentPublicKeyFingerprint.js';
import { ResourceCurrentAccountRecipientV1Schema } from '../../teams/resourceGrantAccessV1.js';
import { SessionIdSchema, SessionIndexedIdentifierMaxLengthV1 } from '../idsV1.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { EmbedSessionRecipientBindingSchema, EmbedSessionTargetsV1Schema } from '../../embed/embedSessionRecipientBindingSchemasV1.js';
import { ApiTokenUuidV4Schema, ApiTokenXWingContentPublicKeySchema } from '../../auth/accountApiTokenCredentialV1.js';

/**
 * Wire contract for the per-Session recipient data-key envelope collection
 * (`GET`/`PATCH /v2/sessions/:sessionId/data-key/envelopes`).
 *
 * This module owns only the strict boundary shapes and the summary-bucket
 * precedence rule shared by the server aggregate and the client presentation.
 * Effective access, the recipient audience, Account content-key readiness, and
 * the canonical `(Session, Account)` tuple read/write stay with their owners.
 *
 * This is a browser-reachable wire contract: it reaches the UI plugin client,
 * so it may consume only the pure format leaves that state envelope and
 * binding sizes, never a seal/open/sign implementation. Structural admission
 * needs the sizes, not the primitives that produce them.
 */

/** Released v0 envelope size. */
export const SESSION_DATA_KEY_ENVELOPE_BYTES_V1 = ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES;

/** Canonical padded Base64 length of a released v0 envelope. */
export const SESSION_DATA_KEY_ENVELOPE_BASE64_LENGTH_V1 = ENCRYPTED_DATA_KEY_ENVELOPE_V1_BASE64_LENGTH;

/**
 * One exception page and one atomic `PATCH` share this bound: the manager
 * client seals exactly the page it fetched and commits it in one transaction,
 * so a second constant would let a page become uncommittable.
 *
 * This bounds the HTTP and database resources one request consumes. It is not
 * a crypto responsiveness slice, and a page must not be read as one. Sealing
 * is sliced by the existing cooperative chunk owner, independently of how many
 * entries a page carries: measured against the real verify-plus-seal path on
 * local Linux arm64 / Node 24.20.0, 10 recipients at the default chunk of 32
 * cost 176.74 ms total with a 176.64 ms longest uninterrupted slice, 100 cost
 * 1195.90 ms / 440.84 ms, and 500 cost 8208.16 ms / 828.47 ms (the recipient
 * opened every envelope and checked key equality). A page-sized seal therefore
 * does not fit 50 ms, and shrinking the page would not make it fit — only the
 * chunk owner's tuning does: at chunk 1 the longest slice measured 43.73 ms,
 * 59.81 ms and 142.59 ms for those same sizes under shared load. That host is
 * not a browser or native certification, so it bounds neither.
 *
 * The approved large-fanout boundary is 500 recipients. The Home writes a page
 * and its private AccountChanges in one transaction whose statement count does
 * not grow per entry, while the Protocol test proves the
 * worst-case 500-entry JSON body remains below the server's canonical 100 MiB
 * request boundary. This is a per-request bound, not a total audience limit:
 * larger audiences continue through the same keyset resource. The measurement
 * is evidence that the supported boundary is practical, not a wall-clock SLA.
 */
export const SESSION_DATA_KEY_ENVELOPE_PAGE_MAX_ENTRIES_V1 = 500;

/** Recipient Account IDs key an indexed column and the keyset cursor. */
export const SESSION_DATA_KEY_ENVELOPE_RECIPIENT_ACCOUNT_ID_MAX_LENGTH_V1 =
  SessionIndexedIdentifierMaxLengthV1;

const SESSION_DATA_KEY_ENVELOPE_CURSOR_V1_PREFIX = 'sdke_cursor_v1_' as const;

// Same contract the canonical indexed identifiers use (`SessionIdSchema` in
// `../idsV1.ts`): no leading or trailing whitespace, and one non-whitespace
// character is a valid identifier.
const NO_OUTER_WHITESPACE_PATTERN = /^(?!\s)[\s\S]*\S$(?![\s\S])/u;
const BASE64URL_ALPHABET_PATTERN = /^[A-Za-z0-9_-]+$/u;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export const SessionDataKeyEnvelopeRecipientAccountIdV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(SESSION_DATA_KEY_ENVELOPE_RECIPIENT_ACCOUNT_ID_MAX_LENGTH_V1), z.regex(NO_OUTER_WHITESPACE_PATTERN)));

function canonicalBase64BytesSchema(exactBytes: number): z.ZodMiniString<string> {
  return z.string().check(z.refine((value) => {
    if (readCanonicalPaddedBase64DecodedLength(value) !== exactBytes) return false;
    return encodeBase64(decodeBase64(value, 'base64')) === value;
  }, { message: `Expected canonical Base64 of exactly ${exactBytes} bytes` }));
}

function fixedDataKeyEnvelopeSchema(expectedTag?: EncryptedDataKeyEnvelopeTag) {
  return z.string().check(z.refine((value) => {
    const tag = readEncryptedDataKeyEnvelopeV1Base64Tag(value);
    return expectedTag === undefined ? tag !== null : tag === expectedTag;
  }, { message: 'Expected a canonical Base64 data-key envelope with a supported tag and length' }));
}

/** Structural admission for stored envelopes. The operation still authorizes the recipient and suite. */
export const SessionDataKeyEnvelopeBytesV1Schema = fixedDataKeyEnvelopeSchema();
const SessionLegacyDataKeyEnvelopeBytesV1Schema = fixedDataKeyEnvelopeSchema(ENCRYPTED_DATA_KEY_LEGACY_TAG);

export const SESSION_DETAIL_EMBED_RECIPIENT_HEADER = 'x-happier-session-embed-recipient' as const;

export const SessionEmbedRecipientV1Schema = lazyZodSchema(() => z.strictObject({
  embedTokenId: ApiTokenUuidV4Schema,
  recipientPublicKey: ApiTokenXWingContentPublicKeySchema,
}));

export const SessionEmbedRecipientEnvelopeV1Schema = lazyZodSchema(() => z.strictObject({
  embedTokenId: ApiTokenUuidV4Schema,
  encryptedDataKey: fixedDataKeyEnvelopeSchema(ENCRYPTED_DATA_KEY_OTHER_TAG),
}));

export function createSessionEmbedRecipientContextV1(input: Readonly<{
  serverIdentityId: string; accountId: string; sessionId: string; tokenId: string;
}>): Uint8Array {
  return textEncoder.encode(JSON.stringify([input.serverIdentityId, input.accountId, input.sessionId, input.tokenId]));
}


const AccountSigningPublicKeyHexV1Schema = lazyZodSchema(() => z.string().check(z.regex(new RegExp(`^[0-9a-fA-F]{${ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1 * 2}}$`, 'u'))));

export function encodeSessionDataKeyEnvelopeCursorV1(afterAccountId: string): string {
  const accountId = SessionDataKeyEnvelopeRecipientAccountIdV1Schema.parse(afterAccountId);
  return `${SESSION_DATA_KEY_ENVELOPE_CURSOR_V1_PREFIX}${
    encodeBase64(textEncoder.encode(accountId), 'base64url')
  }`;
}

export function decodeSessionDataKeyEnvelopeCursorV1(cursor: string): string | null {
  if (typeof cursor !== 'string') return null;
  if (!cursor.startsWith(SESSION_DATA_KEY_ENVELOPE_CURSOR_V1_PREFIX)) return null;
  const payload = cursor.slice(SESSION_DATA_KEY_ENVELOPE_CURSOR_V1_PREFIX.length);
  if (!BASE64URL_ALPHABET_PATTERN.test(payload)) return null;
  if (payload.length % 4 === 1) return null;
  let accountId: string;
  try {
    const decoded = decodeBase64(payload, 'base64url');
    if (encodeBase64(decoded, 'base64url') !== payload) return null;
    accountId = textDecoder.decode(decoded);
  } catch {
    return null;
  }
  return SessionDataKeyEnvelopeRecipientAccountIdV1Schema.safeParse(accountId).success
    ? accountId
    : null;
}

const SessionDataKeyEnvelopeCursorV1Schema = lazyZodSchema(() => z.string().check(z.refine((value) => decodeSessionDataKeyEnvelopeCursorV1(value) !== null, { message: 'Invalid cursor' })));

/**
 * `action_required` is the working page: exceptions only, so a healthy Team
 * never forces the manager to load every member. `all` is the same manager's
 * diagnostic view of the same resource-scoped audience.
 */
const DataKeyEnvelopePageStateV1Schema = lazyZodSchema(() => z.enum(['action_required', 'all']));
export const SessionDataKeyEnvelopePageStateV1Schema = lazyZodSchema(() => z.union([
  DataKeyEnvelopePageStateV1Schema, z.literal('owed'),
]));
export type SessionDataKeyEnvelopePageStateV1 = z.infer<typeof SessionDataKeyEnvelopePageStateV1Schema>;

export const DataKeyEnvelopePageQueryV1Schema = lazyZodSchema(() => z.strictObject({
  state: z._default(DataKeyEnvelopePageStateV1Schema, 'action_required'),
  limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(SESSION_DATA_KEY_ENVELOPE_PAGE_MAX_ENTRIES_V1)), SESSION_DATA_KEY_ENVELOPE_PAGE_MAX_ENTRIES_V1),
  cursor: z.optional(SessionDataKeyEnvelopeCursorV1Schema),
}));

/** The Session-only `owed` selector returns work that is actionable now. */
export const SessionDataKeyEnvelopePageQueryV1Schema = lazyZodSchema(() => z.strictObject({
  ...DataKeyEnvelopePageQueryV1Schema.shape,
  state: z._default(SessionDataKeyEnvelopePageStateV1Schema, 'action_required'),
}));
export type SessionDataKeyEnvelopePageQueryV1 = Readonly<
  z.infer<typeof SessionDataKeyEnvelopePageQueryV1Schema>
>;

/**
 * Why a recipient cannot receive an envelope at all. The Account encryption
 * owner decides these; this resource only reports them.
 */
export const SessionDataKeyRecipientUnavailableReasonV1Schema = AccountRecipientEnvelopeUnavailableReasonSchema;
export type SessionDataKeyRecipientUnavailableReasonV1 = z.infer<
  typeof SessionDataKeyRecipientUnavailableReasonV1Schema
>;

export const SessionDataKeyRecipientContentKeyV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('available'),
    accountSigningPublicKey: AccountSigningPublicKeyHexV1Schema,
    contentPublicKey: canonicalBase64BytesSchema(ACCOUNT_CONTENT_PUBLIC_KEY_BYTES_V1),
    contentPublicKeySignature: canonicalBase64BytesSchema(
      ACCOUNT_CONTENT_KEY_BINDING_SIGNATURE_BYTES_V1,
    ),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: SessionDataKeyRecipientUnavailableReasonV1Schema,
  }),
]));
export type SessionDataKeyRecipientContentKeyV1 = Readonly<
  z.infer<typeof SessionDataKeyRecipientContentKeyV1Schema>
>;

/** Describes stored bytes only, independently of recipient readiness. */
export const SessionDataKeyEnvelopeStateV1Schema = lazyZodSchema(() => z.enum(['prepared', 'missing', 'invalid']));
export type SessionDataKeyEnvelopeStateV1 = z.infer<typeof SessionDataKeyEnvelopeStateV1Schema>;

/**
 * Deliberately carries no grant source, Team/Group id, role, name, or avatar:
 * the Collaboration editor joins those display facts by Account ID through the
 * access owner's existing projection.
 */
export const SessionDataKeyEnvelopeItemV1Schema = lazyZodSchema(() => z.strictObject({
  recipientAccountId: SessionDataKeyEnvelopeRecipientAccountIdV1Schema,
  envelopeState: SessionDataKeyEnvelopeStateV1Schema,
  contentKey: SessionDataKeyRecipientContentKeyV1Schema,
  currentRecipient: z.optional(ResourceCurrentAccountRecipientV1Schema),
}));
export type SessionDataKeyEnvelopeItemV1 = Readonly<z.infer<typeof SessionDataKeyEnvelopeItemV1Schema>>;

export const SessionDataKeyEnvelopeSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  prepared: z.number().check(z.int(), z.nonnegative()),
  pending: z.number().check(z.int(), z.nonnegative()),
  invalid: z.number().check(z.int(), z.nonnegative()),
  recipientKeyUnavailable: z.number().check(z.int(), z.nonnegative()),
}));
export type SessionDataKeyEnvelopeSummaryV1 = Readonly<
  z.infer<typeof SessionDataKeyEnvelopeSummaryV1Schema>
>;

export const SessionDataKeyEnvelopePageV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('not_required') }),
  z.strictObject({
    status: z.literal('required'),
    // Cursorless discovery/final recheck carries the authoritative aggregate;
    // a continuation is a bounded keyset page and deliberately carries none.
    summary: z.nullable(SessionDataKeyEnvelopeSummaryV1Schema),
    items: z.array(SessionDataKeyEnvelopeItemV1Schema).check(z.maxLength(SESSION_DATA_KEY_ENVELOPE_PAGE_MAX_ENTRIES_V1)),
    nextCursor: z.nullable(SessionDataKeyEnvelopeCursorV1Schema),
  }),
]));
export type SessionDataKeyEnvelopePageV1 = Readonly<z.infer<typeof SessionDataKeyEnvelopePageV1Schema>>;

export const SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1 = '/v2/sessions/data-key/envelopes/due';

// Older Homes ignore the media type. Older Apps keep receiving the original worklist shape.
export const SESSION_TEAM_HISTORY_DUE_MEDIA_TYPE_V1 = 'application/json; happier-session-team-history=1';
const TEAM_HISTORY_DUE_CURSOR_PREFIX = 'team.';

export function encodeSessionTeamHistoryDueCursorV1(membershipId: string): string {
  return TEAM_HISTORY_DUE_CURSOR_PREFIX + encodeSessionDataKeyEnvelopeCursorV1(membershipId);
}

export function decodeSessionTeamHistoryDueCursorV1(cursor: string): string | null {
  return cursor.startsWith(TEAM_HISTORY_DUE_CURSOR_PREFIX)
    ? decodeSessionDataKeyEnvelopeCursorV1(cursor.slice(TEAM_HISTORY_DUE_CURSOR_PREFIX.length))
    : null;
}

const EMBED_DUE_CURSOR_PREFIX = 'embed.';
const SessionEmbedEnvelopeDueCursorV1Schema = lazyZodSchema(() => z.strictObject({
  embedTokenId: ApiTokenUuidV4Schema,
  afterSessionId: z.nullable(asProtocolZod(SessionIdSchema)),
}));
type SessionEmbedEnvelopeDueCursorV1 = Readonly<z.infer<typeof SessionEmbedEnvelopeDueCursorV1Schema>>;

export function encodeSessionEmbedEnvelopeDueCursorV1(cursor: SessionEmbedEnvelopeDueCursorV1): string {
  return EMBED_DUE_CURSOR_PREFIX + encodeBase64(textEncoder.encode(JSON.stringify(cursor)), 'base64url');
}

export function decodeSessionEmbedEnvelopeDueCursorV1(cursor: string): SessionEmbedEnvelopeDueCursorV1 | null {
  if (!cursor.startsWith(EMBED_DUE_CURSOR_PREFIX)) return null;
  const payload = cursor.slice(EMBED_DUE_CURSOR_PREFIX.length);
  try {
    const bytes = decodeBase64(payload, 'base64url');
    if (encodeBase64(bytes, 'base64url') !== payload) return null;
    const parsed = SessionEmbedEnvelopeDueCursorV1Schema.safeParse(JSON.parse(textDecoder.decode(bytes)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const SessionDataKeyEnvelopeDueCursorV1Schema = lazyZodSchema(() => z.union([
  SessionDataKeyEnvelopeCursorV1Schema,
  z.string().check(z.refine(value => decodeSessionEmbedEnvelopeDueCursorV1(value) !== null
    || decodeSessionTeamHistoryDueCursorV1(value) !== null)),
]));

export const SessionDataKeyEnvelopeDueQueryV1Schema = lazyZodSchema(() => z.strictObject({
  limit: DataKeyEnvelopePageQueryV1Schema.shape.limit,
  cursor: z.optional(SessionDataKeyEnvelopeDueCursorV1Schema),
}));
export type SessionDataKeyEnvelopeDueQueryV1 = Readonly<z.infer<typeof SessionDataKeyEnvelopeDueQueryV1Schema>>;

const SessionAccountEnvelopeDeliveryV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('account'),
  directGrantId: SessionDataKeyEnvelopeRecipientAccountIdV1Schema,
}));

const SessionEmbedEnvelopeDeliveryV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('embed'),
  ...SessionEmbedRecipientV1Schema.shape,
}));

export const SessionDataKeyEnvelopeDeliveryV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  SessionAccountEnvelopeDeliveryV1Schema,
  SessionEmbedEnvelopeDeliveryV1Schema,
]));
export type SessionDataKeyEnvelopeDeliveryV1 = Readonly<z.infer<typeof SessionDataKeyEnvelopeDeliveryV1Schema>>;

export const SessionDataKeyEnvelopeDueRecipientV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    ...SessionAccountEnvelopeDeliveryV1Schema.shape,
    accountId: SessionDataKeyEnvelopeRecipientAccountIdV1Schema,
    currentRecipient: ResourceCurrentAccountRecipientV1Schema,
  }),
  SessionEmbedEnvelopeDeliveryV1Schema,
]));

export const SessionDataKeyEnvelopeDuePageV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    sessionId: asProtocolZod(SessionIdSchema),
    recipient: exactAnswerPart(SessionDataKeyEnvelopeDueRecipientV1Schema),
  })).check(z.maxLength(SESSION_DATA_KEY_ENVELOPE_PAGE_MAX_ENTRIES_V1)),
  /**
   * What the Home stores about each Embed in `items`, and on the first page about each limited token. The owner's
   * client proves it before sealing.
   */
  embeds: exactAnswerPart(z.array(z.strictObject({
    ...SessionEmbedRecipientV1Schema.shape,
    binding: EmbedSessionRecipientBindingSchema,
    targets: EmbedSessionTargetsV1Schema,
  }))),
  teamMembers: z.optional(z.array(exactAnswerPart(z.strictObject({
    teamId: SessionDataKeyEnvelopeRecipientAccountIdV1Schema,
    teamMembershipId: SessionDataKeyEnvelopeRecipientAccountIdV1Schema,
    recipientAccountId: SessionDataKeyEnvelopeRecipientAccountIdV1Schema,
  }))).check(z.maxLength(SESSION_DATA_KEY_ENVELOPE_PAGE_MAX_ENTRIES_V1))),
  nextCursor: z.nullable(SessionDataKeyEnvelopeDueCursorV1Schema),
})));
export type SessionDataKeyEnvelopeDuePageV1 = Readonly<z.infer<typeof SessionDataKeyEnvelopeDuePageV1Schema>>;

export type SessionDataKeyEnvelopeSummaryBucketV1 = keyof SessionDataKeyEnvelopeSummaryV1;

/**
 * The one owner of summary-bucket precedence. Unavailable recipient readiness
 * is exclusive: an inert tuple left behind by an earlier preparation cannot
 * report a Plain or inconsistent Account as prepared. Structural validity of
 * stored bytes is never a claim that the recipient can open them.
 */
export function classifySessionDataKeyEnvelopeItemV1(
  item: Pick<SessionDataKeyEnvelopeItemV1, 'envelopeState' | 'contentKey' | 'currentRecipient'>,
): SessionDataKeyEnvelopeSummaryBucketV1 {
  if (item.contentKey.status === 'unavailable' && !item.currentRecipient) return 'recipientKeyUnavailable';
  switch (item.envelopeState) {
    case 'prepared': return 'prepared';
    case 'missing': return 'pending';
    case 'invalid': return 'invalid';
  }
}

const SessionOtherRecipientEnvelopeFieldsV1Schema = lazyZodSchema(() => z.strictObject({
  encryptedDataKey: fixedDataKeyEnvelopeSchema(ENCRYPTED_DATA_KEY_OTHER_TAG),
  recipientContentPublicKeyFingerprint: ContentPublicKeyFingerprintSchema,
}));

export const PatchSessionDataKeyEnvelopeEntryV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    recipientAccountId: SessionDataKeyEnvelopeRecipientAccountIdV1Schema,
    encryptedDataKey: SessionLegacyDataKeyEnvelopeBytesV1Schema,
  }),
  z.strictObject({
    recipientAccountId: SessionDataKeyEnvelopeRecipientAccountIdV1Schema,
    ...SessionOtherRecipientEnvelopeFieldsV1Schema.shape,
  }),
  z.strictObject({
    recipientAccountId: SessionDataKeyEnvelopeRecipientAccountIdV1Schema,
    encryptedDataKey: fixedDataKeyEnvelopeSchema(ENCRYPTED_DATA_KEY_SELF_TAG),
    recipientContentPublicKeyFingerprint: ContentPublicKeyFingerprintSchema,
  }),
]));
export type PatchSessionDataKeyEnvelopeEntryV1 = Readonly<
  z.infer<typeof PatchSessionDataKeyEnvelopeEntryV1Schema>
>;

export const PatchSessionDataKeyEnvelopesV1Schema = lazyZodSchema(() => z.strictObject({
  delivery: z.optional(SessionAccountEnvelopeDeliveryV1Schema),
  entries: z.array(PatchSessionDataKeyEnvelopeEntryV1Schema).check(z.minLength(1), z.maxLength(SESSION_DATA_KEY_ENVELOPE_PAGE_MAX_ENTRIES_V1), z.refine((entries) => new Set(entries.map((entry) => entry.recipientAccountId)).size === entries.length, { message: 'Duplicate recipientAccountId' })),
  /** Required when the owner replaces their own copy, which goes alone: the stored copy they opened. */
  expectedOwnerDataEncryptionKey: z.optional(SessionDataKeyEnvelopeBytesV1Schema),
}));
export type PatchSessionDataKeyEnvelopesV1 = Readonly<{
  entries: readonly PatchSessionDataKeyEnvelopeEntryV1[];
  delivery?: z.infer<typeof SessionAccountEnvelopeDeliveryV1Schema>;
  expectedOwnerDataEncryptionKey?: string;
}>;

export const PatchSessionDataKeyEnvelopeRequestV1Schema = lazyZodSchema(() => z.union([
  PatchSessionDataKeyEnvelopesV1Schema,
  z.strictObject({
    delivery: SessionEmbedEnvelopeDeliveryV1Schema,
    encryptedDataKey: SessionEmbedRecipientEnvelopeV1Schema.shape.encryptedDataKey,
  }),
]));
export type PatchSessionDataKeyEnvelopeRequestV1 = PatchSessionDataKeyEnvelopesV1
  | Readonly<{ delivery: z.infer<typeof SessionEmbedEnvelopeDeliveryV1Schema>; encryptedDataKey: string }>;

/** The whole bounded request commits or rejects; there is no per-entry receipt. */
export const PatchSessionDataKeyEnvelopesResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  appliedCount: z.number().check(z.int(), z.nonnegative()),
})));
export type PatchSessionDataKeyEnvelopesResultV1 = Readonly<
  z.infer<typeof PatchSessionDataKeyEnvelopesResultV1Schema>
>;

/**
 * The single optional envelope a direct access-grant operation may carry.
 *
 * It is a versioned object rather than a bare Base64 string so the grant
 * operation can tell "this caller sent nothing" apart from "this caller sent
 * something this server cannot interpret", and so a Plain Session can answer
 * `invalid_request` for supplied recipient material instead of ignoring it.
 * Structural admission only: the sealed envelope still has to open against the
 * recipient's current binding, which stays with the Session envelope service.
 */
export const SessionRecipientEnvelopeInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ v: z.literal(1), encryptedDataKey: SessionLegacyDataKeyEnvelopeBytesV1Schema }),
  z.strictObject({ v: z.literal(1), ...SessionOtherRecipientEnvelopeFieldsV1Schema.shape }),
]));
export type SessionRecipientEnvelopeInputV1 = Readonly<
  z.infer<typeof SessionRecipientEnvelopeInputV1Schema>
>;

/** Stable codes decide the response; there are no per-item errors or retry flags. */
export const SessionDataKeyEnvelopeErrorCodeV1Schema = lazyZodSchema(() => z.enum([
  'invalid_request',
  'invalid_cursor',
  'session_not_found',
  'forbidden',
  'session_access_authentication_required',
  'session_access_authentication_unavailable',
  'data_key_not_required',
  'recipient_envelope_required',
  'recipient_changed',
  'recipient_key_unavailable',
  'session_data_key_unavailable',
]));
export type SessionDataKeyEnvelopeErrorCodeV1 = z.infer<typeof SessionDataKeyEnvelopeErrorCodeV1Schema>;
