import {
  type ConversationConnectionHistoryGapFactV1,
  type ConversationProviderDiagnosticV1,
  type ConversationProviderFailureReasonV1,
  type ConversationProviderReadinessAttentionCodeV1,
  type ConversationTransportFactReportInputV1,
} from '@happier-dev/channels-protocol/v1';
import {
  arePluginMachineExecutionOriginsEqual,
  getPluginMachineExecutionOriginRef,
  type PluginInvocationCaller,
} from '@happier-dev/plugin-sdk';
import {
  PluginMachineExecutionOriginV1Schema,
  PluginMachineExecutionRoutingV1JsonSchema,
  PluginMachineExecutionRoutingV1Schema,
  getPluginMachineExecutionRouting,
  type PluginMachineExecutionOriginV1,
  type PluginMachineExecutionRoutingV1,
} from '@happier-dev/plugin-sdk/actions';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/plugin-sdk/manifest';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';

/** A retained connection follows the current admitted provider at this placement. */
export type ConversationConnectionTransportOriginV1 = Readonly<Pick<PluginMachineExecutionRoutingV1, 'serverIdentityId' | 'machineId'>>;

export const ConversationConnectionTransportOriginV1JsonSchema: PluginJsonSchema = {
  type: 'object',
  properties: {
    serverIdentityId: PluginMachineExecutionRoutingV1JsonSchema.properties!.serverIdentityId!,
    machineId: PluginMachineExecutionRoutingV1JsonSchema.properties!.machineId!,
  },
  required: ['serverIdentityId', 'machineId'],
  additionalProperties: false,
};
const routingSchemaProperties = PluginMachineExecutionRoutingV1JsonSchema.properties!;
const CANONICAL_SERVER_IDENTITY_ID_MIN = routingSchemaProperties.serverIdentityId!.minLength ?? 1;
const CANONICAL_SERVER_IDENTITY_ID_MAX = routingSchemaProperties.serverIdentityId!.maxLength ?? 256;
const CANONICAL_SERVER_IDENTITY_ID_RE = new RegExp(routingSchemaProperties.serverIdentityId!.pattern!);
const CANONICAL_MACHINE_ID_MIN = routingSchemaProperties.machineId!.minLength ?? 1;
const CANONICAL_MACHINE_ID_MAX = routingSchemaProperties.machineId!.maxLength ?? 256;
const CANONICAL_MACHINE_ID_RE = new RegExp(routingSchemaProperties.machineId!.pattern!);
const CANONICAL_PLUGIN_ID_MIN = routingSchemaProperties.pluginId!.minLength ?? 3;
const CANONICAL_PLUGIN_ID_MAX = routingSchemaProperties.pluginId!.maxLength ?? 256;
const CANONICAL_PLUGIN_ID_RE = new RegExp(routingSchemaProperties.pluginId!.pattern!);
const CANONICAL_SHA256_DIGEST_RE = /^sha256:[a-f0-9]{64}$/;
const CANONICAL_MANAGED_INSTALL_SOURCES = new Set(['npm', 'archive', 'localPath', 'git']);

function hasExactOwnKeyCount(value: object, expectedKeys: number): boolean {
  let count = 0;
  for (const key in value) {
    if (Object.hasOwn(value, key)) {
      count += 1;
      if (count > expectedKeys) return false;
    }
  }
  return count === expectedKeys;
}

function isPlainRecordWithKeyCount(value: unknown, expectedKeys: number): value is Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && hasExactOwnKeyCount(value, expectedKeys);
}

function isCanonicalServerIdentityId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length >= CANONICAL_SERVER_IDENTITY_ID_MIN
    && value.length <= CANONICAL_SERVER_IDENTITY_ID_MAX
    && CANONICAL_SERVER_IDENTITY_ID_RE.test(value);
}

const placementValidator = compilePluginJsonSchema(ConversationConnectionTransportOriginV1JsonSchema);
export const ConversationConnectionTransportOriginV1Schema = {
  parse(value: unknown): ConversationConnectionTransportOriginV1 {
    if (
      isPlainRecordWithKeyCount(value, 2)
      && isCanonicalServerIdentityId(value.serverIdentityId)
      && isCanonicalMachineOrMaterializationId(value.machineId)
    ) {
      return value as ConversationConnectionTransportOriginV1;
    }
    if (!isValidPluginJsonSchemaValue(placementValidator, value)) throw new Error('Invalid Channels transport placement.');
    return value as ConversationConnectionTransportOriginV1;
  },
  safeParse(value: unknown) {
    try { return { success: true as const, data: this.parse(value) }; }
    catch (error) { return { success: false as const, error }; }
  },
};

