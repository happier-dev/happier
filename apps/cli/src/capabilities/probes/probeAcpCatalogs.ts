import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeOptions, AgentPreflightJsonRpcRequestClientV1, AgentPreflightSessionControlsContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { readJsonRpcApplicationRejection, type PluginJsonRpcClient } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import type { AgentModelsProbeObservation, ProbedCatalogOptionValue } from '@happier-dev/protocol/capabilities';
import { projectSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildAcpModelPickerMetadata } from '@/agent/acp/connection/acpModelPickerMetadata';
import type { SessionConfigOption, SessionModelState } from '@/agent/acp/sessionSettings/sessionSettingsState';

/** Defer loading sessionSettingsState (and its @agentclientprotocol/sdk schema graph) until an ACP controls probe actually runs. */
async function loadSessionSettingsState() {
  return await import('@/agent/acp/sessionSettings/sessionSettingsState');
}
import { logger } from '@/ui/logger';
import type { AcpProbeBackend } from '@/agent/acp/runtime/acpRuntimeBackendContract';
import { startAcpProbeSession } from './startAcpProbeSession';

export type AcpCatalogsProbeResult = Readonly<{
  commands: unknown[] | null;
  skills: unknown[] | null;
}>;

type AcpSessionControlsProbeResult = Readonly<{
  models: unknown;
  modes: unknown;
  configOptions: unknown;
  currentModelId?: string;
  modelConfigOptionId?: string;
  refreshError?: boolean;
  refreshErrorMessage?: string;
  failureCause?: AgentModelsProbeObservation['failureCause'];
  observedAt?: number;
}>;

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

export type AcpCatalogProcessObservation = Readonly<{
  onNotificationReceived: PluginJsonRpcClient['onNotificationReceived'];
  waitForCompletion(): Promise<never>;
}>;

type AcpPreflightSessionParams = Readonly<{
  client: AgentPreflightJsonRpcRequestClientV1;
  processObservation?: AcpCatalogProcessObservation;
  cwd: string;
  signal: AbortSignal;
  authenticationMethodId?: string;
  parameterizedModelPicker?: boolean;
  modelConfigOptionId?: string;
  readOnlyPermissionModeConfigOptionId?: string;
  configOptionOverrides?: Readonly<Record<string, ProbedCatalogOptionValue>>;
  resolveSessionModeIds?: AgentAcpRuntimeOptions['resolveSessionModeIds'];
  sessionModesWhenOmitted?: AgentAcpRuntimeOptions['sessionModesWhenOmitted'];
  /** Declared by an Agent that reports model-scoped options only for its selected model. */
  modelScopedOptionsDiscovery?: 'select_each_model';
  /**
   * Receives the session controls observed so far each time the per-model phase learns more, so the
   * probe lifetime can keep them when its deadline ends that phase.
   */
  observePartialSessionControls?: (controls: AcpSessionControlsProbeResult) => void;
  selectAuthentication?: (initializeResult: JsonValue) => Readonly<{ methodId: string; metadata?: JsonValue }> | null;
  projectSessionOpenError?: Extract<NonNullable<AgentPreflightSessionControlsContributionV1['catalogs']>, { kind: 'acp' }>['projectSessionOpenError'];
}>;

