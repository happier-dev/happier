import { lazyZodSchema } from '../../lazyZodSchema.js';
import { NonBlankOpaqueIdentifierSchema, readNonBlankOpaqueIdentifier } from '../../strings/opaqueIdentifier.js';
import { z } from '../../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';

import { PluginContributionIdentityV1Schema } from '../../plugins/contributionIdentity.js';
import { PluginAgentExternalSessionLinkDataSchema } from '../../plugins/contributions/agentExternalSessions.js';
import { RuntimeDescriptorV1Schema } from '../metadata/runtimeDescriptorV1.js';
import {
  ExternalSessionsAgentIdSchema,
  ExternalSessionsSourceSchema,
} from './sourceCatalog.js';
import type { ExternalSessionTranscriptRawMessageV1 } from './daemonRpcV1.js';
import { asProtocolZod } from "../../plugins/actions/internalProtocolZodAdapter.js";

export type ExternalSessionFollowPolicy = 'attached_only' | 'background_follow';

export type ExternalSessionFollowPolicyV1 = Readonly<{
  v: 1;
  policy: ExternalSessionFollowPolicy;
  updatedAtMs?: number;
}>;

const ExternalSessionFollowPolicyV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  policy: z.enum(['attached_only', 'background_follow']),
  updatedAtMs: z.optional(z.pipe(z.number().check(z.nonnegative()), z.transform((value) => Math.trunc(value)))),
}));

export const ExternalSessionFollowStatusValueV1Schema = lazyZodSchema(() => z.enum([
  'disabled',
  'paused',
  'reacquiring',
  'active',
  'error',
]));

export type ExternalSessionFollowStatusValueV1 = z.infer<
  typeof ExternalSessionFollowStatusValueV1Schema
>;

export const ExternalSessionFollowStatusV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  status: ExternalSessionFollowStatusValueV1Schema,
  reason: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
  updatedAtMs: z.number().check(z.int(), z.minimum(0)),
}));

export type ExternalSessionFollowStatusV1 = z.infer<
  typeof ExternalSessionFollowStatusV1Schema
>;

export const ExternalSessionFollowIssueV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  code: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
  message: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(2_000))),
  retryable: z.optional(z.boolean()),
  observedAtMs: z.number().check(z.int(), z.minimum(0)),
}));

export type ExternalSessionFollowIssueV1 = z.infer<
  typeof ExternalSessionFollowIssueV1Schema
>;

export type ExternalSessionAttentionV1 = Readonly<{
  observedProgressToken?: string;
  viewedProgressToken?: string;
  observedAtMs?: number;
  viewedAtMs?: number;
}>;

export type ExternalSessionReadPosition = Readonly<{ token?: string; atMs?: number }>;

export type ExternalSessionObservedProgress = Readonly<{
  token: string;
  atMs: number;
}>;

export const LinkedExternalSessionQualifiedIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  agent: asProtocolZod(PluginContributionIdentityV1Schema),
  source: z.strictObject({
    kind: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
    contractVersion: z.literal(1),
  }),
}));

export type LinkedExternalSessionQualifiedIdentityV1 = z.infer<
  typeof LinkedExternalSessionQualifiedIdentityV1Schema
>;

export function buildLinkedExternalSessionQualifiedIdentityV1(input: Readonly<{
  agent: z.input<typeof PluginContributionIdentityV1Schema>;
  sourceKind: string;
}>): LinkedExternalSessionQualifiedIdentityV1 {
  return LinkedExternalSessionQualifiedIdentityV1Schema.parse({
    v: 1,
    agent: input.agent,
    source: {
      kind: input.sourceKind,
      contractVersion: 1,
    },
  });
}

// Released/predecessor read compatibility is intentionally scoped to the
// `directSessionV1` envelope, whose immutable writers used `providerId`.
function normalizeLegacyLinkedExternalSessionIdentity(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (
    !Object.hasOwn(record, 'providerId')
    || Object.hasOwn(record, 'agentId')
    || Object.hasOwn(record, 'runtimeDescriptorV1')
    || Object.hasOwn(record, 'qualifiedIdentity')
    || Object.hasOwn(record, 'linkData')
  ) {
    return undefined;
  }
  const legacyAgentId = ExternalSessionsAgentIdSchema.safeParse(record.providerId);
  if (!legacyAgentId.success) return undefined;
  const { providerId: _legacyProviderId, agentRuntimeDescriptorV1, ...rest } = record;
  const runtimeDescriptor = RuntimeDescriptorV1Schema.safeParse(
    agentRuntimeDescriptorV1,
  );
  return {
    ...rest,
    agentId: legacyAgentId.data,
    ...(runtimeDescriptor.success ? { runtimeDescriptorV1: runtimeDescriptor.data } : {}),
  };
}

