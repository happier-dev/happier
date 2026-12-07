import { ExternalSessionAgentIdSchema, ExternalSessionSourceIdSchema } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import type { ExternalSessionAgentId, ExternalSessionSourceId, ExternalSessionsSource } from '@happier-dev/protocol';

import { clonePluginPlainData } from '../../plugins/runtime/plainData';
import type { ResolvedExternalSessionSourceProjection } from '../../plugins/projection/registry/externalSessionSources';
import { ExternalSessionProviderFailureError, type ExternalSessionProviderOps } from './providerOps';
import { isAgentExternalSessionsFailureCode, type AgentExternalSessionsFailureCode } from '@happier-dev/plugin-sdk/sessions/external';

export type ConfiguredExternalSessionSourceCandidate = Readonly<{
  agentId: string;
  /** Private Account provenance of a materialized non-default source. */
  accountScopeKey?: string | null;
}> & (
  | Readonly<{ source: unknown; refusal?: never }>
  | Readonly<{ source?: never; refusal: Omit<ConfiguredExternalSessionSourceRefusal, 'agentId'> }>
);

export type ConfiguredExternalSessionSourceEntry = Readonly<{
  agentId: ExternalSessionAgentId;
  sourceKey: ExternalSessionSourceId;
  source: ExternalSessionsSource;
  accountScopeKey?: string | null;
}>;

export type ConfiguredExternalSessionSourceSnapshotBasis = Readonly<{
  accountSettingsRevision: string;
}>;

export type ConfiguredExternalSessionSourceOccurrence = Readonly<{
  occurrenceId: string;
  isCurrent(): boolean;
}>;

/**
 * One configured candidate refused by source admission or its Agent's provider.
 *
 * These codes concern one candidate's identity fields, source admission, Agent
 * execution surface, or provider validation. One malformed candidate or failing Agent must not remove
 * every other Agent's configured sources, so the candidate is dropped and named
 * here instead of aborting the whole snapshot. Every host-decided failure
 * (`invalid_basis`, `source_undeclared`,
 * `agent_source_mismatch`, `agent_unavailable`, `duplicate_source_key`,
 * `retired_occurrence`, `account_settings_drift`) still fails the snapshot
 * closed: those mean the host's own basis, declaration index, or
 * key identity is untrustworthy, and a partial snapshot built on one of them
 * would silently publish an incomplete or order-dependent view of the user's
 * configuration as if it were complete.
 */
export type ConfiguredExternalSessionSourceRefusalCode =
  | 'malformed_source'
  | 'malformed_profile_id'
  | 'provider_ops_unavailable'
  | 'provider_source_invalid'
  | 'malformed_canonical_source';

export type ConfiguredExternalSessionSourceRefusal = Readonly<{
  agentId: string;
  code: ConfiguredExternalSessionSourceRefusalCode;
  message: string;
  providerCode?: AgentExternalSessionsFailureCode;
  /** The provider's owner may admit this source later; the next demand asks again. */
  retryable?: true;
}>;

export type ConfiguredExternalSessionSourceSnapshot = Readonly<{
  accountSettingsRevision: string;
  /** Candidate-specific refusals; see the type doc for the line drawn. */
  refusals: readonly ConfiguredExternalSessionSourceRefusal[];
  list: (basis: ConfiguredExternalSessionSourceSnapshotBasis) => readonly ConfiguredExternalSessionSourceEntry[];
  resolve: (
    agentId: ExternalSessionAgentId,
    sourceKey: ExternalSessionSourceId,
    basis: ConfiguredExternalSessionSourceSnapshotBasis,
  ) => ConfiguredExternalSessionSourceEntry | null;
}>;

export class ConfiguredExternalSessionSourceRegistryError extends Error {
  readonly providerCode?: AgentExternalSessionsFailureCode;
  readonly retryable?: true;
  readonly code:
    | 'invalid_basis'
    | 'malformed_source'
    | 'source_undeclared'
    | 'agent_unavailable'
    | 'agent_source_mismatch'
    | 'provider_ops_unavailable'
    | 'provider_source_invalid'
    | 'malformed_canonical_source'
    | 'duplicate_source_key'
    | 'retired_occurrence'
    | 'account_settings_drift';

  constructor(
    code: ConfiguredExternalSessionSourceRegistryError['code'],
    message: string,
    providerCode?: AgentExternalSessionsFailureCode,
    retryable?: boolean,
  ) {
    super(message);
    this.name = 'ConfiguredExternalSessionSourceRegistryError';
    this.code = code;
    if (providerCode) this.providerCode = providerCode;
    if (retryable === true) this.retryable = true;
  }
}

function requireSnapshotBasis(basis: ConfiguredExternalSessionSourceSnapshotBasis): void {
  if (!basis.accountSettingsRevision.trim()) {
    throw new ConfiguredExternalSessionSourceRegistryError(
      'invalid_basis',
      'Configured external-session sources require an account-settings revision identifier',
    );
  }
}

