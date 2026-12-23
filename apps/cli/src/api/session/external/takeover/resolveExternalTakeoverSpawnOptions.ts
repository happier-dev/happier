import type {
  AgentExternalSessionsFailureCode,
} from '@happier-dev/plugin-sdk/sessions/external';
import {
  AGENT_EXTERNAL_SESSION_TAKEOVER_LIMITS,
} from '@happier-dev/plugin-sdk/sessions/external';

import { activateAgentRuntimeContributionOnDemand } from '@/agent/runtime/registry/activationDemand';
import { ensureSessionDirectory } from '@/daemon/startup/ensureSessionDirectory';
import {
  hasConnectedServiceBindings,
  mergeConnectedServiceRuntimeSnapshots,
  readConnectedServiceRuntimeSnapshot,
} from '@/daemon/connectedServices/connectedServiceRuntimeSnapshot';
import {
  resolveConnectedServiceRuntimeSnapshotForExternalSession,
} from '@/daemon/connectedServices/externalSessionRuntimeSnapshotRecovery';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import type {
  AgentRuntimeRegistrationLease,
} from '@/plugins/runtime/lifecycle/contributions/targetAgents';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import {
  createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver,
  resolveSessionSpawnConnectedServicesDefaultsPayload,
} from '@/session/services/spawnConnectedServicesDefaults';
import type {
  SpawnSessionOptions,
  SpawnSessionResult,
} from '@/session/shared/spawnSessionContract';
import { mapExternalTakeoverLaunchPlanToSpawnOptions } from './mapExternalTakeoverLaunchPlanToSpawnOptions';
import type { LoadedLinkedExternalSession } from './loadLinkedExternalSession';

export type ExternalTakeoverOriginatingOccurrence = Readonly<{
  agentId: string;
  pluginId: string;
  occurrenceId: PluginRuntimeOccurrenceId;
}>;

export type ResolvedExternalTakeoverSpawn = Readonly<{
  options: SpawnSessionOptions;
  origin: ExternalTakeoverOriginatingOccurrence;
  applyConnectedAccountDefaults?: true;
}>;

export type ExternalTakeoverSpawnResolution =
  | Readonly<{
      ok: true;
      /** Canonical linked identity retained apart from a native spawn reference. */
      value: ResolvedExternalTakeoverSpawn & Readonly<{
        remoteSessionId: string;
      }>;
    }>
  | Readonly<{
      ok: false;
      code: AgentExternalSessionsFailureCode;
    }>;

export type ExternalTakeoverFencedSpawnResult =
  | Readonly<{
      ok: true;
      value: SpawnSessionResult;
    }>
  | Readonly<{
      ok: false;
      code: 'agent_unavailable' | 'cancelled';
    }>;

type FinalTakeoverSpawnOptions = Pick<
  SpawnSessionOptions,
  'transcriptStorage' | 'persistedTakeoverAdmission' | 'executionAuthorization'
>;

function invocationFailure(params: Readonly<{
  error: unknown;
  signal: AbortSignal;
  isCurrent(): boolean;
}>): Extract<ExternalTakeoverSpawnResolution, { ok: false }> {
  if (params.signal.aborted) {
    return { ok: false, code: 'cancelled' };
  }
  if (!params.isCurrent()) {
    return { ok: false, code: 'unavailable' };
  }
  const message = params.error instanceof Error ? params.error.message : '';
  if (/timed out|deadline/iu.test(message)) {
    return { ok: false, code: 'timeout' };
  }
  return { ok: false, code: 'agent_error' };
}