// Stable/preview CLI writers could persist Codex's runtime selector directly
// on the generic linked-session envelope. Current writers use the opaque
// runtime descriptor/linkData instead. Keep this read-only seam until those
// persisted rows are migrated or the originating releases are unsupported.
function normalizeReleasedCodexRuntimeMode(value: unknown): string {
  const mode = typeof value === 'string' ? value.trim() : '';
  if (mode === 'mcp') return 'appServer';
  if (mode === 'mcp_resume') return 'acp';
  return mode;
}

type ReleasedCodexBackendMode = 'acp' | 'appServer';

function normalizeReleasedLinkedExternalSessionRuntime(value: unknown): Readonly<{
  link: unknown;
  releasedCodexBackendMode?: ReleasedCodexBackendMode;
}> {
  const record = asRecord(value);
  if (!record) return { link: value };
  // Check known forbidden aliases before the stored projection drops extras.
  // Released envelopes consume these fields at their existing identity seam.
  if (Object.hasOwn(record, 'providerId') || Object.hasOwn(record, 'agentRuntimeDescriptorV1')) return { link: undefined };
  if (!Object.hasOwn(record, 'codexBackendMode')) return { link: value };
  const mode = normalizeReleasedCodexRuntimeMode(record.codexBackendMode);
  if (record.agentId !== 'codex' || !mode) return { link: undefined };
  const existingDescriptor = RuntimeDescriptorV1Schema.safeParse(record.runtimeDescriptorV1);
  if (record.runtimeDescriptorV1 !== undefined && !existingDescriptor.success) return { link: undefined };
  if (existingDescriptor.success) {
    const descriptorAgent = asRecord(existingDescriptor.data.agent);
    if (normalizeReleasedCodexRuntimeMode(descriptorAgent?.backendMode) !== mode) return { link: undefined };
  }
  const { codexBackendMode: _releasedCodexBackendMode, ...canonical } = record;
  return {
    link: {
      ...canonical,
      runtimeDescriptorV1: existingDescriptor.success
        ? existingDescriptor.data
        : {
            v: 1,
            agentId: 'codex',
            agent: {
              backendMode: mode,
              ...(readNonBlankOpaqueIdentifier(record.remoteSessionId)
                ? { providerSessionId: record.remoteSessionId as string }
                : {}),
            },
          },
    },
    ...(mode === 'acp' || mode === 'appServer' ? { releasedCodexBackendMode: mode } : {}),
  };
}

const LinkedExternalSessionV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    agentId: ExternalSessionsAgentIdSchema,
    machineId: z.string().check(z.minLength(1)),
    remoteSessionId: NonBlankOpaqueIdentifierSchema,
    source: ExternalSessionsSourceSchema,
    qualifiedIdentity: z.optional(LinkedExternalSessionQualifiedIdentityV1Schema),
    linkData: z.optional(PluginAgentExternalSessionLinkDataSchema),
    linkedAtMs: z.optional(z.number().check(z.int(), z.minimum(0))),
    lastKnownActivityAtMs: z.optional(z.number().check(z.int(), z.minimum(0))),
    followPolicyV1: z.optional(ExternalSessionFollowPolicyV1Schema),
    followStatusV1: z.optional(ExternalSessionFollowStatusV1Schema),
    lastFollowIssueV1: z.optional(ExternalSessionFollowIssueV1Schema),
    runtimeDescriptorV1: z.optional(RuntimeDescriptorV1Schema),
  }).check(z.superRefine((link, ctx) => {
    if (Object.hasOwn(link, 'providerId') || Object.hasOwn(link, 'agentRuntimeDescriptorV1')) {
      ctx.addIssue({
        code: 'custom',
        message: 'Canonical external-session metadata cannot use released legacy identity fields.',
      });
    }
    if (link.qualifiedIdentity && link.qualifiedIdentity.source.kind !== link.source.kind) {
      ctx.addIssue({
        code: 'custom',
        path: ['qualifiedIdentity', 'source', 'kind'],
        message: 'Qualified external-session source kind must match the linked source.',
      });
    }
  })));

