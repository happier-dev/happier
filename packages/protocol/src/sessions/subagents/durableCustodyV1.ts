import { readPaddedBase64DecodedLength } from '../../crypto/base64.js';
import { maxCodeUnits } from '../../strings/maxCodeUnits.js';
import { NonBlankOpaqueIdentifierSchema } from '../../strings/opaqueIdentifier.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from '../../zodRuntimePolicy.js';

import { AgentRuntimeJsonValueV1Schema } from '../../runtime/agentSessionV1.js';
import { PluginContributionLocalIdSchema } from '../../plugins/contributionIdentity.js';
import { PluginIdSchema } from '../../plugins/pluginId.js';
import {
  normalizePluginSourceCustodyV1,
  PluginSourceCustodyV1Schema,
  type PluginSourceCustodyV1,
} from '../../plugins/runtime/sourceCustody.js';
import { SubagentStatusV1Schema } from './subagentRefV1.js';
import { asProtocolZod } from "../../plugins/actions/internalProtocolZodAdapter.js";

export const SESSION_SUBAGENT_CUSTODY_CAPABILITY_V1 = 'session.subagents.durable-custody.v1' as const;
export const SESSION_SUBAGENT_CUSTODY_SUMMARY_PAGE_SIZE = 256;
export const MAX_SESSION_SUBAGENT_CUSTODY_RECEIPTS = 4_096;
export const MAX_SESSION_SUBAGENT_CUSTODY_RETIRED_GENERATIONS = 4_096;
export const MAX_SESSION_SUBAGENT_CUSTODY_ENCRYPTED_CONTENT_CODE_UNITS = 1_500_000;
export const SESSION_SUBAGENT_CUSTODY_RECEIPT_RETENTION_MS = 24 * 60 * 60 * 1_000;
const IndexedKeySchema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(191), z.refine((value) => value.trim().length > 0, 'must not be blank')));
const CustodyKeySchema = lazyZodSchema(() => z.string().check(z.regex(/^sha256:[a-f0-9]{64}$/u)));
const SubagentKeySchema = lazyZodSchema(() => z.string().check(z.regex(/^[a-f0-9]{64}$/u)));
const PublicSubagentIdSchema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(4_096), z.refine((value) => value.trim().length > 0, 'must not be blank')));
const PublicGroupIdSchema = lazyZodSchema(() => z.string().check(z.maxLength(4_096)));
const RevisionSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
const SessionSubagentCustodyContentFingerprintV1Schema = lazyZodSchema(() => z.union([
  z.string().check(z.regex(/^sha256:[a-f0-9]{64}$/u)),
  z.string().check(z.regex(/^hmac-sha256:[a-f0-9]{64}$/u)),
]));
export type SessionSubagentCustodyContentFingerprintV1 = z.infer<typeof SessionSubagentCustodyContentFingerprintV1Schema>;

export const SESSION_SUBAGENT_CUSTODY_NATIVE_CHILD_FORMAT_V1 = 'native-child-v1' as const;
export const SessionSubagentCustodyNativeChildV1Schema = lazyZodSchema(() => z.strictObject({
  vendorSessionId: z.optional(NonBlankOpaqueIdentifierSchema),
  sidechainId: z.optional(NonBlankOpaqueIdentifierSchema),
  agentKind: z.optional(NonBlankOpaqueIdentifierSchema),
  label: z.optional(z.string()),
}));
export type SessionSubagentCustodyNativeChildV1 = z.infer<typeof SessionSubagentCustodyNativeChildV1Schema>;

export const SessionSubagentCustodyNativeProjectionV1Schema = lazyZodSchema(() => z.strictObject({
  observation: AgentRuntimeJsonValueV1Schema,
  nativeChild: SessionSubagentCustodyNativeChildV1Schema,
}));

const SessionSubagentCustodyContentEnvelopeSchema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('encrypted'),
    c: z.string().check(z.minLength(1), maxCodeUnits(MAX_SESSION_SUBAGENT_CUSTODY_ENCRYPTED_CONTENT_CODE_UNITS), z.refine((value) => readPaddedBase64DecodedLength(value) !== null)),
    format: z.optional(z.literal(SESSION_SUBAGENT_CUSTODY_NATIVE_CHILD_FORMAT_V1)),
  }),
  z.strictObject({
    t: z.literal('plain'), v: AgentRuntimeJsonValueV1Schema,
    format: z.optional(z.literal(SESSION_SUBAGENT_CUSTODY_NATIVE_CHILD_FORMAT_V1)),
  }),
]));
export const SessionSubagentCustodyContentV1Schema = lazyZodSchema(() => (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.values(descriptors).some((descriptor) => !('value' in descriptor))) return null;
  return value;
}), SessionSubagentCustodyContentEnvelopeSchema));
export type SessionSubagentCustodyContentV1 = z.infer<typeof SessionSubagentCustodyContentV1Schema>;
export type SessionSubagentCustodyDetailV1 = Extract<SessionSubagentCustodyContentV1, { t: 'plain' }>['v'];