export function getConversationConnectionTransportOrigin(origin: PluginMachineExecutionOriginV1): ConversationConnectionTransportOriginV1 {
  const { serverIdentityId, machineId } = getPluginMachineExecutionRouting(origin);
  return Object.freeze({ serverIdentityId, machineId });
}

export function getConversationConnectionExecutionRouting(origin: ConversationConnectionTransportOriginV1, providerPluginId: string): PluginMachineExecutionRoutingV1 {
  if (
    isPlainRecordWithKeyCount(origin, 2)
    && isCanonicalServerIdentityId(origin.serverIdentityId)
    && isCanonicalMachineOrMaterializationId(origin.machineId)
    && isCanonicalPluginId(providerPluginId)
    && !providerPluginId.includes('__proto__')
    && !providerPluginId.includes('constructor')
    && !providerPluginId.includes('prototype')
  ) {
    return {
      serverIdentityId: origin.serverIdentityId,
      machineId: origin.machineId,
      pluginId: providerPluginId,
    };
  }
  return PluginMachineExecutionRoutingV1Schema.parse({ ...origin, pluginId: providerPluginId });
}

export function areConversationConnectionTransportOriginsEqual(left: ConversationConnectionTransportOriginV1, right: ConversationConnectionTransportOriginV1): boolean {
  return left.serverIdentityId === right.serverIdentityId && left.machineId === right.machineId;
}

function isCanonicalTrimmedIdentity(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function isCanonicalMachineOrMaterializationId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length >= CANONICAL_MACHINE_ID_MIN
    && value.length <= CANONICAL_MACHINE_ID_MAX
    && CANONICAL_MACHINE_ID_RE.test(value);
}

function isCanonicalPluginId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length >= CANONICAL_PLUGIN_ID_MIN
    && value.length <= CANONICAL_PLUGIN_ID_MAX
    && CANONICAL_PLUGIN_ID_RE.test(value);
}

function isUntrimmedString(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== value;
}

function isCanonicalBundledPackagedRuntime(value: unknown): boolean {
  if (!isPlainRecordWithKeyCount(value, 2)) return false;
  if (value.kind === 'cli_version_root') return isCanonicalTrimmedIdentity(value.versionRootId);
  if (value.kind === 'pinned_runner_snapshot') return isCanonicalTrimmedIdentity(value.snapshotId);
  if (value.kind === 'source_declaration') return isCanonicalTrimmedIdentity(value.packageName);
  return false;
}

function isCanonicalSourceCustody(value: unknown): 'valid' | 'invalid' | 'fallback' {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'invalid';
  const record = value as Readonly<Record<string, unknown>>;
  if (record.kind === 'development') {
    if (!isPlainRecordWithKeyCount(record, 2)) return 'invalid';
    if (isCanonicalTrimmedIdentity(record.registeredRootId)) return 'valid';
    return isUntrimmedString(record.registeredRootId) ? 'fallback' : 'invalid';
  }
  if (record.kind === 'managed') {
    if (!isPlainRecordWithKeyCount(record, 3)) return 'invalid';
    if (isCanonicalTrimmedIdentity(record.immutableGenerationId)
      && typeof record.installSource === 'string'
      && CANONICAL_MANAGED_INSTALL_SOURCES.has(record.installSource)) return 'valid';
    return isUntrimmedString(record.immutableGenerationId) ? 'fallback' : 'invalid';
  }
  if (record.kind === 'bundled_first_party') {
    if (!isPlainRecordWithKeyCount(record, 2)) return 'invalid';
    if (isCanonicalBundledPackagedRuntime(record.packagedRuntime)) return 'valid';
    return isPlainRecordWithKeyCount(record.packagedRuntime, 2) ? 'fallback' : 'invalid';
  }
  if (record.kind === 'account_release') {
    if (!isPlainRecordWithKeyCount(record, 4)) return 'invalid';
    if (isCanonicalPluginId(record.pluginId)
      && isCanonicalTrimmedIdentity(record.version)
      && typeof record.archiveDigestSha256 === 'string'
      && CANONICAL_SHA256_DIGEST_RE.test(record.archiveDigestSha256)) return 'valid';
    return isUntrimmedString(record.pluginId) || isUntrimmedString(record.version) || isUntrimmedString(record.archiveDigestSha256)
      ? 'fallback' : 'invalid';
  }
  return typeof record.kind === 'string' ? 'fallback' : 'invalid';
}

function sameValidatedPlainValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  const leftRecord = left as Readonly<Record<string, unknown>>;
  const rightRecord = right as Readonly<Record<string, unknown>>;
  for (const key of leftKeys) {
    if (!Object.hasOwn(rightRecord, key) || !sameValidatedPlainValue(leftRecord[key], rightRecord[key])) return false;
  }
  return true;
}

/**
 * Read only a complete host-stamped origin whose identity agrees with the
 * immediate caller. The candidate uses the stamp's own Home/Machine evidence,
 * never facts copied from a retained connection or mutable Action input.
 */
export function getSelfStampedPluginCallerExecutionOrigin(
  caller: PluginInvocationCaller | undefined,
): PluginMachineExecutionOriginV1 | undefined {
  if (caller?.kind !== 'plugin') return undefined;
  const rawOrigin: unknown = caller.executionOrigin;
  if (!isPlainRecordWithKeyCount(rawOrigin, 2)) return undefined;

  const serverIdentityId = rawOrigin.serverIdentityId;
  const hasCanonicalServerId = typeof serverIdentityId === 'string' && CANONICAL_SERVER_IDENTITY_ID_RE.test(serverIdentityId);
  if (!hasCanonicalServerId && !isUntrimmedString(serverIdentityId)) return undefined;

  if (Object.hasOwn(rawOrigin, 'sourceRef') && !Object.hasOwn(rawOrigin, 'materializationRef')) {
    const sourceRef = rawOrigin.sourceRef;
    if (!isPlainRecordWithKeyCount(sourceRef, 3)) return undefined;
    const custodyStatus = isCanonicalSourceCustody(sourceRef.sourceCustody);
    if (custodyStatus === 'invalid') return undefined;
    if (
      hasCanonicalServerId
      && custodyStatus === 'valid'
      && isCanonicalMachineOrMaterializationId(sourceRef.machineId)
      && isCanonicalPluginId(sourceRef.pluginId)
    ) {
      return sourceRef.pluginId === caller.pluginId
        && sameValidatedPlainValue(sourceRef.sourceCustody, caller.sourceCustody)
        ? rawOrigin as unknown as PluginMachineExecutionOriginV1
        : undefined;
    }
    if (
      custodyStatus === 'valid'
      && hasCanonicalServerId
      && !isUntrimmedString(sourceRef.machineId)
      && !isUntrimmedString(sourceRef.pluginId)
    ) {
      return undefined;
    }
  } else if (Object.hasOwn(rawOrigin, 'materializationRef') && !Object.hasOwn(rawOrigin, 'sourceRef')) {
    const materializationRef = rawOrigin.materializationRef;
    if (!isPlainRecordWithKeyCount(materializationRef, 3)) return undefined;
    if (
      hasCanonicalServerId
      && isCanonicalMachineOrMaterializationId(materializationRef.machineId)
      && isCanonicalMachineOrMaterializationId(materializationRef.materializationId)
      && isCanonicalPluginId(materializationRef.pluginId)
    ) {
      const mat = caller.materialization;
      return materializationRef.pluginId === caller.pluginId
        && isPlainRecordWithKeyCount(mat, 3)
        && mat.machineId === materializationRef.machineId
        && mat.materializationId === materializationRef.materializationId
        && mat.pluginId === materializationRef.pluginId
        ? rawOrigin as unknown as PluginMachineExecutionOriginV1
        : undefined;
    }
    if (
      hasCanonicalServerId
      && !isUntrimmedString(materializationRef.machineId)
      && !isUntrimmedString(materializationRef.materializationId)
      && !isUntrimmedString(materializationRef.pluginId)
    ) {
      return undefined;
    }
  } else {
    return undefined;
  }

  // Fallback for whitespace-padded or future schema variants: delegate to the
  // canonical Zod schema and validate caller agreement without duplicating logic.
  const origin = PluginMachineExecutionOriginV1Schema.safeParse(rawOrigin);
  if (!origin.success) return undefined;
  const ref = getPluginMachineExecutionOriginRef(origin.data);
  if (ref.pluginId !== caller.pluginId) return undefined;
  if ('sourceRef' in origin.data && sameValidatedPlainValue(origin.data.sourceRef.sourceCustody, caller.sourceCustody)) {
    return origin.data;
  }
  if ('materializationRef' in origin.data && sameValidatedPlainValue(origin.data.materializationRef, caller.materialization)) {
    return origin.data;
  }
  const candidate = PluginMachineExecutionOriginV1Schema.safeParse('sourceRef' in origin.data
    ? { serverIdentityId: origin.data.serverIdentityId, sourceRef: {
      machineId: ref.machineId, pluginId: caller.pluginId, sourceCustody: caller.sourceCustody,
    } }
    : { serverIdentityId: origin.data.serverIdentityId, materializationRef: caller.materialization });
  return candidate.success && arePluginMachineExecutionOriginsEqual(origin.data, candidate.data)
    ? origin.data
    : undefined;
}