export const CompatibleLinkedExternalSessionV1Schema = lazyZodSchema(() => (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(
  z.transform((value) => normalizeReleasedLinkedExternalSessionRuntime(value).link),
  LinkedExternalSessionV1Schema,
));

export type LinkedExternalSessionV1 = z.infer<typeof LinkedExternalSessionV1Schema>;

export const ExternalHistoryImportV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  agentId: ExternalSessionsAgentIdSchema,
  remoteSessionId: NonBlankOpaqueIdentifierSchema.check(z.maxLength(2_000)),
  importedAtMs: z.number().check(z.int(), z.minimum(0)),
  source: ExternalSessionsSourceSchema,
  linkData: z.optional(PluginAgentExternalSessionLinkDataSchema),
}));

export type ExternalHistoryImportV1 = z.infer<typeof ExternalHistoryImportV1Schema>;

export type ExternalHistoryImportMetadataResolutionV1 =
  | Readonly<{ state: 'absent' }>
  | Readonly<{
      state: 'valid';
      historyImport: ExternalHistoryImportV1;
    }>
  | Readonly<{
      state: 'invalid';
      error: 'external_history_import_invalid';
    }>;

// Stable cli-v0.2.1, preview cli-v0.2.2-preview.1775586717.26498, and the
// inspected predecessor remote-dev@17bcdb9e24479ee5fa642c53ccdcfe883eb9cc81
// persisted this tombstone with `providerId`. Keep this read adapter until
// those writers are unsupported and their persisted layout-0 rows are
// migrated or proven absent. Canonical writes remain agentId-only through
// ExternalHistoryImportV1Schema.
function normalizeReleasedExternalHistoryImportIdentity(value: unknown): unknown {
  const record = asRecord(value);
  if (!record || !Object.hasOwn(record, 'providerId')) return value;
  if (Object.hasOwn(record, 'agentId') || Object.hasOwn(record, 'linkData')) {
    return undefined;
  }
  const legacyAgentId = ExternalSessionsAgentIdSchema.safeParse(record.providerId);
  if (!legacyAgentId.success) return undefined;
  const { providerId: _legacyProviderId, ...rest } = record;
  return {
    ...rest,
    agentId: legacyAgentId.data,
  };
}

const LEGACY_LINKED_SESSION_METADATA_KEY = 'direct' + 'SessionV1';

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function resolveExternalHistoryImportV1FromMetadata(
  metadata: unknown,
  purpose: 'input' | 'stored' = 'input',
): ExternalHistoryImportMetadataResolutionV1 {
  const record = asRecord(metadata);
  if (!record || !Object.hasOwn(record, 'externalHistoryImportV1')) {
    return { state: 'absent' };
  }
  const parsed = (purpose === 'stored' ? createStoredReadSchema(ExternalHistoryImportV1Schema) : ExternalHistoryImportV1Schema).safeParse(
    normalizeReleasedExternalHistoryImportIdentity(record.externalHistoryImportV1),
  );
  return parsed.success
    ? { state: 'valid', historyImport: parsed.data }
    : { state: 'invalid', error: 'external_history_import_invalid' };
}

export function readExternalHistoryImportV1FromMetadata(
  metadata: unknown,
): ExternalHistoryImportV1 | null {
  const resolution = resolveExternalHistoryImportV1FromMetadata(metadata, 'stored');
  return resolution.state === 'valid' ? resolution.historyImport : null;
}

function projectReleasedProjectIdLinkData(
  link: LinkedExternalSessionV1,
): LinkedExternalSessionV1 {
  if (
    link.qualifiedIdentity !== undefined
    || link.linkData !== undefined
    || link.source.kind !== 'claudeConfig'
  ) {
    return link;
  }

  const source = asRecord(link.source);
  const projectId = typeof source?.projectId === 'string'
    ? source.projectId.trim()
    : '';
  if (!projectId) return link;

  // Read-forward support for cli-v0.2.1 (b1d15a8),
  // cli-v0.2.2-preview.1775586717.26498 (4913c1e), and the inspected
  // remote-dev predecessor at 17bcdb9e: those writers persisted Claude's
  // project identity only in source.projectId. The public Claude contribution
  // owns strict current linkData writes, so this projection is intentionally
  // limited to unqualified persisted rows. Remove it only after those writers
  // are unsupported and historical source-only rows are migrated or absent.
  return {
    ...link,
    linkData: PluginAgentExternalSessionLinkDataSchema.parse({ projectId }),
  };
}