async function withAcpPreflightSession<TResult>(
  params: AcpPreflightSessionParams,
  inspect: (
    session: Readonly<Record<string, unknown>>, readCommands: () => Promise<unknown[]>,
    agentVersion: string | undefined, initializeResult: JsonValue,
  ) => Promise<TResult> | TResult,
): Promise<TResult> {
  params.signal.throwIfAborted();
  let nativeSessionId: string | null = null;
  let supportsClose = false;
  const snapshots = new Map<string, unknown[]>();
  let resolveCommands!: (commands: unknown[]) => void;
  const commandsUpdate = new Promise<unknown[]>((resolve) => { resolveCommands = resolve; });
  let onAbort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(params.signal.reason ?? new Error('ACP catalog probe was aborted'));
    params.signal.addEventListener('abort', onAbort, { once: true });
  });
  const permissions = params.client.onRequest('session/request_permission', () => ({ outcome: { outcome: 'cancelled' } }));
  const subscribe = params.processObservation?.onNotificationReceived ?? params.client.onNotification.bind(params.client);
  const notifications = subscribe((message) => {
    if (message.method !== 'session/update') return;
    const notification = asRecord(message.params);
    const update = asRecord(notification?.update);
    if (update?.sessionUpdate !== 'available_commands_update' || !Array.isArray(update.availableCommands)) return;
    const sessionId = notification?.sessionId;
    if (typeof sessionId !== 'string' || !sessionId.trim()) return;
    if (nativeSessionId === null) snapshots.set(sessionId, update.availableCommands);
    else if (nativeSessionId === sessionId) resolveCommands(update.availableCommands);
  });
  try {
    const discover = async (): Promise<TResult> => {
      const pickerMetadata = buildAcpModelPickerMetadata(params.parameterizedModelPicker);
      const initializeResult = await params.client.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false }, terminal: false,
          ...(pickerMetadata ? { _meta: pickerMetadata } : {}),
        },
      });
      const initialized = asRecord(initializeResult);
      params.signal.throwIfAborted();
      const capabilities = asRecord(asRecord(initialized?.agentCapabilities)?.sessionCapabilities);
      supportsClose = asRecord(capabilities?.close) !== null;
      const authentication = params.selectAuthentication
        ? params.selectAuthentication(initializeResult)
        : params.authenticationMethodId ? { methodId: params.authenticationMethodId } : null;
      if (authentication) {
        const methods = initialized?.authMethods;
        if (!Array.isArray(methods) || !methods.some((method) => asRecord(method)?.id === authentication.methodId)) {
          throw new Error('Declared ACP authentication method was not advertised');
        }
        await params.client.request('authenticate', { methodId: authentication.methodId, ...(authentication.metadata === undefined ? {} : { _meta: authentication.metadata }) });
      }
      params.signal.throwIfAborted();
      const session = asRecord(await params.client.request('session/new', {
        cwd: params.cwd, mcpServers: [],
        ...(pickerMetadata ? { _meta: pickerMetadata } : {}),
      }).catch((error: unknown) => {
        const rejection = params.projectSessionOpenError ? readJsonRpcApplicationRejection(error) : null;
        if (rejection?.method === 'session/new' && error instanceof Error) {
          const data = 'data' in error ? error.data : undefined;
          throw params.projectSessionOpenError?.({ code: rejection.providerErrorCode ?? null, message: error.message, data }) ?? error;
        }
        throw error;
      }));
      const sessionId = session?.sessionId;
      if (!session || typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('ACP session/new omitted its native session identifier');
      nativeSessionId = sessionId;
      params.signal.throwIfAborted();
      const snapshot = snapshots.get(sessionId);
      if (snapshot !== undefined) resolveCommands(snapshot);
      snapshots.clear();
      const version = asRecord(initialized?.agentInfo)?.version;
      const readCommands = () => params.processObservation
        ? Promise.race([commandsUpdate, params.processObservation.waitForCompletion()])
        : commandsUpdate;
      return await inspect(session, readCommands, typeof version === 'string' ? version : undefined, initializeResult);
    };
    return await Promise.race([discover(), cancelled]);
  } finally {
    params.signal.removeEventListener('abort', onAbort);
    try {
      // Once cancelled, the host's same bounded client cannot issue further requests.
      // Process disposal remains with the executor; no second client or cleanup budget is created.
      if (nativeSessionId !== null && supportsClose && !params.signal.aborted) {
        try {
          await params.client.request('session/close', { sessionId: nativeSessionId });
        } catch (error) {
          logger.warnLocalFile('[agent-preflight] ACP Session close failed', {
            code: readJsonRpcApplicationRejection(error)?.providerErrorCode ?? null,
          });
        }
      }
    } finally {
      await notifications.dispose();
      await permissions.dispose();
    }
  }
}


export async function probeAcpCatalogs(params: AcpPreflightSessionParams): Promise<AcpCatalogsProbeResult> {
  return await withAcpPreflightSession(params, async (_session, readCommands) => ({
    commands: await readCommands(), skills: null,
  }));
}