/**
 * Canonical pure connection-lifecycle transitions shared by online management
 * Actions and Account-local desired-state CAS. The caller owns row revision,
 * provider invocation, confirmation, and final tombstoning; this module owns
 * only the field-sensitive Channel authority state.
 */

export type ConversationConnectionOverlapSafetyV1 =
  | 'safe'
  | 'providerExclusive';

export type ConversationConnectionDeletionStateV1 =
  | 'none'
  | 'pendingStopReconciliation'
  | 'finalizingDelete';

export type ConversationConnectionHistoryGapV1 = ConversationConnectionHistoryGapFactV1 & Readonly<{
  reportedAt: number;
}>;

/**
 * Provider-neutral, remotely repairable readiness attention retained by the
 * canonical connection lifecycle. A null value is the explicit current-ready
 * state; provider-specific recovery remains outside this common projection.
 */
export type ConversationConnectionProviderReadinessV1 = Readonly<{
  code: ConversationProviderReadinessAttentionCodeV1;
  diagnostic?: ConversationProviderDiagnosticV1;
}> | null;

export const CONVERSATION_CONNECTION_ORIGIN_MISMATCH = 'plugin_action_execution_origin_mismatch';

/** The retained configuration-attention diagnostic carries the exact host refusal code. */
export function hasConversationConnectionOriginMismatch(readiness: ConversationConnectionProviderReadinessV1): boolean {
  return readiness?.code === 'providerConfigurationInvalid'
    && readiness.diagnostic === CONVERSATION_CONNECTION_ORIGIN_MISMATCH;
}

/**
 * The sole durable receive-supervisor disposition. It records only provider
 * facts or the reduced cross-boundary Action error that survives execution;
 * it never turns a thrown error into a retryability decision.
 */
export type ConversationConnectionPollFailureEvidenceV1 =
  | Readonly<{
    kind: 'provider';
    reason: ConversationProviderFailureReasonV1;
    diagnostic?: string;
  }>
  | Readonly<{
    kind: 'action';
    code: string;
    message: string;
  }>;

export type ConversationConnectionPollFailureV1 =
  | Readonly<{
    phase: 'retryDue';
    attemptCount: number;
    retryNotBeforeMs: number;
    evidence: ConversationConnectionPollFailureEvidenceV1;
  }>
  | Readonly<{
    phase: 'blocked';
    attemptCount: number;
    retryNotBeforeMs: null;
    evidence: ConversationConnectionPollFailureEvidenceV1;
  }>;

/**
 * The lifecycle-owned projection of a validated private connection payload.
 * It intentionally excludes provider configuration, credentials, and origin:
 * this transition never decodes or reselects any of those authorities.
 */
export type ConversationConnectionLifecycleStateV1 = Readonly<{
  authorityEpoch: number;
  enabled: boolean;
  deletionState: ConversationConnectionDeletionStateV1;
  /** The precursor value is readable only; no current provider produces it. */
  overlapSafety: ConversationConnectionOverlapSafetyV1 | 'destructive';
  historyGap: ConversationConnectionHistoryGapV1 | null;
  providerReadiness: ConversationConnectionProviderReadinessV1;
  pollFailure: ConversationConnectionPollFailureV1 | null;
}>;

/** The Account-local policy facts mutable by the ordinary connection Action. */
export type ConversationConnectionRequestedStateV1 = Readonly<{
  enabled: boolean;
}>;