type LinkedExternalSessionReadV1 = Readonly<{
  linkedSession: LinkedExternalSessionV1;
  /** Read-only provenance for the exact released envelope selector. */
  releasedCodexBackendMode?: ReleasedCodexBackendMode;
}>;

function readLinkedExternalSessionV1(
  value: unknown,
  source: 'canonical' | 'released',
  purpose: 'input' | 'stored',
): LinkedExternalSessionReadV1 | null {
  const { link, ...compatibility } = normalizeReleasedLinkedExternalSessionRuntime(
    source === 'released' ? normalizeLegacyLinkedExternalSessionIdentity(value) : value,
  );
  const schema = purpose === 'stored' ? createStoredReadSchema(LinkedExternalSessionV1Schema) : LinkedExternalSessionV1Schema;
  const parsed = schema.safeParse(link);
  if (!parsed.success) return null;
  return {
    linkedSession: source === 'released' ? projectReleasedProjectIdLinkData(parsed.data) : parsed.data,
    ...compatibility,
  };
}

export function buildLinkedExternalSessionMetadataV1(
  metadata: unknown,
  link: LinkedExternalSessionV1,
): Record<string, unknown> {
  const parsed = LinkedExternalSessionV1Schema.parse(link);
  const record = asRecord(metadata) ?? {};
  const { [LEGACY_LINKED_SESSION_METADATA_KEY]: _released, ...currentRecord } = record;

  return {
    ...currentRecord,
    externalSessionV1: parsed,
  };
}

export type LinkedExternalSessionResolutionErrorV1 =
  | 'linked_session_not_found'
  | 'linked_session_invalid'
  | 'linked_session_reconciliation_required';

export type LinkedExternalSessionResolutionReasonV1 =
  | 'metadata_not_object'
  | 'canonical_invalid'
  | 'legacy_invalid'
  | 'identity_conflict'
  | 'source_conflict'
  | 'runtime_conflict'
  | 'follow_policy_conflict'
  | 'unsupported_mutable_field_conflict';

export type LinkedExternalSessionMetadataResolutionV1 =
  | (LinkedExternalSessionReadV1 & Readonly<{
      ok: true;
      source: 'canonical' | 'released' | 'reconciled_legacy_follow_policy';
    }>)
  | Readonly<{
      ok: false;
      error: LinkedExternalSessionResolutionErrorV1;
      reason: LinkedExternalSessionResolutionReasonV1;
    }>;

function areSemanticallyEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((value, index) => areSemanticallyEqual(value, right[index]));
  }
  const leftRecord = asRecord(left);
  const rightRecord = asRecord(right);
  if (!leftRecord || !rightRecord) return false;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every(
      (key, index) =>
        key === rightKeys[index]
        && areSemanticallyEqual(leftRecord[key], rightRecord[key]),
    );
}

function reconciliationRequired(
  reason: LinkedExternalSessionResolutionReasonV1,
): LinkedExternalSessionMetadataResolutionV1 {
  return {
    ok: false,
    error: 'linked_session_reconciliation_required',
    reason,
  };
}

/**
 * Canonical persisted-link admission for current and provenance-supported
 * historical dual-envelope rows. Current writes emit only the canonical
 * envelope. If a predecessor mutated only its historical row, this owner must
 * not silently select stale canonical data.
 *
 * Only follow policy has a provenance-proven timestamped merge contract.
 * Identity, source, runtime, and every other mutable-field divergence requires
 * explicit relink/reconciliation before an effect. Remove the dual-row branch
 * with the rollback projection after the supported old readers/writers and
 * historical dual rows are unreachable.
 */