async function applyStandaloneConfigOptionOverrides(params: Readonly<{
  configOptions: ReadonlyArray<SessionConfigOption> | null;
  modelConfigOptionId?: string | null;
  readOnlyPermissionModeConfigOptionId?: string;
  configOptionOverrides?: Readonly<Record<string, ProbedCatalogOptionValue>>;
  signal?: AbortSignal;
  setOption: (id: string, value: string) => Promise<unknown>;
  onConfigOptionsAccepted?: (configOptions: ReadonlyArray<SessionConfigOption>) => void;
  hideModeOptions?: boolean;
}>): Promise<Readonly<{
  configOptions: readonly SessionConfigOption[] | null;
  applied: boolean;
  observedAt?: number;
  refreshError?: boolean;
  refreshErrorMessage?: string;
  failureCause?: AgentModelsProbeObservation['failureCause'];
}>> {
  let configOptions = params.configOptions;
  let applied = false;
  let observedAt: number | undefined;
  const attempted = new Set<string>();
  const overrides = params.configOptionOverrides;
  if (!configOptions || !overrides) {
    return { configOptions, applied, observedAt };
  }
  const {
    normalizeSessionConfigOptionValue,
    readSessionConfigOptionsFromSessionResponse,
    readSessionModelStateFromConfigOptions,
    resolveSessionModelConfigOption,
  } = await loadSessionSettingsState();
  while (configOptions && overrides) {
    params.signal?.throwIfAborted();
    const selector = params.modelConfigOptionId === null ? null : resolveSessionModelConfigOption(configOptions, params.modelConfigOptionId);
    const modelState = params.modelConfigOptionId === null ? null : readSessionModelStateFromConfigOptions({ configOptions }, params.modelConfigOptionId);
    const modelScopedIds = new Set(modelState?.availableModels.flatMap((model) => model.modelOptions?.map((option) => option.id) ?? []) ?? []);
    // Re-read the accepted catalog after each setter. A scope change can remove
    // controls and choices; stale model-specific draft values are never replayed.
    const option = configOptions.find((candidate) => !attempted.has(candidate.id)
      && candidate.id !== selector?.id && !modelScopedIds.has(candidate.id)
      && candidate.id !== params.readOnlyPermissionModeConfigOptionId
      && Object.hasOwn(overrides, candidate.id));
    if (!option) break;
    attempted.add(option.id);
    const value = normalizeSessionConfigOptionValue(overrides[option.id]);
    if (value === option.currentValue) continue;
    if (value === null) return { configOptions, applied, observedAt, refreshError: true as const };
    try {
      const next = readSessionConfigOptionsFromSessionResponse(await params.setOption(option.id, value), params.hideModeOptions);
      if (next === null) return { configOptions, applied, observedAt, refreshError: true as const };
      configOptions = next;
      applied = true;
      observedAt = Date.now();
      params.onConfigOptionsAccepted?.(next);
    } catch (error) {
      params.signal?.throwIfAborted();
      return { configOptions, applied, observedAt, refreshError: true as const,
        failureCause: projectSessionRuntimeFailureCause(error, 'client_start', 'capabilities.preflight.config'),
        ...(error instanceof Error ? { refreshErrorMessage: error.message } : {}) };
    }
  }
  return { configOptions, applied, observedAt };
}

/** Configured ACP uses the same draft scope projection through its owning backend. */
export async function probeAcpSessionControlsFromBackend(params: Readonly<{
  backend: AcpProbeBackend;
  timeoutMs: number;
  signal?: AbortSignal;
  configOptionOverrides?: Readonly<Record<string, ProbedCatalogOptionValue>>;
}>): Promise<AcpSessionControlsProbeResult> {
  const [{ readSessionConfigOptionsFromSessionResponse }, { sessionId }] = await Promise.all([
    loadSessionSettingsState(),
    startAcpProbeSession(params),
  ]);
  let modelCatalogObserved = Array.isArray(params.backend.getSessionModelState?.()?.availableModels);
  const { configOptions, applied, observedAt, refreshError, refreshErrorMessage, failureCause } = await applyStandaloneConfigOptionOverrides({
    ...params, configOptions: readSessionConfigOptionsFromSessionResponse({ configOptions: params.backend.getSessionConfigOptionsState?.() }),
    modelConfigOptionId: params.backend.getSessionModelConfigOptionId?.() ?? null,
    setOption: async (configId, value) => {
      if (!params.backend.setSessionConfigOption) throw new Error('ACP backend does not support configuration changes');
      await params.backend.setSessionConfigOption(sessionId, configId, value);
      if (Array.isArray(params.backend.getSessionModelState?.()?.availableModels)) modelCatalogObserved = true;
      return { configOptions: params.backend.getSessionConfigOptionsState?.() };
    },
  });
  const modelConfigOptionId = params.backend.getSessionModelConfigOptionId?.() ?? undefined;
  return {
    // The backend remains the authority. A lost previously observed model state
    // after an accepted setter is a withdrawal, not an unobserved catalog.
    models: params.backend.getSessionModelState?.()?.availableModels ?? (applied && modelCatalogObserved ? [] : null),
    modes: (params.backend.getSessionWorkflowModeState?.() ?? params.backend.getSessionModeState?.())?.availableModes ?? null,
    configOptions,
    ...(modelConfigOptionId === undefined ? {} : { modelConfigOptionId }),
    ...(refreshError ? { refreshError } : {}),
    ...(refreshErrorMessage === undefined ? {} : { refreshErrorMessage }),
    ...(failureCause ? { failureCause } : {}),
    ...(observedAt === undefined ? {} : { observedAt }),
  };
}