export async function resolveExternalTakeoverSpawnOptionsFromRuntimeRegistry(
  params: Readonly<{
    registry: ResolvedExecutablePluginRuntimeRegistry;
    linked: LoadedLinkedExternalSession;
    sessionId: string;
    targetDirectory: string;
    transcriptStorage?: 'direct' | 'persisted';
    terminal?: SpawnSessionOptions['terminal'];
    signal: AbortSignal;
  }>,
): Promise<ExternalTakeoverSpawnResolution> {
  let runtimeLease: AgentRuntimeRegistrationLease | undefined;
  try {
    await activateAgentRuntimeContributionOnDemand(
      params.registry,
      params.linked.agentId,
    );
    runtimeLease = params.registry.agentRuntimesByAgentId.get(
      params.linked.agentId,
    );
    if (
      !runtimeLease?.externalSessions
      || !runtimeLease.externalSessionTakeover
      || !runtimeLease.isCurrent()
      || runtimeLease.retirementSignal.aborted
    ) {
      return { ok: false, code: 'agent_unavailable' };
    }

    const targetAgent = params.registry.contributes.agentDefinitionsById.get(
      params.linked.agentId,
    );
    if (
      !targetAgent
      || targetAgent.pluginId !== runtimeLease.pluginId
      || targetAgent.identity?.pluginId !== runtimeLease.pluginId
    ) {
      return { ok: false, code: 'agent_unavailable' };
    }
    const occurrenceId = params.registry.readPluginOccurrenceId?.(runtimeLease.pluginId) ?? null;
    if (!occurrenceId) return { ok: false, code: 'agent_unavailable' };

    const resolvedIdentity = await runtimeLease.externalSessions
      .resolveLinkedIdentity({
        source: params.linked.source,
        remoteSessionId: params.linked.remoteSessionId,
        linkData: params.linked.linkData ?? {},
        signal: params.signal,
      });
    if (!resolvedIdentity.ok) {
      return {
        ok: false,
        code: resolvedIdentity.code,
      };
    }
    if (
      !runtimeLease.isCurrent()
      || runtimeLease.retirementSignal.aborted
    ) {
      return { ok: false, code: 'unavailable' };
    }

    const launch = await runtimeLease.externalSessionTakeover.resolveLaunch({
      linkedSessionId: params.sessionId,
      source: resolvedIdentity.value.source,
      remoteSessionId: resolvedIdentity.value.remoteSessionId,
      linkData: resolvedIdentity.value.linkData,
      transcriptStorage: params.transcriptStorage ?? 'direct',
      targetDirectory: params.targetDirectory,
      ...(params.linked.sessionPath
        ? { linkedDirectory: params.linked.sessionPath }
        : {}),
      signal: params.signal,
      deadlineAtMs:
        Date.now()
        + AGENT_EXTERNAL_SESSION_TAKEOVER_LIMITS.callbacks.resolveLaunch
          .deadlineMs,
      maxSerializedBytes:
        AGENT_EXTERNAL_SESSION_TAKEOVER_LIMITS.callbacks.resolveLaunch
          .maxEnvelopeUtf8Bytes,
    });
    if (!launch.ok) {
      return {
        ok: false,
        code: launch.code,
      };
    }

    const options = mapExternalTakeoverLaunchPlanToSpawnOptions({
      plan: launch.value,
      targetDirectory: params.targetDirectory,
      resolvedIdentity: resolvedIdentity.value,
      ...(params.terminal ? { terminal: params.terminal } : {}),
      linkedSessionId: params.sessionId,
      targetAgent,
    });
    if (!options) {
      return { ok: false, code: 'invalid_request' };
    }
    return {
      ok: true,
      value: {
        options,
        remoteSessionId: resolvedIdentity.value.remoteSessionId,
        ...(launch.value.applyConnectedAccountDefaults
          ? { applyConnectedAccountDefaults: true as const }
          : {}),
        origin: {
          agentId: runtimeLease.agentId,
          pluginId: runtimeLease.pluginId,
          occurrenceId,
        },
      },
    };
  } catch (error) {
    return invocationFailure({
      error,
      signal: params.signal,
      isCurrent: () => Boolean(
        runtimeLease
        && runtimeLease.isCurrent()
        && !runtimeLease.retirementSignal.aborted
      ),
    });
  }
}

type ExternalTakeoverLaunchPlanInput = Readonly<{
  linked: LoadedLinkedExternalSession;
  sessionId: string;
  targetDirectory: string;
  transcriptStorage?: 'direct' | 'persisted';
  terminal?: SpawnSessionOptions['terminal'];
  signal?: AbortSignal;
}>;

export async function resolveExternalTakeoverLaunchPlan(
  params: ExternalTakeoverLaunchPlanInput,
): Promise<ExternalTakeoverSpawnResolution> {
  let runtimeRegistryLease;
  try {
    runtimeRegistryLease =
      await acquireAuthoritativePluginRuntimeRegistryLease();
  } catch {
    return { ok: false, code: 'agent_unavailable' };
  }

  try {
    return await resolveExternalTakeoverSpawnOptionsFromRuntimeRegistry({
      ...params,
      registry: runtimeRegistryLease.registry,
      signal: params.signal ?? new AbortController().signal,
    });
  } finally {
    await runtimeRegistryLease.release();
  }
}