export const SessionSubagentCustodyScopeV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  contributionId: asProtocolZod(PluginContributionLocalIdSchema),
  sourceCustody: PluginSourceCustodyV1Schema,
}));
export type SessionSubagentCustodyScopeV1 = z.infer<typeof SessionSubagentCustodyScopeV1Schema>;

const SESSION_SUBAGENT_CUSTODY_KEY_DOMAIN_V1 = 'happier:session-subagent-custody-key:v1\0';

export function createSessionSubagentCustodyKeyV1(
  params: SessionSubagentCustodyScopeV1 & Readonly<{ sessionId: string }>,
): `sha256:${string}` {
  const scope = SessionSubagentCustodyScopeV1Schema.parse({
    pluginId: params.pluginId,
    contributionId: params.contributionId,
    sourceCustody: params.sourceCustody,
  });
  const sessionId = IndexedKeySchema.parse(params.sessionId);
  return `sha256:${bytesToHex(sha256(utf8ToBytes(`${SESSION_SUBAGENT_CUSTODY_KEY_DOMAIN_V1}${JSON.stringify([
    scope.pluginId,
    scope.contributionId,
    normalizePluginSourceCustodyV1(scope.sourceCustody),
    sessionId,
  ])}`)))}`;
}

export function createSessionSubagentSourceCustodyStorageIdentityV1(
  custody: PluginSourceCustodyV1,
): Readonly<{ kind: PluginSourceCustodyV1['kind']; id: string }> {
  const normalized = normalizePluginSourceCustodyV1(custody);
  // Preserve current-development managed custody keys so retained rows remain
  // reachable after the additive source-discriminator backfill.
  if (normalized.kind === 'managed' && normalized.immutableGenerationId.length <= 191) {
    return Object.freeze({ kind: normalized.kind, id: normalized.immutableGenerationId });
  }
  const identity = normalized.kind === 'managed'
    ? [normalized.kind, normalized.immutableGenerationId]
    : normalized.kind === 'development'
      ? [normalized.kind, normalized.registeredRootId]
      : normalized.kind === 'account_release'
        ? [normalized.kind, normalized.pluginId, normalized.version, normalized.archiveDigestSha256]
      : normalized.packagedRuntime.kind === 'cli_version_root'
    ? [normalized.kind, normalized.packagedRuntime.kind, normalized.packagedRuntime.versionRootId]
    : normalized.packagedRuntime.kind === 'pinned_runner_snapshot'
      ? [normalized.kind, normalized.packagedRuntime.kind, normalized.packagedRuntime.snapshotId]
      : [normalized.kind, normalized.packagedRuntime.kind, normalized.packagedRuntime.packageName];
  return Object.freeze({
    kind: normalized.kind,
    id: `sha256:${bytesToHex(sha256(utf8ToBytes(JSON.stringify(identity))))}`,
  });
}

const SESSION_SUBAGENT_CUSTODY_DETAIL_DOMAIN_V1 = 'happier:session-subagent-custody-detail:v1\0';
const SESSION_SUBAGENT_CUSTODY_ENCRYPTED_FINGERPRINT_DOMAIN_V1 =
  'happier:session-subagent-custody-encrypted-fingerprint:v1\0';

function canonicalizeDetail(value: SessionSubagentCustodyDetailV1): SessionSubagentCustodyDetailV1 {
  if (Array.isArray(value)) return value.map(canonicalizeDetail);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, child]) => [key, canonicalizeDetail(child)]),
    );
  }
  return value;
}

export function serializeSessionSubagentCustodyDetailV1(value: SessionSubagentCustodyDetailV1): string {
  const parsed = AgentRuntimeJsonValueV1Schema.parse(value);
  return `${SESSION_SUBAGENT_CUSTODY_DETAIL_DOMAIN_V1}${JSON.stringify(canonicalizeDetail(parsed))}`;
}

export function createSessionSubagentCustodyPlainContentFingerprintV1(
  value: SessionSubagentCustodyDetailV1,
): SessionSubagentCustodyContentFingerprintV1 {
  return `sha256:${bytesToHex(sha256(utf8ToBytes(serializeSessionSubagentCustodyDetailV1(value))))}`;
}

export function serializeSessionSubagentCustodyEncryptedFingerprintInputV1(params: Readonly<{
  sessionId: string;
  custodyKey: string;
  detail: SessionSubagentCustodyDetailV1;
}>): string {
  const sessionId = IndexedKeySchema.parse(params.sessionId);
  const custodyKey = CustodyKeySchema.parse(params.custodyKey);
  const detail = serializeSessionSubagentCustodyDetailV1(params.detail);
  return `${SESSION_SUBAGENT_CUSTODY_ENCRYPTED_FINGERPRINT_DOMAIN_V1}${JSON.stringify([
    sessionId,
    custodyKey,
    detail,
  ])}`;
}

