import { ExternalSessionsAgentIdSchema } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { ExternalSessionTakeoverTargetDirectoryV1Schema } from '@happier-dev/protocol/sessions/external/operationV1';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { ExternalSessionsSource, PluginAgentExternalLinkedTakeoverWriterSafetyV1, PluginSourceCustodyV1 } from '@happier-dev/protocol';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import { configuredExternalSessionSettingsRevision, subscribeConfiguredExternalSessionSettings, type ConfiguredExternalSessionSettings } from './configuredSourceSettings';

import { fetchAccountProfile } from '@/api/accountProfile';
import { ensureExternalSessionLink } from '@/api/session/external/linking/ensureExternalSessionLink';
import { loadLinkedExternalSession } from '@/api/session/external/takeover/loadLinkedExternalSession';
import {
  indexAgentRoutingIdsByContributionIdentity,
  readAgentRoutingIdForContributionIdentity,
} from '@/plugins/projection/registry/agentRoutingIdentity';
import type { StoredCredentials } from '@/persistence';
import type { ExternalSessionMaterializeAccountAdmission } from '@/session/actions/externalSessions/materializeAction';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { captureExternalSessionOperationAccountAdmission } from '@/session/actions/externalSessions/operationRecordStore';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { createExternalSessionSourceKeyOwnerFromAgentProjection } from '@/plugins/projection/registry/externalSessionSources';
import {
  getActiveAccountSettingsSnapshot,
  resolveActiveAccountConfiguredExternalSessionSourceRevision,
  subscribeActiveAccountConfiguredExternalSessionSourceRevision,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { ExternalSessionPluginTakeoverStart } from '@/session/actions/externalSessions/pluginExternalSessionAdmissionOwner';

import {
  configuredExternalSessionSourcesUseConnectedProfiles,
  createLiveConfiguredPluginExternalSessionsAdapter,
  readAuthorCancellationOptions,
  type ConfiguredExternalSessionSourceAgentContribution,
  type LiveConfiguredPluginExternalSessionsAdapter,
} from './configuredSourceMaterializer';
import {
  createContextualExternalSessionTakeoverAdapter,
  type ContextualExternalSessionTakeoverAdapter,
  type ContextualExternalSessionTakeoverSourceOps,
} from './contextualTakeoverAdmission';
import {
  createExternalSessionsUnavailableCapabilities,
  type HostExternalSessionsAuthorService,
} from './privateContract';
import type { ExternalSessionHostOperationOwner } from './hostOperationOwner';
import type { ExternalSessionExecutionSurface } from './providerOps';

export {
  createCurrentGlobalExternalSessionsRouter,
  type CurrentGlobalExternalSessionsPublicAccess,
  type CurrentGlobalExternalSessionsRouter,
} from './currentGlobalRouting';
import {
  unrestrictedCurrentGlobalExternalSessionsPublicAccess,
} from './currentGlobalRouting';
import type { CurrentGlobalExternalSessionsPublicAccess } from './currentGlobalRouting';

type CurrentAgentRuntime = Readonly<{
  occurrenceId: string;
  sourceCustody: PluginSourceCustodyV1;
  retirementSignal: AbortSignal;
  isCurrent(): boolean;
  surface: ExternalSessionExecutionSurface;
}>;

export type CurrentGlobalExternalSessionsAuthorServiceParams = Readonly<{
  agents: readonly ConfiguredExternalSessionSourceAgentContribution[];
  resolveCatalogEntry: (agentId: string) => Promise<AgentCatalogEntry | null>;
  activeServerDir?: string;
  activeServerId?: string;
  readCredentials(): Promise<StoredCredentials | null>;
  readConfiguredSettings?(signal: AbortSignal): Promise<ConfiguredExternalSessionSettings>;
  resolveMachineId(): string | null;
  resolveAgentRuntime(agentId: string): CurrentAgentRuntime | null;
  onSourceRefusalsChanged?(
    refusals: LiveConfiguredPluginExternalSessionsAdapter['sourceRefusals'],
  ): void;
  externalSessionHostOperationOwner?: ExternalSessionHostOperationOwner;
  isCurrent(): boolean;
}>;

/**
 * The source-dependent half of contextual takeover admission. It only exists
 * while a configured-source owner exists; the durable replay/conflict preflight
 * that precedes it does not depend on any of it.
 */
export type CurrentGlobalExternalSessionsTakeoverSourceOps = ContextualExternalSessionTakeoverSourceOps;

export type PersistedTakeoverSourceAdmission = Readonly<{
  source: ExternalSessionsSource;
  externalLinkedTakeoverWriterSafety:
    PluginAgentExternalLinkedTakeoverWriterSafetyV1;
}>;

export type CurrentGlobalExternalSessionsAuthorService =
  LiveConfiguredPluginExternalSessionsAdapter & Readonly<{
    takeoverSourceOps: CurrentGlobalExternalSessionsTakeoverSourceOps;
    admitPersistedTakeoverSource(input: Readonly<{
      agentId: string;
      machineId: string;
      remoteSessionId: string;
      source: ExternalSessionsSource;
      accountAdmission?: ExternalSessionMaterializeAccountAdmission;
    }>): Promise<PersistedTakeoverSourceAdmission | null>;
    bindCallerAuthorService(input: Readonly<{
      pluginId: string;
      contextualTakeover?: ContextualExternalSessionTakeoverAdapter;
    }>): HostExternalSessionsAuthorService;
  }>;

/**
 * Builds the one contextual takeover adapter a caller ever uses.
 *
 * It is created here, above the configured-source owner, because durable
 * replay and idempotency-conflict admission are facts of the caller's durable
 * operation record, not of any current source. A successful Start whose
 * response was lost must stay replayable after the last configured source is
 * removed; only a true miss needs current source authority, and that is what
 * `resolveSourceOps` refuses when no owner exists.
 */
export function createCurrentGlobalExternalSessionsTakeoverAdapter(params: Readonly<{
  activeServerDir: string;
  pluginId: string;
  startDurableTakeover: ExternalSessionPluginTakeoverStart;
  resolveSourceOps(): CurrentGlobalExternalSessionsTakeoverSourceOps | null;
}>): ContextualExternalSessionTakeoverAdapter {
  return createContextualExternalSessionTakeoverAdapter({
    activeServerDir: params.activeServerDir,
    pluginId: params.pluginId,
    resolveSourceOps: params.resolveSourceOps,
    startDurableTakeover: params.startDurableTakeover,
  });
}

export function createCurrentGlobalExternalSessionsAuthorBinding(params: Readonly<{
  pluginId: string;
  signal: AbortSignal;
  isOccurrenceCurrent(): boolean;
  activeServerDir?: string;
  takeoverStart?: ExternalSessionPluginTakeoverStart;
  resolveCurrent(): CurrentGlobalExternalSessionsAuthorService | null;
  activateConfiguredSources(agentId?: string): Promise<void>;
  /**
   * The daemon-lifetime router re-evaluates current-public HostAccess on every
   * call, preserving the resolved Session scopes that the ratified operation
   * mapping consumes. Omitted only by owner-local tests that do not model that
   * router.
   */
  readCurrentPublicAccess?(): CurrentGlobalExternalSessionsPublicAccess;
}>): HostExternalSessionsAuthorService {
  const contextualTakeover = params.activeServerDir && params.takeoverStart
    ? createCurrentGlobalExternalSessionsTakeoverAdapter({
        activeServerDir: params.activeServerDir,
        pluginId: params.pluginId,
        startDurableTakeover: params.takeoverStart,
        resolveSourceOps: () => params.resolveCurrent()?.takeoverSourceOps ?? null,
      })
    : undefined;
  let boundOwner: CurrentGlobalExternalSessionsAuthorService | null = null;
  let boundService: HostExternalSessionsAuthorService | null = null;
  const readCurrent = (): HostExternalSessionsAuthorService | null => {
    const owner = params.resolveCurrent();
    if (!owner) {
      boundOwner = null;
      boundService = null;
      return null;
    }
    if (owner !== boundOwner || !boundService) {
      boundOwner = owner;
      boundService = owner.bindCallerAuthorService({
        pluginId: params.pluginId,
        ...(contextualTakeover ? { contextualTakeover } : {}),
      });
    }
    return boundService;
  };
  const readCallerFailureCode = (operationSignal?: AbortSignal): string | null => {
    let occurrenceCurrent = false;
    try {
      occurrenceCurrent = params.isOccurrenceCurrent() === true;
    } catch {
      occurrenceCurrent = false;
    }
    if (!occurrenceCurrent) return 'plugin_generation_retired';
    if (params.signal.aborted || operationSignal?.aborted) {
      return 'plugin_operation_aborted';
    }
    return null;
  };
  const assertCallerCurrent = (operationSignal?: AbortSignal): void => {
    const code = readCallerFailureCode(operationSignal);
    if (code) throw failure(code);
  };
  /**
   * Ratified public mapping: `capabilities`, `list`, `readTranscript`, and
   * `followTranscript` require Session `read`; `attach` and `takeover` require
   * Session `control`.
   */
  const assertCurrentPublicAccess = (requiredAccess: 'read' | 'control'): void => {
    const access = params.readCurrentPublicAccess?.()
      ?? unrestrictedCurrentGlobalExternalSessionsPublicAccess;
    if (access.status === 'denied') {
      throw failure('plugin_service_unavailable');
    }
    if (access.status === 'unavailable') {
      throw failure(access.code ?? 'plugin_services_current_global_unavailable');
    }
    if (!access.scopes.some((scope) => scope.access.includes(requiredAccess))) {
      throw failure('plugin_session_scope_unavailable');
    }
  };
  const assertCurrentPublicInvocation = (
    operationSignal: AbortSignal | undefined,
    requiredAccess: 'read' | 'control',
  ): void => {
    assertCallerCurrent(operationSignal);
    assertCurrentPublicAccess(requiredAccess);
  };
  const unavailable = (code: string) => Object.freeze({
    status: 'unavailable' as const,
    code,
  });
  const invoke = async <T>(input: Readonly<{
    agentId?: string;
    operationSignal?: AbortSignal;
    /** Ratified Session scope level this public operation requires. */
    requiredAccess: 'read' | 'control';
    /**
     * Takeover alone survives an absent configured-source owner, because its
     * durable replay/conflict admission precedes every source read. Every other
     * operation still fails closed with `plugin_external_sources_unavailable`.
     */
    withoutCurrentSourceOwner?(signal: AbortSignal): Promise<T>;
    operation(
      service: HostExternalSessionsAuthorService,
      signal: AbortSignal,
    ): Promise<T>;
  }>): Promise<T> => {
    const invocationSignal = AbortSignal.any([
      params.signal,
      ...(input.operationSignal ? [input.operationSignal] : []),
    ]);
    assertCurrentPublicInvocation(input.operationSignal, input.requiredAccess);
    return await new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        const code = readCallerFailureCode(input.operationSignal);
        reject(failure(code ?? 'plugin_operation_aborted'));
      };
      if (invocationSignal.aborted) {
        onAbort();
        return;
      }
      invocationSignal.addEventListener('abort', onAbort, { once: true });
      void (async () => {
        await params.activateConfiguredSources(input.agentId);
        assertCallerCurrent(input.operationSignal);
        const service = readCurrent();
        if (!service && !input.withoutCurrentSourceOwner) {
          throw failure('plugin_external_sources_unavailable');
        }
        return service
          ? await input.operation(service, invocationSignal)
          : await input.withoutCurrentSourceOwner!(invocationSignal);
      })().then(resolve, reject).finally(() => {
        invocationSignal.removeEventListener('abort', onAbort);
      });
    }).catch((error: unknown) => {
      assertCallerCurrent(input.operationSignal);
      throw error;
    });
  };
  return Object.freeze<HostExternalSessionsAuthorService>({
    async capabilities(options) {
      try {
        const parsedOptions = readAuthorCancellationOptions(options);
        return await invoke({
          requiredAccess: 'read',
          ...(parsedOptions?.signal ? { operationSignal: parsedOptions.signal } : {}),
          operation: async (service, signal) => await service.capabilities({ signal }),
        });
      } catch (error) {
        if (
          isPluginError(error)
          && (
            error.code === 'plugin_external_sources_unavailable'
            || error.code === 'plugin_service_unavailable'
            || error.code === 'plugin_services_current_global_unavailable'
            || error.code === 'plugin_session_scope_unavailable'
            || error.code === 'plugin_generation_retired'
            || error.code === 'plugin_operation_aborted'
            || error.code === 'plugin_operation_deadline_exceeded'
          )
        ) {
          return createExternalSessionsUnavailableCapabilities(error.code);
        }
        throw error;
      }
    },
    async list(query, options) {
      const parsedOptions = readAuthorCancellationOptions(options);
      return await invoke({
        ...(query?.agentId ? { agentId: query.agentId } : {}),
        requiredAccess: 'read',
        ...(parsedOptions?.signal ? { operationSignal: parsedOptions.signal } : {}),
        operation: async (service, signal) => await service.list(query, { signal }),
      });
    },
    async closeList(cursor, options) {
      const parsedOptions = readAuthorCancellationOptions(options);
      // Cleanup neither activates a new source nor requires new read authority.
      // A retired owner already released its demands.
      await readCurrent()?.closeList(cursor, parsedOptions);
    },
    async attach(ref, options) {
      const parsedOptions = readAuthorCancellationOptions(options);
      return await invoke({
        agentId: ref.agentId,
        requiredAccess: 'control',
        ...(parsedOptions?.signal ? { operationSignal: parsedOptions.signal } : {}),
        operation: async (service, signal) => await service.attach(ref, { signal }),
      });
    },
    async readTranscript(ref, query, options) {
      const parsedOptions = readAuthorCancellationOptions(options);
      return await invoke({
        agentId: ref.agentId,
        requiredAccess: 'read',
        ...(parsedOptions?.signal ? { operationSignal: parsedOptions.signal } : {}),
        operation: async (service, signal) => await service.readTranscript(
          ref,
          query,
          { signal },
        ),
      });
    },
    async followTranscript(ref, options, listener) {
      try {
        const result = await invoke({
          agentId: ref.agentId,
          requiredAccess: 'read',
          ...(options.signal ? { operationSignal: options.signal } : {}),
          operation: async (service, signal) => await service.followTranscript(
            ref,
            { ...options, signal },
            listener,
          ),
        });
        if (result.status === 'following') {
          try {
            assertCurrentPublicInvocation(options.signal, 'read');
          } catch (error) {
            try {
              await result.subscription.dispose();
            } catch (cleanupError) {
              throw isPluginError(error)
                ? failure(error.code, cleanupError)
                : cleanupError;
            }
            throw error;
          }
        }
        return result;
      } catch (error) {
        if (
          isPluginError(error)
          && (
            error.code === 'plugin_external_sources_unavailable'
            || error.code === 'plugin_service_unavailable'
            || error.code === 'plugin_services_current_global_unavailable'
            || error.code === 'plugin_session_scope_unavailable'
            || error.code === 'plugin_generation_retired'
            || error.code === 'plugin_operation_aborted'
            || error.code === 'plugin_operation_deadline_exceeded'
          )
        ) {
          return unavailable(error.code);
        }
        throw error;
      }
    },
    async takeover(ref, request, options) {
      const parsedOptions = readAuthorCancellationOptions(options);
      return await invoke({
        agentId: ref.agentId,
        requiredAccess: 'control',
        ...(parsedOptions?.signal ? { operationSignal: parsedOptions.signal } : {}),
        // Same adapter instance the bound owner uses, so there is exactly one
        // durable admission owner whether or not a source owner is current.
        ...(contextualTakeover
          ? {
              withoutCurrentSourceOwner: async (signal) =>
                await contextualTakeover.takeover(
                  ref as Parameters<
                    ContextualExternalSessionTakeoverAdapter['takeover']
                  >[0],
                  request as Parameters<
                    ContextualExternalSessionTakeoverAdapter['takeover']
                  >[1],
                  Object.freeze({
                    signal,
                    isCurrent: () => readCallerFailureCode() === null,
                  }),
                ),
            }
          : {}),
        operation: async (service, signal) => await service.takeover(
          ref,
          request,
          { signal },
        ),
      });
    },
  });
}