export function resolveLinkedExternalSessionMetadataV1(
  metadata: unknown,
  purpose: 'input' | 'stored' = 'input',
): LinkedExternalSessionMetadataResolutionV1 {
  const record = asRecord(metadata);
  if (!record) {
    return {
      ok: false,
      error: 'linked_session_not_found',
      reason: 'metadata_not_object',
    };
  }

  const hasCanonical = Object.hasOwn(record, 'externalSessionV1');
  const hasLegacy = Object.hasOwn(record, LEGACY_LINKED_SESSION_METADATA_KEY);
  const canonicalRead = hasCanonical
    ? readLinkedExternalSessionV1(record.externalSessionV1, 'canonical', purpose)
    : null;
  if (hasCanonical && !canonicalRead) {
    return {
      ok: false,
      error: 'linked_session_invalid',
      reason: 'canonical_invalid',
    };
  }
  if (!canonicalRead) {
    const legacy = hasLegacy
      ? readLinkedExternalSessionV1(record[LEGACY_LINKED_SESSION_METADATA_KEY], 'released', purpose)
      : null;
    return legacy
      ? { ok: true, source: 'released', ...legacy }
      : {
          ok: false,
          error: hasLegacy ? 'linked_session_invalid' : 'linked_session_not_found',
          reason: hasLegacy ? 'legacy_invalid' : 'metadata_not_object',
        };
  }
  if (!hasLegacy) {
    return { ok: true, source: 'canonical', ...canonicalRead };
  }

  const legacyRead = readLinkedExternalSessionV1(
    record[LEGACY_LINKED_SESSION_METADATA_KEY],
    'released',
    purpose,
  );
  if (!legacyRead) return reconciliationRequired('legacy_invalid');
  const canonical = canonicalRead.linkedSession;
  const legacy = legacyRead.linkedSession;

  if (
    canonical.agentId !== legacy.agentId
    || canonical.machineId !== legacy.machineId
    || canonical.remoteSessionId !== legacy.remoteSessionId
    || canonical.linkedAtMs !== legacy.linkedAtMs
  ) {
    return reconciliationRequired('identity_conflict');
  }
  if (!areSemanticallyEqual(canonical.source, legacy.source)) {
    return reconciliationRequired('source_conflict');
  }
  if (
    !areSemanticallyEqual(
      canonical.runtimeDescriptorV1,
      legacy.runtimeDescriptorV1,
    )
  ) {
    return reconciliationRequired('runtime_conflict');
  }

  const canonicalPolicyRaw = canonical.followPolicyV1;
  const legacyPolicyRaw = legacy.followPolicyV1;
  let linkedSession = canonical;
  let source: Extract<
    LinkedExternalSessionMetadataResolutionV1,
    Readonly<{ ok: true }>
  >['source'] = 'canonical';
  if (!areSemanticallyEqual(canonicalPolicyRaw, legacyPolicyRaw)) {
    const canonicalPolicy = readExternalSessionFollowPolicyV1(canonicalPolicyRaw);
    const legacyPolicy = readExternalSessionFollowPolicyV1(legacyPolicyRaw);
    if (
      !canonicalPolicy
      || !legacyPolicy
      || canonicalPolicy.updatedAtMs === undefined
      || legacyPolicy.updatedAtMs === undefined
      || canonicalPolicy.updatedAtMs === legacyPolicy.updatedAtMs
    ) {
      return reconciliationRequired('follow_policy_conflict');
    }
    if (legacyPolicy.updatedAtMs > canonicalPolicy.updatedAtMs) {
      linkedSession = {
        ...canonical,
        followPolicyV1: legacyPolicy,
      };
      source = 'reconciled_legacy_follow_policy';
    }
  }

  const {
    qualifiedIdentity: _canonicalQualifiedIdentity,
    linkData: _canonicalLinkData,
    followPolicyV1: _canonicalFollowPolicy,
    ...canonicalShared
  } = canonical;
  const {
    qualifiedIdentity: _legacyQualifiedIdentity,
    linkData: _legacyLinkData,
    followPolicyV1: _legacyFollowPolicy,
    ...legacyShared
  } = legacy;
  if (!areSemanticallyEqual(canonicalShared, legacyShared)) {
    return reconciliationRequired('unsupported_mutable_field_conflict');
  }

  return { ok: true, source, ...canonicalRead, linkedSession };
}

/**
 * Transcript-storage authority for one Session, derived from the single
 * canonical link resolution.
 *
 * `persisted` is a POSITIVE fact — the metadata proves no link was ever
 * written. A link that exists but cannot be trusted (malformed canonical row,
 * or a dual-row divergence that only an explicit relink can settle) is neither
 * `direct` nor `persisted`: it is unresolved, and every authority path must
 * refuse before an effect rather than fall through to "hosted here".
 */