function projectionError(
  agentId: string,
  phase: 'configured' | 'canonical',
  result: Extract<ResolvedExternalSessionSourceProjection, { ok: false }>,
): ConfiguredExternalSessionSourceRegistryError {
  if (phase === 'canonical') {
    return new ConfiguredExternalSessionSourceRegistryError(
      'malformed_canonical_source',
      'Provider returned a malformed canonical external-session source',
    );
  }
  if (result.code === 'agent_unavailable') {
    return new ConfiguredExternalSessionSourceRegistryError(
      'agent_unavailable',
      `External-session Agent '${agentId}' is not installed`,
    );
  }
  if (result.code === 'agent_source_mismatch') {
    return new ConfiguredExternalSessionSourceRegistryError(
      'agent_source_mismatch',
      `Agent '${agentId}' does not own the configured external-session source kind`,
    );
  }
  if (result.code === 'source_undeclared') {
    return new ConfiguredExternalSessionSourceRegistryError(
      'source_undeclared',
      `Agent '${agentId}' does not declare the configured external-session source kind`,
    );
  }
  return new ConfiguredExternalSessionSourceRegistryError(
    'malformed_source',
    `Configured external-session source for agent '${agentId}' is malformed`,
  );
}

function cloneConfiguredSourceData<T>(
  value: T,
  code: 'malformed_source' | 'malformed_canonical_source',
  message: string,
): T {
  try {
    return clonePluginPlainData(value, {
      path: 'externalSessionSource',
      invalid: () => new ConfiguredExternalSessionSourceRegistryError(code, message),
    });
  } catch {
    throw new ConfiguredExternalSessionSourceRegistryError(code, message);
  }
}

function assertSnapshotCurrent(
  expected: ConfiguredExternalSessionSourceSnapshotBasis,
  actual: ConfiguredExternalSessionSourceSnapshotBasis,
): void {
  requireSnapshotBasis(actual);
  if (actual.accountSettingsRevision !== expected.accountSettingsRevision) {
    throw new ConfiguredExternalSessionSourceRegistryError(
      'account_settings_drift',
      'Configured external-session source snapshot is stale after an account settings update',
    );
  }
}

function configuredSourceIdentityKey(
  agentId: ExternalSessionAgentId,
  sourceKey: ExternalSessionSourceId,
): string {
  return JSON.stringify([agentId, sourceKey]);
}

const PARTICIPANT_REFUSAL_CODES: ReadonlySet<string> = new Set<
  ConfiguredExternalSessionSourceRefusalCode
>(['malformed_source', 'provider_ops_unavailable', 'provider_source_invalid', 'malformed_canonical_source']);

/**
 * Classifies a build failure as one participant's refusal, or as a host-integrity
 * failure that must still fail the whole snapshot closed.
 */
function readParticipantRefusal(
  agentId: ExternalSessionAgentId,
  error: unknown,
): ConfiguredExternalSessionSourceRefusal | null {
  if (!(error instanceof ConfiguredExternalSessionSourceRegistryError)) return null;
  if (!PARTICIPANT_REFUSAL_CODES.has(error.code)) return null;
  return Object.freeze({
    agentId,
    code: error.code as ConfiguredExternalSessionSourceRefusalCode,
    message: error.message,
    ...(error.providerCode ? { providerCode: error.providerCode } : {}),
    ...(error.retryable ? { retryable: true as const } : {}),
  });
}