export async function resolveExternalTakeoverSpawnOptions({
  credentials: suppliedCredentials,
  ...params
}: ExternalTakeoverLaunchPlanInput & Readonly<{
  credentials?: StoredCredentials;
}>): Promise<ExternalTakeoverSpawnResolution> {
  const signal = params.signal ?? new AbortController().signal;
  const resolved = await resolveExternalTakeoverLaunchPlan({ ...params, signal });
  if (!resolved.ok) return resolved;

  // Persisted takeover stages history and workspace media before spawning.
  // Use the same native preparation as spawn before handing off to that stage.
  if (params.transcriptStorage === 'persisted') {
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    const workspace = await ensureSessionDirectory({
      directory: resolved.value.options.directory,
      approvedNewDirectoryCreation: resolved.value.options.approvedNewDirectoryCreation === true,
    });
    if (!workspace.ok) return { ok: false, code: 'invalid_request' };
  }

  const snapshot = mergeConnectedServiceRuntimeSnapshots(
    readConnectedServiceRuntimeSnapshot(params.linked.metadata),
    await resolveConnectedServiceRuntimeSnapshotForExternalSession({
      agentId: params.linked.agentId,
      remoteSessionId: resolved.value.remoteSessionId,
    }),
  );
  if (hasConnectedServiceBindings(snapshot)) {
    return {
      ok: true,
      value: {
        ...resolved.value,
        options: {
          ...resolved.value.options,
          ...snapshot,
        },
      },
    };
  }
  if (!resolved.value.applyConnectedAccountDefaults) return resolved;

  const credentials = suppliedCredentials ?? await readStoredCredentials();
  if (!credentials) return resolved;
  const resolveTeamCredentialResourceCatalog =
    createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver(credentials);
  const accountDefaults = await resolveSessionSpawnConnectedServicesDefaultsPayload({
    agentId: params.linked.agentId,
    credentials,
    signal,
    ...(resolveTeamCredentialResourceCatalog
      ? { resolveTeamCredentialResourceCatalog }
      : {}),
  });
  if (!accountDefaults) return resolved;
  return {
    ok: true,
    value: {
      ...resolved.value,
      options: {
        ...resolved.value.options,
        ...accountDefaults,
      },
    },
  };
}

export async function isExternalTakeoverLaunchAvailable(
  agentId: string,
): Promise<boolean> {
  let runtimeRegistryLease;
  try {
    runtimeRegistryLease =
      await acquireAuthoritativePluginRuntimeRegistryLease();
  } catch {
    return false;
  }
  try {
    await activateAgentRuntimeContributionOnDemand(
      runtimeRegistryLease.registry,
      agentId,
    );
    const runtimeLease =
      runtimeRegistryLease.registry.agentRuntimesByAgentId.get(agentId);
    return Boolean(
      runtimeLease?.hasPrimaryRuntime
      && runtimeLease.externalSessions
      && runtimeLease.externalSessionTakeover
      && runtimeLease.isCurrent()
      && !runtimeLease.retirementSignal.aborted
    );
  } catch {
    return false;
  } finally {
    await runtimeRegistryLease.release();
  }
}

export async function spawnResolvedExternalTakeoverSessionFromRuntimeRegistry(
  params: Readonly<{
    registry: ResolvedExecutablePluginRuntimeRegistry;
    resolved: ResolvedExternalTakeoverSpawn;
    options: FinalTakeoverSpawnOptions;
    signal: AbortSignal;
    spawnSession(options: SpawnSessionOptions): Promise<SpawnSessionResult>;
  }>,
): Promise<ExternalTakeoverFencedSpawnResult> {
  if (params.signal.aborted) {
    return { ok: false, code: 'cancelled' };
  }
  const runtimeLease = params.registry.agentRuntimesByAgentId.get(
    params.resolved.origin.agentId,
  );
  if (
    !runtimeLease?.hasPrimaryRuntime
    || !runtimeLease.externalSessionTakeover
    || runtimeLease.pluginId !== params.resolved.origin.pluginId
    || params.registry.isPluginOccurrenceCurrent?.(
      runtimeLease.pluginId,
      params.resolved.origin.occurrenceId,
    ) !== true
    || !runtimeLease.isCurrent()
    || runtimeLease.retirementSignal.aborted
  ) {
    return { ok: false, code: 'agent_unavailable' };
  }

  // Deliberately keep this invocation synchronous with the final currentness
  // read: no awaited work may enter between the fence and the spawn effect.
  const spawn = params.spawnSession({
    ...params.resolved.options,
    ...params.options,
  });
  return {
    ok: true,
    value: await spawn,
  };
}

export async function spawnResolvedExternalTakeoverSession(
  params: Readonly<{
    resolved: ResolvedExternalTakeoverSpawn;
    options: FinalTakeoverSpawnOptions;
    signal?: AbortSignal;
    spawnSession(options: SpawnSessionOptions): Promise<SpawnSessionResult>;
  }>,
): Promise<ExternalTakeoverFencedSpawnResult> {
  const signal = params.signal ?? new AbortController().signal;
  let runtimeRegistryLease;
  try {
    runtimeRegistryLease =
      await acquireAuthoritativePluginRuntimeRegistryLease();
  } catch {
    return { ok: false, code: 'agent_unavailable' };
  }
  try {
    return await spawnResolvedExternalTakeoverSessionFromRuntimeRegistry({
      registry: runtimeRegistryLease.registry,
      resolved: params.resolved,
      options: params.options,
      signal,
      spawnSession: params.spawnSession,
    });
  } finally {
    await runtimeRegistryLease.release();
  }
}