export type LinkedExternalSessionAuthorityV1 =
  | Readonly<{
      ok: true;
      transcriptStorage: 'direct';
      linkedSession: LinkedExternalSessionV1;
    }>
  | Readonly<{ ok: true; transcriptStorage: 'persisted' }>
  | Readonly<{
      ok: false;
      error: Exclude<LinkedExternalSessionResolutionErrorV1, 'linked_session_not_found'>;
      reason: LinkedExternalSessionResolutionReasonV1;
    }>;

/**
 * The single owner of "does this Session's transcript live with an external
 * Agent, or with us?".
 *
 * It exists because the nullable read below collapsed `not_found`, `invalid`
 * and `reconciliation_required` into one `null`, and every authority caller
 * then read that `null` as "safely hosted/persisted" — at exactly the moments
 * that stop a runtime, transition an Agent, or import a transcript. Consume
 * this instead of re-deriving the rule; a second classifier is a second
 * decision-maker.
 */
export function resolveLinkedExternalSessionAuthorityV1(
  metadata: unknown,
): LinkedExternalSessionAuthorityV1 {
  const resolved = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
  if (resolved.ok) {
    return { ok: true, transcriptStorage: 'direct', linkedSession: resolved.linkedSession };
  }
  if (resolved.error === 'linked_session_not_found') {
    return { ok: true, transcriptStorage: 'persisted' };
  }
  return { ok: false, error: resolved.error, reason: resolved.reason };
}

/**
 * Whether a stopped Session may only be started again through takeover.
 *
 * A link alone doesn't say so: a Session Happier itself ran without keeping its conversation on the Home has
 * one too. Only a runner writes `startedBy`, linking never does. An unreadable link always needs takeover.
 */
export function isExternalSessionTakeoverRequiredV1(metadata: unknown): boolean {
  const authority = resolveLinkedExternalSessionAuthorityV1(metadata);
  if (!authority.ok) return true;
  const startedBy = asRecord(metadata)?.startedBy;
  return authority.transcriptStorage === 'direct' && startedBy !== 'daemon' && startedBy !== 'terminal';
}

/**
 * Best-effort optional read for presentation and other non-authoritative
 * consumers: an unusable link reads as absent.
 *
 * NEVER use this to decide an effect. `null` here means "no usable link",
 * which is NOT the same fact as "no link exists" — use
 * {@link resolveLinkedExternalSessionAuthorityV1} (or
 * {@link resolveLinkedExternalSessionMetadataV1} when the failure reason
 * matters) anywhere the answer gates a stop, transition, handoff, import,
 * takeover, or any other mutation.
 */
export function readNonAuthoritativeLinkedExternalSessionV1FromMetadata(
  metadata: unknown,
): LinkedExternalSessionV1 | null {
  const resolved = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
  return resolved.ok ? resolved.linkedSession : null;
}

export function normalizeLinkedExternalSessionMetadataV1(metadata: unknown, purpose: 'input' | 'stored' = 'input'): Record<string, unknown> | null {
  const record = asRecord(metadata);
  if (!record) return null;

  const resolved = resolveLinkedExternalSessionMetadataV1(record, purpose);
  return resolved.ok
    ? buildLinkedExternalSessionMetadataV1(record, resolved.linkedSession)
    : record;
}

export function removeLinkedExternalSessionMetadataV1(metadata: unknown): Record<string, unknown> {
  const record = asRecord(metadata);
  const next: Record<string, unknown> = record ? { ...record } : {};
  delete next.externalSessionV1;
  delete next[LEGACY_LINKED_SESSION_METADATA_KEY];
  return next;
}

function normalizeOptionalToken(value: unknown): string | undefined {
  const token = typeof value === 'string' ? value.trim() : '';
  return token || undefined;
}

function normalizeOptionalTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

function compareProgressTokens(left: string, right: string): number {
  return left.localeCompare(right);
}

export function readExternalSessionFollowPolicyV1(value: unknown, purpose: 'input' | 'stored' = 'input'): ExternalSessionFollowPolicyV1 | null {
  const parsed = (purpose === 'stored' ? createStoredReadSchema(ExternalSessionFollowPolicyV1Schema) : ExternalSessionFollowPolicyV1Schema).safeParse(value);
  if (!parsed.success) return null;
  return {
    v: 1,
    policy: parsed.data.policy,
    ...(parsed.data.updatedAtMs !== undefined
      ? { updatedAtMs: parsed.data.updatedAtMs }
      : {}),
  };
}

