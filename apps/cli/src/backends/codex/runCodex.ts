import { applyPermissionModeToCodexPermissionHandler } from './utils/applyPermissionModeToHandler';
import { createCodexPermissionHandler, type CodexRuntimePermissionHandler } from './utils/createCodexPermissionHandler';
import { DiffProcessor } from './utils/diffProcessor';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { logger } from '@/ui/logger';
import { isConditionalPendingSteerClaim } from '@happier-dev/protocol';
import { resolveHasTTY } from '@/ui/tty/resolveHasTTY';
import { Credentials } from '@/persistence';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import type { Metadata } from '@/api/types';
import { initialMachineMetadata } from '@/daemon/machine/metadata';
import {
    refreshDaemonOpenAiCodexChatGptAuthTokensForBridge,
    type OpenAiCodexDaemonRefreshSelection,
} from '@/daemon/controlClient';
import { reportConnectedServiceRuntimeAuthFailureToDaemon } from '@/daemon/connectedServices/runtimeAuth/reportConnectedServiceRuntimeAuthFailureToDaemon';
import { projectConnectedServiceRuntimeAuthRecoveryReport } from '@/daemon/connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoverySessionEvent';
import type { ConnectedServiceRuntimeFailureClassification } from '@/daemon/connectedServices/runtimeAuth/types';
import {
    createCodexQuotaSnapshotDeliveryOutboxForNotify,
    flushPendingCodexQuotaSnapshotsToDaemon,
    reportCodexRateLimitSnapshotToDaemon,
} from './connectedServices/reportCodexRateLimitSnapshotToDaemon';
import {
    createOpenAiCodexBridgeRefreshFailureClassification,
    resolveOpenAiCodexDaemonRefreshSelection,
} from './connectedServices/resolveOpenAiCodexDaemonRefreshSelection';
import { resolveCodexInitialConnectedServiceRuntimeIdentity } from './connectedServices/resolveCodexInitialConnectedServiceRuntimeIdentity';
import os from 'node:os';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { hashObject } from '@/utils/deterministicJson';
import { resolve, join } from 'node:path';
import { createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { resolveRunnerMcpServers } from '@/mcp/runtime/resolveRunnerMcpServers';
import { applyRunnerMcpSessionContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { MessageBuffer } from "@/ui/ink/messageBuffer";
import { trimIdent } from "@/utils/trimIdent";
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';
import { readPendingLocalId, resolveCodexReasoningSummaryOverride } from '@happier-dev/protocol';
import { appendCodexCliConfigOverridesArgs } from './utils/appendCodexCliConfigOverridesArgs';
import { readNewestSessionModelsMetadataStateV1 } from '@happier-dev/agents';
import type { CodexSessionConfig } from './types';
import { registerKillSessionHandler } from '@/rpc/handlers/killSession';
import { delay } from "@/utils/time";
import { stopCaffeinate } from '@/integrations/caffeinate';
import { formatErrorForUi } from '@/ui/formatErrorForUi';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/runnerTerminationHandlers';
import {
    createSessionProviderInputConsumer,
    type SessionProviderInputConsumerSession,
} from '@/agent/runtime/sessionInput/SessionProviderInputConsumer';
import type { MessageBatch, SessionProviderInputConsumer } from '@/agent/runtime/sessionInput/types';
import {
    resolveRuntimeAwarePendingForegroundSteerability,
    resolveSessionPendingQueueDeliveryTiming,
} from '@/agent/runtime/sessionInput/pendingQueueDrainPolicy';
import { connectionState } from '@/api/offline/serverConnectionErrors';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { createCurrentSessionTranscriptPort } from '@/api/session/createCurrentSessionTranscriptPort';
import { createCurrentSessionView } from '@/api/session/createCurrentSessionView';
import {
    DeferredApiSessionClient,
    type DeferredApiSessionTarget,
} from '@/agent/runtime/startup/DeferredApiSessionClient';
import { configuration } from '@/configuration';
import type { PendingQueueDeliveryBlockedReason } from '@/api/session/pendingQueueV2Transport';
import { createAgentSessionMediaPersister } from '@/session/sessionMedia/createAgentSessionMediaPersister';
import { createSessionMediaAccessPolicy } from '@/session/sessionMedia/createSessionMediaAccessPolicy';
import { isExperimentalCodexAcpEnabled } from '@/backends/codex/experiments';
import { maybeUpdatePermissionModeMetadata } from '@/agent/runtime/permission/permissionModeMetadata';
import {
    resolveAppendSystemPromptBaseOverride,
    resolveAppendSystemPromptModeOverride,
    resolveAppendSystemPromptQueueKeyValue,
} from '@/agent/runtime/permission/appendSystemPromptField';
import {
    isNonSteerablePromptPayload,
    parseSpecialCommand,
    type SpecialCommandResult,
} from '@/cli/parsers/specialCommands';
import { pushMessageToQueueWithSpecialCommands } from '@/agent/runtime/queueSpecialCommands';
import { normalizePermissionModeToIntent, resolvePermissionModeUpdatedAtFromMessage } from '@/agent/runtime/permission/permissionModeCanonical';
import { publishCodexSessionIdMetadata } from './utils/codexSessionIdMetadata';
import { createCodexAcpRuntime } from './acp/runtime';
import { createCodexAppServerRuntime } from './appServer/runtime';
import { createCodexSharedAppServer } from './appServer/createCodexSharedAppServer';
import {
    createCodexAppServerDaemonProxyClient,
    shouldUseCodexAppServerDaemonProxy,
} from './appServer/daemon/codexAppServerDaemonTransport';
import { createCodexSharedLocalControl } from './localControl/createCodexSharedLocalControl';
import { hasHostedAttachedTerminalPresentation } from '@/agent/localControl/createAttachedTerminalSupervisor';
import { resolveCodexSharedControlSupport } from './localControl/resolveCodexSharedControlSupport';
import {
    removeCodexSharedControlEndpoint,
    writeCodexSharedControlEndpoint,
} from './localControl/codexSharedControlEndpoint';
import {
    readCodexRuntimeAuthClassification as readRuntimeAuthClassification,
    createCodexRuntimeAuthFailureTurnHook,
} from './connectedServices/classifyCodexConnectedServiceAuthFailure';
import {
    createCodexAcpProviderInputOutcomeBridge,
    createCodexAppServerProviderInputOutcomeBridge,
    type CodexAcpProviderInputOutcomeBridge,
    type CodexAppServerProviderInputOutcomeBridge,
} from './appServer/codexAppServerProviderInputOutcome';
import { reportSessionToDaemonIfRunning } from '@/agent/runtime/startupSideEffects';
import {
    isCodexAppServerInvalidRequestForMethodError,
    isCodexAppServerNoActiveTurnToSteerError,
} from './appServer/appServerCompatibility';
import { resolveConfiguredCodexHome } from './utils/resolveConfiguredCodexHome';
import { buildCodexAppServerConfigOverrides } from './appServer/buildCodexAppServerConfigOverrides';
import { reconcileCodexAppServerOverridesBeforeTurn } from './appServer/reconcileCodexAppServerOverridesBeforeTurn';
import { seedCodexAppServerPendingSessionOverrides } from './appServer/seedPendingSessionOverrides';
import { SessionRollbackRpcParamsSchema } from '@happier-dev/protocol';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { syncCodexAcpSessionModeFromPermissionMode } from './acp/syncSessionModeFromPermissionMode';
import { publishInFlightSteerCapability } from './utils/publishInFlightSteerCapability';
import { shouldUseInFlightSteer } from './runtime/shouldUseInFlightSteer';
import { createStartupMetadataOverrides } from '@/agent/runtime/createStartupMetadataOverrides';
import { initializeBackendRunSession } from '@/agent/runtime/initializeBackendRunSession';
import { initializeBackendApiContext } from '@/agent/runtime/initializeBackendApiContext';
import { codexLocalLauncher, type CodexLauncherResult } from './codexLocalLauncher';
import { sendReadyWithPushNotification } from '@/agent/runtime/sendReadyWithPushNotification';
import { resolveProviderPromptFailureDeliveryReason, type ProviderTurnCompletionResult } from '@/agent/runtime/providerPromptSubmission';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { getSessionNotificationTitle } from '@/agent/runtime/readyNotificationContext';
import { resolveReadyNotificationAssistantText } from '@/agent/runtime/readyNotificationAssistantText';
import { surfacePrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/surfacePrimarySessionRuntimeIssue';
import type { ReadyNotificationTurnContext } from '@/agent/runtime/runPermissionModePromptLoop';
import { createTurnAssistantPreviewTracker } from '@/agent/runtime/turnAssistantPreviewTracker';
import { applyLocalControlLaunchGating } from '@/agent/localControl/launchGating';
import {
    formatCodexLocalControlLaunchFallbackMessage,
    formatCodexLocalControlSwitchDeniedMessage,
} from './localControl/localControlSupport';
import { createCodexLocalControlSupportResolver } from './localControl/createLocalControlSupportResolver';
import { resolveCodexMcpServerSpawn } from './mcp/resolveCodexMcpServerSpawn';
import { resolveCodexAcpSpawn } from './acp/resolveCommand';
import { validateCodexAcpSpawnAvailability } from './acp/spawnAvailability';
import { resolveCodexMessageModel } from './utils/resolveCodexMessageModel';
import { buildCodexMcpStartConfigForMessage } from './utils/buildCodexMcpStartConfigForMessage';
import { createModelOverrideSynchronizer } from '@/agent/runtime/modelOverrideSync';
import { resolveCodexMcpPolicyForPermissionMode } from './utils/permissionModePolicy';
import {
    createCodexMcpMessageHandler,
    forwardCodexErrorToUi as forwardCodexErrorToUiShared,
    forwardCodexStatusToUi as forwardCodexStatusToUiShared,
} from './runtime/mcpMessageHandler';
import { createCodexRequestUserInputBridge } from './runtime/codexRequestUserInputBridge';
import { runCodexLocalModePass } from './runtime/localModePass';
import { resolveCodexQueuedPromptForDispatch } from './runtime/resolveCodexQueuedPromptForDispatch';
import { createProviderPromptAcceptanceSettlement } from '@/agent/runtime/prompt/createProviderPromptAcceptanceSettlement';
import type { StructuredInputCatalogReaders } from '@/agent/runtime/prompt/resolveStructuredInputProviderContext';
import { cleanupCodexRunResources } from './runtime/cleanupRunResources';
import {
    emitReadyIfIdle,
    extractCodexToolErrorText,
    nextStoredSessionIdForResumeAfterAttempt,
    readCodexTurnFailureSettlement,
} from './runtime/sessionTurnLifecycle';
import { createLocalRemoteModeController } from '@/agent/localControl/createLocalRemoteModeController';
import { createCodexRemoteTerminalUi } from './runtime/createCodexRemoteTerminalUi';
import { resolveCodexStartingMode } from './utils/resolveCodexStartingMode';
import { resolveRemoteModeControlSurface } from '@/ui/remoteControl/remoteModeControl';
import { abortAcpRuntimeTurnIfNeeded } from '@/agent/acp/runtime/createAcpRuntime';
import { createSwitchToLocalAbortPromise } from './localControl/createSwitchToLocalAbortPromise';
import { requestSwitchToLocal as requestCodexSwitchToLocal } from './localControl/requestSwitchToLocal';
import { runMetadataOverridesWatcherLoop } from './utils/metadataOverridesWatcher';
import { updateMetadataBestEffort } from '@/api/session/sessionWritesBestEffort';
import { createStartupTiming } from '@/agent/runtime/startup/startupTiming';
import { startSessionHeartbeatLoop } from '@/agent/runtime/session/startSessionHeartbeatLoop';
import { initializeRuntimeOverridesSynchronizer } from '@/agent/runtime/runtimeOverridesSynchronizer';
import { createSessionModeOverrideSynchronizer } from '@/agent/runtime/sessionModeOverrideSync';
import { createSessionConfigOptionOverrideSynchronizer } from '@/agent/runtime/sessionConfigOptionOverrideSync';
import {
    readStartupOverridesCacheForBackend,
    writeStartupOverridesCacheForBackend,
} from '@/agent/runtime/startup/startupOverridesCache';
import { resolvePermissionModeSeedForAgentStart } from '@/settings/permissions/permissionModeSeed';
import { shouldSendReadyPushNotification } from '@/settings/notifications/notificationsPolicy';
import {
    createLocalAgentNativeResumeRecordStore,
    isAgentNativeResumeIdentityMismatchError,
    resolveFailedResumeNoticeAction,
    prepareAgentNativeReturnStrictResume,
} from '@/session/agentTransition/agentNativeReturn';
import { runStartupCoordinator } from '@/agent/runtime/startup/startupCoordinator';
import type { BackendStartupSpec, StartupContext } from '@/agent/runtime/startup/startupSpec';
import { resolveEffectiveCodingPromptText } from '@/agent/prompting/coding/resolveEffectiveCodingPrompt';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';
import { buildCodexAcpPromptForFreshSession } from './utils/buildCodexAcpPromptForFreshSession';
import { ensureRuntimeInstallablesForLaunch } from '@/installables/runtime/ensureRuntimeInstallablesForLaunch';
import { requireCatalogEntry } from '@/backends/catalog';
import {
    resolveCodexSessionBackendMode,
    resolveVendorResumeIdFromSessionMetadata,
    SESSION_CONFIG_OPTIONS_STATE_KEY,
    SESSION_MODELS_STATE_KEY,
    SESSION_MODES_STATE_KEY,
    type CodexBackendMode,
} from '@happier-dev/agents';
	import type { CodexMcpClient } from './codexMcpClient';
	import { resolveCodexBackendModeForRun } from './utils/resolveCodexBackendModeForRun';
	import { resolveCodexRequestedDirectory } from './utils/resolveCodexRequestedDirectory';
import { readDaemonInitialGoalFromEnv } from '@/agent/runtime/sessionInitialGoal';
import { withCurrentHappierSessionId } from '@/agent/runtime/session/currentSessionIdEnv';

function readRuntimeAuthClassificationLogField(
    classification: Record<string, unknown>,
    field: string,
): string | null {
    const value = classification[field];
    return typeof value === 'string' && value.length > 0 ? value : null;
}

function summarizeRuntimeAuthClassificationForLog(classification: unknown): Readonly<Record<string, string | null>> {
    if (!classification || typeof classification !== 'object' || Array.isArray(classification)) return {};
    const record = classification as Record<string, unknown>;
    return {
        kind: readRuntimeAuthClassificationLogField(record, 'kind'),
        serviceId: readRuntimeAuthClassificationLogField(record, 'serviceId'),
        profileId: readRuntimeAuthClassificationLogField(record, 'profileId'),
        groupId: readRuntimeAuthClassificationLogField(record, 'groupId'),
    };
}

function readChatGptPlanType(value: unknown): string | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = (value as Record<string, unknown>).chatgptPlanType;
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

function attachRuntimeAuthClassificationToError(
    error: unknown,
    classification: ConnectedServiceRuntimeFailureClassification,
): Error {
    const nextError = error instanceof Error ? error : new Error('connected_service_chatgpt_refresh_unavailable');
    return Object.assign(nextError, { runtimeAuthClassification: classification });
}

function formatCodexResumeFailure(params: Readonly<{
    backendLabel: 'app-server' | 'ACP';
    resumeId: string;
    cause: unknown;
    localToRemote: boolean;
}>): string {
    const { backendLabel, resumeId, cause, localToRemote } = params;
    const activeWriter = backendLabel === 'app-server'
        && isCodexAppServerInvalidRequestForMethodError(cause, 'thread/resume')
        && cause instanceof Error
        && /\bthread\s+\S+\s+already has an active writer\b/i.test(cause.message);
    const guidance = activeWriter
        ? 'Another Codex process is already writing to this thread. Happier cannot resume it through a separate app-server while that writer is active. Continue in the original Codex session. To share control of a new session, start a new session in Happier and run `happier attach` on the same machine.'
        : `ensure Codex ${backendLabel} can run${localToRemote ? ' reliably' : ''} on this machine, then retry${localToRemote ? ' switching to remote' : ''}.`;
    const reason = formatErrorForUi(cause);
    return localToRemote
        ? `Failed to switch this Codex session from local → remote.\n` +
          `Reason: could not resume the remote Codex ${backendLabel} session (${resumeId}).\n` +
          `Details: ${reason}\n` +
          `${activeWriter ? 'What to do' : 'Fix'}: ${guidance}\n` +
          `Note: Happier refuses to start a new remote Codex session during a local→remote switch, because it would fork the conversation.`
        : `Failed to resume this Codex ${backendLabel} session (${resumeId}).\n` +
          `Reason: ${reason}\n` +
          `${activeWriter ? 'What to do' : 'Fix'}: ${guidance}\n` +
          `Note: Happier refuses to start a new Codex session when --resume was requested.`;
}

/**
 * Main entry point for the codex command with ink UI
 */
export async function runCodex(opts: {
    credentials: Credentials;
    startedBy?: 'daemon' | 'terminal';
    directory?: string;
    terminalRuntime?: import('@/terminal/runtime/terminalRuntimeFlags').TerminalRuntimeFlags | null;
    permissionMode?: import('@/api/types').PermissionMode;
    permissionModeUpdatedAt?: number;
    agentModeId?: string;
    agentModeUpdatedAt?: number;
    modelId?: string;
    modelUpdatedAt?: number;
    existingSessionId?: string;
    resume?: string;
    codexArgs?: string[];
    startingMode?: 'local' | 'remote';
    experimentalCodexAcp?: boolean;
    codexBackendMode?: CodexBackendMode;
    accountSettingsContext?: import('@/settings/accountSettings/bootstrapAccountSettingsContext').AccountSettingsContext | null;
}): Promise<void> {
	    // Use shared PermissionMode type for cross-agent compatibility
	    type PermissionMode = import('@/api/types').PermissionMode;
	    const requestedDirectory = resolveCodexRequestedDirectory({ directory: opts.directory ?? null });
    interface EnhancedMode {
        permissionMode: PermissionMode;
        permissionModeUpdatedAt?: number;
        appendSystemPrompt?: string | null;
        /**
         * Stable id for the originating user message (when provided by the app),
         * used for discard markers and reconciliation on remote↔local switches.
         */
        localId?: string | null;
        model?: string;
        suppressUserEcho?: boolean;
        pendingProviderAction?: import('@/agent/runtime/modeMessageQueue').PendingProviderAction;
    }

    type CodexRemoteRuntime = Readonly<{
        getSessionId: () => string | null;
        getPublishedSessionId?: () => string | null;
        supportsInFlightSteer: () => boolean;
        supportsInFlightConfigApply?: () => boolean;
        isTurnInFlight: () => boolean;
        hasActiveProviderTurn?: () => boolean;
        canSteerPrompt?: () => boolean;
        beginTurn: () => void;
        cancel: () => Promise<void>;
        reset: () => Promise<void>;
        startOrLoad: (options: {
            resumeId?: string | null;
            existingSessionId?: string | null;
            strictNativeResumeIdentity?: boolean;
            importHistory?: boolean;
            initialGoal?: import('@happier-dev/protocol').SessionInitialGoalRequestV1;
        }) => Promise<unknown>;
        setSessionMode: (mode: string) => Promise<void>;
        setSessionModel: (model: string) => Promise<void>;
        setSessionConfigOption: (key: string, value: string | number | boolean | null) => Promise<void>;
        steerPrompt: (prompt: string, options?: { metadata?: unknown; localId?: string | null; localIds?: readonly string[]; userMessageSeq?: number | null; onProviderPromptAccepted?: () => void }) => Promise<void>;
        sendPrompt: (prompt: string, options?: { metadata?: unknown; localId?: string | null; localIds?: readonly string[]; userMessageSeq?: number | null; appliedModelId?: string | null }) => Promise<void>;
        sendPromptWithMeta?: (params: {
            text: string;
            localId?: string | null;
            meta?: Record<string, unknown>;
            onProviderPromptAccepted?: () => void;
        }) => Promise<void>;
        setOnPromptAcceptedByProvider?: (callback: ((input: Readonly<{
            localIds?: readonly string[] | null;
            userMessageSeq: number | null;
            providerTurnId: string;
            appliedModelId?: string;
        }>) => void) | null) => void;
        setOnUndeliverablePrompts?: (callback: ((prompts: ReadonlyArray<Readonly<{ localIds?: readonly string[] | null; text: string; userMessageSeq: number | null }>>) => void) | null) => void;
        compactContext: (command: string) => Promise<void>;
        refreshGoal?: () => Promise<unknown>;
        setGoal?: (
            objective: string | undefined,
            options?: Readonly<{ status?: string; tokenBudget?: number | null }>,
        ) => Promise<unknown>;
        clearGoal?: () => Promise<unknown>;
        listVendorPlugins?: () => Promise<unknown>;
        listSkills?: () => Promise<unknown>;
        flushTurn: () => Promise<void | ProviderTurnCompletionResult>;
        rollbackConversation: (request: import('@happier-dev/protocol').SessionRollbackRpcParams) => Promise<import('@happier-dev/protocol').SessionRollbackRpcResult>;
    }>;
    //
    // Define session
    //

    const sessionTag = randomUUID();
    let initialGoalForStartOrLoad = readDaemonInitialGoalFromEnv();
    const consumeInitialGoalForStartOrLoad = () => {
        const goal = initialGoalForStartOrLoad;
        initialGoalForStartOrLoad = null;
        return goal ? { initialGoal: goal } : {};
    };

    // Set backend for offline warnings (before any API calls)
    connectionState.setBackend('Codex');

    const makeAbortError = (message: string): Error => {
        const err = new Error(message);
        err.name = 'AbortError';
        return err;
    };

    const isAbortError = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError';

    const awaitWithAbortSignal = async <T>(
        promise: Promise<T>,
        signal: AbortSignal,
        extraAbort?: Promise<never>,
    ): Promise<T> => {
        let onAbort: (() => void) | null = null;
        const abortPromise = new Promise<never>((_resolve, reject) => {
            const abortError = makeAbortError('Aborted by user');
            if (signal.aborted) {
                reject(abortError);
                return;
            }
            onAbort = () => reject(abortError);
            signal.addEventListener('abort', onAbort, { once: true });
        });

        try {
            return await Promise.race(extraAbort ? [promise, abortPromise, extraAbort] : [promise, abortPromise]);
        } finally {
            if (onAbort) {
                signal.removeEventListener('abort', onAbort);
                onAbort = null;
            }
        }
    };

    const explicitPermissionMode = opts.permissionMode;
    const hasResumeArg = typeof opts.resume === 'string' && opts.resume.trim().length > 0;
    const loadedAccountSettings = opts.accountSettingsContext?.settings ?? null;
    const reasoningSummary = resolveCodexReasoningSummaryOverride(loadedAccountSettings?.codexReasoningSummaries);
    const codexConfigOverrides = reasoningSummary === undefined ? [] : [`model_reasoning_summary=${JSON.stringify(reasoningSummary)}`];
    // Resume suppresses account defaults only for permission seeding. MCP selection is
    // persisted session configuration and must remain available when reattaching.
    const accountSettings = hasResumeArg ? null : loadedAccountSettings;
    const permissionModeSeed = resolvePermissionModeSeedForAgentStart({
        agentId: 'codex',
        explicitPermissionMode: opts.permissionMode,
        accountSettings,
    });
    let initialPermissionMode = permissionModeSeed.mode;
    let initialPermissionModeUpdatedAt =
        typeof opts.permissionModeUpdatedAt === 'number'
            ? opts.permissionModeUpdatedAt
            : permissionModeSeed.source === 'explicit' || permissionModeSeed.source === 'account_default'
                ? Date.now()
                : 0;
    let initialModelId: string | null = (() => {
        if (typeof opts.modelId !== 'string') return null;
        const normalized = opts.modelId.trim();
        return normalized ? normalized : null;
    })();
    let initialModelUpdatedAt =
        typeof opts.modelUpdatedAt === 'number'
            ? opts.modelUpdatedAt
            : initialModelId
                ? Date.now()
                : 0;

    const messageQueue = new MessageQueue2<EnhancedMode>((mode) =>
        hashObject({
            permissionMode: mode.permissionMode,
            // Intentionally ignore model in the mode hash: Codex cannot reliably switch models mid-session
            // without losing in-memory context.
            appendSystemPrompt: resolveAppendSystemPromptQueueKeyValue(mode),
        }),
    );
    const normalizeProviderPromptLocalIds = (
        values: readonly (string | null | undefined)[] | null | undefined,
    ): string[] => {
        const seen = new Set<string>();
        const localIds: string[] = [];
        for (const value of values ?? []) {
            const localId = readPendingLocalId(value) ?? '';
            if (!localId || seen.has(localId)) continue;
            seen.add(localId);
            localIds.push(localId);
        }
        return localIds;
    };
    const providerPromptIdentityOption = (
        localIds: readonly string[],
    ): { localId?: string; localIds?: readonly string[] } => {
        if (localIds.length === 1) {
            return { localId: localIds[0] };
        }
        return localIds.length > 1 ? { localIds } : {};
    };
    const confirmProviderAcceptedPrompt = (message: Readonly<{
        userMessageLocalIds?: readonly string[] | null;
        mode?: Readonly<{ localId?: string | null }> | null;
    }>, appliedModelId?: string | null, delivery?: Readonly<{ kind: 'command' }>): void => {
        const localIds = normalizeProviderPromptLocalIds([
            ...(message.userMessageLocalIds ?? []),
            message.mode?.localId ?? null,
        ]);
        if (useCodexAppServer) {
            codexAppServerProviderInputOutcomes?.observeAcceptedLocalInput({ localIds, ...(delivery ? { delivery } : {}) });
            return;
        }
        codexAcpProviderInputOutcomes?.observeAccepted({ localIds, appliedModelId, ...(delivery ? { delivery } : {}) });
    };
    const blockProviderPromptDeliveryBeforeAcceptance = async (input: Readonly<{
        localIds: readonly string[];
        reason: PendingQueueDeliveryBlockedReason;
        userMessageSeq: number | null;
        providerEffect?: 'none';
    }>): Promise<void> => {
        const localIds = normalizeProviderPromptLocalIds(input.localIds);
        if (localIds.length === 0 || typeof session.blockPendingMessageDelivery !== 'function') {
            return;
        }

        await session.blockPendingMessageDelivery({
            localIds,
            reason: input.reason,
            ...(input.providerEffect ? { providerEffect: input.providerEffect } : {}),
        });
    };
    const messageBuffer = new MessageBuffer();

    const nowMs = () => Date.now();
    const timing = createStartupTiming({ enabled: configuration.startupTimingEnabled, nowMs });

    const resumeIdFromArgs = typeof opts.resume === 'string' && opts.resume.trim().length > 0 ? opts.resume.trim() : null;
    // If the user explicitly provided --resume, fail closed for that specific resume id.
    // Once the explicit resume succeeds, subsequent best-effort resume attempts (e.g. after abort) may fall back.
    let strictResumeIdForRun: string | null = resumeIdFromArgs;
    let permissionModeSeededFromCache = false;
    if (resumeIdFromArgs && typeof opts.permissionMode !== 'string') {
        const cached = readStartupOverridesCacheForBackend({
            backendId: 'codex',
            nowMs: nowMs(),
            maxAgeMs: configuration.startupOverridesCacheMaxAgeMs,
        });
        if (cached) {
            initialPermissionMode = cached.permissionMode;
            initialPermissionModeUpdatedAt = cached.permissionModeUpdatedAt;
            if (cached.modelId) {
                initialModelId = cached.modelId;
                initialModelUpdatedAt = cached.modelUpdatedAt;
            }
            permissionModeSeededFromCache = true;
        }
    }

    const hasTtyForLocal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const startedByForLocalControl = opts.startedBy === 'daemon' ? 'daemon' : 'cli';
    const codexBackendMode = resolveCodexBackendModeForRun({
        codexBackendMode: opts.codexBackendMode,
        experimentalCodexAcp: opts.experimentalCodexAcp,
        experimentalCodexAcpEnabledByDefault: isExperimentalCodexAcpEnabled(),
    });
    const experimentalCodexAcpEnabled = codexBackendMode === 'acp';
    const useCodexAppServerDaemonProxy = codexBackendMode === 'appServer'
        && shouldUseCodexAppServerDaemonProxy(process.env);
    const localControlBackend = codexBackendMode === 'acp' || codexBackendMode === 'appServer'
        ? codexBackendMode
        : null;
    const localControlEnabled = localControlBackend !== null;
    const codexSharedControlSupport = codexBackendMode === 'appServer' && !useCodexAppServerDaemonProxy
        ? await resolveCodexSharedControlSupport({ cwd: requestedDirectory, processEnv: process.env })
        : { ok: false as const, reason: 'unsupported-version' as const };
    const useCodexSharedControl = codexSharedControlSupport.ok;
    const hasHostedTerminal = useCodexSharedControl && hasHostedAttachedTerminalPresentation(opts.terminalRuntime);

    const localControlState: {
        experimentalCodexAcpEnabled: boolean;
        localControlBackend: import('./localControl/localControlSupport').CodexLocalControlBackend | null;
    } = {
        experimentalCodexAcpEnabled,
        localControlBackend,
    };

    const resolveLocalControlSupport = createCodexLocalControlSupportResolver({
        startedBy: startedByForLocalControl,
        experimentalCodexAcpEnabled: () => localControlState.experimentalCodexAcpEnabled,
        localControlBackend: () => localControlState.localControlBackend,
        hasTtyForLocal,
        hasHostedTerminal,
    });

    let mode: 'local' | 'remote' = resolveCodexStartingMode({
        explicitStartingMode: opts.startingMode,
        startedBy: startedByForLocalControl,
        hasTtyForLocal,
        hasHostedTerminal,
        localControlEnabled,
	    });
	    let localModeFallbackMessage: string | null = null;
	    let codexAcpFallbackToMcpMessage: string | null = (() => {
	        const raw = typeof process.env.HAPPIER_CODEX_ACP_FALLBACK_TO_MCP_MESSAGE === 'string'
	            ? process.env.HAPPIER_CODEX_ACP_FALLBACK_TO_MCP_MESSAGE.trim()
	            : '';
	        return raw ? raw : null;
	    })();
	    if (!codexAcpFallbackToMcpMessage && experimentalCodexAcpEnabled && !resumeIdFromArgs) {
	        const envOverride = typeof process.env.HAPPIER_CODEX_ACP_BIN === 'string'
	            ? process.env.HAPPIER_CODEX_ACP_BIN.trim()
	            : '';
	        const shouldTreatOverrideAsPath = envOverride.startsWith('.') || envOverride.startsWith('/') || envOverride.includes('\\');
	        if (envOverride && shouldTreatOverrideAsPath) {
	            const resolved = resolve(process.cwd(), envOverride);
	            if (!existsSync(resolved)) {
	                const reason = `Codex ACP is enabled but HAPPIER_CODEX_ACP_BIN does not exist: ${resolved}`;
	                codexAcpFallbackToMcpMessage =
	                    codexAcpFallbackToMcpMessage ??
	                    `Codex ACP could not start (${reason}). Falling back to MCP for this new session.`;
	            }
	        }
	    }
	    const initialCodexAcpFallbackToMcpMessage = codexAcpFallbackToMcpMessage;


    logger.debug('[codex] Starting mode resolved', {
        explicitStartingMode: opts.startingMode ?? null,
        startedBy: startedByForLocalControl,
        hasTtyForLocal,
        codexBackendMode,
        experimentalCodexAcpEnabled,
        localControlEnabled,
        mode,
    });

    if (mode === 'local') {
        const support = await resolveLocalControlSupport({ includeAcpProbe: false });
        const gated = applyLocalControlLaunchGating({ startingMode: 'local', support });
        if (gated.mode === 'remote' && gated.fallback) {
            const message = formatCodexLocalControlLaunchFallbackMessage(gated.fallback.reason);
            logger.debug('[codex] Local-control mode is unavailable; falling back to remote.', support);
            localModeFallbackMessage = message;
            mode = 'remote';
        }
    }
    const startedInLocalMode = mode === 'local';

    const shouldFastStartLocal =
        mode === 'local' &&
        !useCodexSharedControl &&
        startedByForLocalControl === 'cli' &&
        (typeof opts.existingSessionId !== 'string' || !opts.existingSessionId.trim()) &&
        !resumeIdFromArgs;

    type CodexFastStartArtifacts = {
        deferredSession: DeferredApiSessionClient;
        localResult: CodexLauncherResult | null;
    };

    let deferredSession: DeferredApiSessionClient | null = null;
    let localLauncherPromise: Promise<CodexLauncherResult> | null = null;
    let fastStartCoordinator: ReturnType<typeof runStartupCoordinator<CodexFastStartArtifacts>> | null = null;
    if (shouldFastStartLocal) {
        const ctx: StartupContext = {
            backendId: 'codex',
            sessionKind: resumeIdFromArgs ? 'resume' : 'fresh',
            startingModeIntent: 'local',
            startedBy: startedByForLocalControl,
            hasTty: hasTtyForLocal,
            workspaceDir: requestedDirectory,
            nowMs,
            timing,
        };

        const spec: BackendStartupSpec<CodexFastStartArtifacts> = {
            backendId: 'codex',
            createArtifacts: () => ({
                deferredSession: new DeferredApiSessionClient({
                    placeholderSessionId: `PID-${process.pid}`,
                    limits: {
                        maxEntries: configuration.startupDeferredSessionBufferMaxEntries,
                        maxBytes: configuration.startupDeferredSessionBufferMaxBytes,
                    },
                }),
                localResult: null,
            }),
            tasks: [],
            spawnVendor: async ({ artifacts }) => {
                artifacts.localResult = await codexLocalLauncher<EnhancedMode>({
                    path: requestedDirectory,
                    api: null,
                    session: artifacts.deferredSession as unknown as ApiSessionClient,
                    messageQueue,
                    permissionMode: initialPermissionMode,
                    resumeId: resumeIdFromArgs,
                    codexArgs: opts.codexArgs ?? [],
                    configOverrides: codexConfigOverrides,
                });
            },
        };

        fastStartCoordinator = runStartupCoordinator({ ctx, spec });
        deferredSession = fastStartCoordinator.artifacts.deferredSession;
        localLauncherPromise = fastStartCoordinator.spawnPromise.then(() => {
            const res = fastStartCoordinator?.artifacts.localResult;
            return res ?? { type: 'exit', code: 0 };
        });
    }

    let deferredSessionAttached = false;
    const attachDeferredSessionIfNeeded = async (target: ApiSessionClient): Promise<void> => {
        if (!deferredSession) return;
        if (deferredSessionAttached) return;
        deferredSessionAttached = true;
        await deferredSession.attach(target as unknown as DeferredApiSessionTarget);
    };

    // Attach to existing Happy session (inactive-session-resume) OR create a new one.
    //

    const stopApiContextSpan = timing.startSpan('initialize_backend_api_context');
    const { api, machineId } = await initializeBackendApiContext({
        credentials: opts.credentials,
        machineMetadata: initialMachineMetadata,
        missingMachineIdMessage:
            '[START] No machine ID found in settings, which is unexpected since authAndSetupMachineIfNeeded should have created it. Please report this issue on https://github.com/happier-dev/happier/issues',
        skipMachineRegistration: opts.startedBy === 'daemon',
    });
    stopApiContextSpan();

    // Log startup options
    logger.debug(`[codex] Starting with options: startedBy=${opts.startedBy || 'terminal'}`);

    logger.debug(`Using machineId: ${machineId}`);

    // Resolve the remote provider before the session is reported to the daemon. Once reported,
    // pending delivery is reachable, so the session must already know whether provider custody is
    // retained until an ACP/app-server acknowledgement.
    let useCodexAcp = codexBackendMode === 'acp';
    const useCodexAppServer = codexBackendMode === 'appServer';
    const remoteResumeBackendLabel = useCodexAppServer ? 'app-server' : 'ACP';
    const resumeRequested = typeof opts.resume === 'string' && opts.resume.trim().length > 0;
    let codexAcpAutoInstallError: string | null = null;
    if (useCodexAcp) {
        const ensureRuntimeInstallablesResult = await ensureRuntimeInstallablesForLaunch({
            installableKeys: requireCatalogEntry('codex').runtimeInstallableKeys ?? [],
            settings: opts.accountSettingsContext?.settings ?? null,
            machineId,
        });
        if (!ensureRuntimeInstallablesResult.ok) {
            codexAcpAutoInstallError = ensureRuntimeInstallablesResult.logPath
                ? `${ensureRuntimeInstallablesResult.errorMessage} (install log: ${ensureRuntimeInstallablesResult.logPath})`
                : ensureRuntimeInstallablesResult.errorMessage;
        }
        try {
            const resolved = resolveCodexAcpSpawn();
            const availability = validateCodexAcpSpawnAvailability(resolved);
            if (!availability.ok) throw new Error(availability.errorMessage);
        } catch (e) {
            const baseReason = formatErrorForUi(e);
            const reason = codexAcpAutoInstallError
                ? `${baseReason}; auto-install failed: ${codexAcpAutoInstallError}`
                : baseReason;
            if (resumeRequested) {
                throw new Error(
                    `Codex ACP is required to resume sessions, but it cannot start on this machine.\n` +
                    `Reason: ${reason}\n` +
                    `Fix: install codex-acp via Happier → Machine Details → Installables, add codex-acp to PATH, or disable ACP for this session.`,
                );
            }
            useCodexAcp = false;
            localControlState.experimentalCodexAcpEnabled = false;
            localControlState.localControlBackend = null;
            codexAcpFallbackToMcpMessage =
                codexAcpFallbackToMcpMessage ??
                `Codex ACP could not start (${reason}). Falling back to MCP for this new session.`;
        }
    }
    if (!useCodexAcp && !useCodexAppServer && resumeRequested) {
        throw new Error('Codex resume is not available on plain MCP. Use the default app-server backend, or switch Codex to ACP for ACP-based resume.');
    }

    const { state, metadata } = createSessionMetadata({
        flavor: 'codex',
        machineId,
        directory: requestedDirectory,
        startedBy: opts.startedBy,
        terminalRuntime: opts.terminalRuntime ?? null,
        permissionMode: initialPermissionMode,
        permissionModeUpdatedAt: initialPermissionModeUpdatedAt,
        agentModeId: opts.agentModeId,
        agentModeUpdatedAt: opts.agentModeUpdatedAt,
        modelId: initialModelId ?? undefined,
        modelUpdatedAt: initialModelUpdatedAt,
    });
    const codexAppServerDaemonReportReadiness: {
        promise: Promise<void> | null;
        resolve: (() => void) | null;
    } = { promise: null, resolve: null };
    codexAppServerDaemonReportReadiness.promise = useCodexAppServer
        ? startedInLocalMode
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                codexAppServerDaemonReportReadiness.resolve = resolve;
            })
        : null;
    const startupMetadata: Metadata = useCodexAppServer
        ? {
            ...metadata,
            connectedServiceAccessTokenRefreshV1: {
                v: 1,
                mode: startedInLocalMode ? 'unavailable' : 'daemon_callback',
                serviceIds: ['openai-codex'],
            },
        }
        : metadata;
    let session: ApiSessionClient;
    let codexAppServerProviderInputOutcomes: CodexAppServerProviderInputOutcomeBridge | null = null;
    let codexAcpProviderInputOutcomes: CodexAcpProviderInputOutcomeBridge | null = null;
    // Codex app-server publishes prompt acceptance asynchronously through the runtime's
    // accepted-prompt callback: its `sendPrompt()` stays pending until the whole turn ends
    // (appServer/runtime.ts awaits the turn promise after `turn/start` is acknowledged).
    // A turn that applied a replay seed arms its retirement here so ACCEPTANCE — not turn
    // completion — retires the seed. Correlating on the prompt's own localIds keeps a
    // concurrent steer's acceptance from retiring this turn's seed.
    let armedAppServerReplaySeedRetirement:
        | Readonly<{ localIds: readonly string[]; retire: () => void }>
        | null = null;
    let workspaceDirFromMetadata: string | null = null;
    // Permission handler declared here so it can be updated in onSessionSwap callback
    // (assigned later after client setup)
    let permissionHandler: CodexRuntimePermissionHandler;
    let permissionHandlerApplyGeneration = 0;
    const applyPermissionModeToActiveCodexPermissionHandler = (params: Readonly<{
        permissionMode: PermissionMode | null | undefined;
        permissionModeUpdatedAt?: number | null | undefined;
    }>): number => {
        permissionHandlerApplyGeneration += 1;
        applyPermissionModeToCodexPermissionHandler({
            permissionHandler,
            permissionMode: params.permissionMode,
            permissionModeUpdatedAt: params.permissionModeUpdatedAt,
        });
        return permissionHandlerApplyGeneration;
    };
    const restorePermissionModeForActiveCodexTurnIfUnchanged = (
        generation: number,
        params: Readonly<{
            permissionMode: PermissionMode | null | undefined;
            permissionModeUpdatedAt?: number | null | undefined;
        }>,
    ): void => {
        if (permissionHandlerApplyGeneration !== generation) return;
        permissionHandlerApplyGeneration += 1;
        applyPermissionModeToCodexPermissionHandler({
            permissionHandler,
            permissionMode: params.permissionMode,
            permissionModeUpdatedAt: params.permissionModeUpdatedAt,
        });
    };
    // CS-FIX-3: no hand-rolled notify closure here — delivery routes through the ONE shared
    // full-payload daemon deliver helper (inside the factory when no notify is supplied), so
    // `sourceProviderAccountId` is always forwarded like the claude + codex-default paths.
    const quotaSnapshotDeliveryOutbox = createCodexQuotaSnapshotDeliveryOutboxForNotify({
        onDiagnostic: (diagnostic) => {
            logger.debug('[Codex] Connected-service quota snapshot delivery diagnostic', diagnostic);
        },
    });
    const flushQuotaSnapshotsAfterDaemonSessionReport = async (sessionId: string): Promise<void> => {
        const result = await flushPendingCodexQuotaSnapshotsToDaemon({
            deliveryOutbox: quotaSnapshotDeliveryOutbox,
            sessionId,
            reason: 'session_report',
        });
        if (result.attempted > 0 || result.dropped > 0) {
            logger.debug('[Codex] Flushed pending connected-service quota snapshots after daemon session report', result);
        }
    };
    // Offline reconnection handle (only relevant when creating a new session and server is unreachable)
    let reconnectionHandle: { cancel: () => void } | null = null;
    const firstInputLifetime = new AbortController();
    const firstInputStop = new AbortController();
    let bindStopHandler: ((targetSession: ApiSessionClient) => void) | null = null;
    const stopRunSessionSpan = timing.startSpan('initialize_backend_run_session');
    const initializedSession = await initializeBackendRunSession({
        api,
        sessionTag,
        metadata: startupMetadata,
        state,
        existingSessionId: opts.existingSessionId,
        uiLogPrefix: '[codex]',
        terminalAgentLabel: 'codex',
        startupMetadataOverrides: createStartupMetadataOverrides(opts),
        metadataKeysToUnsetOnAttach: codexBackendMode === 'acp'
            ? undefined
            : [
                'acpSessionModesV1',
                'acpSessionModelsV1',
                'acpConfigOptionsV1',
                SESSION_MODES_STATE_KEY,
                SESSION_MODELS_STATE_KEY,
                SESSION_CONFIG_OPTIONS_STATE_KEY,
            ],
        startupSideEffectsOrder: 'persist-first',
        terminalHostOwner: hasHostedTerminal ? 'runtime' : 'startup',
        allowOfflineStub: true,
        deferPendingFirstInputCommitUntilRuntimeReady: true,
        onSessionSwap: (newSession) => {
            bindStopHandler?.(newSession);
            session = newSession;
            if (useCodexAppServer) {
                codexAppServerProviderInputOutcomes = createCodexAppServerProviderInputOutcomeBridge(newSession, {
                    isCurrentRuntimeMode: () => useCodexAppServer,
                });
            } else {
                codexAcpProviderInputOutcomes = createCodexAcpProviderInputOutcomeBridge(
                    newSession,
                    useCodexAcp ? 'acp' : 'mcp',
                );
            }
            // Update permission handler with new session to avoid stale reference
            if (permissionHandler) {
                permissionHandler.updateSession(newSession);
            }
            void attachDeferredSessionIfNeeded(newSession);
        },
        onAttachMetadataSnapshotReady: (snapshot, _attachSession) => {
            const maybeSnapshot = snapshot as { path?: unknown } | null;
            workspaceDirFromMetadata =
                typeof maybeSnapshot?.path === 'string' && maybeSnapshot.path.trim().length > 0
                    ? maybeSnapshot.path
                    : null;
        },
        onAttachMetadataSnapshotMissing: (error) => {
            logger.debug(
                '[codex] Failed to fetch session metadata snapshot before attach startup update; continuing without metadata write (non-fatal)',
                error ?? undefined,
            );
        },
        onDaemonSessionReported: async ({ sessionId }) => {
            await flushQuotaSnapshotsAfterDaemonSessionReport(sessionId);
        },
        ...(codexAppServerDaemonReportReadiness.promise
            ? {
                waitForDaemonReportReadiness: async () => {
                    await codexAppServerDaemonReportReadiness.promise;
                },
            }
            : {}),
    });
    stopRunSessionSpan();
    session = initializedSession.session;
    // Long-lived runtimes read the runner's current session, so an offline start follows onSessionSwap.
    const currentSessionView = createCurrentSessionView(() => session);
    if (useCodexAppServer) {
        codexAppServerProviderInputOutcomes = createCodexAppServerProviderInputOutcomeBridge(session, {
            isCurrentRuntimeMode: () => useCodexAppServer,
        });
    } else {
        codexAcpProviderInputOutcomes = createCodexAcpProviderInputOutcomeBridge(
            session,
            useCodexAcp ? 'acp' : 'mcp',
        );
    }
    reconnectionHandle = initializedSession.reconnectionHandle;
    // Do not attach the deferred session to an offline stub; wait for the reconnection swap.
    if (initializedSession.attachedToExistingSession || initializedSession.reportedSessionId) {
        await attachDeferredSessionIfNeeded(session);
    }
    if (!initializedSession.attachedToExistingSession) {
        workspaceDirFromMetadata = typeof metadata.path === 'string' && metadata.path.trim().length > 0 ? metadata.path : null;
    }

    const createCodexInputConsumerSession = (): SessionProviderInputConsumerSession => {
        const materializeNextPendingMessageSafely: NonNullable<SessionProviderInputConsumerSession['materializeNextPendingMessageSafely']> =
            async (materializeOpts) => {
                const materialize = session.materializeNextPendingMessageSafely;
                if (typeof materialize !== 'function') {
                    return { type: 'retryable_transport' };
                }
                return await materialize.call(session, materializeOpts);
            };

        return {
            materializeNextPendingMessageSafely,
            shouldAttemptPendingMaterialization: () => session.shouldAttemptPendingMaterialization?.() ?? true,
            reconcilePendingQueueState: (opts) => session.reconcilePendingQueueState?.(opts),
            waitForPendingEligibilityUpdate: (signal) => session.waitForPendingEligibilityUpdate(signal),
            ...(typeof session.readRuntimeActivitySnapshotTail === 'function'
                ? {
                    readRuntimeActivitySnapshotTail: session.readRuntimeActivitySnapshotTail.bind(session),
                }
                : {}),
            ...(typeof session.waitForRuntimeActivitySnapshotTailChange === 'function'
                ? {
                    waitForRuntimeActivitySnapshotTailChange:
                        session.waitForRuntimeActivitySnapshotTailChange.bind(session),
                }
                : {}),
        };
    };

    if (timing.enabled) {
        logger.debug(
            timing.formatSummaryLine({
                prefix: '[codex-startup]',
                includeIds: [
                    'vendor_spawn_invoked',
                    'initialize_backend_api_context',
                    'initialize_backend_run_session',
                ],
            }),
        );
    }

    const promptArtifactBodyCache = new Map<string, string | null>();
    // Late-initialized when a remote Codex runtime is enabled; referenced by the user-message binding for in-flight steering.
    let codexAcpRuntime: ReturnType<typeof createCodexAcpRuntime> | null = null;
    let codexAppServerRuntime: ReturnType<typeof createCodexAppServerRuntime> | null = null;
    let codexSharedAppServer: Awaited<ReturnType<typeof createCodexSharedAppServer>> | null = null;
    let codexSharedLocalControl: ReturnType<typeof createCodexSharedLocalControl> | null = null;
    let providerInputConsumer: SessionProviderInputConsumer<EnhancedMode, string> | null = null;
    let syncOverridesFromMetadata: () => void = () => {};
    let providerInputAdmissionClosed = false;
    let providerInputDispatchDrain: Promise<void> = Promise.resolve();
    const closeProviderInputAdmission = (): Promise<void> => {
        providerInputAdmissionClosed = true;
        if (providerInputConsumer) {
            providerInputDispatchDrain = providerInputConsumer.closeProviderInputAdmissionAndWaitForDispatches();
        }
        return providerInputDispatchDrain;
    };
    const runProviderInputDispatch = async <Value>(dispatch: () => Promise<Value>) => {
        if (providerInputAdmissionClosed || !providerInputConsumer) {
            return { status: 'cancelled' as const };
        }
        return await providerInputConsumer.runProviderInputDispatch({
            abortSignal: abortController.signal,
            dispatch,
        });
    };
    const dispatchProviderInputOrThrow = async <Value>(dispatch: () => Promise<Value>): Promise<Value> => {
        const outcome = await runProviderInputDispatch(dispatch);
        if (outcome.status === 'cancelled') {
            const error = new Error('Provider input admission closed');
            error.name = 'AbortError';
            throw error;
        }
        return outcome.value;
    };
    let liveAppliedCodexRefreshSelection: OpenAiCodexDaemonRefreshSelection | null = null;
    const getCodexRemoteRuntime = (): CodexRemoteRuntime | null => {
        return codexAcpRuntime ?? codexAppServerRuntime;
    };
    const getCodexRemoteResumeId = (): string | null => {
        const runtime = getCodexRemoteRuntime();
        if (!runtime) return null;
        return useCodexAppServer
            ? (runtime.getPublishedSessionId?.() ?? null)
            : runtime.getSessionId();
    };
    /**
     * The live session catalogs the send-time resolver reads to reconstruct provider context
     * (INV-9). They are read lazily per dispatch — the resolver calls them only when the
     * message actually carries composer references, so an ordinary message costs no RPC.
     */
    const codexDispatchCatalogReaders = (): StructuredInputCatalogReaders => ({
        listSkills: async () => await getCodexRemoteRuntime()?.listSkills?.(),
        listVendorPlugins: async () => await getCodexRemoteRuntime()?.listVendorPlugins?.(),
    });
    const resolvePendingForegroundSteerability = () => {
        const runtime = getCodexRemoteRuntime();
        const hasActiveProviderTurn = runtime
            ? (runtime.hasActiveProviderTurn?.() ?? runtime.isTurnInFlight())
            : false;
        const canSteerPrompt = runtime
            ? (runtime.canSteerPrompt?.() ?? runtime.isTurnInFlight())
            : false;
        return resolveRuntimeAwarePendingForegroundSteerability({
            hasActiveProviderTurn,
            canSteerPrompt,
        });
    };

    // Track current overrides to apply per message
    // Use shared PermissionMode type from api/types for cross-agent compatibility
    let currentPermissionMode: import('@/api/types').PermissionMode | undefined = initialPermissionMode;
    let currentPermissionModeUpdatedAt: number = initialPermissionModeUpdatedAt;
    let currentModelId: string | null = initialModelId;
    let currentModelUpdatedAt: number = initialModelUpdatedAt;

    const runtimePermissionModeRef = { current: currentPermissionMode ?? 'default', updatedAt: currentPermissionModeUpdatedAt };
    const runtimeModelOverrideRef = { current: currentModelId, updatedAt: currentModelUpdatedAt };
    let runtimeOverridesSync: Awaited<ReturnType<typeof initializeRuntimeOverridesSynchronizer>> | null = null;
    let didReplaySeedBootstrap = false;
    const liveSteerReplaySeedRetirement = createProviderPromptAcceptanceSettlement();
    const persistStartupOverridesCache = (): void => {
        try {
            writeStartupOverridesCacheForBackend({
                backendId: 'codex',
                permissionMode: runtimePermissionModeRef.current,
                permissionModeUpdatedAt: runtimePermissionModeRef.updatedAt,
                modelId: runtimeModelOverrideRef.current,
                modelUpdatedAt: runtimeModelOverrideRef.updatedAt,
                updatedAt: nowMs(),
            });
        } catch {
            // ignore
        }
    };

    session.onUserMessage(async (message, info) => {
        const userMessageSeq = info?.seq ?? null;
        // Resolve permission mode (accept all modes, will be mapped in switch statement)
        const activeTurnPermissionModeBeforeMessage = currentPermissionMode ?? initialPermissionMode;
        const activeTurnPermissionModeUpdatedAtBeforeMessage = currentPermissionModeUpdatedAt;
        let messagePermissionMode = currentPermissionMode;
        let didChangePermissionMode = false;
        if (message.meta?.permissionMode) {
            const nextPermissionMode = normalizePermissionModeToIntent(message.meta.permissionMode);
            if (nextPermissionMode) {
                const updatedAt = resolvePermissionModeUpdatedAtFromMessage(message);
                const res = maybeUpdatePermissionModeMetadata({
                    currentPermissionMode,
                    nextPermissionMode,
                    updateMetadata: (updater) =>
                        updateMetadataBestEffort(session, updater, '[codex]', 'permission_mode_from_user_message'),
                    nowMs: () => updatedAt,
                });
                currentPermissionMode = res.currentPermissionMode;
                messagePermissionMode = currentPermissionMode;
                didChangePermissionMode = res.didChange;
                if (res.didChange) {
                    currentPermissionModeUpdatedAt = updatedAt;
                    runtimePermissionModeRef.current = currentPermissionMode ?? 'default';
                    runtimePermissionModeRef.updatedAt = currentPermissionModeUpdatedAt;
                    logger.debug(`[Codex] Permission mode updated from user message to: ${currentPermissionMode}`);
                }
            }
        } else {
            logger.debug(`[Codex] User message received with no permission mode override, using current: ${currentPermissionMode ?? 'default (effective)'}`);
        }

        // Codex MCP model selection is only applied at session (re)start. We still thread model
        // through the mode so that first-message startSession config can honor metadata/message overrides.
        const messageModel = resolveCodexMessageModel({
            currentModelId,
            messageMetaModel: message.meta?.model,
        });

        const enhancedMode: EnhancedMode = {
            permissionMode: messagePermissionMode || 'default',
            permissionModeUpdatedAt: currentPermissionModeUpdatedAt,
            ...resolveAppendSystemPromptModeOverride(message.meta),
            localId: message.localId ?? null,
            model: messageModel,
            ...(info?.pendingProviderAction ? { pendingProviderAction: info.pendingProviderAction } : {}),
        };

        const text = message.content.text;
        const special = parseSpecialCommand(text);
        const runtime = getCodexRemoteRuntime();
        const pendingProviderAction = info?.pendingProviderAction;
        const isConditionalSteer = isConditionalPendingSteerClaim({
            requestedAction: info?.pendingRequestedAction,
            providerAction: pendingProviderAction,
        });
        const hasActiveProviderTurn = runtime
            ? (runtime.hasActiveProviderTurn?.() ?? runtime.isTurnInFlight())
            : false;
        if (pendingProviderAction === 'interrupt_and_send' && runtime && hasActiveProviderTurn) {
            const localIds = normalizeProviderPromptLocalIds([message.localId ?? null]);
            await (async () => {
                try {
                    await runtime.cancel();
                    pushMessageToQueueWithSpecialCommands({
                        queue: messageQueue,
                        message: text,
                        text,
                        mode: enhancedMode,
                        providerPromptMeta: message.meta,
                        userMessageSeq,
                        userMessageLocalIds: localIds,
                        providerAcceptancePending: info?.providerAcceptancePending === true,
                        pendingProviderAction,
                        prioritize: true,
                    });
                } catch (error) {
                    logger.debug('[Codex] interrupt-and-send cancellation failed before provider input', {
                        localIds,
                        errorName: error instanceof Error ? error.name : typeof error,
                        errorMessage: error instanceof Error ? error.message : formatErrorForUi(error),
                    });
                    await blockProviderPromptDeliveryBeforeAcceptance({
                        localIds,
                        reason: 'provider_rejected_before_acceptance',
                        userMessageSeq,
                    });
                }
            })();
            return;
        }
        const mayAttemptLiveSteer = pendingProviderAction === 'steer' || pendingProviderAction === undefined;
        if (runtime && mayAttemptLiveSteer && shouldUseInFlightSteer({
            runtime,
            didChangePermissionMode,
            isPromptNonSteerable: isNonSteerablePromptPayload(text),
        })) {
            // This message will not go through the main prompt loop queue; display it immediately.
            messageBuffer.addMessage(text, 'user');
            await (async () => {
                let providerPromptText = text;
                let providerPromptMetadata: unknown = message.meta;
                let permissionHandlerApplyGenerationForSteer: number | null = null;
                const resolvedMode: EnhancedMode = {
                    ...enhancedMode,
                    suppressUserEcho: true,
                };
                try {
                    const inputConsumer = providerInputConsumer;
                    if (!inputConsumer) {
                        return;
                    }
                    await liveSteerReplaySeedRetirement.drain();
                    const localIds = normalizeProviderPromptLocalIds([message.localId ?? null]);
                    const dispatchResolution = await resolveCodexQueuedPromptForDispatch({
                        sessionClient: session,
                        text,
                        localId: message.localId ?? null,
                        replaySeedAllowed: special.type === null,
                        didBootstrap: didReplaySeedBootstrap,
                        metadata: message.meta,
                        catalogs: codexDispatchCatalogReaders(),
                    });
                    didReplaySeedBootstrap = dispatchResolution.didBootstrap;
                    providerPromptText = dispatchResolution.text;
                    providerPromptMetadata = dispatchResolution.metadata;
                    permissionHandlerApplyGenerationForSteer = didChangePermissionMode
                        ? applyPermissionModeToActiveCodexPermissionHandler({
                            permissionMode: resolvedMode.permissionMode,
                            permissionModeUpdatedAt: resolvedMode.permissionModeUpdatedAt,
                        })
                        : null;
                    liveSteerReplaySeedRetirement.register(
                        localIds.length === 1 ? localIds[0] : null,
                        dispatchResolution.seedApplied
                            ? dispatchResolution.settleReplaySeedOnProviderAcceptance
                            : null,
                    );
                    const onProviderPromptAccepted = dispatchResolution.seedApplied
                        ? () => liveSteerReplaySeedRetirement.confirmProviderAccepted(localIds)
                        : null;
                    await dispatchProviderInputOrThrow(async () => {
                        await runtime.steerPrompt(providerPromptText, {
                            ...providerPromptIdentityOption(localIds),
                            metadata: providerPromptMetadata,
                            userMessageSeq,
                            ...(onProviderPromptAccepted ? { onProviderPromptAccepted } : {}),
                        });
                    });
                    if (onProviderPromptAccepted) {
                        await liveSteerReplaySeedRetirement.drain();
                    }
                } catch (error) {
                    const localIds = normalizeProviderPromptLocalIds([message.localId ?? null]);
                    if (didChangePermissionMode && permissionHandlerApplyGenerationForSteer !== null) {
                        restorePermissionModeForActiveCodexTurnIfUnchanged(permissionHandlerApplyGenerationForSteer, {
                            permissionMode: activeTurnPermissionModeBeforeMessage,
                            permissionModeUpdatedAt: activeTurnPermissionModeUpdatedAtBeforeMessage,
                        });
                    }
                    if (!isCodexAppServerNoActiveTurnToSteerError(error)) {
                        await blockProviderPromptDeliveryBeforeAcceptance({
                            localIds,
                            reason: resolveProviderPromptFailureDeliveryReason(error, true),
                            userMessageSeq,
                        });
                        return;
                    }
                    liveSteerReplaySeedRetirement.register(localIds.length === 1 ? localIds[0] : null, null);
                    if (isConditionalSteer) {
                        await blockProviderPromptDeliveryBeforeAcceptance({
                            localIds, reason: 'steering_unavailable', userMessageSeq, providerEffect: 'none',
                        });
                        return;
                    }
                    pushMessageToQueueWithSpecialCommands({
                        queue: messageQueue,
                        message: text,
                        text,
                        mode: resolvedMode,
                        providerPromptMeta: message.meta,
                        userMessageSeq,
                        userMessageLocalIds: localIds,
                        providerAcceptancePending: info?.providerAcceptancePending === true,
                        ...(pendingProviderAction ? { pendingProviderAction: 'send' as const, prioritize: true } : {}),
                        ...(info?.pendingRequestedAction ? { pendingRequestedAction: info.pendingRequestedAction } : {}),
                    });
                }
            })();
            return;
        }

        if (isConditionalSteer) {
            await blockProviderPromptDeliveryBeforeAcceptance({
                localIds: normalizeProviderPromptLocalIds([message.localId ?? null]),
                reason: 'steering_unavailable', userMessageSeq, providerEffect: 'none',
            });
            return;
        }
        pushMessageToQueueWithSpecialCommands({
            queue: messageQueue,
            message: text,
            text,
            mode: enhancedMode,
            providerPromptMeta: message.meta,
            userMessageSeq,
            userMessageLocalIds: normalizeProviderPromptLocalIds([message.localId ?? null]),
            providerAcceptancePending: info?.providerAcceptancePending === true,
            pendingProviderAction: pendingProviderAction === 'steer' ? 'send' : pendingProviderAction,
            ...(info?.pendingRequestedAction ? { pendingRequestedAction: info.pendingRequestedAction } : {}),
            prioritize: pendingProviderAction !== undefined,
        });
    });

    let thinking = false;
    let currentTaskId: string | null = null;
    for (const message of [localModeFallbackMessage, codexAcpFallbackToMcpMessage]) {
        if (!message) continue;
        session.sendSessionEvent({ type: 'message', message });
    }

    const keepAliveInterval = startSessionHeartbeatLoop({
        getThinking: () => thinking,
        getMode: () => codexSharedLocalControl?.resolveKeepAliveMode() ?? mode,
        keepAlive: (nextThinking, nextMode) => session.keepAlive(nextThinking, nextMode),
    });
    const turnAssistantPreviewTracker = createTurnAssistantPreviewTracker();
    let happierMcpServer: { url: string; stop: () => void } | null = null;
    let client: CodexMcpClient | null = null;
    let remoteTerminalUi: ReturnType<typeof createCodexRemoteTerminalUi> | null = null;
    let cleanupRunResourcesPromise: Promise<void> | null = null;
    const cleanupRunResourcesOnce = (): Promise<void> => {
        cleanupRunResourcesPromise ??= (async () => {
            firstInputLifetime.abort();
            quotaSnapshotDeliveryOutbox.clearSession(session.sessionId);
            await closeProviderInputAdmission();
            try {
                await cleanupCodexRunResources({
                session,
                reconnectionHandle,
                client,
                codexRuntime: getCodexRemoteRuntime(),
                stopHappierMcpServer: () => happierMcpServer?.stop(),
                unmountRemoteUi: async () => {
                    await remoteTerminalUi?.unmount();
                },
                keepAliveInterval,
                messageBuffer,
                logDebug: (message, error) => logger.debug(message, error),
                logActiveHandles,
                });
            } finally {
                await codexSharedLocalControl?.dispose();
                if (codexSharedAppServer) {
                    await removeCodexSharedControlEndpoint({
                        happyHomeDir: configuration.happyHomeDir,
                        sessionId: session.sessionId,
                        expectedEndpoint: codexSharedAppServer.endpoint,
                    });
                }
                await codexSharedAppServer?.dispose();
            }
        })();
        return cleanupRunResourcesPromise;
    };

    let resumeIdFromLocalControl: string | null = null;
    if (mode === 'local' && !useCodexSharedControl) {
        const localResult = await (localLauncherPromise ??
            codexLocalLauncher<EnhancedMode>({
                path: workspaceDirFromMetadata ?? requestedDirectory,
                api,
                session,
                messageQueue,
                permissionMode: initialPermissionMode,
                resumeId: resumeIdFromArgs,
                codexArgs: opts.codexArgs ?? [],
                configOverrides: codexConfigOverrides,
            }));
        if (localResult.type === 'exit') {
            await cleanupRunResourcesOnce();
            return;
        }

        resumeIdFromLocalControl = localResult.resumeId;
        mode = 'remote';
        session.keepAlive(thinking, mode);
    }

    const sendReady = (context?: ReadyNotificationTurnContext) => {
        const includeAssistantPreviewText =
            opts.accountSettingsContext?.settings?.notificationsSettingsV1?.readyIncludeMessageText !== false;
        sendReadyWithPushNotification({
            session,
            pushSender: api.push(),
            waitingForCommandLabel: 'Codex',
            logPrefix: '[Codex]',
            sessionTitle: getSessionNotificationTitle(session.getMetadataSnapshot.bind(session)),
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
    };

    // Debug helper: log active handles/requests if DEBUG is enabled
    function logActiveHandles(tag: string) {
        if (!process.env.DEBUG) return;
        const anyProc: any = process as any;
        const handles = typeof anyProc._getActiveHandles === 'function' ? anyProc._getActiveHandles() : [];
        const requests = typeof anyProc._getActiveRequests === 'function' ? anyProc._getActiveRequests() : [];
        logger.debug(`[codex][handles] ${tag}: handles=${handles.length} requests=${requests.length}`);
        try {
            const kinds = handles.map((h: any) => (h && h.constructor ? h.constructor.name : typeof h));
            logger.debug(`[codex][handles] kinds=${JSON.stringify(kinds)}`);
        } catch { }
    }

    //
    // Abort handling
    // IMPORTANT: There are two different operations:
    // 1. Abort (handleAbort): Stops the current inference/task but keeps the session alive
    //    - Used by the 'abort' RPC from mobile app
    //    - Similar to Claude Code's abort behavior
    //    - Allows continuing with new prompts after aborting
    // 2. Kill (handleKillSession): Terminates the entire process
    //    - Used by the 'killSession' RPC
    //    - Completely exits the CLI process
    //

    let abortController = new AbortController();
    let shouldExit = false;
    let storedSessionIdForResume: string | null = resumeIdFromLocalControl;
    let storedSessionIdFromLocalControl = Boolean(resumeIdFromLocalControl);
    if (typeof opts.resume === 'string' && opts.resume.trim()) {
        storedSessionIdForResume = opts.resume.trim();
        storedSessionIdFromLocalControl = false;
        logger.debug('[Codex] Resume requested via --resume:', storedSessionIdForResume);
    }
    // This is inert for ordinary --resume runs. Only a matching same-machine
    // handoff record clears the Codex projection until `thread/resume` has
    // accepted the requested id, and only the provider's typed mismatch can
    // invalidate that record.
    const trackedNativeReturn = resumeIdFromArgs
        ? await prepareAgentNativeReturnStrictResume({
            store: createLocalAgentNativeResumeRecordStore(),
            sessionId: session.sessionId,
            targetAgentId: 'codex',
            vendorResumeId: resumeIdFromArgs,
            updateMetadata: async (updater) => await session.updateMetadata((metadata) =>
                updater(metadata as Record<string, unknown>) as typeof metadata,
            ),
        })
        : null;
    const isTrackedNativeReturnResume = (resumeId: string): boolean =>
        trackedNativeReturn?.isTracked === true && resumeId === resumeIdFromArgs;
    const clearTrackedNativeReturnBeforeProviderOpen = async (resumeId: string): Promise<void> => {
        if (isTrackedNativeReturnResume(resumeId)) {
            await trackedNativeReturn?.clearBeforeProviderOpen();
        }
    };
    const invalidateTrackedNativeReturnOnMismatch = async (error: unknown): Promise<boolean> => {
        if (!isAgentNativeResumeIdentityMismatchError(error)) return false;
        await trackedNativeReturn?.invalidateOnMismatch();
        return true;
    };
    const createCodexResumeError = (message: string, cause: unknown): Error => {
        const error = new Error(message);
        error.name = 'CodexAcpResumeError';
        return isAgentNativeResumeIdentityMismatchError(cause)
            ? Object.assign(error, { happierNativeResumeIdentityMismatch: true })
            : error;
    };
    const failStrictCodexResume = async (message: string, cause: unknown): Promise<never> => {
        messageBuffer.addMessage(message, 'status');
        session.sendSessionEvent({ type: 'message', message, ...resolveFailedResumeNoticeAction(cause) });
        await surfacePrimarySessionRuntimeIssue({
            provider: 'codex',
            session,
            sessionSeq: session.getLastObservedMessageSeq(),
            cause: 'status_error',
            error: cause,
            allocateTurnWhenIdle: true,
        });
        throw createCodexResumeError(message, cause);
    };
    // Mirrors the shared prompt loop's `runtime.failTurn`: a prompt-loop failure that no Codex
    // runtime owner has settled (startup before any provider turn: missing CLI, client creation,
    // initialize) becomes one classified failed turn instead of a bare status line on an idle session.
    // Returns whether a classified failure now represents this error.
    const failUnsettledCodexTurn = async (error: unknown): Promise<boolean> => {
        if (useCodexAcp) {
            try {
                return (await codexAcpRuntime?.failTurn(error)) === true;
            } catch (failTurnError) {
                logger.debug('[CodexACP] Failed to surface prompt-loop failure as a failed turn (non-fatal)', failTurnError);
                return false;
            }
        }
        // The app-server runtime already ended this turn. Only a recorded failure carries the
        // error; an interrupted turn does not, so the prompt loop still reports it.
        const settlement = readCodexTurnFailureSettlement(error);
        if (settlement) return settlement === 'failed';
        const remoteRuntime = useCodexAppServer ? getCodexRemoteRuntime() : null;
        // A failed steer leaves the in-flight provider turn running; the runtime still owns that turn.
        if (remoteRuntime && (remoteRuntime.hasActiveProviderTurn?.() ?? remoteRuntime.isTurnInFlight())) return false;
        try {
            await surfacePrimarySessionRuntimeIssue({
                provider: 'codex',
                session,
                sessionSeq: session.getLastObservedMessageSeq(),
                cause: 'status_error',
                error,
                allocateTurnWhenIdle: true,
            });
            return true;
        } catch (surfaceError) {
            logger.debug('[Codex] Failed to surface prompt-loop failure as a failed turn (non-fatal)', surfaceError);
            return false;
        }
    };

	    if (codexAcpFallbackToMcpMessage && codexAcpFallbackToMcpMessage !== initialCodexAcpFallbackToMcpMessage) {
	        session.sendSessionEvent({ type: 'message', message: codexAcpFallbackToMcpMessage });
	        messageBuffer.addMessage(codexAcpFallbackToMcpMessage, 'status');
	    }
    const shouldLogAcpDebug = Boolean(process.env.DEBUG) || process.env.HAPPIER_E2E_PROVIDERS === '1';
    if (shouldLogAcpDebug) {
        logger.debug(`[Codex] Remote engine selected: ${useCodexAcp ? 'acp' : useCodexAppServer ? 'appServer' : 'mcp'}`);
    }
    // codexAcpRuntime is declared above to allow the onUserMessage binding to steer mid-turn.
    // Codex ACP `startOrLoad` (especially `loadSession`) can be slow and is not cancellable at the protocol
    // level today. Local-control switching and abort must still unblock immediately, so we race `startOrLoad`
    // awaits against this signal.
    let startOrLoadAbortController = new AbortController();

    /**
     * Handles aborting the current task/inference without exiting the process.
     * This is the equivalent of Claude Code's abort - it stops what's currently
     * happening but keeps the session alive for new prompts.
     */
    async function handleAbort() {
        logger.debug('[Codex] Abort requested - stopping current task');
        firstInputStop.abort();
        try {
            await permissionHandler.abortPendingRequestsAndFlush('Aborted by user');
            startOrLoadAbortController.abort();
            // Store the current session ID before aborting for potential resume
            if (useCodexAcp || useCodexAppServer) {
                const currentRemoteSessionId = getCodexRemoteResumeId();
                if (currentRemoteSessionId) {
                    storedSessionIdForResume = currentRemoteSessionId;
                    storedSessionIdFromLocalControl = false;
                    logger.debug('[CodexACP] Stored session for resume:', storedSessionIdForResume);
                }
            }

            if (useCodexAcp) {
                try {
                    await abortAcpRuntimeTurnIfNeeded(codexAcpRuntime);
                } catch (error) {
                    logger.debug('[CodexACP] Failed to cancel in-flight turn on abort (non-fatal)', error);
                }
            } else if (useCodexAppServer && codexAppServerRuntime) {
                try {
                    await codexAppServerRuntime.cancel();
                } catch (error) {
                    logger.debug('[CodexAppServer] Failed to cancel in-flight turn on abort (non-fatal)', error);
                }
            }

            abortController.abort();
            logger.debug('[Codex] Abort completed - session remains active');
        } catch (error) {
            logger.debug('[Codex] Error during abort:', error);
        } finally {
            abortController = new AbortController();
            startOrLoadAbortController = new AbortController();
        }
    }

    /**
     * Handles session termination and process exit.
     * This is called when the session needs to be completely killed (not just aborted).
     * Abort stops the current inference but keeps the session alive.
     * Kill terminates the entire process.
     */
    const terminationHandlers = registerRunnerTerminationHandlers({
        process,
        exit: (code) => process.exit(code),
        sessionExitReport: { sessionId: session.sessionId },
        onTerminationRequested: () => {
            session.beginRuntimeTermination?.();
            firstInputLifetime.abort();
            void closeProviderInputAdmission();
        },
        onTerminate: async (event, outcome) => {
            logger.debug('[Codex] Runner termination requested', {
                kind: event.kind,
                outcome,
                ...(event.kind === 'signal' ? { signal: event.signal } : {}),
                ...(event.kind === 'exit' ? { code: event.code } : {}),
                ...(event.kind === 'unhandledRejection'
                    ? {
                        reasonName: event.reason instanceof Error ? event.reason.name : typeof event.reason,
                        reasonMessage: formatErrorForUi(event.reason),
                    }
                    : {}),
                ...(event.kind === 'uncaughtException'
                    ? {
                        errorName: event.error instanceof Error ? event.error.name : typeof event.error,
                        errorMessage: formatErrorForUi(event.error),
                    }
                    : {}),
            });
            shouldExit = true;
            await handleAbort();
            // A terminated runtime leaves the Session inactive, never archived: archiving is a
            // user-intent action owned by setSessionArchivedState.

            try {
                await cleanupRunResourcesOnce();
            } catch (e) {
                logger.debug('[Codex] Cleanup failure during termination (non-fatal)', e);
            } finally {
                stopCaffeinate();
            }
        },
    });

    const handleKillSession = async () => {
        logger.debug('[Codex] Kill session requested - terminating process');
        terminationHandlers.requestTermination({ kind: 'killSession' });
        await terminationHandlers.whenTerminated;
    };

    bindStopHandler = (targetSession) => targetSession.rpcHandlerManager.registerHandler('abort', handleAbort);
    bindStopHandler(session);
    session.rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_ROLLBACK, async (raw: unknown) => {
        const parsed = SessionRollbackRpcParamsSchema.safeParse(raw);
        if (!parsed.success) {
            return { ok: false, errorCode: 'invalid_request', errorMessage: 'Invalid params' };
        }
        const runtime = getCodexRemoteRuntime();
        if (!runtime || useCodexAcp || !useCodexAppServer) {
            return {
                ok: false,
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
                errorMessage: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE,
            };
        }
        return await runtime.rollbackConversation(parsed.data);
    });

    registerKillSessionHandler(session.rpcHandlerManager, handleKillSession);

    //
    // Initialize Ink UI
    //

    const hasTTY = resolveHasTTY({
        stdoutIsTTY: process.stdout.isTTY,
        stdinIsTTY: process.stdin.isTTY,
        startedBy: opts.startedBy,
    });
    const remoteControlSurface = opts.startedBy === 'daemon'
        ? resolveRemoteModeControlSurface({
            stdoutIsTTY: process.stdout.isTTY,
            stdinIsTTY: process.stdin.isTTY,
            startedBy: opts.startedBy,
            terminalMode: opts.terminalRuntime?.mode ?? null,
        })
        : hasTTY
            ? 'ink'
            : 'none';
    let requestedSwitchToLocal = false;
    const createSwitchToLocalBarrier = (): { promise: Promise<void>; resolve: () => void } => {
        let resolve!: () => void;
        const promise = new Promise<void>((r) => {
            resolve = r;
        });
        return { promise, resolve };
    };
    let switchToLocalBarrier = createSwitchToLocalBarrier();

    const resolveLocalSwitchAvailability = async (): Promise<
        { ok: true } | { ok: false; reason: import('./localControl/localControlSupport').CodexLocalControlUnsupportedReason }
    > => {
        const support = await resolveLocalControlSupport({ includeAcpProbe: false });
        const gated = applyLocalControlLaunchGating({ startingMode: 'local', support });
        if (gated.mode === 'local') return { ok: true };
        return { ok: false, reason: gated.fallback?.reason ?? 'resume-disabled' };
    };

    const requestSwitchToLocal = async (): Promise<void> => {
        if (requestedSwitchToLocal) return;
        requestedSwitchToLocal = true;
        switchToLocalBarrier.resolve();
        startOrLoadAbortController.abort();
        await handleAbort();
    };

    const requestSwitchToLocalIfSupported = async (): Promise<boolean> => {
        return await requestCodexSwitchToLocal({
            queue: messageQueue,
            session,
            resolveLocalSwitchAvailability,
            requestSwitch: requestSwitchToLocal,
            formatSwitchDeniedMessage: (reason) => {
                const message = formatCodexLocalControlSwitchDeniedMessage(reason);
                messageBuffer.addMessage(message, 'status');
                return message;
            },
            formatError: formatErrorForUi,
        });
    };

    remoteTerminalUi = createCodexRemoteTerminalUi({
        messageBuffer,
        logPath: process.env.DEBUG ? logger.getLogPath() : undefined,
        hasTTY,
        surface: remoteControlSurface,
        stdin: process.stdin,
        onExit: async () => {
            logger.debug('[codex]: Exiting agent via Ctrl-C');
            shouldExit = true;
            firstInputLifetime.abort();
            await handleAbort();
        },
        onSwitchToLocal: async () => {
            if (codexSharedLocalControl) {
                await codexSharedLocalControl.switchToLocal();
            } else {
                await requestSwitchToLocalIfSupported();
            }
        },
    });

    for (const message of [localModeFallbackMessage, codexAcpFallbackToMcpMessage]) {
        if (!message) continue;
        messageBuffer.addMessage(message, 'status');
    }

    const localRemoteSwitchController = useCodexSharedControl ? null : createLocalRemoteModeController({
        session,
        getThinking: () => thinking,
        resolveLocalSwitchAvailability,
        requestSwitchToLocalIfSupported,
        mountRemoteUi: () => remoteTerminalUi!.mount(),
        unmountRemoteUi: () => remoteTerminalUi!.unmount(),
        setRemoteUiAllowsSwitchToLocal: (allowed) => remoteTerminalUi!.setAllowSwitchToLocal(allowed),
    });

    // Register the remote switch handler before any remote-mode awaits so a session that becomes
    // externally visible during startup can still fail closed instead of returning "method not available".
    localRemoteSwitchController?.registerRemoteSwitchHandler();

    //
    // Start Context 
    //

    // Codex ACP session resume intentionally skips a separate capabilities probe.
    // The probe requires spawning an ACP agent and waiting for initialize, which can be slower than
    // just attempting `loadSession` directly (and it duplicates work the runtime must do anyway).
    //
    // We still fail closed: if a resume id is provided and Codex ACP cannot load it, the subsequent
    // session load attempt will throw and we will not silently start a new session.

    // Start Happier MCP server (HTTP) and prepare STDIO bridge config for Codex
    const directory = workspaceDirFromMetadata ?? requestedDirectory;
    const codexProviderProcessEnv = withCurrentHappierSessionId(process.env, session.sessionId);
    let mcpServers: Awaited<ReturnType<typeof resolveRunnerMcpServers>>['mcpServers'] = {};
    let codexAppServerProcessEnv = codexProviderProcessEnv;
    let codexAppServerConfigOverrides: string[] = [];
    const mcpSession = applyRunnerMcpSessionContext(session, {
        getPermissionMode: () => currentPermissionMode ?? initialPermissionMode,
        getBackendTarget: () => ({ kind: 'builtInAgent', agentId: 'codex' }),
        getCurrentSessionLocation: () => ({
            path: directory,
            host: initialMachineMetadata.host,
            machineId,
        }),
    });
    const happierBridge = await resolveRunnerMcpServers({
        session: mcpSession,
        credentials: opts.credentials,
        accountSettings: loadedAccountSettings,
        machineId,
        directory,
        sessionMetadata: mcpSession.getMetadataSnapshot?.() ?? null,
        commandMode: 'current-process',
    });
    happierMcpServer = happierBridge.happierMcpServer;
    mcpServers = happierBridge.mcpServers;
    if (useCodexAppServer) {
        codexAppServerConfigOverrides = buildCodexAppServerConfigOverrides(mcpServers, {
            codexArgs: appendCodexCliConfigOverridesArgs(
                { command: 'codex', args: opts.codexArgs ?? [] },
                codexConfigOverrides,
            ).args,
            happierSessionId: codexProviderProcessEnv.HAPPIER_SESSION_ID,
            happierMcpToolCallTimeoutMs: configuration.codexHappierMcpToolCallTimeoutMs,
            processEnv: codexAppServerProcessEnv,
        });
    }
    const resolveFreshSessionSystemPrompt = async (baseOverride?: string | null): Promise<string> =>
        await resolveEffectiveCodingPromptText({
            credentials: opts.credentials,
            settings: opts.accountSettingsContext?.settings ?? null,
            profileId: session.getMetadataSnapshot()?.profileId ?? null,
            sessionMetadata: session.getMetadataSnapshot(),
            baseOverride,
            executionRunsFeatureEnabled: resolveCliFeatureDecision({
                featureId: 'execution.runs',
                env: process.env,
            }).state === 'enabled',
            providerId: 'codex',
            cache: promptArtifactBodyCache,
        });

    if (!useCodexAcp && !useCodexAppServer) {
        const codexMcpServer = await resolveCodexMcpServerSpawn();
        const { CodexMcpClient: CodexMcpClientClass } = await import('./codexMcpClient');
        client = new CodexMcpClientClass({
            mode: codexMcpServer.mode,
            command: codexMcpServer.command,
            env: codexProviderProcessEnv,
            onProviderTurnEvent: () => session.sessionTurnLifecycle?.observeProviderTurnEvent(),
        });
    }

            // NOTE: Codex resume support varies by build; forks may seed `codex-reply` with a stored session id.
            permissionHandler = createCodexPermissionHandler({
                session,
                pushSender: api.push(),
                getAccountSettings: () => opts.accountSettingsContext?.settings ?? null,
                getAccountSettingsSecretsReadKeys: () => opts.accountSettingsContext?.settingsSecretsReadKeys ?? [],
                onAbortRequested: handleAbort,
                toolTrace: { protocol: useCodexAcp ? 'acp' : 'codex', provider: 'codex' },
                triggerAbortCallbackOnAbortDecision: useCodexAcp,
            });
            applyPermissionModeToActiveCodexPermissionHandler({
                permissionMode: currentPermissionMode ?? initialPermissionMode,
                permissionModeUpdatedAt: currentPermissionModeUpdatedAt,
            });
    const diffProcessor = new DiffProcessor((message) => {
        // Callback to send messages directly from the processor
        session.sendCodexMessage(message);
    });
    if (client) client.setPermissionHandler(permissionHandler);

    const forwardCodexStatusToUi = (messageText: string): void => {
        forwardCodexStatusToUiShared({
            messageBuffer,
            session,
            messageText,
        });
    };

    const forwardCodexErrorToUi = (errorText: string): void => {
        forwardCodexErrorToUiShared({
            messageBuffer,
            session,
            errorText,
        });
    };

    const lastCodexThreadIdPublished: { value: string | null } = { value: null };

    const publishCodexThreadIdToMetadata = () => {
        const publishedBackendMode: CodexBackendMode = useCodexAcp
            ? 'acp'
            : useCodexAppServer
                ? 'appServer'
                : 'mcp';
        void publishCodexSessionIdMetadata({
            session,
            getCodexThreadId: () => (client ? client.getSessionId() : (getCodexRemoteRuntime()?.getSessionId() ?? null)),
            backendMode: publishedBackendMode,
            transcriptStorage: process.env.HAPPIER_TRANSCRIPT_STORAGE === 'direct' ? 'direct' : 'persisted',
            codexHome: process.env.CODEX_HOME ?? null,
            activeServerDir: configuration.activeServerDir,
            processEnv: process.env,
            lastPublished: lastCodexThreadIdPublished,
        }).catch(() => undefined);
    };

    const readAttachedCodexAppServerThreadId = (): string | null => {
        const metadata = session.getMetadataSnapshot() as Record<string, unknown> | null;
        if (resolveCodexSessionBackendMode({ metadata }) !== 'appServer') {
            return null;
        }
        return resolveVendorResumeIdFromSessionMetadata('codex', metadata);
    };

    const inputConsumer = createSessionProviderInputConsumer<EnhancedMode, string>({
        messageQueue,
        session: createCodexInputConsumerSession(),
        resolveActiveTurnSteerability: resolvePendingForegroundSteerability,
        resolvePendingQueueDeliveryTiming: () => resolveSessionPendingQueueDeliveryTiming(
            getActiveAccountSettingsSnapshot()?.settings
            ?? opts.accountSettingsContext?.settings
            ?? null,
        ),
        onMetadataUpdate: () => syncOverridesFromMetadata(),
    });
    providerInputConsumer = inputConsumer;
    if (providerInputAdmissionClosed) {
        providerInputDispatchDrain = inputConsumer.closeProviderInputAdmissionAndWaitForDispatches();
    }

    const reportRuntimeAuthFailure = async (
        classification: ConnectedServiceRuntimeFailureClassification,
        failure?: Readonly<{ error: unknown }>,
    ) => {
        const report = await reportConnectedServiceRuntimeAuthFailureToDaemon({
            sessionId: session.sessionId,
            switchesThisTurn: 0,
            classification,
            logPrefix: '[Codex]',
        });
        let emitted = projectConnectedServiceRuntimeAuthRecoveryReport({
            report,
            classification,
            addStatusMessage: (message) => {
                messageBuffer.addMessage(message, 'status');
            },
            sendGenericStatusMessage: (message) => {
                session.sendSessionEvent({ type: 'message', message });
            },
            commitTypedProjection: (projection) => {
                if (projection.transcriptEvent) {
                    session.sendSessionEvent(projection.transcriptEvent);
                    return true;
                }
                return false;
            },
        }).emitted;
        if (!emitted && failure) {
            const message = `Codex process error: ${formatErrorForUi(failure.error)}`;
            messageBuffer.addMessage(message, 'status');
            session.sendSessionEvent({ type: 'message', message });
            emitted = true;
        }
        return { report, emitted };
    };

    if (useCodexAcp) {
        codexAcpRuntime = createCodexAcpRuntime({
            directory,
            reasoningSummary,
            processEnv: codexProviderProcessEnv,
            session: currentSessionView,
            messageBuffer,
            mcpServers,
            permissionHandler,
            permissionMode: initialPermissionMode,
            getPermissionMode: () => currentPermissionMode ?? initialPermissionMode,
            onThinkingChange: (value) => { thinking = value; },
            providerInputConsumer: inputConsumer as SessionProviderInputConsumer<unknown, unknown>,
            onTurnFailure: createCodexRuntimeAuthFailureTurnHook(async (classification, error) => {
                await reportRuntimeAuthFailure(classification, { error });
            }),
        });
        try {
            publishInFlightSteerCapability({ session, runtime: codexAcpRuntime });
        } catch (e) {
            logger.debug('[codex] Failed to publish in-flight steer capability (non-fatal)', e);
        }
    } else if (useCodexAppServer) {
        if (useCodexSharedControl) {
            codexSharedAppServer = await createCodexSharedAppServer({
                directory,
                processEnv: codexAppServerProcessEnv,
                configOverrides: codexAppServerConfigOverrides,
            });
            await writeCodexSharedControlEndpoint({
                happyHomeDir: configuration.happyHomeDir,
                sessionId: session.sessionId,
                endpoint: codexSharedAppServer.endpoint,
            });
        }
        const initialConnectedServiceRuntimeIdentity = resolveCodexInitialConnectedServiceRuntimeIdentity(codexAppServerProcessEnv, session);
        codexAppServerRuntime = createCodexAppServerRuntime({
            directory,
            reasoningSummary,
            activeServerDir: configuration.activeServerDir,
            daemonStatePath: configuration.daemonStateFile,
            processEnv: codexAppServerProcessEnv,
            configOverrides: codexAppServerConfigOverrides,
            ...(useCodexAppServerDaemonProxy
                ? {
                    createClient: async () => {
                        const daemonProxyClient = await createCodexAppServerDaemonProxyClient({
                            cwd: directory,
                            processEnv: codexAppServerProcessEnv,
                        });
                        daemonProxyClient.onExit(() => {
                            terminationHandlers.requestTermination({ kind: 'exit', code: 0 });
                        });
                        return daemonProxyClient;
                    },
                }
                : codexSharedAppServer
                    ? { createClient: codexSharedAppServer.createClient }
                    : {}),
            initialConnectedServiceRuntimeIdentity,
            initializeChatGptAuthTokens: !useCodexAppServerDaemonProxy,
            session: currentSessionView,
            transcriptSession: createCurrentSessionTranscriptPort(() => session),
            onThinkingChange: (value) => { thinking = value; },
            permissionHandler,
            getPermissionMode: () => runtimePermissionModeRef.current,
            pendingQueue: {
                drainPending: (drainOpts) => inputConsumer.drainPending(drainOpts),
                pumpPendingWhileActive: (pumpOpts) => inputConsumer.pumpPendingWhileActive(pumpOpts),
                drainAfterStartOrLoad: true,
            },
            onInFlightSteerAvailabilityChange: () => {
                const runtime = codexAppServerRuntime;
                if (!runtime) return;
                publishInFlightSteerCapability({ session, runtime });
            },
            onRateLimitSnapshot: async (rawSnapshot, context) => {
                await reportCodexRateLimitSnapshotToDaemon({
                    env: codexAppServerProcessEnv,
                    session,
                    sessionId: session.sessionId,
                    rawSnapshot,
                    appliedIdentity: context?.appliedIdentity ?? null,
                    activeAccountId: context?.activeAccountId ?? null,
                    accountLabel: context?.accountLabel ?? null,
                    rawResetCredits: context?.rawResetCredits ?? null,
                    ...(context?.policyDisposition ? { policyDisposition: context.policyDisposition } : {}),
                    deliveryOutbox: quotaSnapshotDeliveryOutbox,
                });
            },
            onUsageLimitGroupRecovery: async ({ classification }) => {
                return (await reportRuntimeAuthFailure(classification)).report;
            },
            onConnectedServiceAuthGenerationApplied: ({ selection }) => {
                const previousSelection = liveAppliedCodexRefreshSelection;
                liveAppliedCodexRefreshSelection = selection.kind === 'group'
                    ? {
                        kind: 'group',
                        serviceId: 'openai-codex',
                        groupId: selection.groupId,
                        activeProfileId: selection.activeProfileId,
                        fallbackProfileId: selection.fallbackProfileId ?? selection.activeProfileId,
                        generation: selection.generation,
                    }
                    : selection;
                return () => {
                    liveAppliedCodexRefreshSelection = previousSelection;
                };
            },
            onChatGptAuthTokensRefresh: async (requestParams) => {
                const resolvedRefreshSelection = resolveOpenAiCodexDaemonRefreshSelection(codexAppServerProcessEnv, session);
                const refreshSelection = liveAppliedCodexRefreshSelection
                    ? {
                        selection: liveAppliedCodexRefreshSelection,
                        recoveryGroupId: liveAppliedCodexRefreshSelection.kind === 'group'
                            ? liveAppliedCodexRefreshSelection.groupId
                            : resolvedRefreshSelection?.recoveryGroupId ?? null,
                    }
                    : resolvedRefreshSelection;
                if (!refreshSelection) {
                    throw new Error('connected_service_chatgpt_refresh_selection_unavailable');
                }
                try {
                    return await refreshDaemonOpenAiCodexChatGptAuthTokensForBridge({
                        sessionId: session.sessionId,
                        selection: refreshSelection.selection,
                        chatgptPlanType: readChatGptPlanType(requestParams),
                    });
                } catch (error) {
                    const classification = createOpenAiCodexBridgeRefreshFailureClassification(
                        refreshSelection,
                        error && typeof error === 'object' ? error as Readonly<{
                            errorCode?: string;
                            credentialHealthStatus?: string;
                        }> : undefined,
                    );
                    await reportRuntimeAuthFailure(classification);
                    throw attachRuntimeAuthClassificationToError(error, classification);
                }
            },
            ...(codexAppServerProcessEnv.HAPPIER_TRANSCRIPT_STORAGE === 'direct'
                ? {}
                : {
                    sessionMedia: createAgentSessionMediaPersister({
                        workingDirectory: directory,
                        sessionId: session.sessionId,
                        accessPolicy: createSessionMediaAccessPolicy({
                            workingDirectory: directory,
                            providerMediaRoots: [resolveConfiguredCodexHome(codexAppServerProcessEnv)],
                        }),
                    }),
                }),
            ...(opts.credentials
                ? {

                }
                : {}),
        });
        codexAppServerRuntime.setOnPromptAcceptedByProvider?.(({ localIds, providerTurnId, appliedModelId }) => {
            const normalizedLocalIds = normalizeProviderPromptLocalIds(localIds ?? []);
            const armedSeedRetirement = armedAppServerReplaySeedRetirement;
            if (armedSeedRetirement && normalizedLocalIds.some((id) => armedSeedRetirement.localIds.includes(id))) {
                armedAppServerReplaySeedRetirement = null;
                armedSeedRetirement.retire();
            }
            const publishedExactOutcome = codexAppServerProviderInputOutcomes?.observeAccepted({
                localIds: normalizedLocalIds,
                providerTurnId,
                appliedModelId,
            }) === true;
            if (!publishedExactOutcome) {
                logger.debug('[codex-app-server] ignored provider acceptance without one exact Queue localId outcome binding', {
                    localIdCount: normalizedLocalIds.length,
                    providerTurnId,
                });
            }
        });
        codexAppServerRuntime.setOnUndeliverablePrompts?.((prompts) => {
            for (const prompt of prompts) {
                const localIds = normalizeProviderPromptLocalIds(prompt.localIds ?? []);
                if (localIds.length !== 1) {
                    logger.debug('[codex-app-server] ignored undeliverable prompt without one exact Pending localId', {
                        localIdCount: localIds.length,
                        userMessageSeq: prompt.userMessageSeq,
                    });
                    continue;
                }
                void blockProviderPromptDeliveryBeforeAcceptance({
                    localIds,
                    reason: 'provider_rejected_before_acceptance',
                    userMessageSeq: prompt.userMessageSeq,
                });
            }
        });
        session.setSessionRuntimeControls?.(codexAppServerRuntime);
        if (!storedSessionIdForResume?.trim() && !readAttachedCodexAppServerThreadId()) {
            codexAppServerDaemonReportReadiness.resolve?.();
            codexAppServerDaemonReportReadiness.resolve = null;
        }
        try {
            publishInFlightSteerCapability({ session, runtime: codexAppServerRuntime });
        } catch (e) {
            logger.debug('[codex] Failed to publish in-flight steer capability (non-fatal)', e);
        }
    }

    await initializedSession.commitPendingFirstInputAfterRuntimeReady?.(
        firstInputLifetime.signal, { stopSignal: firstInputStop.signal },
    ).catch((error) => {
        if (!firstInputLifetime.signal.aborted && !session.hasRuntimeTerminationStarted?.()) throw error;
        logger.warnFile('[codex] first input commit stopped by runner shutdown', serializeAxiosErrorForLog(error));
    });
    if (session.hasRuntimeTerminationStarted?.()) return;

    const callbackMetadata = session.getMetadataSnapshot?.();
    if ((!useCodexAppServer || startedInLocalMode) && callbackMetadata && session.sessionId?.trim()) {
        void reportSessionToDaemonIfRunning({
            sessionId: session.sessionId,
            metadata: {
                ...callbackMetadata,
                connectedServiceAccessTokenRefreshV1: {
                    v: 1,
                    mode: useCodexAppServer ? 'daemon_callback' : 'unavailable',
                    serviceIds: ['openai-codex'],
                },
            },
        }).catch((error) => {
            logger.debug('[codex] Failed to report OAuth refresh callback capability (non-fatal)', error);
        });
    }

    if (client) {
        const requestUserInputBridge = createCodexRequestUserInputBridge({
            permissionHandler,
            continueSession: async (prompt) => {
                await client.continueSession(prompt);
            },
            logger,
        });

        const handleMcpMessage = createCodexMcpMessageHandler({
            logger,
            session: currentSessionView,
            messageBuffer,
            sendReady,
            publishCodexThreadIdToMetadata,
            diffProcessor,
            getCurrentTaskId: () => currentTaskId,
            setCurrentTaskId: (next) => {
                currentTaskId = next;
            },
            getThinking: () => thinking,
            setThinking: (next) => {
                thinking = next;
            },
            turnAssistantPreviewTracker,
        });
        client.setHandler((msg) => {
            handleMcpMessage(msg);
            void requestUserInputBridge.onCodexEvent(msg);
        });
    }

    let first = true;
    let wasCreated = false;
    let sharedThreadNeedsSystemPrompt = false;

	    try {
	            let pending: MessageBatch<EnhancedMode, string> | null = null;

	        const codexRemoteRuntimeForSync = getCodexRemoteRuntime();
	        const modelSync =
	            codexRemoteRuntimeForSync
	                ? createModelOverrideSynchronizer({
	                      session: { getMetadataSnapshot: () => session.getMetadataSnapshot() },
	                      runtime: { setSessionModel: (modelId) => codexRemoteRuntimeForSync.setSessionModel(modelId) },
	                      isStarted: () => wasCreated,
	                  })
	                : null;
	        const sessionModeSync =
	            codexRemoteRuntimeForSync
	                ? createSessionModeOverrideSynchronizer({
	                      session: { getMetadataSnapshot: () => session.getMetadataSnapshot() },
	                      runtime: { setSessionMode: (modeId) => codexRemoteRuntimeForSync.setSessionMode(modeId) },
	                      isStarted: () => wasCreated,
	                  })
	                : null;
	        const configOptionSync =
	            codexRemoteRuntimeForSync
	                ? createSessionConfigOptionOverrideSynchronizer({
	                      session: { getMetadataSnapshot: () => session.getMetadataSnapshot() },
	                      runtime: { setSessionConfigOption: (configId, valueId) => codexRemoteRuntimeForSync.setSessionConfigOption(configId, valueId) },
	                      isStarted: () => wasCreated,
	                  })
	                : null;

            const seedCodexAppServerOverridesBeforeStartOrLoad = async (): Promise<void> => {
                if (!useCodexAppServer || wasCreated) {
                    return;
                }
                const codexRuntime = getCodexRemoteRuntime();
                if (!codexRuntime) {
                    return;
                }
                await seedCodexAppServerPendingSessionOverrides({
                    metadata: session.getMetadataSnapshot(),
                    runtime: codexRuntime,
                });
            };

	        runtimeOverridesSync = await initializeRuntimeOverridesSynchronizer({
	            explicitPermissionMode: typeof explicitPermissionMode === 'string'
	                ? normalizePermissionModeToIntent(explicitPermissionMode) ?? undefined
	                : undefined,
	            sessionKind:
	                typeof opts.existingSessionId === 'string' && opts.existingSessionId.trim()
	                    ? 'attach'
	                    : typeof opts.resume === 'string' && opts.resume.trim()
	                      ? 'resume'
	                      : 'fresh',
	            take: configuration.startupPermissionSeedTranscriptTake,
	            session: {
	                getMetadataSnapshot: () => session.getMetadataSnapshot(),
	                fetchLatestUserPermissionIntentFromTranscript: (args) => session.fetchLatestUserPermissionIntentFromTranscript(args),
	            },
	            permissionMode: runtimePermissionModeRef,
	            modelOverride: runtimeModelOverrideRef,
		            onPermissionModeApplied: () => {
		                currentPermissionMode = runtimePermissionModeRef.current;
		                currentPermissionModeUpdatedAt = runtimePermissionModeRef.updatedAt;
		                initialPermissionMode = runtimePermissionModeRef.current;
		                initialPermissionModeUpdatedAt = runtimePermissionModeRef.updatedAt;
                        persistStartupOverridesCache();
			                applyPermissionModeToActiveCodexPermissionHandler({
			                    permissionMode: runtimePermissionModeRef.current,
			                    permissionModeUpdatedAt: runtimePermissionModeRef.updatedAt,
			                });
	                if (useCodexAcp && codexAcpRuntime) {
	                    void syncCodexAcpSessionModeFromPermissionMode({
	                        runtime: codexAcpRuntime,
	                        permissionMode: runtimePermissionModeRef.current,
	                        metadata: session.getMetadataSnapshot(),
	                    }).catch((e) => {
	                        logger.debug('[CodexACP] Failed to sync session mode from metadata (non-fatal)', e);
	                    });
	                }
		                logger.debug(`[Codex] Permission mode updated from sync to: ${runtimePermissionModeRef.current}`);
		            },
		            onModelOverrideApplied: () => {
		                currentModelId = runtimeModelOverrideRef.current;
		                currentModelUpdatedAt = runtimeModelOverrideRef.updatedAt;
		                initialModelId = runtimeModelOverrideRef.current;
		                initialModelUpdatedAt = runtimeModelOverrideRef.updatedAt;
                        persistStartupOverridesCache();
		                logger.debug(
		                    `[Codex] Model override updated from sync to: ${runtimeModelOverrideRef.current ?? 'default'}`,
		                );
		            },
		        });

	        syncOverridesFromMetadata = (): void => {
	            runtimeOverridesSync?.syncFromMetadata();
	            sessionModeSync?.syncFromMetadata();
	            configOptionSync?.syncFromMetadata();
	            modelSync?.syncFromMetadata();
	        };
	        
	        // Attach flows (and next_prompt apply timing) can result in a stable metadata snapshot
	        // that never changes during this process lifetime. Ensure we adopt the latest persisted
	        // permissionMode immediately, so local-control switches spawn Codex with the correct
	        // sandbox/approval policy even before the next user message.
		        syncOverridesFromMetadata();
                persistStartupOverridesCache();
		        void runtimeOverridesSync.seedFromSession().catch(() => {
		            // Best-effort only.
		        });

	        // Keep metadata-driven overrides current even mid-turn. `waitForMetadataUpdate()` is
	        // responsible for ensuring user-scoped broadcasts are observed (via userSocket), so
	        // we run a lightweight watcher loop in the background.
	        void runMetadataOverridesWatcherLoop({
	            shouldExit: () => shouldExit,
	            getAbortSignal: () => abortController.signal,
	            waitForMetadataUpdate: (signal) => session.waitForMetadataUpdate(signal),
	            onUpdate: () => {
	                syncOverridesFromMetadata();
	            },
	        });

        let sharedLocalControlStarted = false;
        if (useCodexSharedControl) {
            if (!codexSharedAppServer || !codexAppServerRuntime) {
                throw new Error('Codex shared local control requires an initialized shared app-server runtime');
            }
            codexSharedLocalControl = createCodexSharedLocalControl({
                startingMode: startedInLocalMode ? 'local' : 'remote',
                getSession: () => session,
                getSessionId: async () => {
                    if (!wasCreated) {
                        if (storedSessionIdForResume) return null;
                        await seedCodexAppServerOverridesBeforeStartOrLoad();
                        await codexAppServerRuntime!.startOrLoad({
                            ...consumeInitialGoalForStartOrLoad(),
                        });
                        wasCreated = true;
                        sharedThreadNeedsSystemPrompt = true;
                        await codexAppServerRuntime!.prepareThreadForCliAttach();
                        await sessionModeSync?.flushPendingAfterStart();
                        await configOptionSync?.flushPendingAfterStart();
                        await modelSync?.flushPendingAfterStart();
                        codexAppServerDaemonReportReadiness.resolve?.();
                        codexAppServerDaemonReportReadiness.resolve = null;
                    }
                    return await codexAppServerRuntime!.prepareThreadForCliAttach();
                },
                directory,
                endpoint: codexSharedAppServer.endpoint,
                processEnv: codexAppServerProcessEnv,
                terminalRuntime: opts.terminalRuntime,
                mountRemoteUi: () => remoteTerminalUi!.mount(),
                unmountRemoteUi: () => remoteTerminalUi!.unmount(),
            });
            // Shared attachment changes only the visible control surface. Happier retains the
            // app-server connection and remains writable while the TUI is attached.
            mode = 'remote';
        }

        while (!shouldExit) {
            if (mode === 'local' && !useCodexSharedControl) {
                await localRemoteSwitchController!.publishModeState('local');
                const localPass = await runCodexLocalModePass<EnhancedMode>({
                    session,
                    messageQueue,
                    workspaceDir: workspaceDirFromMetadata ?? requestedDirectory,
                    api,
                    permissionMode: currentPermissionMode ?? initialPermissionMode,
                    resumeId: storedSessionIdForResume,
                    codexArgs: opts.codexArgs ?? [],
                    configOverrides: codexConfigOverrides,
                    formatError: formatErrorForUi,
                    launchLocal: codexLocalLauncher,
                });

                if (localPass.type === 'exit') {
                    shouldExit = true;
                    break;
                }

                storedSessionIdForResume = localPass.resumeId;
                storedSessionIdFromLocalControl = true;
                mode = 'remote';
                continue;
            }

            if (!useCodexSharedControl) {
                await localRemoteSwitchController!.publishModeState('remote');
            }
            requestedSwitchToLocal = false;
            startOrLoadAbortController = new AbortController();
            switchToLocalBarrier = createSwitchToLocalBarrier();

            // For strict resume flows, start (or load) the Codex ACP session eagerly. Otherwise, remote mode
            // can remain idle (and even switch back to local) without spawning the Codex backend until the
            // first prompt is processed.
            if ((useCodexAcp || useCodexAppServer) && !wasCreated) {
                const codexRuntime = getCodexRemoteRuntime();
                if (!codexRuntime) {
                    throw new Error('Codex remote runtime was not initialized');
                }

                const resumeId = storedSessionIdForResume?.trim();
                const isStrictExplicit = Boolean(strictResumeIdForRun && resumeId && resumeId === strictResumeIdForRun);
                const isStrictLocalControl = storedSessionIdFromLocalControl === true && Boolean(resumeId);

                if (resumeId && (useCodexAppServer || isStrictExplicit || isStrictLocalControl)) {
                    messageBuffer.addMessage('Resuming previous context…', 'status');
                    const resumeSignal = startOrLoadAbortController.signal;
                    await clearTrackedNativeReturnBeforeProviderOpen(resumeId);
                    await seedCodexAppServerOverridesBeforeStartOrLoad();
                    const startOrLoadPromise = Promise.resolve(codexRuntime.startOrLoad({
                        resumeId,
                        strictNativeResumeIdentity: isTrackedNativeReturnResume(resumeId),
                        // Avoid importing ACP replay history into Happier on resume; Happier transcript is the source of truth.
                        importHistory: false,
                        ...consumeInitialGoalForStartOrLoad(),
                    })).then(() => undefined);
                    let resumeAborted = false;
                    try {
                        await awaitWithAbortSignal(
                            startOrLoadPromise,
                            resumeSignal,
                            createSwitchToLocalAbortPromise({
                                barrier: switchToLocalBarrier.promise,
                                createAbortError: () => makeAbortError('Switched to local'),
                            }),
                        );
                    } catch (e) {
                        if (isAbortError(e) || resumeSignal.aborted) {
                            resumeAborted = true;
                            // Ensure any late rejection from the in-flight resume attempt is handled.
                            void startOrLoadPromise.catch(() => undefined);
                        } else {
                            await invalidateTrackedNativeReturnOnMismatch(e);
                            const message = formatCodexResumeFailure({
                                backendLabel: remoteResumeBackendLabel,
                                resumeId,
                                cause: e,
                                localToRemote: isStrictLocalControl,
                            });
                            await failStrictCodexResume(message, e);
                        }
                    }

                        if (!resumeAborted) {
                            if (strictResumeIdForRun && resumeId === strictResumeIdForRun) {
                                strictResumeIdForRun = null;
                            }
                        storedSessionIdForResume = nextStoredSessionIdForResumeAfterAttempt(storedSessionIdForResume, {
                            attempted: true,
                            success: true,
                        });
                        storedSessionIdFromLocalControl = false;

                        codexAppServerDaemonReportReadiness.resolve?.();
                        codexAppServerDaemonReportReadiness.resolve = null;

                        if (useCodexAcp) {
                            try {
                                await syncCodexAcpSessionModeFromPermissionMode({
                                    runtime: codexAcpRuntime!,
                                    permissionMode: currentPermissionMode ?? initialPermissionMode,
                                    metadata: session.getMetadataSnapshot(),
                                });
                            } catch (e) {
                                logger.debug('[CodexACP] Failed to sync session mode after startOrLoad (non-fatal)', e);
                            }
                        }

	                        wasCreated = true;
	                        first = false;
	                        await sessionModeSync?.flushPendingAfterStart();
	                        await configOptionSync?.flushPendingAfterStart();
	                        await modelSync?.flushPendingAfterStart();
	                    }
                } else if (useCodexAppServer) {
                    const existingAppServerSessionId = readAttachedCodexAppServerThreadId();
                    if (existingAppServerSessionId) {
                        const startSignal = startOrLoadAbortController.signal;
                        await seedCodexAppServerOverridesBeforeStartOrLoad();
                        const startOrLoadPromise = Promise.resolve(codexRuntime.startOrLoad({
                            existingSessionId: existingAppServerSessionId,
                            importHistory: false,
                            ...consumeInitialGoalForStartOrLoad(),
                        })).then(() => undefined);
                        try {
                            await awaitWithAbortSignal(
                                startOrLoadPromise,
                                startSignal,
                                createSwitchToLocalAbortPromise({
                                    barrier: switchToLocalBarrier.promise,
                                    createAbortError: () => makeAbortError('Switched to local'),
                                }),
                            );
                        } catch (e) {
                            if (isAbortError(e) || startSignal.aborted) {
                                void startOrLoadPromise.catch(() => undefined);
                                continue;
                            }
                            throw e;
                        }
                        wasCreated = true;
                        first = false;
                        codexAppServerDaemonReportReadiness.resolve?.();
                        codexAppServerDaemonReportReadiness.resolve = null;
                        await sessionModeSync?.flushPendingAfterStart();
                        await configOptionSync?.flushPendingAfterStart();
                        await modelSync?.flushPendingAfterStart();
                    }
                }
            }

            if (codexSharedLocalControl && !sharedLocalControlStarted) {
                sharedLocalControlStarted = true;
                await codexSharedLocalControl.onAfterStart();
            }

        while (!shouldExit && !requestedSwitchToLocal) {
            logActiveHandles('loop-top');
            // Get next batch; respect mode boundaries like Claude
            let message: MessageBatch<EnhancedMode, string> | null = pending;
                pending = null;
                if (!message) {
                    // Capture the current signal to distinguish idle-abort from queue close
                    const waitSignal = abortController.signal;
                        const batch = await inputConsumer.waitForNextInput({ abortSignal: waitSignal });
                    if (!batch) {
                        // If wait was aborted (e.g., remote abort with no active inference), ignore and continue
                        if (waitSignal.aborted && !shouldExit) {
                            logger.debug('[codex]: Wait aborted while idle; ignoring and continuing');
                            continue;
                    }
                    logger.debug(`[codex]: batch=${!!batch}, shouldExit=${shouldExit}`);
                    break;
                }
                message = batch;
                if (shouldLogAcpDebug) {
                    logger.debug('[codex] input consumer returned batch');
                }
            }

            // Defensive check for TS narrowing
            if (!message) {
                break;
            }

                if (!message.mode.suppressUserEcho) {
                    messageBuffer.addMessage(message.message, 'user');
                }
                applyPermissionModeToActiveCodexPermissionHandler({
                    permissionMode: message.mode.permissionMode,
                    permissionModeUpdatedAt: message.mode.permissionModeUpdatedAt,
                });

                const specialCommand: SpecialCommandResult = parseSpecialCommand(message.message);
                if (specialCommand.type === 'clear') {
                    logger.debug('[Codex] Handling /clear command - resetting session');
                if (client) {
                    client.clearSession();
                } else {
                    await getCodexRemoteRuntime()?.reset();
                }
                wasCreated = false;

                // Reset processors/permissions
                permissionHandler.reset();
                diffProcessor.reset();
                thinking = false;
                session.keepAlive(thinking, codexSharedLocalControl?.resolveKeepAliveMode() ?? 'remote');

                messageBuffer.addMessage('Session reset.', 'status');
                emitReadyIfIdle({
                    pending,
                    queueSize: () => messageQueue.size(),
                    shouldExit,
                    sendReady,
                });
                confirmProviderAcceptedPrompt(message, undefined, { kind: 'command' });
                continue;
            }

	            let readyTurnContext: ReadyNotificationTurnContext | undefined;
                let shouldBlockProviderDeliveryOnTurnFailure = false;
                let didAttemptProviderSend = false;
                let providerTurnSettledBeforeRuntimeAuthRecovery = false;
                let providerDeliveryLocalIds: string[] = [];
                const providerDeliveryUserMessageSeq = message.maxUserMessageSeq ?? null;
                // Retiring the replay seed belongs to Codex ACCEPTING the prompt the seed was
                // prefixed to — not to that prompt's turn completing. On both remote seams the
                // send call stays pending for the whole turn, so gating retirement on its return
                // left an accepted-then-aborted turn with a live seed that prefixed the entire
                // carry-over context onto the next message. Declared outside the try so the
                // `finally` can drain a retirement started by a turn that then failed.
                const replaySeedRetirement = createProviderPromptAcceptanceSettlement();
                // Unambiguous confirmed delivery only: a send that throws before any acceptance
                // evidence never reaches this, so the seed stays live for the retry.
                const awaitReplaySeedSettlement = replaySeedRetirement.drain;
            try {
                const localId =
                    typeof message.mode.localId === 'string' && message.mode.localId
                        ? message.mode.localId
                        : null;
                const localIds = normalizeProviderPromptLocalIds([
                    ...(message.userMessageLocalIds ?? []),
                    localId,
                ]);
                const retireReplaySeedOnConfirmedDelivery = (): void => {
                    replaySeedRetirement.confirmProviderAccepted(localIds);
                };
                const confirmProviderAcceptedPromptForTurn = (appliedModelId?: string | null): void => {
                    retireReplaySeedOnConfirmedDelivery();
                    confirmProviderAcceptedPrompt(message, appliedModelId);
                };
                providerDeliveryLocalIds = localIds;
                const startSeqExclusive = session.getLastObservedMessageSeq();
                const turnToken = session.beginTurnAssistantTextSnapshot({ startSeqExclusive });
                readyTurnContext = { turnToken, startSeqExclusive };
                let resolvedProviderDispatch: Readonly<{ text: string; metadata: unknown }> | null = null;
                // Prompt finalization runs once per queued message and owns BOTH the provider
                // prompt text and the dispatch metadata: every Codex send/steer below reads
                // `metadata` from here, never from `message.providerPromptMeta` directly, so
                // composer references cannot reach `turnInput.ts` unresolved (R-10).
                const resolveProviderDispatch = async (): Promise<Readonly<{ text: string; metadata: unknown }>> => {
                    if (resolvedProviderDispatch !== null) return resolvedProviderDispatch;
                    const dispatchResolution = await resolveCodexQueuedPromptForDispatch({
                        sessionClient: session,
                        text: message.message,
                        localId,
                        replaySeedAllowed: specialCommand.type === null,
                        didBootstrap: didReplaySeedBootstrap,
                        metadata: message.providerPromptMeta,
                        catalogs: codexDispatchCatalogReaders(),
                    });
                    didReplaySeedBootstrap = dispatchResolution.didBootstrap;
                    replaySeedRetirement.register(
                        localIds.length === 1 ? localIds[0] : null,
                        dispatchResolution.seedApplied
                            ? dispatchResolution.settleReplaySeedOnProviderAcceptance
                            : null,
                    );
                    resolvedProviderDispatch = { text: dispatchResolution.text, metadata: dispatchResolution.metadata };
                    return resolvedProviderDispatch;
                };
                const resolveProviderPromptText = async (): Promise<string> => (await resolveProviderDispatch()).text;

                if (useCodexAcp || useCodexAppServer) {
                    shouldBlockProviderDeliveryOnTurnFailure = localIds.length > 0;
                    const codexRuntime = getCodexRemoteRuntime();
                    if (!codexRuntime) {
                        throw new Error('Codex remote runtime was not initialized');
                    }
                    const canUseInFlightSteerForQueuedMessage =
                        (message.pendingProviderAction === 'steer' || message.pendingProviderAction === undefined)
                        && (codexRuntime.canSteerPrompt ? codexRuntime.canSteerPrompt() : codexRuntime.isTurnInFlight());
                    const isConditionalSteer = isConditionalPendingSteerClaim({
                        requestedAction: message.pendingRequestedAction,
                        providerAction: message.pendingProviderAction,
                    });
                    if (isConditionalSteer && !canUseInFlightSteerForQueuedMessage) {
                        await blockProviderPromptDeliveryBeforeAcceptance({
                            localIds, reason: 'steering_unavailable',
                            userMessageSeq: message.maxUserMessageSeq ?? null, providerEffect: 'none',
                        });
                        continue;
                    }
                    if (wasCreated && useCodexAppServer && specialCommand.type === null && canUseInFlightSteerForQueuedMessage) {
                        if (shouldLogAcpDebug) {
                            logger.debug('[CodexAppServer] steerPrompt begin for queued message while turn is in flight');
                        }
                        const providerDispatch = await resolveProviderDispatch();
                        try {
                            didAttemptProviderSend = true;
                            await dispatchProviderInputOrThrow(async () => {
                                await codexRuntime.steerPrompt(providerDispatch.text, {
                                    ...providerPromptIdentityOption(localIds),
                                    metadata: providerDispatch.metadata,
                                    userMessageSeq: message.maxUserMessageSeq ?? null,
                                });
                            });
                            if (shouldLogAcpDebug) {
                                logger.debug('[CodexAppServer] steerPrompt complete for queued message while turn is in flight');
                            }
                            // `steerPrompt` returns once the provider acknowledged the steer, so
                            // its return is this path's acceptance edge.
                            retireReplaySeedOnConfirmedDelivery();
                            await awaitReplaySeedSettlement();
                            continue;
                        } catch (error) {
                            if (!isCodexAppServerNoActiveTurnToSteerError(error)) {
                                throw error;
                            }
                            if (isConditionalSteer) {
                                await blockProviderPromptDeliveryBeforeAcceptance({
                                    localIds, reason: 'steering_unavailable',
                                    userMessageSeq: message.maxUserMessageSeq ?? null, providerEffect: 'none',
                                });
                                continue;
                            }
                            // The provider proved that the steer had no effect. Deliver the same
                            // prompt through the ordinary turn path without cancelling a turn.
                            didAttemptProviderSend = false;
                        }
                    }
                    codexRuntime.beginTurn();
                    if (shouldLogAcpDebug) {
                        logger.debug('[CodexACP] beginTurn');
                    }

                    let startedFreshSessionForTurn = false;

                    if (!wasCreated) {
                        if (shouldLogAcpDebug) {
                            logger.debug('[CodexACP] startOrLoad begin');
                        }
                        const resumeId = storedSessionIdForResume?.trim();
                        if (resumeId) {
                            messageBuffer.addMessage('Resuming previous context…', 'status');
                            const resumeSignal = startOrLoadAbortController.signal;
                            await clearTrackedNativeReturnBeforeProviderOpen(resumeId);
                            await seedCodexAppServerOverridesBeforeStartOrLoad();
                            const initialGoal = consumeInitialGoalForStartOrLoad();
                            const startOrLoadPromise = Promise.resolve(codexRuntime.startOrLoad({
                                resumeId,
                                strictNativeResumeIdentity: isTrackedNativeReturnResume(resumeId),
                                // Avoid importing ACP replay history into Happier on resume; Happier transcript is the source of truth.
                                importHistory: false,
                                ...initialGoal,
                            })).then(() => undefined);
                            try {
                                await awaitWithAbortSignal(
                                    startOrLoadPromise,
                                    resumeSignal,
                                    createSwitchToLocalAbortPromise({
                                        barrier: switchToLocalBarrier.promise,
                                        createAbortError: () => makeAbortError('Switched to local'),
                                    }),
                                );
                                if (strictResumeIdForRun && resumeId === strictResumeIdForRun) {
                                    strictResumeIdForRun = null;
                                }
                                storedSessionIdForResume = nextStoredSessionIdForResumeAfterAttempt(storedSessionIdForResume, {
                                    attempted: true,
                                    success: true,
                                });
                                storedSessionIdFromLocalControl = false;
                            } catch (e) {
                                if (isAbortError(e) || resumeSignal.aborted) {
                                    // Ensure any late rejection from the in-flight resume attempt is handled.
                                    void startOrLoadPromise.catch(() => undefined);
                                    throw e;
                                }
                                const nativeIdentityMismatch = await invalidateTrackedNativeReturnOnMismatch(e);
                                const isStrictExplicit = Boolean(strictResumeIdForRun && resumeId === strictResumeIdForRun);
                                const isStrictLocalControl = storedSessionIdFromLocalControl === true;
                                const isStrict = isStrictExplicit || isStrictLocalControl || nativeIdentityMismatch;
                                if (isStrict) {
                                    const message = formatCodexResumeFailure({
                                        backendLabel: remoteResumeBackendLabel,
                                        resumeId,
                                        cause: e,
                                        localToRemote: isStrictLocalControl,
                                    });
                                    await failStrictCodexResume(message, e);
                                }

                                logger.debug('[Codex ACP] Resume failed; starting a new session instead', e);
                                messageBuffer.addMessage('Resume failed; starting a new session.', 'status');
                                session.sendSessionEvent({ type: 'message', message: 'Resume failed; starting a new session.' });
                                const startSignal = startOrLoadAbortController.signal;
                                await seedCodexAppServerOverridesBeforeStartOrLoad();
                                const initialGoal = consumeInitialGoalForStartOrLoad();
                                const fallbackPromise = Promise.resolve(codexRuntime.startOrLoad({
                                    ...initialGoal,
                                })).then(() => undefined);
                                try {
                                    await awaitWithAbortSignal(
                                        fallbackPromise,
                                        startSignal,
                                        createSwitchToLocalAbortPromise({
                                            barrier: switchToLocalBarrier.promise,
                                            createAbortError: () => makeAbortError('Switched to local'),
                                        }),
                                    );
                                } catch (fallbackError) {
                                    if (isAbortError(fallbackError) || startSignal.aborted) {
                                        // Ensure any late rejection from the in-flight start attempt is handled.
                                        void fallbackPromise.catch(() => undefined);
                                    }
                                    throw fallbackError;
                                }
                                startedFreshSessionForTurn = true;
                                storedSessionIdForResume = nextStoredSessionIdForResumeAfterAttempt(storedSessionIdForResume, {
                                    attempted: true,
                                    success: false,
                                });
                                storedSessionIdFromLocalControl = false;
                            }
                        } else {
                            const startSignal = startOrLoadAbortController.signal;
                            await seedCodexAppServerOverridesBeforeStartOrLoad();
                            const initialGoal = consumeInitialGoalForStartOrLoad();
                            const startOrLoadPromise = Promise.resolve(codexRuntime.startOrLoad({
                                ...initialGoal,
                            })).then(() => undefined);
                            try {
                                await awaitWithAbortSignal(
                                    startOrLoadPromise,
                                    startSignal,
                                    createSwitchToLocalAbortPromise({
                                        barrier: switchToLocalBarrier.promise,
                                        createAbortError: () => makeAbortError('Switched to local'),
                                    }),
                                );
                            } catch (e) {
                                if (isAbortError(e) || startSignal.aborted) {
                                    // Ensure any late rejection from the in-flight start attempt is handled.
                                    void startOrLoadPromise.catch(() => undefined);
                                }
                                throw e;
                            }
                            startedFreshSessionForTurn = true;
                        }
                        if (shouldLogAcpDebug) {
                            logger.debug('[CodexACP] startOrLoad complete');
                        }
                        if (useCodexAcp) {
                            try {
                                await syncCodexAcpSessionModeFromPermissionMode({
                                    runtime: codexAcpRuntime!,
                                    permissionMode: message.mode.permissionMode,
                                    metadata: session.getMetadataSnapshot(),
                                });
                            } catch (e) {
                                logger.debug('[CodexACP] Failed to sync session mode after startOrLoad (non-fatal)', e);
                            }
                        }
                        wasCreated = true;
                        first = false;
                        await sessionModeSync?.flushPendingAfterStart();
                        await configOptionSync?.flushPendingAfterStart();
                        await modelSync?.flushPendingAfterStart();
                        if (sharedLocalControlStarted) {
                            await codexSharedLocalControl?.onSessionSwap(session);
                        }
                    }

                    if (specialCommand.type === 'compact') {
                        if (shouldLogAcpDebug) {
                            logger.debug('[CodexACP] compactContext begin');
                        }
                        await codexRuntime.compactContext(specialCommand.originalMessage ?? message.message.trim());
                        if (shouldLogAcpDebug) {
                            logger.debug('[CodexACP] compactContext complete');
                        }
                        confirmProviderAcceptedPrompt(message, undefined, { kind: 'command' });
                        continue;
                    }

                    if (shouldLogAcpDebug) {
                        logger.debug('[CodexACP] sendPrompt begin');
                    }
                    if (useCodexAcp) {
                        try {
                            await syncCodexAcpSessionModeFromPermissionMode({
                                runtime: codexAcpRuntime!,
                                permissionMode: message.mode.permissionMode,
                                metadata: session.getMetadataSnapshot(),
                            });
                        } catch (e) {
                            logger.debug('[CodexACP] Failed to sync session mode before prompt (non-fatal)', e);
                        }
                    } else if (useCodexAppServer) {
                        await reconcileCodexAppServerOverridesBeforeTurn({
                            session,
                            syncOverridesFromMetadata,
                            sessionModeSync,
                            configOptionSync,
                            modelSync,
                        });
                    }
                    const systemPromptText = startedFreshSessionForTurn || sharedThreadNeedsSystemPrompt
                        ? await resolveFreshSessionSystemPrompt(
                            resolveAppendSystemPromptBaseOverride(message.mode),
                        )
                        : undefined;
                    const providerDispatch = await resolveProviderDispatch();
                    const promptForProvider = buildCodexAcpPromptForFreshSession({
                        prompt: providerDispatch.text,
                        startedFreshSession: startedFreshSessionForTurn,
                        systemPromptText,
                    });
                    didAttemptProviderSend = true;
                    const sessionModelState = readNewestSessionModelsMetadataStateV1(
                        session.getMetadataSnapshot(),
                    );
                    const appliedModelIdForPrompt = sessionModelState?.provider === 'codex'
                        ? sessionModelState.currentModelId
                        : message.mode.model ?? null;
                    const promptOptions = {
                        ...providerPromptIdentityOption(localIds),
                        metadata: providerDispatch.metadata,
                        userMessageSeq: message.maxUserMessageSeq ?? null,
                        appliedModelId: appliedModelIdForPrompt,
                    };
                    if (useCodexAppServer && localIds.length > 0) {
                        armedAppServerReplaySeedRetirement = {
                            localIds,
                            retire: retireReplaySeedOnConfirmedDelivery,
                        };
                    }
                    await dispatchProviderInputOrThrow(async () => {
                        if (useCodexAcp) {
                            if (codexRuntime.sendPromptWithMeta) {
                                await codexRuntime.sendPromptWithMeta({
                                    text: promptForProvider,
                                    localId,
                                    meta: typeof providerDispatch.metadata === 'object' && providerDispatch.metadata !== null
                                        ? providerDispatch.metadata as Record<string, unknown>
                                        : undefined,
                                    onProviderPromptAccepted: () => {
                                        confirmProviderAcceptedPromptForTurn(appliedModelIdForPrompt);
                                    },
                                });
                            } else {
                                await codexRuntime.sendPrompt(promptForProvider, promptOptions);
                                confirmProviderAcceptedPromptForTurn(appliedModelIdForPrompt);
                            }
                        } else {
                            await codexRuntime.sendPrompt(promptForProvider, promptOptions);
                        }
                    });
                    sharedThreadNeedsSystemPrompt = false;
                    // A prompt call that returned without throwing is itself unambiguous delivery
                    // evidence, for the seams that publish no earlier acceptance. Idempotent, so
                    // it is a no-op once the acceptance edge above already retired the seed.
                    retireReplaySeedOnConfirmedDelivery();
                    await awaitReplaySeedSettlement();
                    if (shouldLogAcpDebug) {
                        logger.debug('[CodexACP] sendPrompt complete');
                    }
                } else {
                    const providerPromptText = await resolveProviderPromptText();
                    const mcpClient = client!;
                    // Lazy-connect: allow remote mode to idle (and even switch to local) without spawning
                    // the Codex MCP backend until the first prompt is actually processed.
                    if (shouldLogAcpDebug) {
                        logger.debug('[CodexMCP] connect begin');
                    }
                    await mcpClient.connect();
                    if (shouldLogAcpDebug) {
                        logger.debug('[CodexMCP] connect complete');
                    }

                    // For Happier's 'default' mode, omit sandbox/approvalPolicy so the Codex MCP
                    // subprocess honors ~/.codex/config.toml. Non-default modes still override.
                    const mcpPolicy =
                        message.mode.permissionMode === 'default'
                            ? { approvalPolicy: null as null, sandbox: null as null }
                            : resolveCodexMcpPolicyForPermissionMode(message.mode.permissionMode);

                    if (!wasCreated) {
                    const systemPromptText = first
                        ? await resolveFreshSessionSystemPrompt(
                            resolveAppendSystemPromptBaseOverride(message.mode),
                        )
                        : undefined;
                    const startConfig: CodexSessionConfig = buildCodexMcpStartConfigForMessage({
                        reasoningSummary,
                        message: providerPromptText,
                        first,
                        sandbox: mcpPolicy.sandbox,
                        approvalPolicy: mcpPolicy.approvalPolicy,
                        mcpServers,
                        mode: message.mode,
                        systemPromptText,
                        cwd: directory,
                    });

                    thinking = true;
                    session.keepAlive(thinking, codexSharedLocalControl?.resolveKeepAliveMode() ?? 'remote');
                    didAttemptProviderSend = true;
                    const startResponse = await dispatchProviderInputOrThrow(async () => await mcpClient.startSession(
                        startConfig,
                        { signal: abortController.signal },
                    ));
                    const startError = extractCodexToolErrorText(startResponse);
                    if (startError) {
                        forwardCodexErrorToUi(startError);
                        mcpClient.clearSession();
                        wasCreated = false;
                        continue;
                    }
                    publishCodexThreadIdToMetadata();

                    wasCreated = true;
                    first = false;
                } else {
                    thinking = true;
                    session.keepAlive(thinking, codexSharedLocalControl?.resolveKeepAliveMode() ?? 'remote');
                    didAttemptProviderSend = true;
                    const response = await dispatchProviderInputOrThrow(async () => await mcpClient.continueSession(
                        providerPromptText,
                        { signal: abortController.signal },
                    ));
                    logger.debug('[Codex] continueSession response:', response);
                    const continueError = extractCodexToolErrorText(response);
                    if (continueError) {
                        forwardCodexErrorToUi(continueError);
                        mcpClient.clearSession();
                        wasCreated = false;
                        continue;
                    }
                    publishCodexThreadIdToMetadata();
                }
                // The `codex-reply`/`codex` MCP tool call spans the whole turn and publishes no
                // earlier delivery evidence, so its successful return is the earliest UNAMBIGUOUS
                // acceptance this seam offers. An abort before it returns keeps the seed live —
                // the documented safety margin, not the completion gate this fix removes.
                //
                // Reviewed and deliberately NOT hoisted earlier. Unlike ACP
                // (`onProviderPromptAccepted`) and the app-server
                // (`setOnPromptAcceptedByProvider` -> `armedAppServerReplaySeedRetirement`), the
                // legacy MCP seam has no localId-correlated acceptance callback. The only earlier
                // candidate is a `codex/event` `task_started` notification, which carries Codex's
                // own turn id and nothing that binds it to the prompt dispatched here; treating it
                // as acceptance of THIS prompt would be a guess, and a wrong retirement destroys
                // the carry-over context instead of duplicating it. This branch is still
                // reachable — an explicit `codexBackendMode: 'mcp'` and the ACP-start failure
                // fallback above both land here — so the retirement stays; it is only late.
                confirmProviderAcceptedPromptForTurn(message.mode.model ?? null);
                await awaitReplaySeedSettlement();
                }
            } catch (error) {
                if (shouldBlockProviderDeliveryOnTurnFailure) {
                    await blockProviderPromptDeliveryBeforeAcceptance({
                        localIds: providerDeliveryLocalIds,
                        userMessageSeq: providerDeliveryUserMessageSeq,
                        reason: resolveProviderPromptFailureDeliveryReason(error, didAttemptProviderSend),
                    });
                }

                const isAbortError = error instanceof Error && error.name === 'AbortError';
                const isResumeError = error instanceof Error && error.name === 'CodexAcpResumeError';

                if (isResumeError) {
                    throw error;
                }

                if (isAbortError) {
                    messageBuffer.addMessage('Aborted by user', 'status');
                    session.sendSessionEvent({ type: 'message', message: 'Aborted by user' });
                    // Abort cancels the current task/inference but keeps the Codex session alive.
                    // Do not clear session state here; the next user message should continue on the
                    // existing session if possible.
                } else {
                    let runtimeAuthClassification = readRuntimeAuthClassification(error);
                    let runtimeAuthRecoveryStatusEmitted = false;
                    let classifiedTurnFailureSurfaced = false;
                    if (runtimeAuthClassification?.kind === 'usage_limit' && !runtimeAuthClassification.profileId && !runtimeAuthClassification.groupId) {
                        // Native quota waits belong to the shared Session recovery owner.
                        // Connected Accounts has no authentication selection to repair.
                        runtimeAuthRecoveryStatusEmitted = true;
                    } else if (runtimeAuthClassification) {
                        if (useCodexAppServer) {
                            // The accepted app-server failure owns every classified
                            // runtime-failure report. It settles the provider turn before delegating to
                            // the shared reporter, including when the outer prompt await has already
                            // failed through a different error path. Do not report or flush it twice.
                            providerTurnSettledBeforeRuntimeAuthRecovery = true;
                            runtimeAuthRecoveryStatusEmitted = true;
                        } else {
                            logger.warn(
                                '[Codex] Runtime auth failure reported to daemon',
                                summarizeRuntimeAuthClassificationForLog(runtimeAuthClassification),
                            );
                            const runtime = useCodexAcp || useCodexAppServer
                                ? getCodexRemoteRuntime()
                                : null;
                            if (runtime) {
                                if (useCodexAcp) {
                                    await codexAcpRuntime?.failTurn(error);
                                }
                                // The exact provider turn has already failed. Publish its terminal
                                // boundary before Connected Services attempts refresh/switch/continuation
                                // so recovery cannot wait on the turn that is waiting on recovery.
                                const turnResult = await runtime.flushTurn();
                                if (turnResult) {
                                    readyTurnContext = {
                                        turnToken: readyTurnContext?.turnToken ?? null,
                                        startSeqExclusive: readyTurnContext?.startSeqExclusive ?? null,
                                        turnResult,
                                    };
                                }
                                providerTurnSettledBeforeRuntimeAuthRecovery = true;
                                runtimeAuthClassification = readRuntimeAuthClassification(error) ?? runtimeAuthClassification;
                            }
                            runtimeAuthRecoveryStatusEmitted = useCodexAcp && Boolean(runtimeAuthClassification.runtimeIssueFingerprint)
                                ? true
                                : (await reportRuntimeAuthFailure(runtimeAuthClassification)).emitted;
                        }
                    } else {
                        logger.warn('Error in codex session:', error);
                        classifiedTurnFailureSurfaced = await failUnsettledCodexTurn(error);
                    }
                    if (!runtimeAuthRecoveryStatusEmitted) {
                        const details = formatErrorForUi(error);
                        const messageText = `Codex process error: ${details}`;
                        messageBuffer.addMessage(messageText, 'status');
                        // The classified failed turn already carries this error for session clients.
                        if (!classifiedTurnFailureSurfaced) {
                            session.sendSessionEvent({ type: 'message', message: messageText });
                        }
                    }
                    // For unexpected errors, keep the ACP session id (best-effort) so a subsequent start can attempt resume.
                    if (useCodexAcp || useCodexAppServer) {
                        const currentRemoteSessionId = getCodexRemoteResumeId();
                        if (currentRemoteSessionId) {
                            storedSessionIdForResume = currentRemoteSessionId;
                            storedSessionIdFromLocalControl = false;
                            logger.debug('[CodexACP] Stored session after unexpected error:', storedSessionIdForResume);
                        }
                    }
                }
            } finally {
                // Codex confirmed delivery but the turn then failed, was cancelled, or the backend
                // was disposed. Retirement is already in flight; drain it here so the next prompt
                // reads a settled seed instead of prefixing the carry-over context a second time.
                await awaitReplaySeedSettlement();
                armedAppServerReplaySeedRetirement = null;
                const remoteRuntime = useCodexAcp || useCodexAppServer ? getCodexRemoteRuntime() : null;
                const hasActiveAppServerProviderTurn = remoteRuntime
                    ? (remoteRuntime.hasActiveProviderTurn?.() ?? remoteRuntime.isTurnInFlight())
                    : false;
                const preserveActiveAppServerTurn =
                    useCodexAppServer
                    && hasActiveAppServerProviderTurn;
                if (useCodexAcp || useCodexAppServer) {
                    if (!preserveActiveAppServerTurn && !providerTurnSettledBeforeRuntimeAuthRecovery) {
                        const turnResult = await remoteRuntime?.flushTurn();
                        if (turnResult) {
                            readyTurnContext = {
                                turnToken: readyTurnContext?.turnToken ?? null,
                                startSeqExclusive: readyTurnContext?.startSeqExclusive ?? null,
                                turnResult,
                            };
                        }
                    }
                }
                if (useCodexAcp) {
                    modelSync?.syncFromMetadata();
                }

                if (preserveActiveAppServerTurn) {
                    thinking = true;
                    session.keepAlive(thinking, codexSharedLocalControl?.resolveKeepAliveMode() ?? 'remote');
                } else {
                    // Reset permission handler, reasoning processor, and diff processor
                    permissionHandler.reset();
                    diffProcessor.flushTurn();
                    diffProcessor.reset();
                    thinking = false;
                    session.keepAlive(thinking, codexSharedLocalControl?.resolveKeepAliveMode() ?? 'remote');
                    const drainResult = !shouldExit
                        ? await inputConsumer.drainPending({
                            reason: 'codex-finalizer',
                            logPrefix: '[codex]',
                            shouldContinue: () => !shouldExit,
                        })
                        : { materialized: 0 };
                    if (drainResult.materialized <= 0) {
                        emitReadyIfIdle({
                            pending,
                            queueSize: () => messageQueue.size(),
                            shouldExit,
                            sendReady: () => sendReady(readyTurnContext),
                        });
                    }
                }
                logActiveHandles('after-turn');
            }
        }

            if (requestedSwitchToLocal && !shouldExit) {
                // Tear down remote runtimes so the terminal is free for the Codex TUI.
                try {
                    if (client) {
                        await client.disconnect();
                    } else {
                        await getCodexRemoteRuntime()?.reset();
                    }
                } catch {
                    // ignore
                }

                // Reset remote state so that when we return to remote mode, we attempt to resume cleanly.
                wasCreated = false;
                pending = null;
                thinking = false;

                mode = 'local';
                continue;
            }

            break;
        }

    } finally {
        terminationHandlers.dispose();
        await cleanupRunResourcesOnce();
    }
}
