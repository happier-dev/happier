import { randomUUID } from 'node:crypto';

import type { render } from 'ink';
import type { ComponentType } from 'react';
import { resolveAgentIdFromFlavor } from '@happier-dev/agents';
import { describeProviderAccountSlashCommand } from '@/agent/runtime/providerAccountSlashCommands';
import { readPendingLocalId, type BackendTargetRefV1 } from '@happier-dev/protocol';

import type { ApiClient } from '@/api/api';
import type {
  ApiSessionClient,
  SessionProviderInputOutcomeObserver,
  SessionProviderInputOutcomeProducer,
} from '@/api/session/sessionClient';
import { connectionState } from '@/api/offline/serverConnectionErrors';
import type { MachineMetadata, Metadata, PermissionMode } from '@/api/types';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/createProviderEnforcedPermissionHandler';
import type { ProviderEnforcedPermissionHandler } from '@/agent/permissions/ProviderEnforcedPermissionHandler';
import type { AgentCancelOptions } from '@/agent/core/AgentBackend';
import { cleanupBackendRunResources } from '@/agent/runtime/cleanupBackendRunResources';
import { createRuntimeOverrideSynchronizers } from '@/agent/runtime/createRuntimeOverrideSynchronizers';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import {
  resolveRuntimeAwarePendingForegroundSteerability,
  resolveSessionPendingQueueDeliveryTiming,
} from '@/agent/runtime/sessionInput/pendingQueueDrainPolicy';
import { createSessionProviderInputConsumer } from '@/agent/runtime/sessionInput/SessionProviderInputConsumer';
import type { SessionProviderInputConsumer } from '@/agent/runtime/sessionInput/types';
import { createSessionMetadata, type CreateSessionMetadataOptions } from '@/agent/runtime/createSessionMetadata';
import { createStartupMetadataOverrides } from '@/agent/runtime/createStartupMetadataOverrides';
import { initializeBackendApiContext } from '@/agent/runtime/initializeBackendApiContext';
import { initializeBackendRunSession, type InitializeBackendRunSessionOptions } from '@/agent/runtime/initializeBackendRunSession';
import { registerRunnerTerminationHandlers, type RunnerTerminationHandlerRegistration } from '@/agent/runtime/runnerTerminationHandlers';
import type { RunnerTerminationEvent } from '@/agent/runtime/runnerTerminationOutcome';
import { runPermissionModePromptLoop, type DescribeUnavailableRuntimeReset, type ProviderStartupControls, type ReadyNotificationTurnContext } from '@/agent/runtime/runPermissionModePromptLoop';
import { getSessionNotificationTitle } from '@/agent/runtime/readyNotificationContext';
import { resolveReadyNotificationAssistantText } from '@/agent/runtime/readyNotificationAssistantText';
import { sendReadyWithPushNotification } from '@/agent/runtime/sendReadyWithPushNotification';
import { createTurnAssistantPreviewTracker, type TurnAssistantPreviewTracker } from '@/agent/runtime/turnAssistantPreviewTracker';
import { resolveEffectiveCodingPromptText } from '@/agent/prompting/coding/resolveEffectiveCodingPrompt';
import { shouldSendReadyPushNotification } from '@/settings/notifications/notificationsPolicy';
import type { InFlightSteerController, InFlightSteerPromptOptions } from '@/agent/runtime/permission/bindPermissionModeQueue';
import type { Credentials } from '@/persistence';
import { registerKillSessionHandler } from '@/rpc/handlers/killSession';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { logger } from '@/ui/logger';
import { resolvePermissionModeSeedForAgentStart } from '@/settings/permissions/permissionModeSeed';
import { resolveRunnerMcpServers } from '@/mcp/runtime/resolveRunnerMcpServers';
import { applyRunnerMcpSessionContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';
import { resolveCliMemoryRecallGuidanceEnabled } from '@/agent/promptLibrary/resolveCliMemoryRecallGuidanceEnabled';
import { resolveAgentToolsDelivery } from '@/agent/tools/happierTools/runtime/resolveAgentToolsDelivery';
import type { AgentToolsDeliveryAvailabilityResolver } from '@/agent/tools/happierTools/runtime/resolveAgentToolsDelivery';
import { resolveAttachedRunRuntimeContext } from '@/agent/runtime/resolveAttachedRunRuntimeContext';
import { configuration } from '@/configuration';
import {
  createLocalAgentNativeResumeRecordStore,
  prepareAgentNativeReturnStrictResume,
} from '@/session/agentTransition/agentNativeReturn';
import { withCurrentHappierSessionId } from '@/agent/runtime/session/currentSessionIdEnv';
import {
  ProviderPromptSubmissionUnconfirmedError,
  type ProviderPromptTurnOwner,
  type ProviderTurnCompletionResult,
} from './providerPromptSubmission';

type RuntimeForLoop = {
  promptTurnOwner?: ProviderPromptTurnOwner;
  beginTurn: () => void;
  startOrLoad: (opts: { resumeId?: string }) => Promise<unknown>;
  drainPendingAfterStartOrLoad?: () => Promise<void>;
  sendPrompt: (message: string) => Promise<void>;
  compactContext?: (command: string) => Promise<void>;
  refreshGoal?: () => Promise<unknown>;
  setGoal?: (objective: string | undefined, options?: Readonly<{ status?: string; tokenBudget?: number | null }>) => Promise<unknown>;
  clearGoal?: () => Promise<unknown>;
  listVendorPlugins?: () => Promise<unknown>;
  listSkills?: () => Promise<unknown>;
  isProviderNativeCommand?: InFlightSteerController['isProviderNativeCommand'];
  supportsNativeCommandInFlightSteer?: () => boolean;
  supportsInFlightSteer?: () => boolean;
  canSteerPrompt?: () => boolean;
  getActiveTurnToken?: () => unknown;
  isTurnInFlight?: () => boolean;
  steerPrompt?: (
    message: string,
    identity?: InFlightSteerPromptOptions & Readonly<{
      onProviderPromptAccepted?: () => void;
      onProviderPromptRejected?: () => void;
    }>,
  ) => Promise<void>;
  flushTurn: () => void | ProviderTurnCompletionResult | Promise<void | ProviderTurnCompletionResult>;
  reset: () => Promise<void>;
  getSessionId: () => string | null;
  cancel: (options?: AgentCancelOptions) => Promise<void>;
  cancelActiveTurnForInterrupt?: (options?: Readonly<{ expectedTurnToken?: unknown }>) => Promise<void>;
  setSessionMode: (modeId: string) => Promise<void>;
  clearSessionModeOverride?: () => Promise<void>;
  applyPermissionModeInPlace?: () => Promise<boolean>;
  setSessionConfigOption: (configId: string, value: string | number | boolean | null) => Promise<void>;
  setSessionModel: (modelId: string) => Promise<void>;
};

const KEEP_ALIVE_DUPLICATE_SUPPRESSION_MS = 100;

type KeepAliveMode = 'local' | 'remote';

type TerminalDisplayProps = {
  messageBuffer: MessageBuffer;
  logPath?: string;
  onExit: () => void | Promise<void>;
};

type TerminalDisplayController = Readonly<{
  mount: () => void;
  unmount: () => Promise<void>;
  isMounted: () => boolean;
}>;

export type StandardAcpProviderRunOptions = {
  credentials: Credentials;
  backendTarget?: BackendTargetRefV1;
  startedBy?: 'daemon' | 'terminal';
  terminalRuntime?: import('@/terminal/runtime/terminalRuntimeFlags').TerminalRuntimeFlags | null;
  permissionMode?: PermissionMode;
  permissionModeUpdatedAt?: number;
  agentModeId?: string;
  agentModeUpdatedAt?: number;
  modelId?: string;
  modelUpdatedAt?: number;
  existingSessionId?: string;
  resume?: string;
  accountSettingsContext?: import('@/settings/accountSettings/bootstrapAccountSettingsContext').AccountSettingsContext | null;
};

export type StandardAcpProviderConfig = {
  flavor: CreateSessionMetadataOptions['flavor'];
  backendDisplayName: string;
  uiLogPrefix: string;
  providerName: string;
  waitingForCommandLabel: string;
  agentMessageType: Parameters<ApiSessionClient['sendAgentMessage']>[0];
  supportsMcpServers?: boolean;
  machineMetadata: MachineMetadata;
  terminalHostOwner?: InitializeBackendRunSessionOptions['terminalHostOwner'];
  /** Loaded only when a TTY is attached, so daemon-started runners never load ink or React. */
  loadTerminalDisplay: () => Promise<ComponentType<TerminalDisplayProps>>;
  formatPromptErrorMessage: (error: unknown) => string;
  /**
   * Optional: provide a stable key used to batch messages and detect "effective" permission-mode changes.
   *
   * When omitted, permissionMode itself is used as the key.
   */
  resolvePermissionModeQueueKey?: (permissionMode: PermissionMode) => string;
  createRuntime: (params: {
    directory: string;
    metadata: Metadata;
    machineId: string;
    session: ApiSessionClient;
    messageBuffer: MessageBuffer;
    mcpServers: Record<string, import('@/agent').McpServerConfig>;
    permissionHandler: ProviderEnforcedPermissionHandler;
    getPermissionMode: () => PermissionMode;
    getAbortSignal: () => AbortSignal;
    setThinking: (value: boolean) => void;
    memoryRecallGuidanceEnabled: boolean;
    processEnv?: NodeJS.ProcessEnv;
    toolDelivery: 'native_mcp' | 'shell_bridge' | 'unsupported';
    providerInputConsumer: SessionProviderInputConsumer<unknown, unknown>;
    turnAssistantPreviewTracker: TurnAssistantPreviewTracker;
    onProviderTurnCompleted?: (result: ProviderTurnCompletionResult) => void;
    /**
     * Ends this runner through its canonical termination path (cleanup, session close, exit
     * code). For providers whose own process owns the user's terminal and therefore defines
     * the runner's lifetime, e.g. Pi's native TUI exiting.
     */
    requestRunnerTermination: (event: RunnerTerminationEvent) => void;
    startupOverrides?: {
      mode?: { modeId: string; updatedAt?: number } | null;
      model?: { modelId: string; updatedAt?: number } | null;
    };
  }) => RuntimeForLoop;
  resolveRuntimeDirectory?: (params: { session: ApiSessionClient; metadata: Metadata }) => string;
  createSendReady?: (params: { session: ApiSessionClient; api: ApiClient }) => (context?: ReadyNotificationTurnContext) => void;
  beforeInitializeSession?: (params: { metadata: Metadata; opts: StandardAcpProviderRunOptions }) => void;
  onAttachMetadataSnapshotMissing?: (error: unknown | null) => void;
  onAttachMetadataSnapshotError?: (error: unknown) => void;
  prepareAttachedAgentState?: InitializeBackendRunSessionOptions['prepareAttachedAgentState'];
  onSessionSwap?: (params: { session: ApiSessionClient }) => void | Promise<void>;
  onAfterStart?: (params: { session: ApiSessionClient; runtime: RuntimeForLoop } & ProviderStartupControls) => void | Promise<void>;
  onAfterReset?: (params: { session: ApiSessionClient; runtime: RuntimeForLoop }) => void | Promise<void>;
  onDispose?: (params: { session: ApiSessionClient; runtime: RuntimeForLoop }) => void | Promise<void>;
  /**
   * For providers whose runtime is the user's own terminal process and cannot be reset: the notice
   * shown instead of resetting for `/clear` or for queue settings that would need a restart.
   */
  describeUnavailableRuntimeReset?: DescribeUnavailableRuntimeReset;
  startRuntimeBeforeFirstPrompt?: boolean;
  /**
   * The provider/catalog declaration that this backend owns ACP `session/load` — the same
   * fact the ACP protocol owner receives as `declaredSessionLoadSupport`.
   *
   * It is also the single policy source for explicit-resume failure handling: when a backend
   * claims vendor resume, a failed `session/load` must surface instead of silently becoming a
   * fresh vendor session. Backends that never claim resume keep the new-session fallback.
   */
  declaredSessionLoadSupport?: boolean;
  /**
   * True when the backend applies the effective coding system prompt at process
   * spawn without waiting for the first message — e.g. pi, where the spawn flag
   * (`--append-system-prompt`) carries residual user content and the tools-bridge
   * extension appends the Happier base blocks (session title, response options,
   * attachments, linked workspace, memory recall) from its launch flags before the
   * first LLM call. The fresh-session first-message prepend then carries only an
   * explicit per-message base override, which cannot ride either path, instead of
   * duplicating the spawn-delivered system prompt.
   */
  deliversSystemPromptAtSpawn?: boolean;
  onTerminalDisplayControllerReady?: (controller: TerminalDisplayController) => void;
  shouldRenderTerminalDisplay?: (params: { opts: StandardAcpProviderRunOptions; session: ApiSessionClient; metadata: Metadata }) => boolean;
  resolveKeepAliveMode?: () => KeepAliveMode;
  resolveToolsDeliveryAvailability?: AgentToolsDeliveryAvailabilityResolver;
};

type StandardAcpProviderDeps = {
  initializeBackendApiContextFn?: typeof initializeBackendApiContext;
  createSessionMetadataFn?: typeof createSessionMetadata;
  initializeBackendRunSessionFn?: typeof initializeBackendRunSession;
  resolveRunnerMcpServersFn?: typeof resolveRunnerMcpServers;
  createProviderEnforcedPermissionHandlerFn?: typeof createProviderEnforcedPermissionHandler;
  createPermissionModeQueueStateFn?: typeof createPermissionModeQueueState;
  createSessionProviderInputConsumerFn?: typeof createSessionProviderInputConsumer;
  runPermissionModePromptLoopFn?: typeof runPermissionModePromptLoop;
  sendReadyWithPushNotificationFn?: typeof sendReadyWithPushNotification;
  registerKillSessionHandlerFn?: typeof registerKillSessionHandler;
  cleanupBackendRunResourcesFn?: typeof cleanupBackendRunResources;
  renderFn?: typeof render;
  /** Protected local handoff storage is the only mocked runtime boundary here. */
  createLocalAgentNativeResumeRecordStoreFn?: typeof createLocalAgentNativeResumeRecordStore;
};

type TerminalUi = Awaited<ReturnType<typeof loadTerminalUi>>;

async function loadTerminalUi(config: StandardAcpProviderConfig, deps: StandardAcpProviderDeps) {
  const [ink, { default: React }, TerminalDisplay] = await Promise.all([
    import('ink'),
    import('react'),
    config.loadTerminalDisplay(),
  ]);
  return { render: deps.renderFn ?? ink.render, React, TerminalDisplay };
}

export async function runStandardAcpProvider(
  opts: StandardAcpProviderRunOptions,
  config: StandardAcpProviderConfig,
  deps: StandardAcpProviderDeps = {},
): Promise<void> {
  const initializeBackendApiContextFn = deps.initializeBackendApiContextFn ?? initializeBackendApiContext;
  const createSessionMetadataFn = deps.createSessionMetadataFn ?? createSessionMetadata;
  const initializeBackendRunSessionFn = deps.initializeBackendRunSessionFn ?? initializeBackendRunSession;
  const resolveRunnerMcpServersFn = deps.resolveRunnerMcpServersFn ?? resolveRunnerMcpServers;
  const createProviderEnforcedPermissionHandlerFn = deps.createProviderEnforcedPermissionHandlerFn ?? createProviderEnforcedPermissionHandler;
  const createPermissionModeQueueStateFn = deps.createPermissionModeQueueStateFn ?? createPermissionModeQueueState;
  const createSessionProviderInputConsumerFn = deps.createSessionProviderInputConsumerFn ?? createSessionProviderInputConsumer;
  const runPermissionModePromptLoopFn = deps.runPermissionModePromptLoopFn ?? runPermissionModePromptLoop;
  const sendReadyWithPushNotificationFn = deps.sendReadyWithPushNotificationFn ?? sendReadyWithPushNotification;
  const registerKillSessionHandlerFn = deps.registerKillSessionHandlerFn ?? registerKillSessionHandler;
  const cleanupBackendRunResourcesFn = deps.cleanupBackendRunResourcesFn ?? cleanupBackendRunResources;
  const createLocalAgentNativeResumeRecordStoreFn =
    deps.createLocalAgentNativeResumeRecordStoreFn ?? createLocalAgentNativeResumeRecordStore;

  const sessionTag = randomUUID();
  const explicitPermissionMode = opts.permissionMode;

  connectionState.setBackend(config.backendDisplayName);

  const { api, machineId } = await initializeBackendApiContextFn({
    credentials: opts.credentials,
    machineMetadata: config.machineMetadata,
  });

  // This runtime only hosts ACP providers. If a custom flavor string is not recognized,
  // keep policy/tooling decisions in the ACP family instead of inheriting a built-in default.
  const policyAgentId = resolveAgentIdFromFlavor(config.flavor) ?? 'customAcp';
  const accountSettings = opts.accountSettingsContext?.settings ?? null;
  const permissionModeSeed = resolvePermissionModeSeedForAgentStart({
    agentId: policyAgentId,
    backendTarget: opts.backendTarget,
    explicitPermissionMode: opts.permissionMode,
    accountSettings,
  });
  const initialPermissionMode = permissionModeSeed.mode;
  const { state, metadata } = createSessionMetadataFn({
    flavor: config.flavor,
    acpProviderId: config.flavor,
    machineId,
    startedBy: opts.startedBy,
    terminalRuntime: opts.terminalRuntime ?? null,
    permissionMode: initialPermissionMode,
    permissionModeUpdatedAt: typeof opts.permissionModeUpdatedAt === 'number' ? opts.permissionModeUpdatedAt : Date.now(),
    agentModeId: opts.agentModeId,
    agentModeUpdatedAt: opts.agentModeUpdatedAt,
    modelId: opts.modelId,
    modelUpdatedAt: opts.modelUpdatedAt,
  });
  config.beforeInitializeSession?.({ metadata, opts });

  let session: ApiSessionClient;
  let providerInputOutcomeObserver: SessionProviderInputOutcomeObserver | null = null;
  const bindProviderInputOutcomeProducer = (targetSession: ApiSessionClient): void => {
    const producer = Object.freeze({
      providerId: policyAgentId,
      mode: 'acp',
      matchesCurrentSession: ({ metadata: currentMetadata }) => (
        currentMetadata !== null
        && typeof currentMetadata === 'object'
        && (currentMetadata as Record<string, unknown>).flavor === config.flavor
      ),
    }) satisfies SessionProviderInputOutcomeProducer;
    providerInputOutcomeObserver = targetSession.bindProviderInputOutcomeProducer(producer);
  };
  let permissionHandler: ProviderEnforcedPermissionHandler;
  let rebindPermissionModeQueueSession: ((session: ApiSessionClient) => void) | null = null;
  let rebindProviderInputConsumerSession: ((session: ApiSessionClient) => void) | null = null;
  let rebindOverrideSynchronizerSession: ((session: ApiSessionClient) => Promise<void>) | null = null;
  let pendingPermissionModeQueueSessionSwap: ApiSessionClient | null = null;
  let pendingProviderInputConsumerSessionSwap: ApiSessionClient | null = null;
  // Used by the message-queue binding to optionally steer additional user input into an in-flight turn.
  // This is late-bound because the queue binding is initialized before the runtime is created.
  let runtimeForInFlightSteer: RuntimeForLoop | null = null;
  const initializedSession = await initializeBackendRunSessionFn({
    api,
    sessionTag,
    metadata,
    state,
    existingSessionId: opts.existingSessionId,
    prepareAttachedAgentState: config.prepareAttachedAgentState,
    uiLogPrefix: config.uiLogPrefix,
    terminalAgentLabel: policyAgentId,
    terminalHostOwner: config.terminalHostOwner,
    startupMetadataOverrides: createStartupMetadataOverrides(opts),
    deferPendingFirstInputCommitUntilRuntimeReady: true,
    onSessionSwap: async (newSession) => {
      session = newSession;
      bindProviderInputOutcomeProducer(newSession);
      if (permissionHandler) {
        permissionHandler.updateSession(newSession);
      }
      if (rebindPermissionModeQueueSession) {
        rebindPermissionModeQueueSession(newSession);
      } else {
        pendingPermissionModeQueueSessionSwap = newSession;
      }
      if (rebindProviderInputConsumerSession) {
        rebindProviderInputConsumerSession(newSession);
      } else {
        pendingProviderInputConsumerSessionSwap = newSession;
      }
      if (runtimeForInFlightSteer) {
        newSession.setSessionRuntimeControls?.(runtimeForInFlightSteer);
      }
      const swapFailures: unknown[] = [];
      try {
        await rebindOverrideSynchronizerSession?.(newSession);
      } catch (error) {
        swapFailures.push(error);
        logger.debug(`${config.uiLogPrefix} Failed to rebind runtime override synchronizers after session swap (non-fatal)`, error);
      }
      try {
        await config.onSessionSwap?.({ session: newSession });
      } catch (error) {
        swapFailures.push(error);
        logger.debug(`${config.uiLogPrefix} Provider session-swap hook failed (non-fatal)`, error);
      }
      if (swapFailures.length === 1) {
        throw swapFailures[0];
      }
      if (swapFailures.length > 1) {
        throw new AggregateError(swapFailures, `${config.uiLogPrefix} Session-swap hooks failed`);
      }
    },
    onAttachMetadataSnapshotMissing: config.onAttachMetadataSnapshotMissing,
    onAttachMetadataSnapshotError: config.onAttachMetadataSnapshotError,
  });

  session = initializedSession.session;
  bindProviderInputOutcomeProducer(session);
  const reconnectionHandle = initializedSession.reconnectionHandle;
  let abortRequestedCallback: (() => void | Promise<void>) | null = null;
  permissionHandler = createProviderEnforcedPermissionHandlerFn({
    session,
    logPrefix: config.uiLogPrefix,
    pushSender: api.push(),
    getAccountSettings: () => opts.accountSettingsContext?.settings ?? null,
    getAccountSettingsSecretsReadKeys: () => opts.accountSettingsContext?.settingsSecretsReadKeys ?? [],
    onAbortRequested: () => abortRequestedCallback?.(),
    toolTrace: { protocol: 'acp', provider: config.agentMessageType },
  });
  permissionHandler.setPermissionMode(initialPermissionMode);

  let providerInputConsumerForInFlightSteer: Readonly<{ getActiveDrainClaimTurnToken?: () => unknown }> | null = null;
  const inFlightSteerController: InFlightSteerController = {
    supportsInFlightSteer: () => runtimeForInFlightSteer?.supportsInFlightSteer?.() === true,
    canSteerPrompt: () => (
      runtimeForInFlightSteer?.canSteerPrompt
        ? runtimeForInFlightSteer.canSteerPrompt() === true
        : (runtimeForInFlightSteer?.supportsInFlightSteer?.() === true && runtimeForInFlightSteer?.isTurnInFlight?.() === true)
    ),
    getActiveTurnToken: () => runtimeForInFlightSteer?.getActiveTurnToken?.(),
    getClaimedSteerTurnToken: () => providerInputConsumerForInFlightSteer?.getActiveDrainClaimTurnToken?.() ?? runtimeForInFlightSteer?.getActiveTurnToken?.(),
    isTurnInFlight: () => runtimeForInFlightSteer?.isTurnInFlight?.() === true,
    isProviderNativeCommand: (text) => runtimeForInFlightSteer?.isProviderNativeCommand?.(text) ?? false,
    supportsNativeCommandInFlightSteer: () => runtimeForInFlightSteer?.supportsNativeCommandInFlightSteer?.() ?? true,
    isLocallyAnsweredCommand: (text) => describeProviderAccountSlashCommand(config.flavor, text, config.providerName) !== null,
    listSkills: () => runtimeForInFlightSteer?.listSkills?.() ?? Promise.resolve({ supported: false, skills: [] }),
    listVendorPlugins: () => runtimeForInFlightSteer?.listVendorPlugins?.() ?? Promise.resolve({ supported: false, vendorPlugins: [] }),
    steerText: async (
      text: string,
      identity?: InFlightSteerPromptOptions,
      callbacks?: Readonly<{ onProviderPromptAccepted?: () => void }>,
    ) => {
      const runtime = runtimeForInFlightSteer;
      if (!runtime?.steerPrompt) {
        throw new Error('in-flight steer is not available');
      }
      const outcome = await providerInputConsumer.runProviderInputDispatch({
        abortSignal: abortController.signal,
        dispatch: async () => {
          const localIds = [...new Set([
            ...(identity?.localId === undefined ? [] : [identity.localId]),
            ...(identity?.localIds ?? []),
          ].map(readPendingLocalId).filter((value): value is string => value !== null))];
          const onProviderPromptAccepted = (): void => {
            callbacks?.onProviderPromptAccepted?.();
            if (localIds.length === 1) {
              providerInputOutcomeObserver?.({ kind: 'accepted', localId: localIds[0] });
            }
          };
          // A refused steer returns to the pending queue, which redelivers it once steering is safe
          // again or as the next turn.
          const onProviderPromptRejected = (): void => {
            if (localIds.length === 1) {
              providerInputOutcomeObserver?.({
                kind: 'rejected_before_effect',
                localId: localIds[0],
                reason: 'steering_unavailable',
              });
            }
          };
          try {
            await runtime.steerPrompt!(text, {
              ...(identity ?? {}),
              onProviderPromptAccepted,
              onProviderPromptRejected,
            });
          } catch (error) {
            if (error instanceof ProviderPromptSubmissionUnconfirmedError && localIds.length === 1 && providerInputOutcomeObserver) {
              providerInputOutcomeObserver({
                kind: 'effect_may_have_occurred',
                localId: localIds[0],
              });
              throw new ProviderPromptSubmissionUnconfirmedError(error.cause ?? error, {
                reportedToOutcomeObserver: true,
              });
            }
            throw error;
          }
        },
      });
      if (outcome.status === 'cancelled') {
        const error = new Error('Provider input admission closed');
        error.name = 'AbortError';
        throw error;
      }
    },
    cancelActiveTurn: async (cancelOpts) => {
      const runtime = runtimeForInFlightSteer;
      if (!runtime) {
        throw new Error('active-turn cancellation is not available');
      }
      if (typeof runtime.cancelActiveTurnForInterrupt === 'function') {
        await runtime.cancelActiveTurnForInterrupt(cancelOpts);
        return;
      }
      await runtime.cancel();
    },
  };

  const permissionModeState = createPermissionModeQueueStateFn({
    session,
    initialPermissionMode,
    inFlightSteer: inFlightSteerController,
    resolvePermissionModeQueueKey: config.resolvePermissionModeQueueKey,
  });
  rebindPermissionModeQueueSession = permissionModeState.rebindSession;
  if (pendingPermissionModeQueueSessionSwap) {
    rebindPermissionModeQueueSession(pendingPermissionModeQueueSessionSwap);
    pendingPermissionModeQueueSessionSwap = null;
  }
  const { messageQueue } = permissionModeState;
  const promptArtifactBodyCache = new Map<string, string | null>();
  const turnAssistantPreviewTracker = createTurnAssistantPreviewTracker();
  const runtimeContext = resolveAttachedRunRuntimeContext({
    session,
    metadata,
    resolveRuntimeDirectory: config.resolveRuntimeDirectory,
  });
  const runtimeMetadata = runtimeContext.resolvedMetadata;

  const messageBuffer = new MessageBuffer();
  const hasTTY = process.stdout.isTTY && process.stdin.isTTY;
  const shouldRenderTerminalDisplay = config.shouldRenderTerminalDisplay?.({ opts, session, metadata: runtimeMetadata }) ?? true;
  // Ink, React, and the display load on the first mount, so runners whose terminal UI
  // stays off (no TTY, or a provider-owned local terminal) never load them.
  let terminalUi: TerminalUi | null = null;
  let terminalUiLoad: Promise<TerminalUi> | null = null;
  let terminalDisplayRequested = false;
  let inkInstance: ReturnType<typeof render> | null = null;
  const ensureTerminalUi = (): Promise<TerminalUi> => {
    terminalUiLoad ??= loadTerminalUi(config, deps).then(
      (ui) => {
        terminalUi = ui;
        return ui;
      },
      (error: unknown) => {
        terminalUiLoad = null;
        throw error;
      },
    );
    return terminalUiLoad;
  };
  const renderTerminalDisplay = (ui: TerminalUi): void => {
    if (inkInstance) return;
    console.clear();
    inkInstance = ui.render(ui.React.createElement(ui.TerminalDisplay, {
      messageBuffer,
      logPath: process.env.DEBUG ? logger.getLogPath() : undefined,
      onExit: async () => {
        shouldExit = true;
        await handleAbort({ sessionEnding: true });
      },
    }), { exitOnCtrlC: false, patchConsole: false });
  };
  // The terminal display is a local convenience view: a failure to load or render it is
  // logged and leaves the session running for remote clients.
  const reportTerminalDisplayFailure = (error: unknown): void => {
    logger.warnFile(`${config.uiLogPrefix} Failed to show the terminal display`, error);
  };
  const mountTerminalDisplay = (): void => {
    if (!hasTTY) return;
    terminalDisplayRequested = true;
    if (terminalUi) {
      try {
        renderTerminalDisplay(terminalUi);
      } catch (error) {
        reportTerminalDisplayFailure(error);
      }
      return;
    }
    void ensureTerminalUi()
      .then((ui) => {
        if (terminalDisplayRequested) renderTerminalDisplay(ui);
      })
      .catch(reportTerminalDisplayFailure);
  };
  const unmountTerminalDisplay = async (): Promise<void> => {
    terminalDisplayRequested = false;
    if (!inkInstance) return;
    inkInstance.unmount();
    inkInstance = null;
  };
  config.onTerminalDisplayControllerReady?.({
    mount: mountTerminalDisplay,
    unmount: unmountTerminalDisplay,
    isMounted: () => inkInstance !== null,
  });
  if (shouldRenderTerminalDisplay) {
    mountTerminalDisplay();
  }

  let thinking = false;
  let shouldExit = false;
  let abortController = new AbortController();
  const getKeepAliveMode = (): KeepAliveMode => config.resolveKeepAliveMode?.() ?? 'remote';
  let lastKeepAliveSentAt = 0;
  let lastKeepAliveSignature: string | null = null;
  const sendKeepAlive = (): void => {
    const now = Date.now();
    const mode = getKeepAliveMode();
    const signature = `${session.sessionId}:${thinking ? 'thinking' : 'idle'}:${mode}`;
    if (lastKeepAliveSignature === signature && now - lastKeepAliveSentAt < KEEP_ALIVE_DUPLICATE_SUPPRESSION_MS) return;
    session.keepAlive(thinking, mode);
    lastKeepAliveSignature = signature;
    lastKeepAliveSentAt = now;
  };
  const setThinkingState = (value: boolean): void => {
    if (thinking === value) return;
    thinking = value;
    sendKeepAlive();
  };
  sendKeepAlive();
  const keepAliveTickIntervalMs = Math.min(configuration.sessionKeepAliveIdleMs, configuration.sessionKeepAliveThinkingMs);
  const keepAliveInterval = setInterval(() => {
    const cadenceMs = thinking ? configuration.sessionKeepAliveThinkingMs : configuration.sessionKeepAliveIdleMs;
    if (Date.now() - lastKeepAliveSentAt >= cadenceMs) {
      sendKeepAlive();
    }
  }, keepAliveTickIntervalMs);
  keepAliveInterval.unref?.();

  const runtimeDirectory = runtimeContext.runtimeDirectory;
  const toolDelivery = resolveAgentToolsDelivery(policyAgentId, {
    directory: runtimeDirectory,
    environmentVariables: process.env,
  }, config.resolveToolsDeliveryAvailability);
  const supportsMcpServers = (config.supportsMcpServers ?? true) && toolDelivery === 'native_mcp';
  const mcpSession = applyRunnerMcpSessionContext(session, {
    getPermissionMode: () => permissionModeState.getCurrentPermissionMode() ?? 'default',
    getBackendTarget: () => opts.backendTarget ?? null,
    getCurrentSessionLocation: () => ({
      path: runtimeDirectory,
      host: config.machineMetadata.host,
      machineId,
    }),
  });
  const { happierMcpServer, mcpServers } = supportsMcpServers
    ? await resolveRunnerMcpServersFn({
      session: mcpSession,
      credentials: opts.credentials,
      accountSettings: opts.accountSettingsContext?.settings ?? null,
      machineId,
      directory: runtimeDirectory,
      sessionMetadata: runtimeContext.sessionMetadataSnapshot ?? runtimeMetadata,
    })
    : { happierMcpServer: { url: '', stop: () => {} }, mcpServers: {} };
  const memoryRecallGuidanceEnabled = await resolveCliMemoryRecallGuidanceEnabled();
  const providerInputConsumer = createSessionProviderInputConsumerFn({
    messageQueue,
    session,
    resolvePendingQueueDeliveryTiming: () => resolveSessionPendingQueueDeliveryTiming(
      opts.accountSettingsContext?.settings ?? null,
    ),
    resolveActiveTurnSteerability: () => {
      const runtime = runtimeForInFlightSteer;
      return resolveRuntimeAwarePendingForegroundSteerability({
        hasActiveProviderTurn: runtime?.isTurnInFlight?.() === true,
        canSteerPrompt: (runtime?.canSteerPrompt ? runtime.canSteerPrompt() : runtime?.supportsInFlightSteer?.()) === true
          && typeof runtime?.steerPrompt === 'function',
      });
    },
  });
  providerInputConsumerForInFlightSteer = providerInputConsumer;
  rebindProviderInputConsumerSession = (nextSession) => {
    providerInputConsumer.rebindSession?.(nextSession);
  };
  if (pendingProviderInputConsumerSessionSwap) {
    rebindProviderInputConsumerSession(pendingProviderInputConsumerSessionSwap);
    pendingProviderInputConsumerSessionSwap = null;
  }
  // Late-bound: termination handlers register after the runtime exists, and a runtime can
  // only observe its provider ending after it has started.
  let terminationHandlers: RunnerTerminationHandlerRegistration | null = null;
  const runtime = config.createRuntime({
    directory: runtimeDirectory,
    metadata: runtimeMetadata,
    machineId,
    session,
    messageBuffer,
    mcpServers,
    permissionHandler,
    getPermissionMode: () => permissionModeState.getCurrentPermissionMode() ?? 'default',
    getAbortSignal: () => abortController.signal,
    setThinking: setThinkingState,
    memoryRecallGuidanceEnabled,
    processEnv: withCurrentHappierSessionId(process.env, session.sessionId),
    toolDelivery,
    providerInputConsumer: providerInputConsumer as SessionProviderInputConsumer<unknown, unknown>,
    turnAssistantPreviewTracker,
    onProviderTurnCompleted: (turnResult) => {
      if (!shouldExit) sendReady({ turnToken: null, startSeqExclusive: null, turnResult });
    },
    requestRunnerTermination: (event) => terminationHandlers?.requestTermination(event),
  });
  runtime.drainPendingAfterStartOrLoad = async () => {
    await providerInputConsumer.drainPending({ reason: 'standard-acp-start-or-load' });
  };
  runtimeForInFlightSteer = runtime;
  session.setSessionRuntimeControls?.(runtime);

  let cleanupPromise: Promise<void> | null = null;
  let explicitAbortPromise: Promise<void> | null = null;
  let providerInputDispatchDrain: Promise<void> | null = null;
  const closeProviderInputAdmission = (): Promise<void> => {
    providerInputDispatchDrain ??= providerInputConsumer.closeProviderInputAdmissionAndWaitForDispatches();
    return providerInputDispatchDrain;
  };
  let apiSessionClosedForCleanup = false;
  const closeApiSessionForCleanup = async () => {
    if (apiSessionClosedForCleanup) return;
    apiSessionClosedForCleanup = true;
    try {
      await session.close();
    } catch (error) {
      logger.debug(`${config.uiLogPrefix} Failed to close API session during session cleanup (non-fatal)`, error);
    }
  };
  const cleanupOnce = (): Promise<void> => {
    cleanupPromise ??= (async () => {
      await closeProviderInputAdmission();
      // The provider loop can unwind as soon as explicit Stop closes input admission. Join the
      // already-started typed provider cancellation before closing the API or disposing the
      // backend, otherwise cleanup can reject that same turn as a provider failure.
      await explicitAbortPromise;
      try {
        await permissionHandler.abortPendingRequestsAndFlush('Session ended');
      } catch (error) {
        logger.debug(`${config.uiLogPrefix} Failed to clean up pending permissions during session cleanup (non-fatal)`, error);
      }
      await closeApiSessionForCleanup();
      await initializedSession.disposeRuntimeActivity?.().catch((error) => {
        logger.debug(`${config.uiLogPrefix} Failed to dispose runtime Activity during session cleanup (non-fatal)`, error);
      });
      await cleanupBackendRunResourcesFn({
        keepAliveInterval,
        reconnectionHandle,
        stopMcpServer: () => happierMcpServer.stop(),
        resetRuntime: () => runtime.reset(),
        unmountUi: unmountTerminalDisplay,
      });
      await config.onDispose?.({ session, runtime });
    })();
    return cleanupPromise;
  };

  const handleAbort = (options?: AgentCancelOptions): Promise<void> => {
    if (explicitAbortPromise) return explicitAbortPromise;
    const operation = (async () => {
      logger.debug(`${config.uiLogPrefix} Abort requested`);
      const providerOwnsPromptTurn = runtime.promptTurnOwner === 'provider';
      if (!providerOwnsPromptTurn) {
        await permissionHandler.abortPendingRequestsAndFlush('Aborted by user');
        session.sendAgentMessage(config.agentMessageType, { type: 'turn_aborted', id: randomUUID() });
        abortController.abort();
      }
      try {
        const cancellation = options ? runtime.cancel(options) : runtime.cancel();
        if (providerOwnsPromptTurn) abortController.abort();
        await cancellation;
      } catch (error) {
        logger.debug(`${config.uiLogPrefix} Failed to cancel current operation (non-fatal)`, error);
        if (providerOwnsPromptTurn) {
          session.sendAgentMessage(config.agentMessageType, {
            type: 'message',
            message: config.formatPromptErrorMessage(error),
          });
        }
      } finally {
        abortController = new AbortController();
      }
    })();
    explicitAbortPromise = operation;
    const clearExplicitAbort = (): void => {
      if (explicitAbortPromise === operation) explicitAbortPromise = null;
    };
    void operation.then(clearExplicitAbort, clearExplicitAbort);
    return operation;
  };
  abortRequestedCallback = handleAbort;

  const registeredTerminationHandlers = registerRunnerTerminationHandlers({
    process,
    exit: (code) => process.exit(code),
    sessionExitReport: { sessionId: session.sessionId },
    onTerminationRequested: () => {
      session.beginRuntimeTermination?.();
      void closeProviderInputAdmission();
    },
    onTerminate: async () => {
      shouldExit = true;
      await handleAbort({ sessionEnding: true });
      // A terminated runtime leaves the Session inactive, never archived: archiving is a
      // user-intent action owned by setSessionArchivedState. cleanupOnce closes the API
      // session so the Session projection becomes inactive and stays resumable.
      await cleanupOnce();
    },
  });
  terminationHandlers = registeredTerminationHandlers;

  const handleKillSession = async () => {
    logger.debug(`${config.uiLogPrefix} Kill session requested`);
    registeredTerminationHandlers.requestTermination({ kind: 'killSession' });
    await registeredTerminationHandlers.whenTerminated;
  };

  session.rpcHandlerManager.registerHandler('abort', () => handleAbort());
  registerKillSessionHandlerFn(session.rpcHandlerManager, handleKillSession);

  const sendReady = config.createSendReady
    ? config.createSendReady({ session, api })
    : ((context?: ReadyNotificationTurnContext) => {
      const includeAssistantPreviewText =
        opts.accountSettingsContext?.settings?.notificationsSettingsV1?.readyIncludeMessageText !== false;
      sendReadyWithPushNotificationFn({
        session,
        pushSender: api.push(),
        waitingForCommandLabel: config.waitingForCommandLabel,
        logPrefix: config.uiLogPrefix,
        sessionTitle: getSessionNotificationTitle(session.getMetadataSnapshot?.bind(session) ?? null),
        assistantPreviewText: resolveReadyNotificationAssistantText({
          includeMessageText: includeAssistantPreviewText,
          explicitAssistantText: turnAssistantPreviewTracker.getPreview(),
          turnResult: context?.turnResult,
          session,
          turnToken: context?.turnToken ?? null,
          startSeqExclusive: context?.startSeqExclusive ?? null,
        }),
        accountSettings: opts.accountSettingsContext?.settings ?? null,
        settingsSecretsReadKeys: opts.accountSettingsContext?.settingsSecretsReadKeys ?? [],
        includeAssistantPreviewText,
        shouldSendPush: () => shouldSendReadyPushNotification(opts.accountSettingsContext?.settings ?? null),
      });
    });

  const initialResumeId = typeof opts.resume === 'string' ? opts.resume.trim() : '';
  const nativeReturnRecordStore = initialResumeId
    ? createLocalAgentNativeResumeRecordStoreFn()
    : null;
  const trackedNativeReturn = nativeReturnRecordStore !== null
    ? await prepareAgentNativeReturnStrictResume({
      store: nativeReturnRecordStore,
      sessionId: session.sessionId,
      targetAgentId: policyAgentId,
      vendorResumeId: initialResumeId,
      updateMetadata: async (updater) => await session.updateMetadata((metadata) =>
        updater(metadata as Record<string, unknown>) as typeof metadata,
      ),
    })
    : null;
  const toolDeliverySessionId = toolDelivery === 'shell_bridge'
    ? session.sessionId
    : runtime.getSessionId();

  try {
    const firstInputSignal = abortController.signal;
    await initializedSession.commitPendingFirstInputAfterRuntimeReady?.(firstInputSignal).catch((error) => {
      if (!firstInputSignal.aborted && !session.hasRuntimeTerminationStarted?.()) throw error;
      logger.warnFile(`${config.uiLogPrefix} first input admission cancelled`);
    });
    if (shouldExit || session.hasRuntimeTerminationStarted?.()) return;
    // A local native return removes only its own prior projection before the
    // strict provider-open path. Ordinary resumes retain their existing id.
    await trackedNativeReturn?.clearBeforeProviderOpen();
    await runPermissionModePromptLoopFn({
      providerName: config.providerName,
      providerId: policyAgentId,
      agentMessageType: config.agentMessageType,
      explicitPermissionMode,
      session,
      providerInputOutcomeObserver: (outcome) => providerInputOutcomeObserver?.(outcome),
      messageQueue,
      inputConsumer: providerInputConsumer,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: (isStarted) => {
        const synchronizer = createRuntimeOverrideSynchronizers({
          session,
          runtime,
          isStarted,
          reportTerminalFailure: (failure) => {
            const control = failure.kind === 'model' ? 'model' : `configuration option ${failure.configId}`;
            const message = `Could not apply ${control} "${failure.requested}". ${config.formatPromptErrorMessage(failure.error)}`;
            messageBuffer.addMessage(message, 'status');
            session.sendSessionEvent({ type: 'message', message });
          },
        });
        rebindOverrideSynchronizerSession = synchronizer.rebindSession;
        return synchronizer;
      },
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => abortController.signal,
      waitForPendingAbort: () => explicitAbortPromise,
      keepAlive: sendKeepAlive,
      setThinking: setThinkingState,
      sendReady,
      currentPermissionModeUpdatedAt: permissionModeState.getCurrentPermissionModeUpdatedAt(),
      getCurrentPermissionMode: () => permissionModeState.getCurrentPermissionMode() ?? 'default',
      setCurrentPermissionMode: permissionModeState.setCurrentPermissionMode,
      guardPermissionModeRequests: permissionModeState.guardPermissionModeRequests,
      setCurrentPermissionModeUpdatedAt: permissionModeState.setCurrentPermissionModeUpdatedAt,
      initialResumeId: initialResumeId || undefined,
      strictInitialResume: initialResumeId.length > 0,
      onStrictInitialResumeFailure: trackedNativeReturn?.isTracked
        ? async () => {
          await trackedNativeReturn.invalidateOnMismatch();
        }
        : undefined,
      failClosedOnResumeFailure: config.declaredSessionLoadSupport === true,
      startRuntimeBeforeFirstPrompt: config.startRuntimeBeforeFirstPrompt === true,
      resolveFreshSessionSystemPrompt: async ({ baseOverride }) => {
        if (config.deliversSystemPromptAtSpawn !== true) {
          return await resolveEffectiveCodingPromptText({
            credentials: opts.credentials,
            settings: opts.accountSettingsContext?.settings ?? null,
            profileId: session.getMetadataSnapshot()?.profileId ?? null,
            sessionMetadata: session.getMetadataSnapshot(),
            baseOverride,
            executionRunsFeatureEnabled: resolveCliFeatureDecision({
              featureId: 'execution.runs',
              env: process.env,
            }).state === 'enabled',
            providerId: policyAgentId,
            toolDelivery,
            toolDeliverySessionId,
            toolDeliveryDirectory: runtimeDirectory,
            memoryMachineId: machineId,
            memoryRecallGuidanceEnabled,
            cache: promptArtifactBodyCache,
          });
        }
        // The backend delivers the effective coding system prompt at process
        // spawn. Pi uses one canonically ordered protected bridge config when its
        // native extension binds, or --append-system-prompt for the fallback. The
        // first-message prepend must not duplicate either path; only an explicit
        // per-message base override, unavailable at spawn, still rides here.
        return typeof baseOverride === 'string' && baseOverride.trim()
          ? baseOverride.trim()
          : '';
      },
      onAfterStart: config.onAfterStart ? (controls) => config.onAfterStart?.({ session, runtime, ...controls }) : undefined,
      onAfterReset: config.onAfterReset ? () => config.onAfterReset?.({ session, runtime }) : undefined,
      formatPromptErrorMessage: config.formatPromptErrorMessage,
      describeUnavailableRuntimeReset: config.describeUnavailableRuntimeReset ?? null,
    });
  } finally {
    registeredTerminationHandlers.dispose();
    await cleanupOnce();
  }
}
type SessionControlTerminalFailure =
  | Readonly<{ kind: 'model'; requested: string; error: unknown }>
  | Readonly<{ kind: 'config'; configId: string; requested: string; error: unknown }>;

export function reportSessionControlTerminalFailure(params: Readonly<{
  failure: SessionControlTerminalFailure;
  provider: Parameters<ApiSessionClient['sendAgentMessage']>[0];
  session: Pick<ApiSessionClient, 'sendAgentMessage'>;
  messageBuffer: Pick<MessageBuffer, 'addMessage'>;
  formatError: (error: unknown) => string;
}>): void {
  const message = params.formatError(params.failure.error);
  params.session.sendAgentMessage(params.provider, { type: 'message', message });
  params.messageBuffer.addMessage(message, 'status');
}
