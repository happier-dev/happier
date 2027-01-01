import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import type {
  BridgeLifecycleHookEventIdV1,
  BackendTargetRefV2Input,
  ExternalSessionsAgentId,
  ExternalSessionsSource,
  HookScopeV1,
  RuntimeDescriptorV1,
  SessionStateCapabilitiesV1,
} from '@happier-dev/protocol';

import type {
  BackendExecutionSurfaces,
  resolveBackendEngineAdapterResolution,
} from '@/agent/runtime/registry/engineRegistry';
import type {
  ProviderMessageMetaEnricher,
} from '@happier-dev/agents';
import type {
  CliSessionAttachEligibility,
  CliSessionAttachEligibilityParams,
} from '@/session/attach/evaluateCliSessionAttachEligibility';
import type { ContinueWithReplayBackendTargetResolution } from '@/session/replay/resolveContinueWithReplayBackendTarget';
import type {
  SessionForkBackendTargetParams,
  SessionForkBackendTargetResolution,
} from '@/session/fork/backendTarget';
import type {
  SessionHandoffEligibility,
  SessionHandoffEligibilityInput,
} from '@/session/handoff/resolveSessionHandoffEligibility';
import type {
  CanonicalizedExternalSessionSourceResult,
} from './externalSessionSourceCanonicalization';
import type {
  CurrentCatalogAgentExecutionSurfaces,
  SessionHostBridgeContract,
} from './sessionBridgeContract';
import type { ExternalSessionLinkIdentity } from '@/session/external/providerOps';
import type { BirthPending } from '@/daemon/agentRuntime/foregroundAdmissionContract';
import type { HostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import {
  HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY,
  HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY,
} from '@/agent/runtime/session/process/agentRuntimeRunnerEnvironment';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';

type SessionHostRunOptions = Readonly<{
  /** Private fact supplied by the direct CLI command composition, not params. */
  localWorkflow?: boolean;
  /** Machine admitted by the daemon through the peer-checked Session Host handoff. */
  admittedMachineId?: string;
  beforeRuntimePlanCommit?: () => void | Promise<void>;
  /** Private admission handle. The host finishes Home birth before connecting. */
  pendingBirthAdmission?: BirthPending['capability'];
  /** The typed process owns the runner even when the Home already committed birth. */
  foregroundInvocationOwner?: import('@/agent/runtime/session/process/foregroundAgentRuntimeAdmissionClient').ForegroundInvocationOwner;
  agentRuntimeRunnerBootstrapFilePath?: string;
  agentRuntimeDaemonServiceAuthorityFilePath?: string;
  /**
   * Exact host-owned plugin registry lease for a scoped process such as
   * Happier Runner. Its caller retains and releases custody; the bridge only
   * consumes the pinned registry and never falls back to the daemon singleton.
   */
  pluginRuntimeRegistryLease?: PluginRuntimeRegistryLease;
  /**
   * Scoped host authority for an exact Team credential binding. This is
   * intentionally separate from the daemon runner source: the standalone
   * Runner already owns its pinned plugin runtime lease.
   */
  prepareTeamCredentialProviderBinding?: NonNullable<
    NonNullable<Parameters<typeof resolveBackendEngineAdapterResolution>[1]>[
      'prepareTeamCredentialProviderBinding'
    ]
  >;
}>;

/**
 * Canonical session host-bridge owner. The older March/plan-only `AgentSessionRuntimeBridge` /
 * `createSessionRuntimeBridge.ts` naming is superseded by this class plus the shared
 * session-loop lifecycle and session-control helpers.
 */
export class SessionHostBridge implements SessionHostBridgeContract {
  private async requireCanonicalSessionRuntime(runtime: unknown, backendId: string) {
    const { isHostSessionRuntimePlan } = await import('@/agent/runtime/session/loop/plan');
    if (isHostSessionRuntimePlan(runtime)) {
      return runtime;
    }
    throw new Error(
      `Backend '${backendId}' must return HostSessionRuntimePlan from runtimeCore.createSessionRuntime(...)`,
    );
  }

  async resolveExecutionSurfaces(backendId?: string | null): Promise<BackendExecutionSurfaces> {
    const { resolveBackendExecutionSurfaces } = await import('@/agent/runtime/registry/engineRegistry');
    return await resolveBackendExecutionSurfaces(backendId);
  }

  async resolveCurrentExecutionSurfacesForCatalogAgent(
    agentId: string,
  ): Promise<CurrentCatalogAgentExecutionSurfaces | null> {
    const [{ resolveEngineBackendIdForCatalogAgent }, { readAgentCatalogSnapshot }, { AgentExecutionTargetV1Schema }] = await Promise.all([
      import('@/agent/runtime/registry/engineRegistry'),
      import('@/agent/catalog/snapshot'),
      import('@happier-dev/protocol/agents/executionTargetV1'),
    ]);
    const initialSnapshot = readAgentCatalogSnapshot({ agentId });
    const backendId = resolveEngineBackendIdForCatalogAgent(initialSnapshot, agentId);
    const agentTarget = AgentExecutionTargetV1Schema.safeParse({
      kind: 'agent',
      identity: initialSnapshot.agentDefinitionsById.get(agentId)?.identity,
    });
    if (!backendId || !agentTarget.success) return null;

    const executionSurfaces = await this.resolveExecutionSurfaces(backendId);
    const currentSnapshot = readAgentCatalogSnapshot({ agentId });
    const currentBackendId = resolveEngineBackendIdForCatalogAgent(currentSnapshot, agentId);
    const currentAgentTarget = AgentExecutionTargetV1Schema.safeParse({
      kind: 'agent',
      identity: currentSnapshot.agentDefinitionsById.get(agentId)?.identity,
    });
    if (
      currentBackendId !== backendId
      || !currentAgentTarget.success
      || currentAgentTarget.data.identity.pluginId !== agentTarget.data.identity.pluginId
      || currentAgentTarget.data.identity.localId !== agentTarget.data.identity.localId
    ) return null;

    return Object.freeze({
      agentId,
      backendId,
      agentTarget: agentTarget.data,
      executionSurfaces,
    });
  }

  private async resolveEngineResolutionParams(
    backendId: string,
    params: unknown,
    hostOptions?: SessionHostRunOptions,
  ): Promise<Parameters<typeof resolveBackendEngineAdapterResolution>[1]> {
    if (!params || typeof params !== 'object') {
      return undefined;
    }
    const record = params as Readonly<Record<string, unknown>>;
    const resolutionParams: {
      agentTarget?: NonNullable<Parameters<typeof resolveBackendEngineAdapterResolution>[1]>['agentTarget'];
      startupRuntimeDescriptorV1?: RuntimeDescriptorV1;
      happyHomeDir?: string;
      runtimeRegistry?: PluginRuntimeRegistryLease['registry'];
      requireRunnerAgentSessionRuntimeSource?: boolean;
      runnerAgentSessionRuntimeSource?: NonNullable<
        Parameters<typeof resolveBackendEngineAdapterResolution>[1]
      >['runnerAgentSessionRuntimeSource'];
      prepareTeamCredentialProviderBinding?: NonNullable<
        Parameters<typeof resolveBackendEngineAdapterResolution>[1]
      >['prepareTeamCredentialProviderBinding'];
    } = {};

    if (record.agentTarget !== undefined) {
      const { AgentExecutionTargetV1Schema } = await import('@happier-dev/protocol/agents/executionTargetV1');
      resolutionParams.agentTarget = AgentExecutionTargetV1Schema.parse(record.agentTarget);
    }
    if (record.runtimeDescriptorV1 !== undefined) {
      const { RuntimeDescriptorV1Schema } = await import('@happier-dev/protocol/sessions/metadata/runtimeDescriptorV1');
      resolutionParams.startupRuntimeDescriptorV1 = RuntimeDescriptorV1Schema.parse(record.runtimeDescriptorV1);
    }

    if (hostOptions?.pluginRuntimeRegistryLease) {
      resolutionParams.runtimeRegistry = hostOptions.pluginRuntimeRegistryLease.registry;
    }
    if (hostOptions?.prepareTeamCredentialProviderBinding) {
      resolutionParams.prepareTeamCredentialProviderBinding =
        hostOptions.prepareTeamCredentialProviderBinding;
    }

    const happyHomeDir = record.happyHomeDir;
    if (typeof happyHomeDir === 'string') {
      const trimmedHappyHomeDir = happyHomeDir.trim();
      if (trimmedHappyHomeDir.length > 0) {
        resolutionParams.happyHomeDir = trimmedHappyHomeDir;
      }
    }

    const startedBy = record.startedBy;
    const isDaemonStarted =
      typeof startedBy === 'string' && startedBy.trim() === 'daemon';
    const foregroundBootstrapFilePath =
      hostOptions?.agentRuntimeRunnerBootstrapFilePath?.trim() ?? '';
    if (isDaemonStarted || foregroundBootstrapFilePath) {
      resolutionParams.requireRunnerAgentSessionRuntimeSource = true;
      const bootstrapFilePath = (
        foregroundBootstrapFilePath
        || String(
          sessionProcessEnvironment()[
            HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY
          ] ?? '',
        ).trim()
      );
      const readAuthorityFilePath = () => (
        hostOptions?.agentRuntimeDaemonServiceAuthorityFilePath?.trim()
        || String(
          sessionProcessEnvironment()[
            HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY
          ] ?? '',
        ).trim()
      );
      if (
        bootstrapFilePath
        && readAuthorityFilePath()
        && resolutionParams.happyHomeDir
      ) {
        const [{ createRunnerAgentSessionRuntimeBootstrap }, { configuration }] = await Promise.all([
          import('@/agent/runtime/session/process/runnerAgentSessionRuntimeSource'),
          import('@/configuration'),
        ]);
        const source = await createRunnerAgentSessionRuntimeBootstrap({
          happyHomeDir: resolutionParams.happyHomeDir,
          publicReleaseRing: configuration.publicReleaseRing,
          // Profile-secret recovery may replace the admitted claim before
          // deferred native preparation. Keep the bootstrap identity pinned,
          // but claim the authority currently accepted by the CLI lifetime.
          get authorityFilePath() { return readAuthorityFilePath(); },
          bootstrapFilePath,
        });
        if (source?.identity.backendId === backendId) {
          resolutionParams.runnerAgentSessionRuntimeSource = source;
        }
      }
    }

    return Object.keys(resolutionParams).length > 0 ? resolutionParams : undefined;
  }

  private injectProviderMessageMetaEnricher(
    params: unknown,
    enricher: ProviderMessageMetaEnricher | undefined,
  ): unknown {
    if (!enricher || typeof enricher.buildOutgoingMessageMetaExtras !== 'function') {
      return params;
    }
    if (!params || typeof params !== 'object') {
      return params;
    }
    const record = params as Record<string, unknown>;
    if ('providerMessageMetaEnricher' in record) {
      return params;
    }
    return { ...record, providerMessageMetaEnricher: enricher };
  }

  private async resolveSessionStateCapabilities(resolution: Awaited<ReturnType<typeof resolveBackendEngineAdapterResolution>>): Promise<SessionStateCapabilitiesV1> {
    const { SessionStateCapabilitiesV1Schema } = await import('@happier-dev/protocol/sessions/state/capabilitySchema');
    const facetCapabilities = resolution?.engineAdapter.facets?.sessionState?.capabilities;
    if (facetCapabilities) {
      const parsed = SessionStateCapabilitiesV1Schema.safeParse(facetCapabilities);
      return parsed.success ? parsed.data : {};
    }
    const backendCapabilities = resolution?.backend.capabilities as Readonly<Record<string, unknown>> | undefined;
    const sessionCapabilities = backendCapabilities?.session;
    const stateCapabilities = sessionCapabilities && typeof sessionCapabilities === 'object'
      ? (sessionCapabilities as Readonly<Record<string, unknown>>).state
      : undefined;
    const parsed = SessionStateCapabilitiesV1Schema.safeParse(stateCapabilities);
    return parsed.success ? parsed.data : {};
  }

  async createSessionRuntime(
    backendId: string,
    params: unknown,
    hostOptions?: SessionHostRunOptions,
  ) {
    // Consume the protected attach once, before the runtime plan captures its
    // input. Both native open and Session initialization use this same witness.
    if (params && typeof params === 'object') {
      const record = params as Readonly<Record<string, unknown>>;
      if (typeof record.existingSessionId === 'string' && record.existingSessionId.trim() && !record.sessionAttachSecret) {
        const { readSessionAttachFromEnv, readSessionAttachFromFile } = await import('@/agent/runtime/sessionAttach');
        const attach = typeof record.sessionAttachFilePath === 'string' && record.sessionAttachFilePath.trim()
          ? await readSessionAttachFromFile(record.sessionAttachFilePath)
          : await readSessionAttachFromEnv();
        if (attach) params = { ...record, sessionAttachSecret: attach, sessionAttachFilePath: undefined };
      }
    }
    const [{ resolveBackendEngineAdapterResolution }, { throwIfPluginRuntimeStartBlocked }] = await Promise.all([
      import('@/agent/runtime/registry/engineRegistry'),
      import('@/agent/runtime/registry/throwIfPluginRuntimeStartBlocked'),
    ]);
    const resolution = await resolveBackendEngineAdapterResolution(
      backendId,
      await this.resolveEngineResolutionParams(backendId, params, hostOptions),
    );
    if (!resolution) {
      throw new Error(`Unsupported session runtime backend: ${backendId}`);
    }
    throwIfPluginRuntimeStartBlocked(resolution);
    const hostScopedParams = hostOptions?.prepareTeamCredentialProviderBinding
      && params && typeof params === 'object'
      ? { ...(params as Readonly<Record<string, unknown>>), allowAttachedTeamCredentialBinding: true }
      : params;
    const injectedParams = this.injectProviderMessageMetaEnricher(hostScopedParams, resolution.engineAdapter.messageMeta);
    const runtime = await resolution.engineAdapter.runtimeCore.createSessionRuntime(injectedParams);
    const canonicalRuntime = await this.requireCanonicalSessionRuntime(runtime, backendId);
    const sessionStateFacet = resolution.engineAdapter.facets?.sessionState;
    const [
      sessionStateCapabilities,
      runtimeLeaseModule,
      { withHostSessionRuntimeIdentityPublication },
      { buildRuntimePublicationFromEngineResolution },
    ] = await Promise.all([
      sessionStateFacet ? this.resolveSessionStateCapabilities(resolution) : Promise.resolve(undefined),
      hostOptions?.pluginRuntimeRegistryLease ? Promise.resolve(null) : import('@/plugins/runtime/reload/runtimeLease'),
      import('@/agent/runtime/identity/publication/withHostSession'),
      import('@/agent/runtime/identity/buildRuntimePublicationFromEngineResolution'),
    ]);
    const planWithSessionState = sessionStateFacet
      ? {
          ...canonicalRuntime,
          config: {
            ...canonicalRuntime.config,
            sessionState: {
              facet: sessionStateFacet,
              capabilities: sessionStateCapabilities!,
            },
          },
        }
      : canonicalRuntime;
    const publishHostRuntimeEvent: NonNullable<
      HostSessionRuntimePlan['config']['publishHostRuntimeEvent']
    > = (event) => {
      const scopedRegistry = hostOptions?.pluginRuntimeRegistryLease?.registry;
      if (scopedRegistry) {
        scopedRegistry.publishHostEvent?.(event);
        return;
      }
      const lease = runtimeLeaseModule?.tryAcquireAuthoritativePluginRuntimeRegistryLease();
      if (!lease) {
        resolution.publishHostEvent?.(event);
        return;
      }
      try {
        lease.registry.publishHostEvent?.(event);
      } finally {
        void lease.release().catch(() => {
          void import('@/ui/logger').then(({ logger }) => {
            logger.debug('[SessionHostBridge] Host Event registry lease release failed (non-fatal)', {
              error: 'host_event_registry_lease_release_failed',
            });
          }).catch(() => undefined);
        });
      }
    };
    const planWithHostEvents = {
      ...planWithSessionState,
      opts: {
        ...planWithSessionState.opts,
        ...(hostOptions?.admittedMachineId === undefined ? {} : { admittedMachineId: hostOptions.admittedMachineId }),
        ...(hostOptions?.foregroundInvocationOwner ? { foregroundInvocationOwner: hostOptions.foregroundInvocationOwner } : {}),
        ...(hostOptions?.pendingBirthAdmission ? { pendingBirthAdmission: hostOptions.pendingBirthAdmission } : {}),
      },
      config: {
        ...planWithSessionState.config,
        localWorkflow: hostOptions?.localWorkflow === true,
        publishHostRuntimeEvent,
        ...(hostOptions?.pluginRuntimeRegistryLease
          ? { pluginRuntimeRegistryLease: hostOptions.pluginRuntimeRegistryLease }
          : {}),
      },
    };
    const planWithIdentity = withHostSessionRuntimeIdentityPublication({
      plan: planWithHostEvents,
      identity: buildRuntimePublicationFromEngineResolution(resolution, {
        includeExecutionRun: false,
      }),
    });
    return planWithIdentity;
  }

  async runSessionCommand(
    backendId: string,
    params: unknown,
    hostOptions?: SessionHostRunOptions,
  ): Promise<number | void> {
    const { logger } = await import('@/ui/logger');
    const startedAt = performance.now();
    logger.infoFile('[session] Runtime bridge startup phase', { phase: 'entered', elapsedMs: 0 });
    const runtime = await this.createSessionRuntime(
      backendId,
      params,
      hostOptions,
    );
    logger.infoFile('[session] Runtime bridge startup phase', {
      phase: 'runtime_plan', elapsedMs: Math.round(performance.now() - startedAt),
    });
    await hostOptions?.beforeRuntimePlanCommit?.();
    const { runHostSessionRuntimePlan } = await import('@/agent/runtime/session/loop/plan');
    logger.infoFile('[session] Runtime bridge startup phase', {
      phase: 'plan_commit', elapsedMs: Math.round(performance.now() - startedAt),
    });
    return await runHostSessionRuntimePlan(runtime);
  }

  async evaluateAttachEligibility(
    params: Omit<CliSessionAttachEligibilityParams, 'resolveExecutionSurfaces'>,
  ): Promise<CliSessionAttachEligibility> {
    const { evaluateCliSessionAttachEligibility } = await import('@/session/attach/evaluateCliSessionAttachEligibility');
    return await evaluateCliSessionAttachEligibility({
      ...params,
      // Only the daemon loads the Agents' own code. A terminal's process has no such way to open the Session,
      // which is an answer about that Session and never ends the command.
      resolveExecutionSurfaces: async (backendId) => {
        try {
          return await this.resolveExecutionSurfaces(backendId);
        } catch (error) {
          if (error instanceof Error && Reflect.get(error, 'code') === 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE') return null;
          throw error;
        }
      },
    });
  }

  async resolveSessionHandoffEligibility(
    params: Omit<SessionHandoffEligibilityInput, 'resolveCurrentExecutionSurfacesForAgent'>,
  ): Promise<SessionHandoffEligibility> {
    const { resolveSessionHandoffEligibility } = await import('@/session/handoff/resolveSessionHandoffEligibility');
    return await resolveSessionHandoffEligibility({
      ...params,
      resolveCurrentExecutionSurfacesForAgent: (agentId) =>
        this.resolveCurrentExecutionSurfacesForCatalogAgent(agentId),
    });
  }

  async resolveContinueWithReplayBackendTarget(params: Readonly<{
    agent?: string;
    backendTarget?: BackendTargetRefV2Input | null;
  }>): Promise<ContinueWithReplayBackendTargetResolution> {
    const { resolveContinueWithReplayBackendTarget } = await import('@/session/replay/resolveContinueWithReplayBackendTarget');
    return resolveContinueWithReplayBackendTarget(params);
  }

  async resolveSessionForkBackendTarget(
    params: SessionForkBackendTargetParams,
  ): Promise<SessionForkBackendTargetResolution> {
    const { resolveSessionForkBackendTarget } = await import('@/session/fork/backendTarget');
    return await resolveSessionForkBackendTarget(params);
  }

  async resolveExternalSessionLinkIdentity(params: Readonly<{
    agentId: ExternalSessionsAgentId;
    remoteSessionId: string;
    source: ExternalSessionsSource;
    runtimeDescriptor?: RuntimeDescriptorV1 | null;
    metadata?: Record<string, unknown>;
  }>): Promise<ExternalSessionLinkIdentity> {
    const { resolveExternalSessionLinkIdentity } = await import('./externalSessionSourceCanonicalization');
    return await resolveExternalSessionLinkIdentity(params);
  }

  async canonicalizeLinkedExternalSessionSource(params: Readonly<{
    agentId: ExternalSessionsAgentId;
    metadata: Record<string, unknown>;
    remoteSessionId: string;
    source: ExternalSessionsSource;
  }>): Promise<CanonicalizedExternalSessionSourceResult> {
    const { canonicalizeLinkedExternalSessionSource } = await import('./externalSessionSourceCanonicalization');
    return await canonicalizeLinkedExternalSessionSource(params);
  }

  async emitLifecycleHookEvent(params: Readonly<{
    happyHomeDir: string;
    eventId: BridgeLifecycleHookEventIdV1;
    scope?: HookScopeV1;
    happySessionId?: string;
    agentSessionId?: string;
    agentId?: string;
    backendTarget?: string;
    machineId?: string;
    workspaceId?: string;
    cwd?: string;
    turnId?: string;
    toolCallId?: string;
    timestampMs?: number;
    payload: Record<string, unknown>;
  }>): Promise<void> {
    const { emitBridgeLifecycleHookEventBestEffort } = await import('@/agent/runtime/bridges/_shared/emitBridgeLifecycleHookEventBestEffort');
    await emitBridgeLifecycleHookEventBestEffort({
      happyHomeDir: params.happyHomeDir,
      event: {
        eventId: params.eventId,
        ...(params.scope ? { scope: params.scope } : {}),
        ...(params.happySessionId ? { happySessionId: params.happySessionId } : {}),
        ...(params.agentSessionId ? { agentSessionId: params.agentSessionId } : {}),
        ...(params.agentId ? { agentId: params.agentId } : {}),
        ...(params.backendTarget ? { backendTarget: params.backendTarget } : {}),
        ...(params.machineId ? { machineId: params.machineId } : {}),
        ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
        ...(params.cwd ? { cwd: params.cwd } : {}),
        ...(params.turnId ? { turnId: params.turnId } : {}),
        ...(params.toolCallId ? { toolCallId: params.toolCallId } : {}),
        ...(typeof params.timestampMs === 'number' ? { timestampMs: params.timestampMs } : {}),
        payload: params.payload,
      },
    });
  }
}

let sharedSessionHostBridge: SessionHostBridge | null = null;

export function getSessionHostBridge(): SessionHostBridge {
  if (!sharedSessionHostBridge) {
    sharedSessionHostBridge = new SessionHostBridge();
  }
  return sharedSessionHostBridge;
}