export type ConversationConnectionDeleteStartResultV1 =
  | Readonly<{ kind: 'deleteFinalizing'; connection: ConversationConnectionLifecycleStateV1 }>
  | Readonly<{ kind: 'rejoined'; connection: ConversationConnectionLifecycleStateV1 }>
  | Readonly<{ kind: 'rejected'; code: 'authorityEpochExhausted' }>;

export type ConversationConnectionTransferStartResultV1 =
  | Readonly<{ kind: 'transferred'; connection: ConversationConnectionLifecycleStateV1 }>
  | Readonly<{
    kind: 'rejected';
    code:
      | 'deleteInProgress'
      | 'authorityEpochExhausted';
  }>;

export type ConversationConnectionEnabledResultV1 =
  | Readonly<{ kind: 'updated'; connection: ConversationConnectionLifecycleStateV1 }>
  | Readonly<{ kind: 'unchanged'; connection: ConversationConnectionLifecycleStateV1 }>
  | Readonly<{
    kind: 'rejected';
    code: 'deleteInProgress' | 'authorityEpochExhausted';
  }>;

export type ConversationConnectionTransitionResultV1 = ConversationConnectionEnabledResultV1;

export type ConversationConnectionHistoryGapResultV1 =
  | Readonly<{ kind: 'recorded'; connection: ConversationConnectionLifecycleStateV1 }>
  | Readonly<{ kind: 'rejoined'; connection: ConversationConnectionLifecycleStateV1 }>
  | Readonly<{ kind: 'staleAuthority' }>;

export type ConversationConnectionProviderReadinessResultV1 =
  | Readonly<{ kind: 'recorded'; connection: ConversationConnectionLifecycleStateV1 }>
  | Readonly<{ kind: 'rejoined'; connection: ConversationConnectionLifecycleStateV1 }>
  | Readonly<{ kind: 'staleAuthority' }>;

const MAX_SAFE_INTEGER = 9_007_199_254_740_991;

function hasAuthoritySteps(
  authorityEpoch: number,
  steps: number,
): boolean {
  return authorityEpoch <= MAX_SAFE_INTEGER - steps;
}

type ConversationProviderReadinessFactV1 = Extract<
  ConversationTransportFactReportInputV1['fact'],
  Readonly<{ kind: 'providerReadiness' }>
>;

function providerReadinessFromFact(
  fact: ConversationProviderReadinessFactV1,
): ConversationConnectionProviderReadinessV1 {
  if (fact.status === 'ready') return null;
  return Object.freeze({
    code: fact.code,
    ...(fact.diagnostic === undefined ? {} : { diagnostic: fact.diagnostic }),
  });
}

function areConversationProviderReadinessStatesEqual(
  left: ConversationConnectionProviderReadinessV1,
  right: ConversationConnectionProviderReadinessV1,
): boolean {
  return left === right
    || (left !== null
      && right !== null
      && left.code === right.code
      && left.diagnostic === right.diagnostic);
}

export function transitionConversationConnection(input: Readonly<{
  current: ConversationConnectionLifecycleStateV1;
  requested: ConversationConnectionRequestedStateV1;
}>): ConversationConnectionTransitionResultV1 {
  const { current, requested } = input;
  if (current.deletionState !== 'none') {
    return { kind: 'rejected', code: 'deleteInProgress' };
  }
  const enabledChanged = current.enabled !== requested.enabled;
  if (!enabledChanged) {
    return { kind: 'unchanged', connection: current };
  }
  if (!hasAuthoritySteps(current.authorityEpoch, 1)) {
    return { kind: 'rejected', code: 'authorityEpochExhausted' };
  }

  return {
    kind: 'updated',
    connection: {
      ...current,
      enabled: requested.enabled,
      pollFailure: null,
      authorityEpoch: current.authorityEpoch + 1,
      historyGap: current.historyGap,
      providerReadiness: null,
    },
  };
}

/**
 * Withdraws connection admission in one generation change. The retained
 * deletion marker is only a recovery anchor for bounded dependent cleanup.
 */
export function startConversationConnectionDelete(input: Readonly<{
  current: ConversationConnectionLifecycleStateV1;
}>): ConversationConnectionDeleteStartResultV1 {
  const { current } = input;
  if (current.deletionState === 'finalizingDelete') {
    return { kind: 'rejoined', connection: current };
  }
  // A historical pending delete already withdrew this generation. Explicit
  // Delete recovers cleanup without demanding an unreachable worker's proof.
  const alreadyDeleting = current.deletionState !== 'none';
  if (!alreadyDeleting && !hasAuthoritySteps(current.authorityEpoch, 1)) {
    return { kind: 'rejected', code: 'authorityEpochExhausted' };
  }
  return {
    kind: 'deleteFinalizing',
    connection: {
      ...current,
      authorityEpoch: current.authorityEpoch + (alreadyDeleting ? 0 : 1),
      enabled: false,
      deletionState: 'finalizingDelete',
      providerReadiness: null,
      pollFailure: null,
    },
  };
}