function failure(code: string, cause?: unknown): PluginError {
  return new PluginError(
    { code, message: code },
    cause instanceof Error ? { cause } : undefined,
  );
}

function requireMachineId(params: CurrentGlobalExternalSessionsAuthorServiceParams): string {
  const machineId = params.resolveMachineId()?.trim() ?? '';
  if (!machineId) throw failure('plugin_external_machine_unavailable');
  return machineId;
}

async function requireCredentials(
  params: CurrentGlobalExternalSessionsAuthorServiceParams,
): Promise<StoredCredentials> {
  const credentials = await params.readCredentials();
  if (!credentials) throw failure('plugin_external_credentials_unavailable');
  return credentials;
}

function readProviderOps(runtime: CurrentAgentRuntime | null) {
  const surface = runtime?.surface;
  if (
    !surface
    || typeof surface.validateSource !== 'function'
    || typeof surface.listCandidates !== 'function'
    || typeof surface.pageTranscript !== 'function'
    || typeof surface.readAfterTranscript !== 'function'
  ) {
    return null;
  }
  return Object.freeze({
    validateSource: surface.validateSource,
    listCandidates: surface.listCandidates,
    ...(surface.hydrateCandidates ? { hydrateCandidates: surface.hydrateCandidates } : {}),
    pageTranscript: surface.pageTranscript,
    readAfterTranscript: surface.readAfterTranscript,
    ...(surface.resolveLinkIdentity
      ? { resolveLinkIdentity: surface.resolveLinkIdentity }
      : {}),
    ...(surface.externalLinkedTakeoverWriterSafety
      ? {
          externalLinkedTakeoverWriterSafety:
            surface.externalLinkedTakeoverWriterSafety,
        }
      : {}),
    ...(surface.externalSessionTakeoverAdmitted
      ? {
          externalSessionTakeoverAdmitted:
            surface.externalSessionTakeoverAdmitted,
        }
      : {}),
  });
}