/**
 * Reads each listed model's scoped options (such as effort) from an Agent that reports them only
 * for the selected model: selects every other model once in this temporary Session, then restores
 * the original selection. A model that cannot be selected keeps no options. Consumes the probe's
 * existing signal; session controls only, never a turn.
 */
async function observeEachModelScopedOptions(params: Readonly<{
  configOptions: ReadonlyArray<SessionConfigOption>;
  modelConfigOptionId?: string;
  hideModeOptions: boolean;
  signal: AbortSignal;
  setOption: (id: string, value: string) => Promise<unknown>;
  observeModels?: (models: SessionModelState['availableModels']) => void;
}>): Promise<SessionModelState['availableModels'] | null> {
  const {
    readSessionConfigOptionsFromSessionResponse,
    readSessionModelStateFromConfigOptions,
    resolveSessionModelConfigOption,
  } = await loadSessionSettingsState();
  const selector = resolveSessionModelConfigOption(params.configOptions, params.modelConfigOptionId);
  const initial = readSessionModelStateFromConfigOptions({ configOptions: params.configOptions }, params.modelConfigOptionId);
  if (!selector || !initial) return null;
  const originalModelId = initial.currentModelId;
  let models = initial.availableModels;
  params.observeModels?.(models);
  let selected = originalModelId;
  for (const { id } of initial.availableModels) {
    if (id === originalModelId) continue;
    params.signal.throwIfAborted();
    let next: ReadonlyArray<SessionConfigOption> | null;
    try {
      next = readSessionConfigOptionsFromSessionResponse(await params.setOption(selector.id, id), params.hideModeOptions);
      selected = id;
    } catch (error) {
      params.signal.throwIfAborted();
      logger.debug(`[acp-preflight] Could not select ${id} to read its model options`, error);
      continue;
    }
    const modelOptions = next
      ? readSessionModelStateFromConfigOptions({ configOptions: next }, params.modelConfigOptionId)
        ?.availableModels.find((model) => model.id === id)?.modelOptions
      : undefined;
    if (modelOptions) {
      models = models.map((model) => model.id === id ? { ...model, modelOptions } : model);
      params.observeModels?.(models);
    }
  }
  if (selected !== originalModelId) {
    await params.setOption(selector.id, originalModelId).catch((error: unknown) => {
      params.signal.throwIfAborted();
      logger.debug(`[acp-preflight] Could not restore the probe Session model ${originalModelId}`, error);
    });
  }
  return models;
}