export function readExternalSessionFollowStatusV1(
  value: unknown,
  purpose: 'input' | 'stored' = 'input',
): ExternalSessionFollowStatusV1 | null {
  const parsed = (purpose === 'stored' ? createStoredReadSchema(ExternalSessionFollowStatusV1Schema) : ExternalSessionFollowStatusV1Schema).safeParse(value);
  if (!parsed.success) return null;
  return {
    v: 1,
    status: parsed.data.status,
    ...(parsed.data.reason === undefined ? {} : { reason: parsed.data.reason }),
    updatedAtMs: parsed.data.updatedAtMs,
  };
}

export function readExternalSessionFollowIssueV1(
  value: unknown,
  purpose: 'input' | 'stored' = 'input',
): ExternalSessionFollowIssueV1 | null {
  const parsed = (purpose === 'stored' ? createStoredReadSchema(ExternalSessionFollowIssueV1Schema) : ExternalSessionFollowIssueV1Schema).safeParse(value);
  if (!parsed.success) return null;
  return {
    v: 1,
    code: parsed.data.code,
    ...(parsed.data.message === undefined ? {} : { message: parsed.data.message }),
    ...(parsed.data.retryable === undefined ? {} : { retryable: parsed.data.retryable }),
    observedAtMs: parsed.data.observedAtMs,
  };
}

export function buildExternalSessionFollowPolicyV1(
  value: Readonly<{
    policy: ExternalSessionFollowPolicy;
    updatedAtMs?: number;
  }>,
): ExternalSessionFollowPolicyV1 {
  const updatedAtMs = normalizeOptionalTimestamp(value.updatedAtMs);
  return {
    v: 1,
    policy: value.policy,
    ...(updatedAtMs !== undefined ? { updatedAtMs } : {}),
  };
}

export function readExternalSessionAttentionV1(value: unknown): ExternalSessionAttentionV1 | null {
  const candidate = asRecord(value);
  if (!candidate || candidate.v !== 1) return null;

  const observedProgressToken = normalizeOptionalToken(candidate.observedProgressToken);
  const viewedProgressToken = normalizeOptionalToken(candidate.viewedProgressToken);
  const observedAtMs = normalizeOptionalTimestamp(candidate.observedAtMs);
  const viewedAtMs = normalizeOptionalTimestamp(candidate.viewedAtMs);

  if (!observedProgressToken && !viewedProgressToken && observedAtMs === undefined && viewedAtMs === undefined) {
    return null;
  }

  return {
    ...(observedProgressToken ? { observedProgressToken } : {}),
    ...(viewedProgressToken ? { viewedProgressToken } : {}),
    ...(observedAtMs !== undefined ? { observedAtMs } : {}),
    ...(viewedAtMs !== undefined ? { viewedAtMs } : {}),
  };
}

export function buildExternalSessionAttentionV1(value: ExternalSessionAttentionV1) {
  return {
    v: 1 as const,
    ...(value.observedProgressToken ? { observedProgressToken: value.observedProgressToken } : {}),
    ...(value.viewedProgressToken ? { viewedProgressToken: value.viewedProgressToken } : {}),
    ...(value.observedAtMs !== undefined ? { observedAtMs: value.observedAtMs } : {}),
    ...(value.viewedAtMs !== undefined ? { viewedAtMs: value.viewedAtMs } : {}),
  };
}

export function deriveExternalSessionObservedProgress(
  items: ReadonlyArray<Pick<ExternalSessionTranscriptRawMessageV1, 'createdAtMs' | 'id'>>,
): ExternalSessionObservedProgress | null {
  let latest: ExternalSessionObservedProgress | null = null;
  for (const item of items) {
    if (item.createdAtMs === undefined) continue;
    const token = `${item.createdAtMs}:${item.id}`;
    if (!latest
      || item.createdAtMs > latest.atMs
      || (item.createdAtMs === latest.atMs && compareProgressTokens(token, latest.token) > 0)) {
      latest = { token, atMs: item.createdAtMs };
    }
  }
  return latest;
}