/**
 * Materializes the ordinary-plugin, current-global External Sessions author
 * service. The configured source materializer remains the sole source-aware
 * owner; this function only supplies current registry, link, follow, and
 * caller-principal admission boundaries.
 */
export async function createCurrentGlobalExternalSessionsAuthorService(
  params: CurrentGlobalExternalSessionsAuthorServiceParams,
): Promise<CurrentGlobalExternalSessionsAuthorService> {
  let lifecycle: LiveConfiguredPluginExternalSessionsAdapter | null = null;
  const resolveCurrentExternalSessionProviderOps = async (
    agentId: string,
  ): Promise<ExternalSessionExecutionSurface | null> =>
    params.resolveAgentRuntime(agentId)?.surface ?? null;
  const resolveCurrentExternalSessionSourceKeyOwner = async (
    agentId: string,
    source: ExternalSessionsSource,
  ) => params.resolveAgentRuntime(agentId)
    ? createExternalSessionSourceKeyOwnerFromAgentProjection(
        { agents: params.agents },
        agentId,
        source,
      )
    : null;

  const ensureLink = async (input: Readonly<{
    ref: Readonly<{ agentId: string; remoteSessionId: string }>;
    source: ExternalSessionsSource;
    signal?: AbortSignal;
    accountAdmission?: ExternalSessionMaterializeAccountAdmission;
  }>): Promise<Readonly<{ sessionId: string }>> => {
    const credentials = input.accountAdmission?.credentials ?? await requireCredentials(params);
    const machineId = requireMachineId(params);
    const agentId = ExternalSessionsAgentIdSchema.parse(input.ref.agentId);
    const linked = await ensureExternalSessionLink({
      credentials,
      machineId,
      agentId,
      remoteSessionId: input.ref.remoteSessionId,
      source: input.source,
      ...(input.signal ? { signal: input.signal } : {}),
    }, {
      resolveExternalSessionProviderOps:
        resolveCurrentExternalSessionProviderOps,
      resolveCurrentAgent: async (candidateAgentId) => {
        const agent = params.agents.find((candidate) => candidate.id === candidateAgentId);
        return agent?.identity
          ? Object.freeze({
              identity: agent.identity,
              sourceKinds:
                agent.richDefinition?.definition.surfaces?.externalSession.sources.map(
                  (source) => source.sourceKind,
                ) ?? [],
            })
          : null;
      },
      resolveSourceKeyOwner: resolveCurrentExternalSessionSourceKeyOwner,
    });
    return Object.freeze({ sessionId: linked.sessionId });
  };

  /**
   * This service's own Agent projection already carries the routing ids the
   * registry assigned, so the durable identity in a derived takeover request is
   * mapped here rather than through a second, independently advancing current
   * registry read.
   */
  const agentRoutingIdsByContributionIdentity =
    indexAgentRoutingIdsByContributionIdentity(params.agents);
  const takeoverSourceOps: CurrentGlobalExternalSessionsTakeoverSourceOps =
    Object.freeze({
      captureAccount: async () => {
        const credentials = await requireCredentials(params);
        const admission = params.activeServerDir
          ? await captureExternalSessionOperationAccountAdmission(params.activeServerDir, credentials)
          : { credentials };
        return admission;
      },
      resolveAgentRoutingId: async (agent) =>
        readAgentRoutingIdForContributionIdentity(
          agentRoutingIdsByContributionIdentity,
          agent,
        ),
      resolveCurrentSource: async (ref, options) => {
      const current = lifecycle;
      if (!current) throw failure('plugin_external_sources_unavailable');
      return await current.resolveAuthorSource(
        ref,
        {
          ...(options?.signal ? { signal: options.signal } : {}),
          ...(options?.accountAdmission ? { accountScopeKey: resolveAccountSettingsScopeKey(options.accountAdmission.credentials) } : {}),
        },
      );
    },
    ensureLink: async ({ ref, source, signal, accountAdmission }) => await ensureLink({
      ref,
      source,
      ...(signal ? { signal } : {}),
      ...(accountAdmission ? { accountAdmission } : {}),
    }),
    deriveTakeoverStartRequest: async ({
      ref,
      source,
      sessionId,
      targetStorageMode,
      durableIdempotencyKey,
      signal,
      accountAdmission,
    }) => {
      const credentials = accountAdmission?.credentials ?? await requireCredentials(params);
      const machineId = requireMachineId(params);
      const loaded = await loadLinkedExternalSession({
        credentials,
        sessionId,
        machineId,
        expectedIdentity: {
          agentId: ExternalSessionsAgentIdSchema.parse(ref.agentId),
          machineId,
          remoteSessionId: ref.remoteSessionId,
          source,
        },
        ...(signal ? { signal } : {}),
      }, {
        resolveExternalSessionProviderOps:
          resolveCurrentExternalSessionProviderOps,
        resolveExternalSessionSourceKeyOwner:
          resolveCurrentExternalSessionSourceKeyOwner,
      });
      if (!loaded.ok) {
        throw failure('plugin_external_takeover_link_unavailable');
      }
      const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(
        loaded.session.metadata,
      );
      if (!linked?.qualifiedIdentity) {
        throw failure('plugin_external_takeover_link_invalid');
      }
      const targetDirectory = ExternalSessionTakeoverTargetDirectoryV1Schema.safeParse(
        loaded.session.sessionPath,
      );
      if (!targetDirectory.success) {
        throw failure('plugin_external_takeover_target_directory_unavailable');
      }
      return Object.freeze({
        sourceAdmission: {
          credentials,
          linked: loaded.session,
          ...(accountAdmission?.accountScope ? { accountScope: accountAdmission.accountScope } : {}),
        },
        request: Object.freeze({
          v: 1 as const,
          idempotencyKey: durableIdempotencyKey,
          sessionId,
          source: Object.freeze({
            machineId: loaded.session.machineId,
            remoteSessionId: loaded.session.remoteSessionId,
            qualifiedIdentity: linked.qualifiedIdentity,
            linkGeneration: loaded.session.linkGeneration,
          }),
          plan: 'takeover' as const,
          targetStorageMode,
          targetDirectory: targetDirectory.data,
          targetRuntimeMode: 'terminal' as const,
        }),
      });
    },
  });

  const readsConnectedProfiles =
    configuredExternalSessionSourcesUseConnectedProfiles(params.agents);
  const declarations = params.agents.flatMap(agent => agent.richDefinition?.definition.surfaces?.externalSession.sources ?? []);
  const readConfiguredSettings = params.readConfiguredSettings;
  const initialSettings = readConfiguredSettings ? await readConfiguredSettings(new AbortController().signal) : new Map();
  let pluginSettingsRevision = configuredExternalSessionSettingsRevision(initialSettings);
  const readAccountRevision = () => JSON.stringify([
    resolveActiveAccountConfiguredExternalSessionSourceRevision(
      getActiveAccountSettingsSnapshot(), declarations, params.activeServerId ?? null, true,
    ),
    pluginSettingsRevision,
  ]);
  lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
    agents: params.agents,
    resolveCatalogEntry: params.resolveCatalogEntry,
    ...(params.activeServerDir ? { activeServerDir: params.activeServerDir } : {}),
    readAccount: async () => {
      if (!readsConnectedProfiles) return Object.freeze({ connectedServicesV2: [] });
      const credentials = await requireCredentials(params);
      const { connectedServicesV2 } = await fetchAccountProfile({ token: credentials.token });
      return Object.freeze({ connectedServicesV2, accountScopeKey: resolveAccountSettingsScopeKey(credentials) });
    },
    readConfiguredSettings,
    ...(params.activeServerId ? { activeServerId: params.activeServerId } : {}),
    readAccountRevision,
    readAccountScopeKey: () => getActiveAccountSettingsSnapshot()?.scopeKey,
    subscribeAccountRevision(listener) {
      const unsubscribeLegacy = subscribeActiveAccountConfiguredExternalSessionSourceRevision(
        () => listener(readAccountRevision()), declarations, params.activeServerId ?? null, true,
      );
      const pluginSettings = readConfiguredSettings && subscribeConfiguredExternalSessionSettings({
        readAgents: () => params.agents,
        readSettings: readConfiguredSettings,
        onChange(revision) { pluginSettingsRevision = revision; listener(readAccountRevision()); },
      });
      pluginSettings?.observe(initialSettings);
      return () => { unsubscribeLegacy(); pluginSettings && pluginSettings.dispose(); };
    },
    isCurrent: params.isCurrent,
    resolveAgentOccurrence: (agentId) => {
      const runtime = params.resolveAgentRuntime(agentId);
      return runtime
        ? Object.freeze({ occurrenceId: runtime.occurrenceId, isCurrent: runtime.isCurrent })
        : null;
    },
    resolveProviderOps: async (agentId) =>
      readProviderOps(params.resolveAgentRuntime(agentId)),
    resolveAgentSourceCustody: (agentId) =>
      params.resolveAgentRuntime(agentId)?.sourceCustody ?? null,
    attach: async (ref, source, options) => await ensureLink({
      ref,
      source,
      ...(options?.signal ? { signal: options.signal } : {}),
    }),
    ...(params.externalSessionHostOperationOwner
      ? {
          followTranscript: async ({ ref, source, options, listener }) => {
            const runtime = params.resolveAgentRuntime(ref.agentId);
            const agent = params.agents.find((candidate) => candidate.id === ref.agentId);
            if (!runtime || !agent?.identity) {
              return Object.freeze({
                status: 'unavailable' as const,
                code: 'plugin_external_source_unavailable',
              });
            }
            const linked = await ensureLink({
              ref,
              source,
              ...(options.signal ? { signal: options.signal } : {}),
            });
            const port = params.externalSessionHostOperationOwner!.bind({
              pluginId: agent.identity.pluginId,
              agentId: ref.agentId,
              occurrenceId: runtime.occurrenceId,
              sessionId: linked.sessionId,
              machineId: requireMachineId(params),
              readAccountRevision,
              occurrenceRetirementSignal: runtime.retirementSignal,
              isOccurrenceCurrent: () => params.isCurrent() && runtime.isCurrent(),
              agentContribution: agent,
            });
            const result = await port.executeFollow({
              ref,
              source,
              options,
              listener,
            });
            if (result.status === 'unavailable') {
              await port.retire();
              return Object.freeze({ status: result.status, code: result.code });
            }
            let cleanup: Promise<void> | null = null;
            return Object.freeze({
              ...result,
              subscription: Object.freeze({
                async dispose() {
                  if (cleanup) return await cleanup;
                  const attempt = (async () => {
                    const physicalOutcomes = await Promise.allSettled([
                      result.subscription.dispose(),
                    ]);
                    const retirementOutcomes = await Promise.allSettled([
                      port.retire(),
                    ]);
                    const failures = [
                      ...physicalOutcomes,
                      ...retirementOutcomes,
                    ].flatMap((outcome) =>
                      outcome.status === 'rejected' ? [outcome.reason] : []
                    );
                    if (failures.length === 1) throw failures[0];
                    if (failures.length > 1) {
                      throw new AggregateError(
                        failures,
                        'External Sessions follow cleanup failed',
                      );
                    }
                  })();
                  cleanup = attempt;
                  try {
                    await attempt;
                  } catch (error) {
                    if (cleanup === attempt) cleanup = null;
                    throw error;
                  }
                },
              }),
            });
          },
          // Read live from the owner. The presence of `followTranscript` above only
          // proves the owner object exists; it does not prove an occurrence was ever
          // installed into it, which is what follow actually requires.
          canFollowNow: () =>
            params.externalSessionHostOperationOwner!.canFollowNow(),
        }
      : {}),
    ...(params.onSourceRefusalsChanged
      ? { onSourceRefusalsChanged: params.onSourceRefusalsChanged }
      : {}),
  });
  const owner = lifecycle;
  return Object.freeze<CurrentGlobalExternalSessionsAuthorService>({
    ...owner,
    // The owner republishes its refusals on every Account-revision rebuild, so
    // this must stay a live read; the spread above would freeze the first build.
    get sourceRefusals() {
      return owner.sourceRefusals;
    },
    takeoverSourceOps,
    async admitPersistedTakeoverSource(
      input: Parameters<CurrentGlobalExternalSessionsAuthorService['admitPersistedTakeoverSource']>[0],
    ) {
      const machineId = params.resolveMachineId()?.trim() ?? '';
      if (!machineId || input.machineId !== machineId) return null;
      return await owner.admitPersistedTakeoverSource({
        ...input,
        ...(input.accountAdmission ? { accountScopeKey: resolveAccountSettingsScopeKey(input.accountAdmission.credentials) } : {}),
      });
    },
    bindCallerAuthorService({ contextualTakeover }) {
      return owner.bindAuthorService(
        contextualTakeover,
        () => (params.resolveMachineId()?.trim() ?? '').length > 0,
      );
    },
  });
}