/** Session controls require no command update; draft scopes reuse this temporary session. */
export async function probeAcpSessionControls(params: AcpPreflightSessionParams): Promise<AcpSessionControlsProbeResult> {
  const {
    composeDeclaredSelectorModelState,
    observeDeclaredSessionModesWhenOmitted,
    readSessionConfigOptionsFromSessionResponse,
    readSessionModelStateFromConfigOptions,
    readSessionModelStateFromSessionResponse,
    readSessionModeStateFromSessionResponse,
    resolveSessionModelConfigOption,
  } = await loadSessionSettingsState();
  return await withAcpPreflightSession(params, async (session, _readCommands, agentVersion, initializeResult) => {
    const allowedModeIds = params.resolveSessionModeIds?.(agentVersion);
    const initializeMetadata = (asRecord(initializeResult)?._meta ?? null) as JsonValue;
    const fallback = await observeDeclaredSessionModesWhenOmitted({
      sessionResponse: session, declaration: params.sessionModesWhenOmitted, initializeMetadata,
      modeId: params.sessionModesWhenOmitted?.buildModeId,
      setMode: modeId => params.client.request('session/set_mode', { sessionId: session.sessionId as string, modeId }),
    });
    const hideModeOptions = allowedModeIds !== undefined || params.sessionModesWhenOmitted !== undefined;
    const initialConfigOptions = readSessionConfigOptionsFromSessionResponse(session, hideModeOptions);
    const legacyModelState = readSessionModelStateFromSessionResponse(session);
    const configModelState = readSessionModelStateFromConfigOptions({ configOptions: initialConfigOptions }, params.modelConfigOptionId);
    // As in an opened Session, a declared selector owns membership over legacy models.
    const declaredSelectorState = params.modelConfigOptionId !== undefined && configModelState
      ? composeDeclaredSelectorModelState(configModelState, legacyModelState) : null;
    let models: unknown = declaredSelectorState?.availableModels ?? legacyModelState?.availableModels ?? configModelState?.availableModels ?? asRecord(session.models)?.availableModels ?? null;
    let modelsDerivedFromConfigOptions = declaredSelectorState !== null || (legacyModelState === null && configModelState !== null);
    const { configOptions, applied, observedAt, refreshError, refreshErrorMessage, failureCause } = await applyStandaloneConfigOptionOverrides({
      ...params, configOptions: initialConfigOptions, hideModeOptions,
      onConfigOptionsAccepted: (next) => {
        const state = readSessionModelStateFromConfigOptions({ configOptions: next }, params.modelConfigOptionId);
        if (state) {
          models = state.availableModels;
          modelsDerivedFromConfigOptions = true;
        } else if (modelsDerivedFromConfigOptions) {
          models = [];
          modelsDerivedFromConfigOptions = false;
        }
      },
      setOption: async (configId, value) => await params.client.request('session/set_config_option', {
        sessionId: session.sessionId as string, configId, value,
      }),
    });
    const modelSelector = configOptions ? resolveSessionModelConfigOption(configOptions, params.modelConfigOptionId) : null;
    const modelConfigOptionId = modelSelector?.id;
    const currentModelId = modelSelector?.currentValue ?? legacyModelState?.currentModelId;
    const controlsWith = (eachModel: SessionModelState['availableModels'] | null): AcpSessionControlsProbeResult => ({
      // Config snapshots replace derived models; independently reported legacy
      // models retain authority until a config selector actually owns the fact.
      models: (eachModel && declaredSelectorState && legacyModelState
        ? composeDeclaredSelectorModelState({ ...declaredSelectorState, availableModels: eachModel }, legacyModelState).availableModels
        : eachModel) ?? (applied || declaredSelectorState ? models : asRecord(session.models)?.availableModels ?? null),
      modes: allowedModeIds
        ? readSessionModeStateFromSessionResponse(session, allowedModeIds)?.availableModes ?? []
        : asRecord(session.modes)?.availableModes ?? fallback?.availableModes ?? (hideModeOptions ? [] : null),
      configOptions: params.readOnlyPermissionModeConfigOptionId === undefined ? configOptions
        : configOptions?.filter(option => option.id !== params.readOnlyPermissionModeConfigOptionId) ?? null,
      ...(typeof currentModelId === 'string' ? { currentModelId } : {}),
      ...(modelConfigOptionId === undefined ? {} : { modelConfigOptionId }),
      ...(refreshError ? { refreshError } : {}),
      ...(refreshErrorMessage === undefined ? {} : { refreshErrorMessage }),
      ...(failureCause ? { failureCause } : {}),
      ...(observedAt === undefined ? {} : { observedAt }),
    });
    // Model-scoped options live in config snapshots; legacy model state has none to read.
    const eachModel = params.modelScopedOptionsDiscovery === 'select_each_model' && configOptions && !refreshError
      && modelsDerivedFromConfigOptions
      ? await observeEachModelScopedOptions({ configOptions, modelConfigOptionId: params.modelConfigOptionId, hideModeOptions,
        signal: params.signal,
        setOption: async (configId, value) => await params.client.request('session/set_config_option', {
          sessionId: session.sessionId as string, configId, value,
        }),
        ...(params.observePartialSessionControls
          ? { observeModels: (models: SessionModelState['availableModels']) => params.observePartialSessionControls!(controlsWith(models)) }
          : {}) })
      : null;
    return controlsWith(eachModel);
  });
}