export async function buildConfiguredExternalSessionSourceSnapshot(params: Readonly<{
  basis: ConfiguredExternalSessionSourceSnapshotBasis;
  candidates: readonly ConfiguredExternalSessionSourceCandidate[];
  readCurrentBasis?: () => ConfiguredExternalSessionSourceSnapshotBasis;
  resolveAgentOccurrence: (
    agentId: string,
  ) => ConfiguredExternalSessionSourceOccurrence | null;
  resolveSource: (
    agentId: string,
    source: unknown,
  ) => ResolvedExternalSessionSourceProjection | Promise<ResolvedExternalSessionSourceProjection>;
  resolveProviderOps: (agentId: string) => Promise<Pick<ExternalSessionProviderOps, 'validateSource'> | null> | Pick<ExternalSessionProviderOps, 'validateSource'> | null;
  /** Private follow-admission cancellation propagated to provider validation. */
  signal?: AbortSignal;
}>): Promise<ConfiguredExternalSessionSourceSnapshot> {
  requireSnapshotBasis(params.basis);
  const assertBuildCurrent = (): void => {
    let currentBasis: ConfiguredExternalSessionSourceSnapshotBasis;
    try {
      currentBasis = params.readCurrentBasis?.() ?? params.basis;
    } catch {
      throw new ConfiguredExternalSessionSourceRegistryError(
        'account_settings_drift',
        'Configured external-session source snapshot account settings are unavailable',
      );
    }
    assertSnapshotCurrent(params.basis, currentBasis);
  };
  assertBuildCurrent();
  const entries: ConfiguredExternalSessionSourceEntry[] = [];
  const refusals: ConfiguredExternalSessionSourceRefusal[] = [];
  const appendRefusal = (refusal: ConfiguredExternalSessionSourceRefusal): void => {
    if (!refusals.some((existing) => (
      existing.agentId === refusal.agentId
      && existing.code === refusal.code
      && existing.providerCode === refusal.providerCode
      && existing.retryable === refusal.retryable
      && existing.message === refusal.message
    ))) refusals.push(Object.freeze(refusal));
  };
  const entriesByIdentity = new Map<string, ConfiguredExternalSessionSourceEntry>();
  const occurrenceByIdentity = new Map<string, ConfiguredExternalSessionSourceOccurrence>();
  const providerOpsByAgentId = new Map<ExternalSessionAgentId, Pick<ExternalSessionProviderOps, 'validateSource'>>();

  /**
   * Canonicalizes one already-declared candidate through its own Agent's provider
   * leaf. Every failure raised here is decided inside that one participant, so
   * the caller converts it into a refusal instead of aborting the snapshot.
   * Occurrence retirement still escapes as `retired_occurrence`.
   */
  const admitThroughProviderLeaf = async (
    agentId: ExternalSessionAgentId,
    occurrence: ConfiguredExternalSessionSourceOccurrence,
    parsed: Extract<ResolvedExternalSessionSourceProjection, { ok: true }>,
  ): Promise<Readonly<{ sourceKey: ExternalSessionSourceId; source: ExternalSessionsSource }>> => {
    let providerOps = providerOpsByAgentId.get(agentId) ?? null;
    if (!providerOps) {
      try {
        providerOps = await params.resolveProviderOps(agentId);
      } catch {
        assertBuildCurrent();
        if (!occurrence.isCurrent()) {
          throw new ConfiguredExternalSessionSourceRegistryError(
            'retired_occurrence',
            `Configured external-session source for Agent '${agentId}' belongs to a retired occurrence`,
          );
        }
        throw new ConfiguredExternalSessionSourceRegistryError(
          'provider_ops_unavailable',
          `External-session Agent operations are unavailable for '${agentId}'`,
        );
      }
      assertBuildCurrent();
      if (!occurrence.isCurrent()) {
        throw new ConfiguredExternalSessionSourceRegistryError(
          'retired_occurrence',
          `Configured external-session source for Agent '${agentId}' belongs to a retired occurrence`,
        );
      }
    }
    if (!providerOps) {
      throw new ConfiguredExternalSessionSourceRegistryError(
        'provider_ops_unavailable',
        `External-session Agent operations are unavailable for '${agentId}'`,
      );
    }
    providerOpsByAgentId.set(agentId, providerOps);
    let validation: Awaited<ReturnType<ExternalSessionProviderOps['validateSource']>>;
    try {
      validation = await providerOps.validateSource({
        source: parsed.source,
        ...(params.signal ? { signal: params.signal } : {}),
      });
    } catch (error) {
      assertBuildCurrent();
      if (!occurrence.isCurrent()) {
        throw new ConfiguredExternalSessionSourceRegistryError(
          'retired_occurrence',
          `Configured external-session source for Agent '${agentId}' belongs to a retired occurrence`,
        );
      }
      throw new ConfiguredExternalSessionSourceRegistryError(
        'provider_source_invalid',
        `Configured external-session source for agent '${agentId}' was rejected by its provider`,
        error instanceof ExternalSessionProviderFailureError && isAgentExternalSessionsFailureCode(error.code) ? error.code : undefined,
        error instanceof ExternalSessionProviderFailureError && error.retryable,
      );
    }
    assertBuildCurrent();
    if (!occurrence.isCurrent()) {
      throw new ConfiguredExternalSessionSourceRegistryError(
        'retired_occurrence',
        `Configured external-session source for Agent '${agentId}' belongs to a retired occurrence`,
      );
    }
    const safeValidation = cloneConfiguredSourceData(
      validation,
      'malformed_canonical_source',
      'Provider returned a malformed canonical external-session source',
    );
    if (!safeValidation.ok) {
      throw new ConfiguredExternalSessionSourceRegistryError(
        'provider_source_invalid',
        `Configured external-session source for agent '${agentId}' was rejected by its provider`,
      );
    }
    const canonical = await params.resolveSource(agentId, safeValidation.source);
    assertBuildCurrent();
    if (!occurrence.isCurrent()) {
      throw new ConfiguredExternalSessionSourceRegistryError(
        'retired_occurrence',
        `Configured external-session source for Agent '${agentId}' belongs to a retired occurrence`,
      );
    }
    if (!canonical.ok) {
      throw projectionError(agentId, 'canonical', canonical);
    }
    if (canonical.declaration.sourceKind !== parsed.declaration.sourceKind) {
      throw new ConfiguredExternalSessionSourceRegistryError(
        'malformed_canonical_source',
        'Provider changed the configured external-session source kind',
      );
    }
    const source = cloneConfiguredSourceData(
      canonical.source,
      'malformed_canonical_source',
      'Provider returned a malformed canonical external-session source',
    );
    const parsedSourceKey = ExternalSessionSourceIdSchema.safeParse(canonical.sourceKey);
    if (!parsedSourceKey.success) {
      throw new ConfiguredExternalSessionSourceRegistryError(
        'malformed_canonical_source',
        'Provider returned a malformed canonical external-session source identity',
      );
    }
    return Object.freeze({ sourceKey: parsedSourceKey.data, source });
  };

  for (const candidate of params.candidates) {
    assertBuildCurrent();
    const parsedAgentId = ExternalSessionAgentIdSchema.safeParse(candidate.agentId);
    if (!parsedAgentId.success) {
      throw new ConfiguredExternalSessionSourceRegistryError(
        'malformed_source',
        'Configured external-session source has a malformed Agent identifier',
      );
    }
    const agentId = parsedAgentId.data;
    const occurrence = params.resolveAgentOccurrence(agentId);
    if (!occurrence) continue;
    if (!occurrence.occurrenceId.trim() || !occurrence.isCurrent()) continue;
    if (candidate.refusal) {
      appendRefusal({ agentId, ...candidate.refusal });
      continue;
    }
    let admitted: Readonly<{ sourceKey: ExternalSessionSourceId; source: ExternalSessionsSource }>;
    try {
      const candidateSource = cloneConfiguredSourceData(
        candidate.source,
        'malformed_source',
        `Configured external-session source for agent '${agentId}' is malformed`,
      );
      const parsed = await params.resolveSource(agentId, candidateSource);
      assertBuildCurrent();
      if (!occurrence.isCurrent()) {
        throw new ConfiguredExternalSessionSourceRegistryError(
          'retired_occurrence',
          `Configured external-session source for Agent '${agentId}' belongs to a retired occurrence`,
        );
      }
      if (!parsed.ok) throw projectionError(agentId, 'configured', parsed);
      admitted = await admitThroughProviderLeaf(agentId, occurrence, parsed);
    } catch (error) {
      if (
        error instanceof ConfiguredExternalSessionSourceRegistryError
        && error.code === 'retired_occurrence'
      ) {
        continue;
      }
      const refusal = readParticipantRefusal(agentId, error);
      if (!refusal) throw error;
      appendRefusal(refusal);
      continue;
    }
    const identityKey = configuredSourceIdentityKey(agentId, admitted.sourceKey);
    if (entriesByIdentity.has(identityKey)) {
      throw new ConfiguredExternalSessionSourceRegistryError(
        'duplicate_source_key',
        'Configured external-session sources produced a duplicate Agent-scoped opaque source key',
      );
    }
    const entry = Object.freeze({
      agentId,
      sourceKey: admitted.sourceKey,
      source: admitted.source,
      ...(candidate.accountScopeKey === undefined ? {} : { accountScopeKey: candidate.accountScopeKey }),
    });
    entries.push(entry);
    entriesByIdentity.set(identityKey, entry);
    occurrenceByIdentity.set(identityKey, occurrence);
  }

  assertBuildCurrent();

  const immutableEntries = Object.freeze(entries);
  const assertCurrent = (basis: ConfiguredExternalSessionSourceSnapshotBasis): void => {
    assertSnapshotCurrent(params.basis, basis);
  };
  return Object.freeze({
    accountSettingsRevision: params.basis.accountSettingsRevision,
    refusals: Object.freeze(refusals),
    list: (basis: ConfiguredExternalSessionSourceSnapshotBasis) => {
      assertCurrent(basis);
      const currentEntries = immutableEntries.filter((entry) => (
        occurrenceByIdentity.get(configuredSourceIdentityKey(entry.agentId, entry.sourceKey))
          ?.isCurrent() === true
      ));
      return currentEntries.length === immutableEntries.length
        ? immutableEntries
        : Object.freeze(currentEntries);
    },
    resolve: (
      agentId: ExternalSessionAgentId,
      sourceKey: ExternalSessionSourceId,
      basis: ConfiguredExternalSessionSourceSnapshotBasis,
    ) => {
      assertCurrent(basis);
      const identityKey = configuredSourceIdentityKey(agentId, sourceKey);
      if (occurrenceByIdentity.get(identityKey)?.isCurrent() !== true) return null;
      return entriesByIdentity.get(identityKey) ?? null;
    },
  });
}