export function applyObservedProgressToExternalSessionAttentionV1(
  current: ExternalSessionAttentionV1 | null | undefined,
  progress: ExternalSessionObservedProgress | null | undefined,
): ExternalSessionAttentionV1 | null {
  const nextObservedProgress = progress ?? null;
  if (!nextObservedProgress) {
    return current ?? null;
  }

  const currentObservedAtMs = current?.observedAtMs;
  if (typeof currentObservedAtMs === 'number' && currentObservedAtMs > nextObservedProgress.atMs) {
    return current ?? null;
  }
  if (
    typeof currentObservedAtMs === 'number'
    && currentObservedAtMs === nextObservedProgress.atMs
    && typeof current?.observedProgressToken === 'string'
    && current.observedProgressToken.trim().length > 0
    && compareProgressTokens(current.observedProgressToken, nextObservedProgress.token) >= 0
  ) {
    return current ?? null;
  }
  if (
    current?.observedProgressToken === nextObservedProgress.token
    && currentObservedAtMs === nextObservedProgress.atMs
  ) {
    return current ?? null;
  }

  return {
    ...(current?.observedProgressToken ? { observedProgressToken: current.observedProgressToken } : {}),
    ...(current?.viewedProgressToken ? { viewedProgressToken: current.viewedProgressToken } : {}),
    ...(current?.observedAtMs !== undefined ? { observedAtMs: current.observedAtMs } : {}),
    ...(current?.viewedAtMs !== undefined ? { viewedAtMs: current.viewedAtMs } : {}),
    observedProgressToken: nextObservedProgress.token,
    observedAtMs: nextObservedProgress.atMs,
  };
}

export function markExternalSessionAttentionViewedV1(
  current: ExternalSessionAttentionV1 | null | undefined,
  shown?: ExternalSessionReadPosition | null,
): ExternalSessionAttentionV1 | null {
  if (!current) return null;
  if (shown === null) return current;

  const viewedAtMs = current.viewedAtMs;
  const viewedToken = current.viewedProgressToken;
  if (shown && viewedToken !== undefined && viewedToken !== shown.token
    && shown.token !== current.observedProgressToken
    && (shown.atMs === undefined || viewedAtMs === undefined || shown.atMs < viewedAtMs
      || (shown.atMs === viewedAtMs && (!shown.token || compareProgressTokens(shown.token, viewedToken) <= 0)))) {
    return current;
  }
  if (shown && viewedAtMs !== undefined && shown.atMs !== undefined && shown.atMs < viewedAtMs) return current;

  const nextViewedProgressToken = shown === undefined ? current.observedProgressToken ?? viewedToken : shown.token;
  const nextViewedAtMs = shown === undefined ? current.observedAtMs ?? viewedAtMs : shown.atMs ?? viewedAtMs;

  if (
    current.viewedProgressToken === nextViewedProgressToken
    && current.viewedAtMs === nextViewedAtMs
  ) {
    return current;
  }

  return {
    ...(current.observedProgressToken ? { observedProgressToken: current.observedProgressToken } : {}),
    ...(current.observedAtMs !== undefined ? { observedAtMs: current.observedAtMs } : {}),
    ...(nextViewedProgressToken ? { viewedProgressToken: nextViewedProgressToken } : {}),
    ...(nextViewedAtMs !== undefined ? { viewedAtMs: nextViewedAtMs } : {}),
  };
}

export function markExternalSessionAttentionUnreadV1(
  current: ExternalSessionAttentionV1 | null | undefined,
): ExternalSessionAttentionV1 | null {
  if (!current) return null;

  const hasObservedProgress = Boolean(current.observedProgressToken) || current.observedAtMs !== undefined;
  if (!hasObservedProgress) {
    return current;
  }

  if (current.viewedProgressToken === undefined && current.viewedAtMs === undefined) {
    return current;
  }

  return {
    ...(current.observedProgressToken ? { observedProgressToken: current.observedProgressToken } : {}),
    ...(current.observedAtMs !== undefined ? { observedAtMs: current.observedAtMs } : {}),
  };
}

export function deriveExternalSessionAttentionHasUnread(
  attention: ExternalSessionAttentionV1 | null | undefined,
): boolean | null {
  if (!attention) return null;

  if (attention.observedProgressToken) {
    if (!attention.viewedProgressToken) return true;
    return attention.observedProgressToken !== attention.viewedProgressToken;
  }

  if (attention.observedAtMs !== undefined) {
    if (attention.viewedAtMs === undefined) return true;
    return attention.observedAtMs > attention.viewedAtMs;
  }

  return null;
}