export const SessionSubagentCustodyRecordV1Schema = lazyZodSchema(() => z.strictObject({
  subagentId: PublicSubagentIdSchema,
  groupId: z.nullable(PublicGroupIdSchema),
  status: SubagentStatusV1Schema,
  revision: RevisionSchema,
  updatedAt: z.number().check(z.int(), z.nonnegative()),
}));
export type SessionSubagentCustodyRecordV1 = z.infer<typeof SessionSubagentCustodyRecordV1Schema>;

export const SessionSubagentCustodyMutationRequestV1Schema = lazyZodSchema(() => z.strictObject({
  operationId: IndexedKeySchema,
  scope: SessionSubagentCustodyScopeV1Schema,
  custodyKey: CustodyKeySchema,
  subagentId: PublicSubagentIdSchema,
  groupId: z.nullable(PublicGroupIdSchema),
  expectedRevision: z.nullable(RevisionSchema),
  status: SubagentStatusV1Schema,
  contentFingerprint: SessionSubagentCustodyContentFingerprintV1Schema,
  content: SessionSubagentCustodyContentV1Schema,
}).check(z.superRefine((value, context) => {
  const expectedPrefix = value.content.t === 'plain' ? 'sha256:' : 'hmac-sha256:';
  if (!value.contentFingerprint.startsWith(expectedPrefix)) {
    context.addIssue({
      code: 'custom',
      path: ['contentFingerprint'],
      message: 'Content fingerprint algorithm must match the content envelope',
    });
  }
})));
export type SessionSubagentCustodyMutationRequestV1 = z.infer<typeof SessionSubagentCustodyMutationRequestV1Schema>;

export const SessionSubagentCustodyMutationResponseV1Schema = lazyZodSchema(() => z.strictObject({
  record: SessionSubagentCustodyRecordV1Schema,
  replayed: z.boolean(),
}));
export type SessionSubagentCustodyMutationResponseV1 = z.infer<typeof SessionSubagentCustodyMutationResponseV1Schema>;

export const SessionSubagentCustodyListQueryV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  contributionId: asProtocolZod(PluginContributionLocalIdSchema),
  sourceCustody: (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform((value) => {
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value) as unknown; } catch { return null; }
  }), PluginSourceCustodyV1Schema),
  custodyKey: CustodyKeySchema,
  contentFor: z.optional(PublicSubagentIdSchema),
  after: z.optional(SubagentKeySchema),
}).check(z.refine(query => query.contentFor === undefined || query.after === undefined,
  'An exact child read cannot be paged')));
export type SessionSubagentCustodyListQueryV1 = z.infer<typeof SessionSubagentCustodyListQueryV1Schema>;

export const SessionSubagentCustodyPageV1Schema = lazyZodSchema(() => z.strictObject({
  records: z.array(SessionSubagentCustodyRecordV1Schema).check(z.maxLength(SESSION_SUBAGENT_CUSTODY_SUMMARY_PAGE_SIZE)),
  nextCursor: z.optional(SubagentKeySchema),
}));
export type SessionSubagentCustodyPageV1 = z.infer<typeof SessionSubagentCustodyPageV1Schema>;

export const SessionSubagentCustodyContentRecordV1Schema = lazyZodSchema(() => z.extend(SessionSubagentCustodyRecordV1Schema, {
  content: SessionSubagentCustodyContentV1Schema,
}));
export type SessionSubagentCustodyContentRecordV1 = z.infer<typeof SessionSubagentCustodyContentRecordV1Schema>;

export const SessionSubagentCustodyContentPageV1Schema = lazyZodSchema(() => z.strictObject({
  records: z.array(SessionSubagentCustodyContentRecordV1Schema).check(z.maxLength(1)),
}));

export const SessionSubagentCustodyRetirementRequestV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  sourceCustody: PluginSourceCustodyV1Schema,
}));
export type SessionSubagentCustodyRetirementRequestV1 = z.infer<typeof SessionSubagentCustodyRetirementRequestV1Schema>;

export const SessionSubagentCustodyRetirementResponseV1Schema = lazyZodSchema(() => z.strictObject({
  retired: z.literal(true),
}));
export type SessionSubagentCustodyRetirementResponseV1 = z.infer<typeof SessionSubagentCustodyRetirementResponseV1Schema>;

export const SessionSubagentCustodyCapabilityV1Schema = lazyZodSchema(() => z.strictObject({
  capability: z.literal(SESSION_SUBAGENT_CUSTODY_CAPABILITY_V1),
  summaryPageSize: z.literal(SESSION_SUBAGENT_CUSTODY_SUMMARY_PAGE_SIZE),
  maxReceipts: z.literal(MAX_SESSION_SUBAGENT_CUSTODY_RECEIPTS),
  receiptRetentionMs: z.literal(SESSION_SUBAGENT_CUSTODY_RECEIPT_RETENTION_MS),
}));
export type SessionSubagentCustodyCapabilityV1 = z.infer<typeof SessionSubagentCustodyCapabilityV1Schema>;

export function isSessionSubagentStatusTransitionAllowed(current: string, next: string): boolean {
  const terminalStatuses = new Set(['completed', 'failed', 'aborted']);
  return !terminalStatuses.has(current) || current === next;
}