/**
 * Replaces a connection's transport authority under the one
 * connection epoch. The caller has already proved immutable provider identity
 * and replacement setup/test facts. Retired workers lose admission at their
 * next observation; transfer does not retain a physical-stop obligation.
 */
export function startConversationConnectionTransfer(input: Readonly<{
  current: ConversationConnectionLifecycleStateV1;
  replacement: Readonly<{
    enabled: boolean;
    overlapSafety: ConversationConnectionOverlapSafetyV1;
    historyGap: ConversationConnectionHistoryGapV1 | null;
  }>;
}>): ConversationConnectionTransferStartResultV1 {
  const { current } = input;
  if (current.deletionState !== 'none') {
    return { kind: 'rejected', code: 'deleteInProgress' };
  }
  if (!hasAuthoritySteps(current.authorityEpoch, 1)) {
    return { kind: 'rejected', code: 'authorityEpochExhausted' };
  }
  const replacementAuthorityEpoch = current.authorityEpoch + 1;
  return {
    kind: 'transferred',
    connection: {
      ...current,
      authorityEpoch: replacementAuthorityEpoch,
      enabled: input.replacement.enabled,
      overlapSafety: input.replacement.overlapSafety,
      // An existing gap may fence checkpoint-first baseline coverage. A
      // transfer changes authority but must not clear that fence mid-stage;
      // the replacement provider's baseline re-enters and replaces its
      // checkpoint under the new revision.
      historyGap: current.historyGap ?? input.replacement.historyGap,
      providerReadiness: null,
      pollFailure: null,
    },
  };
}

/**
 * Persists only the first exact-current history-gap fact. Later reports rejoin
 * that evidence rather than replacing its timestamp or reason.
 */
export function recordConversationConnectionHistoryGap(input: Readonly<{
  current: ConversationConnectionLifecycleStateV1;
  reportedAuthorityEpoch: number;
  reportedAt: number;
  fact: ConversationConnectionHistoryGapFactV1;
}>): ConversationConnectionHistoryGapResultV1 {
  const { current, reportedAuthorityEpoch, reportedAt, fact } = input;
  if (
    current.deletionState !== 'none'
    || !current.enabled
    || reportedAuthorityEpoch !== current.authorityEpoch
  ) {
    return { kind: 'staleAuthority' };
  }
  if (current.historyGap !== null) {
    return { kind: 'rejoined', connection: current };
  }
  return {
    kind: 'recorded',
    connection: {
      ...current,
      // A transport report also carries its envelope discriminator (`kind`).
      // Retain only domain evidence accepted by the closed Account schema.
      historyGap: {
        reportedAt,
        reason: fact.reason,
        ...(fact.reason === 'providerHistoryUnavailable' && fact.diagnostic !== undefined
          ? { diagnostic: fact.diagnostic }
          : {}),
      },
      pollFailure: null,
    },
  };
}

/**
 * Records only current provider readiness through the connection owner. An
 * exact ready report clears prior remotely repairable attention; a changed
 * attention payload supersedes its stale diagnostic without changing
 * connection authority.
 */
export function recordConversationConnectionProviderReadiness(input: Readonly<{
  current: ConversationConnectionLifecycleStateV1;
  reportedAuthorityEpoch: number;
  fact: ConversationProviderReadinessFactV1;
}>): ConversationConnectionProviderReadinessResultV1 {
  const { current, reportedAuthorityEpoch, fact } = input;
  if (
    current.deletionState !== 'none'
    || !current.enabled
    || reportedAuthorityEpoch !== current.authorityEpoch
  ) {
    return { kind: 'staleAuthority' };
  }
  const providerReadiness = providerReadinessFromFact(fact);
  if (areConversationProviderReadinessStatesEqual(current.providerReadiness, providerReadiness)) {
    return { kind: 'rejoined', connection: current };
  }
  return {
    kind: 'recorded',
    connection: {
      ...current,
      providerReadiness,
    },
  };
}
