import { isBackendTargetDisabledByAccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { formatLegacyConfiguredAcpAgentId, readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { isCustomAcpAgentContributionIdentityV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveLinkedExternalSessionAuthorityV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { SessionAgentTransitionSelectionV1, SessionContinuationInspectionBatchRequestV1, SessionContinuationInspectionBatchResultV1, SessionContinuationInspectionRequestV1, SessionContinuationInspectionUnavailableReasonV1, SessionContinuationInspectionV1 } from '@happier-dev/protocol';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { resolveAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import type { AgentId } from '@happier-dev/agents';

import { logger } from '@/ui/logger';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountConfiguredAcpLaunchForAgent } from '@/agent/runtime/registry/engineRegistry/accountConfiguredAcp';
import { resolveSessionPersistedRuntimeIdentity } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import type { StoredCredentials } from '@/persistence';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { prepareContinuationProviderCatalog, resolveCurrentProviderSpawnDefinitiveRejection } from '@/providers/spawn/currentDefinitiveRejection';

/**
 * Live continuation eligibility for one exact selection on THIS machine.
 *
 * It projects the same underlying catalog and lifecycle checks the mutation
 * revalidates. It grants no authority, persists nothing, and adds no
 * availability cache: a stale `available` cannot cause an effect because the
 * final mutation re-proves every fact.
 */

export type SessionContinuationInspectionDeps = Readonly<{
  resolveSessionTransportContext: typeof resolveSessionTransportContext;
  decryptOwnerMetadataView: typeof tryDecryptSessionOwnerMetadataView;
  readAgentCatalogSnapshot: typeof readAgentCatalogSnapshot;
  resolveCurrentProviderSpawnDefinitiveRejection:
    typeof resolveCurrentProviderSpawnDefinitiveRejection;
}>;

export type InspectSessionContinuationParams = Readonly<{
  credentials: StoredCredentials;
  request: SessionContinuationInspectionRequestV1;
  operationContext?: SavedSecretOperationContextV1;
  signal?: AbortSignal;
  deps?: Partial<SessionContinuationInspectionDeps>;
}>;

export type SessionContinuationTargetAgent = Readonly<{
  agentId: AgentId;
  catalogEntry: import('@/plugins/projection/registry/types').ResolvedCatalogEntry | null;
  backendTargetKey: string;
  configuredBackend?: Readonly<{ backendId: string; title: string; canResume: boolean }>;
}>;

/**
 * The single daemon-side answer to "can this selection become the Session's
 * Agent on THIS machine?".
 *
 * Both transition entry points ask it here rather than each inlining the same
 * decision: a target reported switchable by the inspection must never then be
 * refused — or worse, refused only at activation, after the source is already
 * stopped — by the mutation. Two copies of one decision drift,
 * and this one drifted: each entry point checked catalog identity and backend
 * representability, and neither checked whether the Agent has a Sessions
 * surface at all.
 *
 * Catalog membership does not imply it. `AGENT_IDS` is generated from every
 * bundled Agent, and two of them — `deepsec` and `coderabbit` — declare
 * `primary: 'executionRuns'` with no `capabilities.sessions`. Such an Agent is a
 * current, identified, representable contribution that can be named directly on
 * the open wire, so it passed both gates and failed only when the target was
 * activated, by which point the source runtime was gone.
 *
 * The declaration is the whole fact, read through the canonical
 * {@link readAgentSessionCapabilities} owner rather than a second capability
 * concept or an id allowlist. An Agent whose primary surface is execution runs
 * genuinely has no Sessions capability to read, so this fails closed for exactly
 * the Agents that cannot host a Session and for no others. The UI's own
 * projected-capability check stays presentation: it decides what to offer, this
 * decides what the daemon will do.
 */
export async function resolveSessionContinuationTargetAgent(params: Readonly<{
  readAgentCatalogSnapshot: typeof readAgentCatalogSnapshot;
  agentId: string;
  operationContext?: SavedSecretOperationContextV1;
}>): Promise<SessionContinuationTargetAgent | null> {
  const configuredBackendId = readLegacyConfiguredAcpBackendId(params.agentId);
  if (configuredBackendId) {
    const { operationContext } = params;
    const readAccountSnapshot = () => operationContext ? operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
    const accountSnapshot = readAccountSnapshot();
    // An invocation's Settings snapshot can precede its first ACP catalog read.
    if (!accountSnapshot || (!operationContext && accountSnapshot.acpCatalog?.status !== 'ready')) return null;
    const lifetimeToken = operationContext ? null : getActiveAccountSettingsSnapshotLifetimeToken();
    const settings = accountSnapshot.settings;
    const contribution = [...params.readAgentCatalogSnapshot().agentDefinitionsById.values()]
      .find(candidate => candidate.identity && isCustomAcpAgentContributionIdentityV1(candidate.identity));
    if (!contribution?.identity || !isCustomAcpAgentContributionIdentityV1(contribution.identity)
      || !readAgentSessionCapabilities(contribution.richDefinition?.definition)) return null;
    const backendTarget = {
      kind: 'backend' as const, backendId: configuredBackendId, configuredBackendId, sourceKind: 'configured' as const,
    };
    if (isBackendTargetDisabledByAccountSettings(settings, backendTarget)) return null;
    // Eligibility reads the same contribution-bound row admission as launch;
    // it never constructs a competing runtime for this selector-only legacy ID.
    const launch = await resolveAccountConfiguredAcpLaunchForAgent({ identity: contribution.identity,
      agentTarget: { kind: 'agent', identity: contribution.identity, definitionId: configuredBackendId },
      ...(operationContext ? { savedSecretOperationContext: operationContext } : {}),
    }).catch(() => {
      logger.warn('[SessionContinuation] configured ACP target could not resolve its runtime', { configuredBackendId });
      return null;
    });
    const currentSnapshot = readAccountSnapshot();
    if (!launch || !currentSnapshot
      || currentSnapshot.scopeKey !== accountSnapshot.scopeKey
      || (!operationContext && getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken)
      || isBackendTargetDisabledByAccountSettings(currentSnapshot.settings, backendTarget)) return null;
    return {
      agentId: params.agentId,
      catalogEntry: contribution.catalogEntry ?? null,
      backendTargetKey: buildBackendTargetKeyV2(backendTarget),
      configuredBackend: { backendId: configuredBackendId, title: launch.configuredBackend.title,
        canResume: launch.sessionCapabilities.open.includes('resume') },
    };
  }
  const definitions = params.readAgentCatalogSnapshot().agentDefinitionsById;
  const routingId = resolveAgentRoutingId(params.agentId, definitions.values());
  const contribution = routingId === null ? null : definitions.get(routingId);
  if (!contribution?.identity) return null;
  if (isCustomAcpAgentContributionIdentityV1(contribution.identity)) return null;
  if (!readAgentSessionCapabilities(contribution.richDefinition?.definition)) return null;
  try {
    return {
      agentId: contribution.id as AgentId,
      catalogEntry: contribution.catalogEntry ?? null,
      backendTargetKey: buildBackendTargetKeyV2(
        readBackendTargetRefV2({ kind: 'backend', backendId: contribution.id, sourceKind: 'built_in' }),
      ),
    };
  } catch {
    return null;
  }
}

/** Projects the exact persisted target onto the existing continuation wire ID. */
export function resolveSessionContinuationCurrentAgentId(metadata: Record<string, unknown>): string | null {
  const backendTarget = resolveBackendTargetFromSessionMetadata(metadata);
  if (backendTarget?.sourceKind === 'configured') {
    const exact = resolveSessionPersistedRuntimeIdentity(metadata);
    if (exact?.agentTarget?.definitionId !== undefined) {
      return formatLegacyConfiguredAcpAgentId(exact.agentTarget.definitionId);
    }
    const target = exact?.backendTarget;
    if (target?.sourceKind !== 'configured') return null;
    const configuredBackendId = target.configuredBackendId ?? target.backendId;
    return formatLegacyConfiguredAcpAgentId(configuredBackendId);
  }
  return resolveAgentIdFromSessionMetadata(metadata);
}

function unavailable(
  reason: SessionContinuationInspectionUnavailableReasonV1,
): SessionContinuationInspectionV1 {
  return { type: 'unavailable', reason };
}

export async function inspectSessionContinuation(
  params: InspectSessionContinuationParams,
): Promise<SessionContinuationInspectionV1> {
  const result = await inspectSessionContinuations({
    credentials: params.credentials,
    request: {
      v: 1,
      sourceSessionId: params.request.sourceSessionId,
      selections: [params.request.selection],
    },
    ...(params.request.includeResumeEligibility ? { includeResumeEligibility: true } : {}),
    ...(params.operationContext ? { operationContext: params.operationContext } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.deps ? { deps: params.deps } : {}),
  });
  return result.inspections[0] ?? unavailable('unsupported_session');
}

type SessionContinuationSource =
  | Readonly<{ type: 'available'; sourceAgentId: string }>
  | Readonly<{ type: 'unavailable'; reason: 'unsupported_session' }>;

async function loadSessionContinuationSource(params: Readonly<{
  credentials: StoredCredentials;
  sourceSessionId: string;
  deps: SessionContinuationInspectionDeps;
}>): Promise<SessionContinuationSource> {
  const transport = await params.deps.resolveSessionTransportContext({
    reason: 'session-control',
    credentials: params.credentials,
    idOrPrefix: params.sourceSessionId,
  }).catch(() => null);
  if (!transport?.ok) return { type: 'unavailable', reason: 'unsupported_session' };

  const metadata = params.deps.decryptOwnerMetadataView({
    credentials: params.credentials,
    rawSession: transport.rawSession,
    accountEncryptionMode: transport.accountEncryptionCurrentness.mode,
  });
  return projectSessionContinuationSource(metadata, params.deps);
}

function projectSessionContinuationSource(
  metadata: Record<string, unknown> | null,
  deps: Pick<SessionContinuationInspectionDeps, 'readAgentCatalogSnapshot'>,
): SessionContinuationSource {
  if (!metadata) return { type: 'unavailable', reason: 'unsupported_session' };

  // Direct/external transcript storage is excluded from in-place continuation:
  // the target cannot consume it canonically. Hosted here is a positive fact
  // the metadata has to prove, so an unresolved link is not treated as hosted.
  const transcriptAuthority = resolveLinkedExternalSessionAuthorityV1(metadata);
  if (!transcriptAuthority.ok || transcriptAuthority.transcriptStorage !== 'persisted') {
    return { type: 'unavailable', reason: 'unsupported_session' };
  }

  // The recorded machine is deliberately not a proxy gate. The stop owner,
  // native-return owner, cutover, and activation each validate the facts they
  // actually own, including Sessions legitimately moved to this host.
  const sourceAgentId = resolveSessionContinuationCurrentAgentId(metadata);
  if (sourceAgentId === null) return { type: 'unavailable', reason: 'unsupported_session' };
  return { type: 'available', sourceAgentId: resolveAgentRoutingId(
    sourceAgentId, deps.readAgentCatalogSnapshot().agentDefinitionsById.values(),
  ) ?? sourceAgentId };
}

async function inspectSessionContinuationSelection(params: Readonly<{
  source: SessionContinuationSource;
  selection: SessionAgentTransitionSelectionV1;
  includeResumeEligibility?: true;
  operationContext?: SavedSecretOperationContextV1;
  deps: SessionContinuationInspectionDeps;
}>): Promise<SessionContinuationInspectionV1> {
  if (params.source.type === 'unavailable') return params.source;

  const target = await resolveSessionContinuationTargetAgent({
    readAgentCatalogSnapshot: params.deps.readAgentCatalogSnapshot,
    agentId: params.selection.agentId,
    ...(params.operationContext ? { operationContext: params.operationContext } : {}),
  });
  if (!target) return unavailable('target_unavailable');

  const providerPreflight = await params.deps.resolveCurrentProviderSpawnDefinitiveRejection({
    agentTargetKey: target.backendTargetKey,
    agentId: target.agentId,
    selection: params.selection,
    ...(params.operationContext ? { operationContext: params.operationContext } : {}),
  });
  if (!providerPreflight.ok) return unavailable('target_unavailable');

  return {
    type: 'available',
    protocolVersion: 1,
    sameSessionTransition: params.source.sourceAgentId !== target.agentId,
    ...(params.includeResumeEligibility && target.configuredBackend
      ? { canResumeConfiguredSession: target.configuredBackend.canResume } : {}),
  };
}

/**
 * Resolves one ordered Agent-picker projection from one source Session read and
 * decrypt. Target-specific Provider checks remain owned by the same mutation
 * preflight, and run only after the shared source proves usable.
 */
export async function inspectSessionContinuations(params: Readonly<{
  credentials: StoredCredentials;
  request: SessionContinuationInspectionBatchRequestV1;
  includeResumeEligibility?: true;
  /** Private metadata already opened for this exact Session by the requesting host owner. */
  sourceMetadata?: Record<string, unknown>;
  operationContext?: SavedSecretOperationContextV1;
  signal?: AbortSignal;
  deps?: Partial<SessionContinuationInspectionDeps>;
}>): Promise<SessionContinuationInspectionBatchResultV1> {
  const deps: SessionContinuationInspectionDeps = {
    resolveSessionTransportContext,
    decryptOwnerMetadataView: tryDecryptSessionOwnerMetadataView,
    readAgentCatalogSnapshot,
    resolveCurrentProviderSpawnDefinitiveRejection,
    ...params.deps,
  };
  const source = params.sourceMetadata ? projectSessionContinuationSource(params.sourceMetadata, deps)
    : await loadSessionContinuationSource({
      credentials: params.credentials,
      sourceSessionId: params.request.sourceSessionId,
      deps,
    });
  if (source.type === 'available' && params.operationContext) {
    await prepareContinuationProviderCatalog({
      selections: params.request.selections,
      operationContext: params.operationContext,
      ...(params.signal ? { signal: params.signal } : {}),
    });
  }
  params.signal?.throwIfAborted();
  return {
    v: 1,
    inspections: await Promise.all(params.request.selections.map(async (selection) => (
      await inspectSessionContinuationSelection({ source, selection, deps,
        ...(params.includeResumeEligibility ? { includeResumeEligibility: true } : {}),
        ...(params.operationContext ? { operationContext: params.operationContext } : {}),
      })
    ))),
  };
}
