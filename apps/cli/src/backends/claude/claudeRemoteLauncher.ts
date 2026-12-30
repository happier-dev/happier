import { Session } from "./session";
import type { Metadata } from '@/api/types';
import { deriveActivitySummaryFromAgentState } from '@/api/session/deriveActivitySummaryFromAgentState';
import { CLAUDE_REMOTE_PROVIDER_FIELDS, CLAUDE_REMOTE_PROVIDER_SETTINGS_DEFAULTS } from '@happier-dev/agents';
import { MessageBuffer } from "@/ui/ink/messageBuffer";
import {
    claudeRemoteDispatch,
    type ClaudeRemoteRunnerKind,
} from "./remote/claudeRemoteDispatch";
import { ClaudeResumeSessionUnavailableError, resolveClaudeSessionTranscriptPath } from './utils/claudeCheckSession';
import {
    prepareClaudeUnifiedStartupLifecycle,
    type ClaudeUnifiedStartupLifecycleIntent,
} from './unifiedTerminal/startupLifecycle';
import {
    createClaudeInFlightSteerCapabilityPublisher,
    publishClaudeInFlightSteerBackendUnsupported,
    type ClaudeInFlightSteerAvailabilitySnapshot,
} from './unifiedTerminal/createClaudeInFlightSteerCapabilityPublisher';
import {
    runClaudeUnifiedTerminalSession,
    type ClaudeUnifiedTerminalSessionOptions,
} from './unifiedTerminal/runClaudeUnifiedTerminalSession';
import { CLAUDE_UNIFIED_TUI_RUNTIME_CONTROL_FEATURE_ID } from './unifiedTerminal/tuiControls';
import { ClaudeUnifiedDialogChoiceBroker } from './unifiedTerminal/dialogChoice/claudeUnifiedDialogChoiceBroker';
import type { ClaudeUnifiedRuntimeControlApplyResult } from './unifiedTerminal/runtimeControlIntegration';
import {
    buildClaudeUnifiedRuntimeConfigOutcomeSessionEvent,
} from './unifiedTerminal/runtimeControlIntegration';
import { createTerminalComposerDraftBlockedEvent } from './unifiedTerminal/terminalComposerDraftBlockedEvent';
import {
    buildUnifiedTerminalRuntimeConfigRestartChanges,
    CLAUDE_UNIFIED_TERMINAL_RESTART_ONLY_OPTIONS_MESSAGE,
    CLAUDE_UNIFIED_TERMINAL_UNSUPPORTED_OPTIONS_MESSAGE,
    type ClaudeRuntimeConfigOutcomeChange,
} from './unifiedTerminal/runtimeConfigRestartNotice';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';
import { bindClaudeUnifiedTerminalSession } from './unifiedTerminal/bindClaudeUnifiedTerminalSession';
import { surfaceClaudeUnifiedTerminalRuntimeIssue } from './unifiedTerminal/surfaceClaudeUnifiedTerminalRuntimeIssue';
import {
    isClaudeUnifiedProviderUnavailablePromptDeliveryWindowActive,
    resolveClaudeUnifiedProviderUnavailableUntilMs,
    resolveClaudeUnifiedProviderUnavailableWindowForUsageLimitDialog,
    type ClaudeUnifiedProviderUnavailablePromptDeliveryWindow,
} from './unifiedTerminal/pendingDeliveryBlock';
import type { ClaudeUnifiedTerminalScreenObservation } from './unifiedTerminal/_types';
import {
    createClaudeUnifiedSustainedPendingDeliveryBlockHandler,
    handleClaudeUnifiedTerminalRuntimeIssuePendingDeliveryBlock,
    type ClaudeUnifiedTerminalRuntimeIssueHandlingResult,
} from './unifiedTerminal/claudeUnifiedPendingDeliveryBlockHandling';
import {
    createClaudeUnifiedTerminalUnobservedFailedTurnError,
    isClaudeUnifiedTerminalAmbiguousInjectionFailureError,
} from './unifiedTerminal/terminalInjectionFailureError';
import {
    blockUndeliverableProviderPrompt,
    readSinglePendingDeliveryLocalId,
} from '@/agent/runtime/session/pendingDelivery/undeliverableProviderPrompt';
import { PermissionHandler } from "./utils/permissionHandler";
import { Future } from "@/utils/future";
import { AbortError, hasUnverifiedProviderTermination, type SDKAssistantMessage, type SDKMessage, type SDKResultMessage, type SDKUserMessage } from "./sdk/types";
import { readClaudeSdkResultFailureCode } from './remote/resultTurnBoundary';
import { formatClaudeMessageForInk } from "@/ui/messageFormatterInk";
import { logger } from "@/ui/logger";
import { SDKToLogConverter } from "./utils/sdkToLogConverter";
import type { EnhancedMode, PermissionMode } from "./loop";
import { RawJSONLines } from "@/backends/claude/types";
import { OutgoingMessageQueue } from "./utils/OutgoingMessageQueue";
import { syncClaudePermissionModeFromMetadata } from "./utils/syncPermissionModeFromMetadata";
import { resolveClaudeSdkPermissionModeFromEnhancedMode } from "./utils/permissionMode";
import { readClaudeActiveTerminalMode } from './utils/readClaudeActiveTerminalMode';
import { formatErrorForUi } from '@/ui/formatErrorForUi';
import type { PendingInputSelection } from '@/agent/runtime/sessionInput/types';
import { createClaudePendingAwareInputConsumer } from './createClaudePendingAwareInputConsumer';
import type { MessageBatch } from '@/agent/runtime/sessionInput/types';
import { readDaemonInitialGoalFromEnv } from '@/agent/runtime/sessionInitialGoal';
import { prepareClaudeQueuedPromptForDispatch } from '@/backends/claude/runtime/resolveClaudeQueuedPromptForDispatch';
import { createProviderPromptAcceptanceSettlement } from '@/agent/runtime/prompt/createProviderPromptAcceptanceSettlement';
import { cleanupStdinAfterInk } from '@/ui/ink/cleanupStdinAfterInk';
import { restoreStdinBestEffort } from '@/ui/ink/restoreStdinBestEffort';
import { resolveSwitchRequestTarget } from '@/agent/localControl/switchRequestTarget';
import { ensureSessionInfoBeforeSwitch } from '@/backends/claude/utils/ensureSessionInfoBeforeSwitch';
import { ClaudeRemoteTaskOutputCollector } from './remote/sidechains/claudeRemoteTaskOutputCollector';
import { ClaudeRemoteSubagentFileCollector } from './remote/sidechains/claudeRemoteSubagentFileCollector';
import { createWorkflowAgentTranscriptRegistrar } from './remote/sidechains/createWorkflowAgentTranscriptRegistrar';
import { resolveClaudeSubagentJsonlPathForRemoteSession } from './remote/sidechains/resolveClaudeSubagentJsonlPathForRemoteSession';
import { reportSessionToDaemonIfRunning } from '@/agent/runtime/startupSideEffects';
import { createClaudeRemoteTeamInboxBridge } from './remote/teamInbox/claudeRemoteTeamInboxBridge';
import { resolveHasTTY } from '@/ui/tty/resolveHasTTY';
import { createNonBlockingStdout } from '@/ui/ink/nonBlockingStdout';
import { updateMetadataBestEffort } from '@/api/session/sessionWritesBestEffort';
import type { ReadyNotificationTurnContext } from '@/agent/runtime/runPermissionModePromptLoop';
import { createTurnAssistantPreviewTracker } from '@/agent/runtime/turnAssistantPreviewTracker';
import { shouldSendReadyPushNotification } from '@/settings/notifications/notificationsPolicy';
import {
    resolveRemoteModeControlSurface,
    startRemoteModeStaticControl,
    type RemoteModeStaticControl,
} from '@/ui/remoteControl/remoteModeControl';
import { dirname } from 'node:path';
import { configuration } from '@/configuration';
import {
    createLocalAgentNativeResumeRecordStore,
    isAgentNativeResumeIdentityMismatchError,
    prepareAgentNativeReturnStrictResume,
    resolveFailedResumeNoticeAction,
} from '@/session/agentTransition/agentNativeReturn';
import { getProjectPath } from './utils/path';
import { resolveClaudeConfigDirOverride } from './utils/resolveClaudeConfigDirOverride';
import { tryReadTextFileTail } from '@/agent/runtime/readTextFileTail';
import { readClaudeSessionJsonlMessages } from './utils/readClaudeSessionJsonlMessages';
import { normalizeClaudeToolNameToCanonicalToolNameV2, normalizeClaudeToolUseNamesInRawJsonLines } from './utils/normalizeClaudeToolUseNames';
import { buildTurnChangeSetDiffInput } from '@/agent/tools/diff/buildTurnChangeSetDiffInput';
import { ClaudeTurnChangeTracker } from './utils/ClaudeTurnChangeTracker';
import { isClaudeExplicitDiffToolInput } from './utils/isClaudeExplicitDiffToolInput';
import {
    buildClaudeSessionModelsMetadataFromSupportedModels,
} from './remote/buildClaudeSessionModelsMetadataFromSupportedModels';
import { applyClaudeEffectiveModelUpdate, applyClaudeResultContextWindow, type ClaudeEffectiveModelObservation } from './sessionModels/effectiveModelUpdate';
import {
    createStreamedTranscriptWriter,
    type StreamedTranscriptWriter,
} from '@/api/session/streamedTranscriptWriter';
import { createClaudeRemoteStreamedTranscriptSession } from './remote/createClaudeRemoteStreamedTranscriptSession';
import {
    createClaudeRemoteProviderInputOutcomeBridge,
    createClaudeRemoteUnifiedProviderInputOutcomeGeneration,
} from './remote/claudeRemoteProviderInputOutcome';
import {
    createClaudeRuntimeActivityEvidence,
    handleClaudeRuntimeActivityLoss,
    observeClaudeProviderTaskRuntimeActivityHook,
    observeClaudeProviderTaskRuntimeActivityRow,
    isReplaySdkMessage,
} from './remote/runtimeActivityEvidence';
import { isLivePrimaryClaudeProviderHook } from './utils/sessionHookAttribution';
import type { SessionHookData } from './utils/startHookServer';
import {
    hashClaudeEnhancedModeForQueue,
    hashClaudeEnhancedModeForLaunch,
    hashClaudeUnifiedTerminalLaunchOptionsForQueue,
} from './remote/modeHash';
import {
    normalizeClaudeRemoteMode,
    pinClaudeRemoteModeToActiveRuntime,
    type NormalizedClaudeRemoteModeKind,
} from './remote/normalizeClaudeRemoteMode';
import type { ClaudeCompletionEvent } from './contextCompactionEvents';
import type { SessionEventMessage } from '@/api/session/sessionMessageTypes';
import { mergeSessionWorkStateMetadataV1, type SessionWorkStateV1 } from '@/session/workState/sessionWorkStateMetadata';
import { createClaudeGoalWorkStateSource } from './workState/claudeGoalSource';
import {
    CLAUDE_GOAL_WORK_STATE_ITEM_ID,
    CLAUDE_GOAL_WORK_STATE_SOURCE_FAMILY,
} from './workState/claudeGoalStatus';
import { createClaudeWorkflowActivitySourceForSession } from './workflows/createClaudeWorkflowActivitySourceForSession';
import type { ClaudeWorkflowActivityObservationContext } from './workflows/claudeWorkflowActivitySource';
import { filterWorkflowOwnedWorkStateItems } from './workflows/claudeWorkflowOwnedWorkState';
import { routeClaudeSdkMessageToWorkflowSource } from './workflows/routeClaudeSdkMessageToWorkflowSource';
import { createClaudeGoalStatusTranscriptTail } from './workState/createClaudeGoalStatusTranscriptTail';
import { createClaudeReadyHandler } from './ready/createClaudeReadyHandler';
import {
    readClaudeRemoteProviderPromptAttribution,
    type ClaudeRemoteProviderPromptTransportFailure,
} from './remote/providerPromptAcceptance';
import {
    recordClaudeRateLimitQuotaEvidence,
    surfaceClaudeRuntimeAuthFailure,
    surfaceClaudeRateLimitRuntimeIssue,
    captureClaudeRuntimeAuthRequestIdentity,
    observeClaudeRuntimeAuthTranscript,
} from './connectedServices/surfaceClaudeRuntimeIssues';
import type { NormalizedProviderUsageLimitDetailsV1 } from './connectedServices/mapClaudeRateLimitEventToUsageDetails';
import { surfacePrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/surfacePrimarySessionRuntimeIssue';
import { createClaudeUnifiedTerminalMetadataModeApplier } from './unifiedTerminal/metadataRuntimeModeApplier';
import { createClaudeUnifiedTerminalSharedCallbacks } from './unifiedTerminal/createClaudeUnifiedTerminalSharedCallbacks';
import { resolveClaudeSubscriptionRefreshSelectionFromEnv } from './connectedServices/claudeSubscriptionAccessTokenRefresh';

function mergeSessionWorkStateIntoMetadata(
    metadata: Metadata,
    params: Omit<Parameters<typeof mergeSessionWorkStateMetadataV1>[0], 'metadata'>,
): Metadata {
    return mergeSessionWorkStateMetadataV1({ ...params, metadata }) as unknown as Metadata;
}

interface PermissionsField {
    date: number;
    result: 'approved' | 'denied';
    mode?: PermissionMode;
    allowedTools?: string[];
}

type LaunchErrorInfo = {
    asString: string;
    name?: string;
    message?: string;
    code?: string;
    stack?: string;
};

function getLaunchErrorInfo(e: unknown): LaunchErrorInfo {
    let asString = '[unprintable error]';
    try {
        asString = typeof e === 'string' ? e : String(e);
    } catch {
        // Ignore
    }

    if (!e || typeof e !== 'object') {
        return { asString };
    }

    const err = e as { name?: unknown; message?: unknown; code?: unknown; stack?: unknown };

    const name = typeof err.name === 'string' ? err.name : undefined;
    const message = typeof err.message === 'string' ? err.message : undefined;
    const code = typeof err.code === 'string' || typeof err.code === 'number' ? String(err.code) : undefined;
    const stack = typeof err.stack === 'string' ? err.stack : undefined;

    return { asString, name, message, code, stack };
}

function isAbortError(e: unknown): boolean {
    if (e instanceof AbortError) return true;

    if (!e || typeof e !== 'object') {
        return false;
    }

    const err = e as { name?: unknown; code?: unknown };
    if (typeof err.name === 'string' && err.name === 'AbortError') return true;
    if (typeof err.code === 'string' && err.code === 'ABORT_ERR') return true;

    return false;
}

function isClaudeExecutionErrorAfterUserAbort(e: unknown): boolean {
    const info = getLaunchErrorInfo(e);
    const values = [info.name, info.message, info.code, info.asString]
        .filter((value): value is string => typeof value === 'string');
    return values.some((value) => value.includes('error_during_execution'));
}

function readRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

const RESIDENT_PROVIDER_WORK_TOOL_NAMES: ReadonlySet<string> = new Set(['CronCreate', 'ScheduleWakeup', 'AgentTeamCreate']);

function startsResidentProviderWork(message: SDKMessage): boolean {
    if (message.type !== 'assistant') return false;
    const content: unknown = (message as { message?: { content?: unknown } }).message?.content;
    return Array.isArray(content) && content.some((block) => {
        const record = readRecord(block);
        return record?.type === 'tool_use' && typeof record.name === 'string'
            && RESIDENT_PROVIDER_WORK_TOOL_NAMES.has(normalizeClaudeToolNameToCanonicalToolNameV2(record.name));
    });
}

function readNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function readRemoteControlTerminalMode(session: Session): string | null {
    return readClaudeActiveTerminalMode({
        terminalRuntime: session.terminalRuntime,
        metadata: session.client.getMetadataSnapshot?.(),
    });
}

function resolveWorkStateSourceFamiliesFromSnapshot(snapshot: SessionWorkStateV1): readonly string[] {
    const explicitFamilies = (snapshot as { ownedSourceFamilies?: unknown }).ownedSourceFamilies;
    if (Array.isArray(explicitFamilies)) {
        const families = explicitFamilies.flatMap((family): string[] => {
            const normalized = readNonEmptyString(family);
            return normalized ? [normalized] : [];
        });
        if (families.length > 0) return families;
    }

    const first = readRecord(snapshot.items[0]);
    const kind = readNonEmptyString(first?.kind);
    if (kind === 'goal' || kind === 'task' || kind === 'todo') {
        return [kind];
    }
    return [];
}

type ClaudeCodeArtifacts = Readonly<{
    debugFilePath: string | null;
    stderrFilePath: string | null;
}>;

function resolveClaudeCodeExitCode(error: unknown): number | null {
    const message = error instanceof Error ? error.message : String(error);
    const match = message.match(/Claude Code process exited with code (\d+)/);
    if (!match) return null;
    const parsed = Number.parseInt(match[1], 10);
    return Number.isFinite(parsed) ? parsed : null;
}

function resolveClaudeCodeArtifacts(error: unknown): ClaudeCodeArtifacts | null {
    if (!error || typeof error !== 'object') return null;
    const raw = (error as any).happierClaudeCodeArtifacts as unknown;
    if (!raw || typeof raw !== 'object') return null;
    const debugFilePath = typeof (raw as any).debugFilePath === 'string' ? (raw as any).debugFilePath : null;
    const stderrFilePath = typeof (raw as any).stderrFilePath === 'string' ? (raw as any).stderrFilePath : null;
    if (!debugFilePath && !stderrFilePath) return null;
    return { debugFilePath, stderrFilePath };
}

function resolveClaudeCurrentModelIdFromMetadata(metadata: Record<string, unknown> | null | undefined): string | null {
    const preferred = typeof (metadata as any)?.modelOverrideV1?.modelId === 'string'
        ? String((metadata as any).modelOverrideV1.modelId).trim()
        : '';
    if (preferred) return preferred;

    const sessionCurrent = typeof (metadata as any)?.sessionModelsV1?.currentModelId === 'string'
        ? String((metadata as any).sessionModelsV1.currentModelId).trim()
        : '';
    if (sessionCurrent) return sessionCurrent;

    const acpCurrent = typeof (metadata as any)?.acpSessionModelsV1?.currentModelId === 'string'
        ? String((metadata as any).acpSessionModelsV1.currentModelId).trim()
        : '';
    return acpCurrent || null;
}

async function formatClaudeCodeArtifactsTailForUi(artifacts: ClaudeCodeArtifacts): Promise<string> {
    const sections: string[] = [];

    const addTailSection = async (label: string, path: string | null) => {
        if (!path) return;
        const tail = await tryReadTextFileTail(path, { maxBytes: 32_000 });
        if (!tail) return;
        const header = `--- ${label} tail (${path}) ---`;
        const body = tail.tail.trimEnd();
        sections.push([header, body.length > 0 ? body : '[empty]', ''].join('\n'));
    };

    await addTailSection('claude-code-debug', artifacts.debugFilePath);
    await addTailSection('claude-code-stderr', artifacts.stderrFilePath);

    return sections.join('\n');
}

function resolveClaudeProjectDir(session: Session): string {
    if (session.transcriptPath) {
        return dirname(session.transcriptPath);
    }
    return getProjectPath(session.path, resolveClaudeConfigDirOverride(process.env));
}

export { createClaudeReadyHandler as createClaudeRemoteReadyHandler };

const MAX_CONSECUTIVE_REMOTE_UNIFIED_PARK_RELAUNCHES = 3;
type ClaudeUnifiedTerminalRuntimeIssueSurfaceResult = ClaudeUnifiedTerminalRuntimeIssueHandlingResult;

export function resolveClaudeRemoteLaunchErrorDisposition(params: Readonly<{
    exitReason: 'switch' | 'exit' | null;
    runtimeTerminationStarted: boolean;
    error?: unknown;
    exitCode?: number | null;
    userAbort?: boolean;
    sessionIdAtLaunchStart?: string | null;
    currentSessionId?: string | null;
}>): 'ignore' | 'terminate' | 'surface' | 'preserve-resume-and-exit' | 'preserve-resume-and-wait' {
    // Unverified provider termination cannot hand this Session's ledger to another provider,
    // including a requested mode switch: the previous child may still be running.
    if (hasUnverifiedProviderTermination(params.error)) return 'preserve-resume-and-exit';
    if (params.exitReason !== null) return 'ignore';
    if (params.runtimeTerminationStarted) return 'terminate';

    if (params.error instanceof ClaudeResumeSessionUnavailableError) {
        return params.error.providerSessionId === params.currentSessionId
            ? 'preserve-resume-and-exit'
            : 'surface';
    }
    const resumeSessionId = params.sessionIdAtLaunchStart?.trim();
    const isSameResumeSession = Boolean(
        resumeSessionId
        && params.currentSessionId === params.sessionIdAtLaunchStart,
    );
    if (isSameResumeSession && (params.userAbort === true || params.exitCode === 1)) {
        return 'preserve-resume-and-wait';
    }
    return 'surface';
}

export async function claudeRemoteLauncher(
    session: Session,
    options: Readonly<{
        initialMode?: EnhancedMode;
        /**
         * Runner termination. Aborting ends the launcher through the same launch abort as a user
         * abort (which stops the Claude child), so its teardown and flush run while the session
         * transport is still alive and the caller can then await the launcher's return.
         */
        signal?: AbortSignal;
    }> = {},
): Promise<'switch' | 'exit'> {
    logger.debug('[claudeRemoteLauncher] Starting remote launcher');
    const turnAssistantPreviewTracker = createTurnAssistantPreviewTracker();
    // Resolve the Claude Unified TUI runtime-control feature gate once per launch. It defaults ON
    // (riding the unified-mode opt-in); the env flag is a kill-switch that restores the legacy
    // restart-notice path, and the controller fails closed on any unverified control regardless.
    const tuiRuntimeControlEnabled = resolveCliFeatureDecision({
        featureId: CLAUDE_UNIFIED_TUI_RUNTIME_CONTROL_FEATURE_ID,
        env: process.env,
    }).state === 'enabled';

    // Check if we have a TTY for UI rendering
    const terminalInkAvailable = resolveHasTTY({
        stdoutIsTTY: process.stdout.isTTY,
        stdinIsTTY: process.stdin.isTTY,
        startedBy: session.startedBy,
    });
    const controlSurface = session.startedBy === 'daemon'
        ? resolveRemoteModeControlSurface({
            stdoutIsTTY: process.stdout.isTTY,
            stdinIsTTY: process.stdin.isTTY,
            startedBy: session.startedBy,
            terminalMode: readRemoteControlTerminalMode(session),
        })
        : terminalInkAvailable
            ? 'ink'
            : 'none';
    const shouldRenderInkUi = controlSurface === 'ink';
    logger.debug(`[claudeRemoteLauncher] remote control surface: ${controlSurface}`);

    // Configure terminal
    let messageBuffer = new MessageBuffer();
    let inkInstance: any = null;
    let staticControl: RemoteModeStaticControl | null = null;
    // Handle abort
    let exitReason: 'switch' | 'exit' | null = null;
    let abortController: AbortController | null = null;
    let abortFuture: Future<void> | null = null;
    let turnInterrupt: (() => Promise<void>) | null = null;
    // Cancels the canonical Claude unified terminal turn on abort so an aborted
    // turn is never recorded completed by a later lifecycle settle. Mirrors the
    // standalone unified launcher abort path. Set when the unified binding is
    // created; cleared when the launch iteration tears down.
    let recordUnifiedPromptTurnCancelled: (() => Promise<void>) | null = null;
    let permissionHandler: PermissionHandler | null = null;
    let didUserAbortThisLaunch = false;
    const turnChangeTracker = new ClaudeTurnChangeTracker();
    const suppressedExplicitDiffCallIds = new Set<string>();

    if (shouldRenderInkUi) {
        // Ink and React load only for an attached terminal UI, keeping them out of daemon-started runners.
        const [{ render }, { default: React }, { RemoteModeDisplay }] = await Promise.all([
            import('ink'),
            import('react'),
            import('@/backends/claude/ui/RemoteModeDisplay'),
        ]);
        console.clear();
        const inkStdout = createNonBlockingStdout(process.stdout as any);
        inkInstance = render(React.createElement(RemoteModeDisplay, {
            messageBuffer,
            logPath: process.env.DEBUG ? session.logPath : undefined,
	            onExit: async () => {
	                // Exit the entire client
	                logger.debug('[remote]: Exiting client via Ctrl-C');
                    session.noteUserAbortRequested();
	                if (!exitReason) {
	                    exitReason = 'exit';
	                }
                    await interruptThenTeardown('exit');
	            },
            onSwitchToLocal: () => {
                // Switch to local mode
                logger.debug('[remote]: Switching to local mode via double space');
                doSwitch();
            }
        }), {
            exitOnCtrlC: false,
            patchConsole: false,
            stdout: inkStdout,
        });
    } else if (controlSurface === 'static') {
        staticControl = startRemoteModeStaticControl({
            providerName: 'Claude',
            stdin: process.stdin,
            stdout: process.stdout,
            allowSwitchToLocal: true,
            onExit: async () => {
                logger.debug('[remote]: Exiting client via Ctrl-C');
                session.noteUserAbortRequested();
                if (!exitReason) {
                    exitReason = 'exit';
                }
                await interruptThenTeardown('exit');
            },
            onSwitchToLocal: () => {
                logger.debug('[remote]: Switching to local mode via static control');
                doSwitch();
            },
        });
    }

    if (shouldRenderInkUi) {
        // Ensure we can capture keypresses for the remote-mode UI.
        // Avoid forcing stdin encoding here; Ink (and Node) should handle key decoding safely.
        process.stdin.resume();
        if (process.stdin.isTTY) {
            process.stdin.setRawMode(true);
        }
    }

    async function abort() {
        if (abortController && !abortController.signal.aborted) {
            abortController.abort();
        }
        await abortFuture?.promise;
    }

    function enqueueTranscriptNotice(event: SessionEventMessage): void {
        void messageQueue.runInOrder(async () => {
            if (!session.client.enqueueSessionEvent) {
                throw new Error('Transcript journal admission is unavailable');
            }
            await session.client.enqueueSessionEvent(event);
        }).catch((error) => logger.warnFile('[remote]: failed to admit transcript notice', { error }));
    }

    function sendAbortNotice(): void {
        enqueueTranscriptNotice({ type: 'message', message: 'Aborted by user' });
    }

	    async function doAbort() {
	        logger.debug('[remote]: doAbort');
            session.noteUserAbortRequested();
            didUserAbortThisLaunch = true;
            // Capture the SDK's current turn before the permission flush yields to the stream.
            if (activeRemoteRunnerKind === 'agentSdk' && turnInterrupt) {
                const requestedInterrupt = turnInterrupt();
                await permissionHandler?.abortPendingRequestsAndFlush('Aborted by user');
                await requestedInterrupt;
                return;
            }
            await permissionHandler?.abortPendingRequestsAndFlush('Aborted by user');
	        if (turnInterrupt) {
	            try {
	                await turnInterrupt();
            } catch (error) {
                logger.debug('[remote]: turn interrupt failed; falling back to process abort', { error });
                session.noteUserAbortRequested();
                await recordUnifiedPromptTurnCancelled?.();
                session.abortCurrentTaskTurn();
                await abort();
                return;
            }
            await recordUnifiedPromptTurnCancelled?.();
            session.abortCurrentTaskTurn();
            sendAbortNotice();
            return;
        }
	        session.noteUserAbortRequested();
	        await recordUnifiedPromptTurnCancelled?.();
	        session.abortCurrentTaskTurn();
	        await abort();
	    }

        async function interruptThenTeardown(label: string): Promise<void> {
            if (turnInterrupt) {
                try {
                    await turnInterrupt();
                } catch (error) {
                    logger.debug(`[remote]: turn interrupt failed during ${label}; falling back to process abort`, { error });
                }
            }

            if (!abortFuture) {
                await abort();
                return;
            }

            const graceMs = configuration.claudeRemoteInterruptThenTeardownGraceMs;
            if (!Number.isFinite(graceMs) || graceMs <= 0) {
                await abort();
                return;
            }

            const settled = await Promise.race([
                abortFuture.promise.then(() => true),
                new Promise<boolean>((resolve) => {
                    const timer = setTimeout(() => resolve(false), graceMs);
                    timer.unref?.();
                }),
            ]);

            if (!settled) {
                await abort();
            }
        }

	    async function doSwitch() {
	        logger.debug('[remote]: doSwitch');
            session.noteUserAbortRequested();
	        if (!exitReason) {
	            exitReason = 'switch';
	        }
	        await ensureSessionInfoBeforeSwitch({ session });
            await interruptThenTeardown('switch');
	    }

    // Runner termination wins over any pending switch: the process is going away.
    const terminationSignal = options.signal;
    const onTermination = () => {
        logger.debug('[remote]: runner termination requested');
        exitReason = 'exit';
        abortController?.abort(terminationSignal?.reason ?? 'claude-runner-termination');
    };
    if (terminationSignal?.aborted) {
        onTermination();
    } else {
        terminationSignal?.addEventListener('abort', onTermination, { once: true });
    }

    // When to abort
    session.client.rpcHandlerManager.registerHandler('abort', doAbort); // When abort clicked
    session.client.rpcHandlerManager.registerHandler('switch', async (params: any) => {
        // Newer clients send a target mode. Older clients send no params.
        // Remote launcher is already in remote mode, so {to:'remote'} is a no-op.
        const to = resolveSwitchRequestTarget(params);
        if (to === 'remote') return true;
        await doSwitch();
        return true;
    }); // When switch clicked
    // Removed catch-all stdin handler - now handled by RemoteModeDisplay keyboard handlers

    // Create permission handler
    permissionHandler = new PermissionHandler(session);

    // Create outgoing message queue
    const messageQueue = new OutgoingMessageQueue(
        async (observations) => {
            const admit = session.client.enqueueClaudeTranscriptMessages;
            if (!admit) {
                throw new Error('Claude transcript journal admission is unavailable');
            }
            await admit.call(session.client, observations);
        },
    );

    const streamedTranscriptWriter: StreamedTranscriptWriter = createStreamedTranscriptWriter({
        provider: 'claude',
        session: createClaudeRemoteStreamedTranscriptSession(session.client, messageQueue),
    });
    streamedTranscriptWriter.setCommitProvenance({ kind: 'non_dependent', source: 'external' });

    // Centralized Claude Dynamic Workflow ACTIVITY source (CWF2/CWF3/CWF4). Built at the launcher
    // (which owns credentials + stored-content encryption) and fed the SAME raw transcript channel as
    // the goal source (`onRawTranscriptValue`). Its CWF4 owned-id filter is applied at the work-state
    // merge chokepoint below so workflow agents do not ALSO render as top-level task/todo rows. Null
    // when no credentials are available yet — the goal / work-state path is unaffected.
    // The sidechain importer is created further down (it needs the message queue), so the workflow
    // source reaches it through this holder rather than the other way round: a workflow run cannot
    // start before the launcher has finished wiring, so the holder is expected to be set by the
    // time the journal follower asks for it — and the registrar FAILS rather than assuming it.
    let subagentFileCollectorRef: ClaudeRemoteSubagentFileCollector | null = null;
    const workflowActivitySource = await createClaudeWorkflowActivitySourceForSession({
        session,
        logPrefix: '[remote]',
        // Workflow agent transcripts ride the SAME importer as `Task` sub-agent transcripts: one
        // follower budget, one dedupe, one `isSidechain`/`sidechainId` marking rule.
        registerWorkflowAgentTranscript: createWorkflowAgentTranscriptRegistrar({
            getCollector: () => subagentFileCollectorRef,
        }),
        getCurrentClaudeSessionId: () => {
            if (typeof session.sessionId === 'string' && session.sessionId.trim().length > 0) return session.sessionId.trim();
            const claudeSessionId = session.client.getMetadataSnapshot?.()?.claudeSessionId;
            return typeof claudeSessionId === 'string' && claudeSessionId.trim().length > 0 ? claudeSessionId.trim() : null;
        },
    });

    // Canonical work-state publish path (todo/task families + Claude `/goal` source).
    // Merges an owned snapshot into session metadata, preserving other source families.
    const publishWorkStateSnapshot = (snapshot: SessionWorkStateV1) => {
        // CWF4 coherence: drop any work-state rows the workflow normalizer marked workflow-owned BEFORE
        // the merge. No-op when no source is wired or it owns nothing.
        const filtered = workflowActivitySource
            ? filterWorkflowOwnedWorkStateItems(snapshot, workflowActivitySource.getWorkflowOwnedAgentToolUseIds())
            : snapshot;
        const sourceFamilies = resolveWorkStateSourceFamiliesFromSnapshot(filtered);
        if (sourceFamilies.length === 0) return;
        // The Claude goal item id (`goal:claude`) is NOT namespaced under its source family
        // (`goal:derived:claude.goal`), so source-family ownership alone cannot REMOVE it on an empty
        // (clear) snapshot — the merge only drops existing items whose id matches an owned id/prefix.
        // Declare the goal item id explicitly so a clear (empty goal snapshot) actually removes it.
        const ownedItemIds = sourceFamilies.includes(CLAUDE_GOAL_WORK_STATE_SOURCE_FAMILY)
            ? [CLAUDE_GOAL_WORK_STATE_ITEM_ID]
            : undefined;
        updateMetadataBestEffort(
            session.client,
            (metadata) => mergeSessionWorkStateIntoMetadata(metadata, {
                nextOwned: filtered,
                ownedSourceFamilies: sourceFamilies,
                ...(ownedItemIds ? { ownedItemIds } : {}),
            }),
            '[remote]',
            'work_state',
        );
    };

    // Centralized Claude native `/goal` SOURCE (plan H6). Goal state arrives as a
    // transcript `attachment` record (`attachment.type === 'goal_status'`) and the
    // `/goal` capability from the system/init `slash_commands`; both travel on the
    // transcript stream the remote unified bridge surfaces through `onMessage`. The
    // same shared source wires the local + unified-standalone launchers (via the
    // transcript projector), so there is ONE goal-source implementation, not three.
    const goalWorkStateSource = createClaudeGoalWorkStateSource({
        backendId: 'claude',
        agentId: 'claude',
        publishWorkStateSnapshot,
        // The CLAUDE transcript session id (NOT the Happier `session.sessionId`) — `goal_status`
        // attachments carry the Claude session id and the source matches against it. Null until the
        // metadata snapshot populates; the source self-learns it from the observed transcript rows.
        getCurrentClaudeSessionId: () => {
            const claudeSessionId = session.client.getMetadataSnapshot?.()?.claudeSessionId;
            return typeof claudeSessionId === 'string' && claudeSessionId.trim().length > 0 ? claudeSessionId.trim() : null;
        },
        logPrefix: '[remote]',
    });
    // G-3/E restart continuity: seed the live-usage accumulator from the last-published Claude goal
    // item in metadata so a restart continues the running total instead of restarting mid-run usage
    // from zero (applies to the unified-remote runner, which feeds full raw transcript rows).
    {
        const metadataSnapshot = session.client.getMetadataSnapshot?.() as Record<string, unknown> | undefined;
        const workStateSnapshot = metadataSnapshot?.sessionWorkStateV1;
        const items = workStateSnapshot && typeof workStateSnapshot === 'object' && Array.isArray((workStateSnapshot as { items?: unknown }).items)
            ? (workStateSnapshot as { items: readonly unknown[] }).items
            : null;
        const goalItem = items?.find((candidate): candidate is Record<string, unknown> =>
            !!candidate && typeof candidate === 'object' && (candidate as { id?: unknown }).id === CLAUDE_GOAL_WORK_STATE_ITEM_ID) ?? null;
        goalWorkStateSource.reseedActiveGoalUsageFromPublishedItem(goalItem);
    }

    // The active remote runner kind, captured from the dispatcher's `onRunnerSelected`. Unified
    // reports null (only it uses the raw transcript channel `onRawTranscriptValue`), so the workflow
    // `onMessage` feed and the goal_status tail can avoid double-feeding the shared sources even when
    // dispatch follows an earlier SDK-stream runner selection.
    let activeRemoteRunnerKind: ClaudeRemoteRunnerKind | null = null;

    // Agent-SDK goal_status side-tail (plan H7, agent-SDK parity): the SDK `--output-format
    // stream-json` stream OMITS transcript attachments, so `goal_status` lives ONLY in the persisted
    // transcript JSONL. The agent-SDK runner has no session scanner (unlike unified/local), so without
    // this narrow follow the `/goal` work-state never loads in agent-SDK mode. Feeds the SAME goal
    // source, goal_status-only (workflow activity rides the richer SDK `onMessage` stream instead).
    const goalStatusTranscriptTail = createClaudeGoalStatusTranscriptTail({
        onGoalStatusValue: (value) => goalWorkStateSource.observeTranscriptMessage(value),
        onRawTranscriptValue: (value) => observeClaudeRuntimeAuthTranscript(session, value),
        logPrefix: '[remote]',
    });
    const maybeStartAgentSdkGoalStatusTail = (transcriptPath: string | null | undefined): void => {
        if (activeRemoteRunnerKind !== 'agentSdk') return;
        void goalStatusTranscriptTail.start(transcriptPath ?? session.transcriptPath ?? null);
    };
    const reportClaudeSubscriptionAccessTokenRefreshCapability = (runner: ClaudeRemoteRunnerKind): void => {
        const metadata = session.client.getMetadataSnapshot?.();
        const sessionId = session.client.sessionId?.trim();
        if (!metadata || !sessionId) return;
        void reportSessionToDaemonIfRunning({
            sessionId,
            metadata: {
                ...metadata,
                claudeSubscriptionAccessTokenRefreshV1: {
                    v: 1,
                    mode: runner === 'agentSdk' ? 'daemon_callback' : 'unavailable',
                },
            },
        }).catch((error) => {
            logger.debug('[remote]: failed to report Claude OAuth refresh callback capability to daemon (non-fatal)', error);
        });
    };

    const providerTaskRuntimeActivityAdapter = session.getProviderTaskRuntimeActivityAdapter();
    const providerRuntimeActivityEvidence = createClaudeRuntimeActivityEvidence({
        providerActivityLedger: session.getProviderTaskActivityLedger() ?? undefined,
    });
    const observeLegacyProviderActivityHook = (hook: SessionHookData): void => {
        if (activeRemoteRunnerKind !== 'legacy') return;
        if (isLivePrimaryClaudeProviderHook(hook, session.sessionId)) {
            session.client.sessionTurnLifecycle?.observeProviderTurnEvent();
        }
        workflowActivitySource?.observeTranscriptMessage(hook, { historicalReplay: false, authenticatedHook: true });
        observeClaudeProviderTaskRuntimeActivityHook({
            hook,
            evidence: providerRuntimeActivityEvidence,
            logger,
            logPrefix: '[remote:legacy-hook]',
            runtimeActivityAdapter: providerTaskRuntimeActivityAdapter,
        });
    };
    session.addClaudeSessionHookCallback(observeLegacyProviderActivityHook);
    const taskOutputCollector = new ClaudeRemoteTaskOutputCollector();
    const subagentFileCollector = new ClaudeRemoteSubagentFileCollector({
        emitImported: (body, meta) => {
            messageQueue.enqueue(body, { meta, sidechainSource: 'archive' });
        },
        // Imported subagent JSONL is presentation/recovery data, not a live typed
        // provider lifecycle producer. Runtime Activity is observed upstream.
        onSourceActivity: () => {},
        resolveJsonlPathForAgentId: ({ agentId, claudeSessionId }) => {
            const sanitized = String(agentId ?? '').trim();
            if (!sanitized) return null;
            return resolveClaudeSubagentJsonlPathForRemoteSession({
                transcriptPath: session.transcriptPath ?? null,
                projectDir: resolveClaudeProjectDir(session),
                claudeSessionId: claudeSessionId ?? session.sessionId,
                agentId: sanitized,
            });
        },
    });
    subagentFileCollectorRef = subagentFileCollector;
    // Set up callback to release delayed messages when permission is requested
    permissionHandler.setOnPermissionRequest((toolCallId: string) => {
        void messageQueue.releaseToolCall(toolCallId);
    });

    // Create SDK to Log converter (pass responses from permissions)
    const sdkToLogConverter = new SDKToLogConverter({
        sessionId: session.sessionId || 'unknown',
        cwd: session.path,
        version: process.env.npm_package_version
    }, permissionHandler.getResponses());

    const teamInboxBridge = createClaudeRemoteTeamInboxBridge({
        claudeConfigDir: resolveClaudeConfigDirOverride(process.env),
        enqueue: (message) => {
            messageQueue.enqueue(message, { meta: { importedFrom: 'claude-team-inbox' } });
        },
    });
    let activeUnifiedTranscriptBinding: Readonly<{
        isActive: () => boolean;
        shouldSuppressTranscriptMessage: (message: RawJSONLines) => boolean;
    }> | null = null;
    const teamInboxIntervalId = setInterval(() => {
        void teamInboxBridge.syncAll();
    }, 3000);

    const seededTranscriptHistorySessionIds = new Set<string>();
    const seedClaudeTranscriptHistory = async (
        sessionId: string | null,
        transcriptPath: string | null,
        observeWorkflowHistory = false,
    ): Promise<void> => {
        const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (!sid) return;
        if (seededTranscriptHistorySessionIds.has(sid)) return;

        const resolvedTranscriptPath = (() => {
            try {
                return resolveClaudeSessionTranscriptPath(sid, session.path, transcriptPath, resolveClaudeConfigDirOverride(process.env));
            } catch {
                return '';
            }
        })();
        if (!resolvedTranscriptPath) return;

        seededTranscriptHistorySessionIds.add(sid);
        try {
            const messages = await readClaudeSessionJsonlMessages({
                sessionFilePath: resolvedTranscriptPath,
                logLabel: 'CLAUDE_TRANSCRIPT_HISTORY_SEED',
                ...(observeWorkflowHistory ? {
                    observeFullHistory: true as const,
                    onJsonValue: (value: unknown) => workflowActivitySource?.observeTranscriptMessage(value, { historicalReplay: true }),
                } : {}),
            });
            for (const m of messages) {
                try {
                    teamInboxBridge.observe(normalizeClaudeToolUseNamesInRawJsonLines(m));
                } catch {
                    // ignore malformed history lines
                }
            }
            await teamInboxBridge.syncAll();
        } catch (error) {
            if (observeWorkflowHistory) {
                seededTranscriptHistorySessionIds.delete(sid);
                await providerTaskRuntimeActivityAdapter?.handleRuntimeLoss('claude_startup_transcript_history_unavailable');
                throw error;
            }
            logger.debug('[remote]: failed seeding team inbox from transcript path (non-fatal)', { error });
        }
    };

    async function recordClaudeRemotePromptTurnStarted(): Promise<void> {
        try {
            await session.client.sessionTurnLifecycle?.beginTurn({ provider: 'claude' });
        } catch (error) {
            logger.debug('[remote]: Failed to record Claude remote turn start (non-fatal)', error);
        }
    }

    // Schedules and team coordination may live inside the child. Until their release/resume contract
    // is established, observing their creation conservatively excludes this activation from reclamation.
    let launchStartedResidentProviderWork = false;
    function onMessage(message: SDKMessage) {
        if (!launchStartedResidentProviderWork && startsResidentProviderWork(message)) {
            launchStartedResidentProviderWork = true;
        }
        // The Agent SDK owns its live provider-task feed internally and Unified owns the raw JSONL
        // feed. Legacy stream-json reaches this shared callback, so route only that mode here to
        // keep one tuple ledger without double publication.
        if (activeRemoteRunnerKind === 'legacy') {
            observeClaudeProviderTaskRuntimeActivityRow({
                row: message,
                evidence: providerRuntimeActivityEvidence,
                logger,
                logPrefix: '[remote:legacy]',
                runtimeActivityAdapter: providerTaskRuntimeActivityAdapter,
            });
        }

        // Claude Dynamic Workflow ACTIVITY source (agent-SDK / legacy runners): these runners deliver
        // the `Workflow` tool-use anchor + `task_started`/`task_progress` (workflow_progress[]) /
        // `task_notification` lifecycle through `onMessage`. The gate ensures the unified runner — which
        // feeds the SAME source via `onRawTranscriptValue` and whose visible-transcript `onMessage`
        // still carries the `Workflow` anchor — does NOT double-feed it.
        routeClaudeSdkMessageToWorkflowSource({ message, runnerKind: activeRemoteRunnerKind, workflowActivitySource });

        // Native Claude `/goal` source (agent-SDK path): the UNIFIED-terminal runner
        // delivers goal_status on the RAW transcript channel (onRawTranscriptValue,
        // plan H7) because the scanner strips attachments before `onMessage`. This
        // branch only covers the theoretical agent-SDK case (which emits no
        // goal_status by design — stream-json omits transcript attachments). Route it
        // through the shared goal source, then stop: attachment records are control
        // bookkeeping, never conversation, and must not reach the visible transcript.
        if ((message as { type?: unknown }).type === 'attachment') {
            goalWorkStateSource.observeTranscriptMessage(message);
            return;
        }

        if (message.type === 'system') {
            // H1: the system/init record carries `slash_commands`; gate `/goal`
            // capability (fail-closed) on the same transcript path goal_status uses.
            goalWorkStateSource.observeTranscriptMessage(message);
        }

        let releaseIds: string[] = [];

        if (message.type === 'assistant') {
            const content = Array.isArray((message as SDKAssistantMessage).message?.content)
                ? (message as SDKAssistantMessage).message.content
                : [];
            for (const block of content) {
                if (!block || typeof block !== 'object') continue;
                if (block.type !== 'tool_use') continue;
                const callId = typeof block.id === 'string' ? block.id : '';
                const toolName = typeof block.name === 'string' ? block.name : '';
                const rawInput = block.input;
                const args = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
                    ? rawInput as Record<string, unknown>
                    : {};
                if (!callId || !toolName) continue;
                turnChangeTracker.observeToolCall({
                    callId,
                    toolName,
                    args,
                    parentToolUseId: (message as SDKAssistantMessage).parent_tool_use_id,
                });
                if (isClaudeExplicitDiffToolInput(toolName, args)) {
                    suppressedExplicitDiffCallIds.add(callId);
                }
            }
        }

        if (message.type === 'user') {
            const content = Array.isArray((message as SDKUserMessage).message?.content)
                ? (message as SDKUserMessage).message.content
                : [];
            for (const block of content) {
                if (!block || typeof block !== 'object') continue;
                if (block.type !== 'tool_result') continue;
                const callId = typeof block.tool_use_id === 'string' ? block.tool_use_id : '';
                if (!callId) continue;
                turnChangeTracker.observeToolResult({
                    callId,
                    isError: block.is_error === true,
                });
                if (block.is_error === true) {
                    suppressedExplicitDiffCallIds.delete(callId);
                }
            }
        }

        if (message.type === 'result') {
            if (message.subtype === 'success' && !readClaudeSdkResultFailureCode(message)) {
                const turnChangeSet = turnChangeTracker.completeTurn({
                    sessionId: session.sessionId ?? session.client.sessionId ?? 'unknown',
                    status: 'completed',
                });
                if (turnChangeSet) {
                    const diffCallId = `claude-diff-${turnChangeSet.turnId}`;
                    const syntheticMessages: SDKMessage[] = [
                        {
                            type: 'assistant',
                            parent_tool_use_id: null,
                            message: {
                                role: 'assistant',
                                content: [
                                    {
                                        type: 'tool_use',
                                        id: diffCallId,
                                        name: 'Diff',
                                        input: buildTurnChangeSetDiffInput({
                                            turnChangeSet,
                                            protocol: 'claude',
                                            rawToolName: 'ClaudeTurnDiff',
                                        }),
                                    },
                                ],
                            },
                        },
                        {
                            type: 'user',
                            parent_tool_use_id: null,
                            message: {
                                role: 'user',
                                content: [
                                    {
                                        type: 'tool_result',
                                        tool_use_id: diffCallId,
                                        content: { status: 'completed' },
                                    },
                                ],
                            },
                        },
                    ];

                    for (const syntheticMessage of syntheticMessages) {
                        const converted = sdkToLogConverter.convert(syntheticMessage);
                        if (converted) {
                            messageQueue.enqueue(converted);
                        }
                    }
                }
                suppressedExplicitDiffCallIds.clear();
            } else {
                turnChangeTracker.resetTurn();
                suppressedExplicitDiffCallIds.clear();
            }
        }

        if (message && message.type === 'assistant') {
            const parentToolUseId =
                typeof (message as any).parent_tool_use_id === 'string' ? (message as any).parent_tool_use_id.trim() : '';
            if (!parentToolUseId) {
                const content = Array.isArray((message as SDKAssistantMessage).message?.content)
                    ? (message as SDKAssistantMessage).message.content
                    : [];
                const textParts = content
                    .map((block) => (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string'
                        ? block.text
                        : ''))
                    .filter((part) => part.length > 0);
                if (textParts.length > 0) {
                    turnAssistantPreviewTracker.replace(textParts.join('\n\n'));
                }
            }
        }

        // Write to message log
        formatClaudeMessageForInk(message, messageBuffer);

        // Write to permission handler for tool id resolving
        permissionHandler!.onMessage(message);

        const taskOutputIngest = taskOutputCollector.observe(message);
        subagentFileCollector.observe(message);

        if (message.type === 'user') {
            turnAssistantPreviewTracker.reset();
            let umessage = message as SDKUserMessage;
            if (umessage.message.content && Array.isArray(umessage.message.content)) {
                for (let c of umessage.message.content) {
                    if (c.type === 'tool_result' && c.tool_use_id) {
                        // When tool result received, release any delayed messages for this tool call
                        releaseIds.push(c.tool_use_id);
                    }
                }
            }
        }

        // Convert SDK message to log format and send to client
        let msg = message;

        if (message.type === 'assistant') {
            const assistantContent = Array.isArray((message as SDKAssistantMessage).message?.content)
                ? (message as SDKAssistantMessage).message.content
                : [];
            const filteredContent = assistantContent.filter((block) => {
                if (!block || typeof block !== 'object') return false;
                if (block.type !== 'tool_use') return true;
                const callId = typeof block.id === 'string' ? block.id : '';
                return !callId || !suppressedExplicitDiffCallIds.has(callId);
            });
            if (filteredContent.length !== assistantContent.length) {
                msg = {
                    ...(message as SDKAssistantMessage),
                    message: {
                        ...(message as SDKAssistantMessage).message,
                        content: filteredContent,
                    },
                };
            }

        }

        if (message.type === 'user') {
            const rawUserContent = (message as SDKUserMessage).message?.content;
            const userContent = Array.isArray(rawUserContent) ? rawUserContent : [];
            const filteredContent = userContent.filter((block) => {
                if (!block || typeof block !== 'object') return false;
                if (block.type !== 'tool_result') return true;
                const callId = typeof block.tool_use_id === 'string' ? block.tool_use_id : '';
                return !callId || !suppressedExplicitDiffCallIds.has(callId);
            });
            if (filteredContent.length !== userContent.length) {
                msg = {
                    ...(message as SDKUserMessage),
                    message: {
                        ...(message as SDKUserMessage).message,
                        content: filteredContent,
                    },
                };
            }
        }

        if (message.type === 'result' && !message.parent_tool_use_id && !isReplaySdkMessage(message)) {
            applyClaudeResultContextWindow({
                client: session.client,
                reconcileModels: session.reconcileSessionModels,
                modelId: sdkToLogConverter.readTurnMainModelId(),
                modelUsage: (message as SDKResultMessage).modelUsage,
                logPrefix: '[remote]',
            });
        }
        const logMessage = sdkToLogConverter.convert(msg);
        if (logMessage) {
            try {
                teamInboxBridge.observe(logMessage);
            } catch {
                // ignore
            }

            const taskOutputToolUseIds = new Set<string>();
            for (const info of taskOutputIngest.taskOutputToolResults) {
                taskOutputToolUseIds.add(info.toolUseId);
            }

            // Add permissions field to tool result content
            if (logMessage.type === 'user' && logMessage.message?.content) {
                const content = Array.isArray(logMessage.message.content)
                    ? logMessage.message.content
                    : [];

                // Modify the content array to add permissions to each tool_result
                for (let i = 0; i < content.length; i++) {
                    const c = content[i];
                    if (c.type === 'tool_result' && c.tool_use_id) {
                        const responses = permissionHandler!.getResponses();
                        const response = responses.get(c.tool_use_id);

                        if (response) {
                            const permissions: PermissionsField = {
                                date: response.receivedAt || Date.now(),
                                result: response.approved ? 'approved' : 'denied'
                            };

                            // Add optional fields if they exist
                            if (response.mode) {
                                permissions.mode = response.mode;
                            }

                            const allowedTools = response.allowedTools ?? response.allowTools;
                            if (allowedTools && allowedTools.length > 0) {
                                permissions.allowedTools = allowedTools;
                            }

                            // Add permissions directly to the tool_result content object
                            content[i] = {
                                ...c,
                                permissions
                            };
                        }

                        if (taskOutputToolUseIds.has(c.tool_use_id)) {
                            // TaskOutput tool_result payloads can be huge (JSONL transcript). Keep the main transcript compact.
                            content[i] = {
                                ...content[i],
                                content: '',
                            };
                        }
                    }
                }
            }

            // Queue message with optional delay for tool calls
            if (logMessage.type === 'assistant' && message.type === 'assistant') {
                const assistantMsg = message as SDKAssistantMessage;
                const toolCallIds: string[] = [];

                if (assistantMsg.message.content && Array.isArray(assistantMsg.message.content)) {
                    for (const block of assistantMsg.message.content) {
                        if (block.type === 'tool_use' && block.id) {
                            toolCallIds.push(block.id);
                        }
                    }
                }

                if (toolCallIds.length > 0) {
                    // Check if this is a sidechain tool call (has parent_tool_use_id)
                    const isSidechain =
                        typeof assistantMsg.parent_tool_use_id === 'string' && assistantMsg.parent_tool_use_id.trim().length > 0;

                    if (!isSidechain) {
                        // Top-level tool call - queue with delay
                        messageQueue.enqueue(logMessage, {
                            delay: 250,
                            toolCallIds,
                            releaseToolCallIds: releaseIds.length > 0 ? releaseIds : undefined,
                        });
                        return; // Don't queue again below
                    }
                }
            }

            if (
                activeUnifiedTranscriptBinding?.isActive() === true
                && activeUnifiedTranscriptBinding.shouldSuppressTranscriptMessage(logMessage)
            ) {
                return;
            }

            // Queue all other messages immediately (no delay)
            messageQueue.enqueue(logMessage, {
                sidechainSource: 'live',
                releaseToolCallIds: releaseIds.length > 0 ? releaseIds : undefined,
            });
        }

        for (const imported of taskOutputIngest.imported) {
            messageQueue.enqueue(imported.body, { meta: imported.meta, sidechainSource: 'archive' });
        }

        // Insert a fake message to start the sidechain
        if (message.type === 'assistant') {
            let umessage = message as SDKAssistantMessage;
            if (umessage.message.content && Array.isArray(umessage.message.content)) {
                for (let c of umessage.message.content) {
                    if (
                        c.type === 'tool_use' &&
                        typeof c.name === 'string' &&
                        typeof c.id === 'string' &&
                        isGenericSubAgentToolName(c.name) &&
                        c.input &&
                        typeof (c.input as any).prompt === 'string'
                    ) {
                        const logMessage2 = sdkToLogConverter.convertSidechainUserMessage(c.id, (c.input as any).prompt);
                        if (logMessage2) {
                            messageQueue.enqueue(logMessage2);
                        }
                    }
                }
            }
        }
    }

    let inFlightSteerAvailabilitySnapshot: ClaudeInFlightSteerAvailabilitySnapshot = {
        available: false,
        reason: 'unsafe_window',
    };
    let agentSdkInFlightSteerCapabilityPublisher: ReturnType<
        typeof createClaudeInFlightSteerCapabilityPublisher
    > | null = null;
    const disposeAgentSdkInFlightSteerCapabilityPublisher = (
        publisher: ReturnType<typeof createClaudeInFlightSteerCapabilityPublisher> | null,
    ) => publisher?.dispose();
    let refreshInFlightSteerAvailability: (() => Promise<ClaudeInFlightSteerAvailabilitySnapshot>) | null = null;
    let applyActiveLaunchPermissionMetadata: ReturnType<typeof createClaudeUnifiedTerminalMetadataModeApplier> | null = null;
    let applyAgentSdkPermissionMode: ((permissionMode: PermissionMode) => Promise<void>) | null = null;
    const inputConsumer = createClaudePendingAwareInputConsumer(session, {
        resolveActiveTurnSteerability: () => (
            inFlightSteerAvailabilitySnapshot.available ? 'steerable' : 'unsteerable'
        ),
        refreshActiveTurnSteerability: async () => {
            const refresh = refreshInFlightSteerAvailability;
            if (!refresh) {
                return inFlightSteerAvailabilitySnapshot.available ? 'steerable' : 'unsteerable';
            }
            const snapshot = await refresh();
            return snapshot.available ? 'steerable' : 'unsteerable';
        },
        onMetadataUpdate: async () => {
            const currentPermissionHandler = permissionHandler;
            if (!currentPermissionHandler) return;
            const updated = syncClaudePermissionModeFromMetadata({
                session,
                permissionHandler: currentPermissionHandler,
            });
            if (!updated) return;
            logger.debug(`[remote]: Permission mode updated from metadata to: ${updated}`);
            await applyAgentSdkPermissionMode?.(updated);
            await applyActiveLaunchPermissionMetadata?.(updated);
        },
    });

    try {
        let pending: Readonly<{
            batch: MessageBatch<EnhancedMode, string>;
            finalize?: Awaited<ReturnType<typeof prepareClaudeQueuedPromptForDispatch>>;
        }> | null = null;
        let activeRuntimeModeKind: NormalizedClaudeRemoteModeKind | null = options.initialMode
            ? normalizeClaudeRemoteMode(options.initialMode).kind
            : null;

        const pinBatchToActiveRuntime = (
            batch: MessageBatch<EnhancedMode, string>,
        ): MessageBatch<EnhancedMode, string> => {
            activeRuntimeModeKind ??= normalizeClaudeRemoteMode(batch.mode).kind;
            const mode = pinClaudeRemoteModeToActiveRuntime(batch.mode, activeRuntimeModeKind);
            if (mode === batch.mode) return batch;
            return {
                ...batch,
                mode,
                hash: hashClaudeEnhancedModeForQueue(mode),
            };
        };

        // Track session ID to detect when it actually changes
        // This prevents context loss when mode changes (permission mode, model, etc.)
        // without starting a new session. Only reset parent chain when session ID
        // actually changes (e.g., new session started or /clear command used).
        // See: https://github.com/anthropics/happy-cli/issues/143
        let previousSessionId: string | null | undefined = undefined;
        let forceNewSession = false;
        let waitForMessageBeforeNextLaunch = false;
        let consecutiveUnifiedParkRelaunches = 0;
        let recentPrimaryProviderUnavailableForPromptDelivery: ClaudeUnifiedProviderUnavailablePromptDeliveryWindow | null = null;
        let usageLimitDialogVisible = false;
        const resetUnifiedParkRelaunchBudget = (): void => {
            consecutiveUnifiedParkRelaunches = 0;
        };
        const recordPrimaryProviderUnavailableForPromptDelivery = (details: NormalizedProviderUsageLimitDetailsV1): void => {
            if (details.sourcedFromSidechain === true) return;
            const observedAtMs = Date.now();
            const unavailableUntilMs = resolveClaudeUnifiedProviderUnavailableUntilMs(details, observedAtMs);
            recentPrimaryProviderUnavailableForPromptDelivery = unavailableUntilMs === null
                ? null
                : { unavailableUntilMs };
        };
        const surfaceRemoteRateLimitRuntimeIssue = async (
            details: NormalizedProviderUsageLimitDetailsV1,
        ): Promise<void> => {
            recordPrimaryProviderUnavailableForPromptDelivery(details);
            await surfaceClaudeRateLimitRuntimeIssue(session, details, '[remote]');
        };
        const recordRemoteQuotaEvidence = async (windows: readonly NormalizedProviderUsageLimitDetailsV1[]): Promise<void> => {
            await recordClaudeRateLimitQuotaEvidence(session, windows, '[remote]');
        };
        // Initial goal (P1-E4): consumed once from the daemon-provided env so the FIRST unified
        // launch injects `/goal <objective>`; a park/respawn relaunch must not re-inject it.
        let pendingInitialGoalObjective = readDaemonInitialGoalFromEnv()?.objective?.trim() || null;
        const consumeInitialGoalObjectiveForUnified = (): string | undefined => {
            const objective = pendingInitialGoalObjective;
            pendingInitialGoalObjective = null;
            return objective ?? undefined;
        };
        const consumeUnifiedParkRelaunchBudget = (): boolean => {
            consecutiveUnifiedParkRelaunches += 1;
            if (consecutiveUnifiedParkRelaunches <= MAX_CONSECUTIVE_REMOTE_UNIFIED_PARK_RELAUNCHES) {
                return true;
            }
            const message = `Claude unified terminal failed ${MAX_CONSECUTIVE_REMOTE_UNIFIED_PARK_RELAUNCHES + 1} times in a row. Not retrying automatically; your queued message remains redeliverable when the session restarts.`;
            messageBuffer.addMessage(message, 'status');
            session.client.sendSessionEvent({
                type: 'message',
                message,
            });
            return false;
        };
        while (!exitReason) {
            if (activeRuntimeModeKind === 'agentSdk' || activeRuntimeModeKind === 'legacy') {
                // Each owned provider launch waits for Pending before starting its observer.
                // Publish idle after a stopped local/remote provider as well as on first entry.
                await session.getProviderTaskRuntimeActivityAdapter()?.publishBeforeRuntimeStart(
                    'claude-remote-provider-not-started',
                );
            }
            logger.debug('[remote]: launch');
            messageBuffer.addMessage('═'.repeat(40), 'status');

            // Only reset parent chain and show "new session" message when session ID actually changes
            const isNewSession = forceNewSession || session.sessionId !== previousSessionId;
            if (isNewSession) {
                messageBuffer.addMessage('Starting new Claude session...', 'status');
                await permissionHandler.resetAndFlush(); // Reset permissions before starting new session
                sdkToLogConverter.resetParentChain(); // Reset parent chain for new conversation
                subagentFileCollector.cleanup(); // Stop any watchers from prior sessions (subagent JSONL lives under session id).
                turnChangeTracker.resetTurn();
                suppressedExplicitDiffCallIds.clear();
                logger.debug(`[remote]: New session detected (previous: ${previousSessionId}, current: ${session.sessionId})`);
                forceNewSession = false;
            } else {
                messageBuffer.addMessage('Continuing Claude session...', 'status');
                logger.debug(`[remote]: Continuing existing session: ${session.sessionId}`);
            }

            previousSessionId = session.sessionId;
            const sessionIdAtLaunchStart = session.sessionId;
            const controller = new AbortController();
            abortController = controller;
            // Idle exit only stops a child this launch actually started with a prompt.
            let launchDeliveredPrompt = false;
            launchStartedResidentProviderWork = false;
            if (terminationSignal?.aborted) {
                // Termination arrived between launches; never start another provider run.
                controller.abort(terminationSignal.reason ?? 'claude-runner-termination');
            }
            abortFuture = new Future<void>();
            didUserAbortThisLaunch = false;
            let mode: EnhancedMode | null = null;
            let remoteProviderInputOutcomes: ReturnType<typeof createClaudeRemoteProviderInputOutcomeBridge> | null = null;
            let applyUnifiedTerminalMetadataMode: ((mode: EnhancedMode) => Promise<ClaudeUnifiedRuntimeControlApplyResult>) | null = null;
            const dialogChoiceBroker = new ClaudeUnifiedDialogChoiceBroker(session);
            const applyUnifiedTerminalPermissionMetadata = createClaudeUnifiedTerminalMetadataModeApplier({
                getCurrentMode: () => mode,
                getApplier: () => applyUnifiedTerminalMetadataMode,
            });
            applyActiveLaunchPermissionMetadata = applyUnifiedTerminalPermissionMetadata;
            let didReplaySeedBootstrap = false;
            // Retiring the replay seed is scoped to Claude accepting the prompt it was prefixed
            // to, so the seed survives a prompt the provider never received.
            const replaySeedRetirement = createProviderPromptAcceptanceSettlement();
            let unifiedTerminalLaunchOptionsHash: string | null = null;
            let lastUnifiedTerminalRestartOnlyNoticeHash: string | null = null;
            let readyTurnContext: ReadyNotificationTurnContext | undefined;
            const beginReadyNotificationTurn = () => {
                if (typeof session.client.beginTurnAssistantTextSnapshot !== 'function') return;
                const startSeqExclusive = typeof session.client.getLastObservedMessageSeq === 'function'
                    ? session.client.getLastObservedMessageSeq()
                    : null;
                const turnToken = session.client.beginTurnAssistantTextSnapshot({ startSeqExclusive });
                readyTurnContext = { turnToken, startSeqExclusive };
            };
            const shouldDeferTurnStartUntilTerminalInjection = (nextMode: EnhancedMode): boolean =>
                nextMode.claudeUnifiedTerminalEnabled === true;
            const shouldTreatModeChangeAsRelaunchBoundary = (currentMode: EnhancedMode | null, nextMode: EnhancedMode, hashChanged: boolean, isolate: boolean): boolean => {
                if (isolate) return true;
                if (!hashChanged) return false;
                return !(currentMode?.claudeUnifiedTerminalEnabled === true && nextMode.claudeUnifiedTerminalEnabled === true);
            };
            const shouldSurfaceUnifiedTerminalRestartOnlyOptionsNotice = (
                currentMode: EnhancedMode | null,
                nextMode: EnhancedMode,
                launchOptionsChanged: boolean,
            ): boolean =>
                launchOptionsChanged
                && currentMode?.claudeUnifiedTerminalEnabled === true
                && nextMode.claudeUnifiedTerminalEnabled === true;
            const surfaceUnifiedTerminalRestartOnlyOptionsNotice = (
                currentMode: EnhancedMode | null,
                nextMode: EnhancedMode,
                nextHash: string,
            ): void => {
                if (lastUnifiedTerminalRestartOnlyNoticeHash === nextHash) return;
                lastUnifiedTerminalRestartOnlyNoticeHash = nextHash;
                const changes = buildUnifiedTerminalRuntimeConfigRestartChanges(currentMode, nextMode);
                // When the TUI runtime-control controller is active it applies model/permission/effort live
                // and reports max-thinking as unsupported through the verified-control outcome path, so those
                // keys must NOT also ride the blanket restart/unsupported notice. Truly launch-only options
                // (fallbackModel, host/launchOption) keep the restart notice.
                const tuiControllerHandledKeys: ReadonlySet<ClaudeRuntimeConfigOutcomeChange['key']> = tuiRuntimeControlEnabled
                    ? new Set(['model', 'permissionMode', 'reasoningEffort', 'maxThinkingTokens'])
                    : new Set();
                const unsupportedChanges = changes.filter(
                    (change) => change.key === 'maxThinkingTokens' && !tuiControllerHandledKeys.has(change.key),
                );
                const restartChanges = changes.filter(
                    (change) => change.key !== 'maxThinkingTokens' && !tuiControllerHandledKeys.has(change.key),
                );

                if (restartChanges.length > 0) {
                    session.client.sendSessionEvent({
                        type: 'message',
                        message: CLAUDE_UNIFIED_TERMINAL_RESTART_ONLY_OPTIONS_MESSAGE,
                    });
                    session.client.sendSessionEvent(buildClaudeUnifiedRuntimeConfigOutcomeSessionEvent({
                        status: 'requires_restart',
                        reason: 'unified_terminal_launch_options_changed',
                        message: CLAUDE_UNIFIED_TERMINAL_RESTART_ONLY_OPTIONS_MESSAGE,
                        changes: restartChanges,
                    }));
                }
                if (unsupportedChanges.length > 0) {
                    session.client.sendSessionEvent({
                        type: 'message',
                        message: CLAUDE_UNIFIED_TERMINAL_UNSUPPORTED_OPTIONS_MESSAGE,
                    });
                    session.client.sendSessionEvent(buildClaudeUnifiedRuntimeConfigOutcomeSessionEvent({
                        status: 'unsupported',
                        reason: 'unified_terminal_unsupported_options_changed',
                        message: CLAUDE_UNIFIED_TERMINAL_UNSUPPORTED_OPTIONS_MESSAGE,
                        changes: unsupportedChanges,
                    }));
                }
            };
            const beginPromptTurn = async (): Promise<void> => {
                beginReadyNotificationTurn();
                await recordClaudeRemotePromptTurnStarted();
            };
            const isUnifiedTerminalTranscriptActive = (): boolean =>
                activeRuntimeModeKind === 'unifiedTerminal';
            let surfaceUnifiedTerminalRuntimeIssue: (
                error: unknown,
                options?: Readonly<{ deferAmbiguousRuntimeIssue?: boolean | undefined }>,
            ) => Promise<ClaudeUnifiedTerminalRuntimeIssueSurfaceResult> = async () => false;
            try {
                const waitForNextBatch = async (selection?: PendingInputSelection): Promise<MessageBatch<EnhancedMode, string> | null> => {
                    const batch = await inputConsumer.waitForNextInput({
                        abortSignal: controller.signal,
                        ...(selection ? { selection } : {}),
                    });
                    if (!batch) return null;
                    const localId = readSinglePendingDeliveryLocalId(batch.userMessageLocalIds);
                    if (!localId) {
                        throw new Error('Canonical Pending provider input requires exactly one nonblank localId');
                    }
                    const pinnedBatch = pinBatchToActiveRuntime({ ...batch, userMessageLocalIds: [localId] });
                    // SDK resume does not replay historical Agent launches and acknowledgements.
                    // Runtime selection is now known; observe aliases before returning its first
                    // input to the dispatcher, which can then construct the SDK query and hooks.
                    // Seed only a resumable id: a provisional, never-materialized id names no
                    // conversation, and demanding its transcript would fail the fresh start.
                    session.adoptExplicitResumeSessionIdFromArgs();
                    const resumeIdentity = session.getResumableSessionIdentity();
                    await seedClaudeTranscriptHistory(
                        resumeIdentity?.sessionId ?? null,
                        resumeIdentity?.transcriptPath ?? null,
                        activeRuntimeModeKind === 'agentSdk' && workflowActivitySource !== null,
                    );
                    return pinnedBatch;
                };
                const isProviderIdleForExit = (): boolean => {
                    if (session.thinking || session.client.hasActiveCanonicalTurn?.() !== false) return false;
                    const agentState = session.client.getAgentStateSnapshot?.();
                    if (!agentState || goalWorkStateSource.hasActiveGoal()) return false;
                    const attention = deriveActivitySummaryFromAgentState(agentState);
                    if (attention.pendingPermissionRequestCount > 0 || attention.pendingUserActionRequestCount > 0) return false;
                    const providerTaskState = providerTaskRuntimeActivityAdapter?.readCurrentState()
                        ?? (providerRuntimeActivityEvidence.providerActivityLedger.hasActiveProviderTasks() ? 'active' : 'idle');
                    return providerTaskState === 'idle';
                };
                // Stops an idle provider child (and the MCP servers it spawned) by ending its prompt
                // stream, the same clean path as a mode-change relaunch. The next launch spawns lazily
                // on the next prompt and resumes the same Claude session.
                const waitForNextBatchOrIdleExit = async (selection?: PendingInputSelection): Promise<MessageBatch<EnhancedMode, string> | null> => {
                    const next = waitForNextBatch(selection);
                    if (mode?.claudeRemoteIdleReclaimEnabled !== true) return next;
                    const appTimeoutMinutes = CLAUDE_REMOTE_PROVIDER_FIELDS.claudeRemoteIdleReclaimTimeoutMinutes.schema
                        .safeParse(mode.claudeRemoteIdleReclaimTimeoutMinutes).data
                        ?? CLAUDE_REMOTE_PROVIDER_SETTINGS_DEFAULTS.claudeRemoteIdleReclaimTimeoutMinutes;
                    const idleExitMs = configuration.claudeRemoteIdleExitMs ?? appTimeoutMinutes * 60_000;
                    if (idleExitMs <= 0 || !launchDeliveredPrompt || activeRuntimeModeKind === 'unifiedTerminal') return next;
                    // `/checkpoints` and `/rewind` read checkpoint ids held only by the running Agent SDK
                    // runner; a restart would forget them.
                    if (mode?.claudeRemoteEnableFileCheckpointing === true) return next;
                    // The Agent SDK pump asks for the next prompt while a turn is still running, so
                    // idle time is measured from the last observed activity, not from this call.
                    let lastBusyAtMs = Date.now();
                    let waitMs = idleExitMs;
                    for (;;) {
                        let idleTimer: ReturnType<typeof setTimeout> | undefined;
                        const idle = new Promise<'idle'>((resolve) => {
                            idleTimer = setTimeout(() => resolve('idle'), waitMs);
                        });
                        const winner = await Promise.race([next, idle]).finally(() => clearTimeout(idleTimer));
                        if (winner !== 'idle') return winner;
                        const now = Date.now();
                        if (launchStartedResidentProviderWork || !isProviderIdleForExit()) {
                            lastBusyAtMs = now;
                            waitMs = idleExitMs;
                            continue;
                        }
                        const quietForMs = now - Math.max(lastBusyAtMs, session.thinkingChangedAtMs);
                        if (quietForMs < idleExitMs) {
                            waitMs = idleExitMs - quietForMs;
                            continue;
                        }
                        logger.infoFile('[remote]: stopping idle Claude provider', { idleExitMs, quietForMs, sessionId: session.sessionId });
                        // Leave the input wait to the launch-finished abort instead of cancelling it here:
                        // a batch it already took becomes the next launch's first prompt.
                        void next.then((batch) => {
                            if (batch) pending = { batch };
                        }, (error: unknown) => {
                            logger.infoFile('[remote]: input wait failed after idle provider exit', { error: String(error) });
                        });
                        return null;
                    }
                };

                const takeBatchDeliveryAttributionForProvider = (batch: MessageBatch<EnhancedMode, string>) =>
                    readClaudeRemoteProviderPromptAttribution({
                        message: batch.message,
                        mode: batch.mode,
                        maxUserMessageSeq: batch.maxUserMessageSeq,
                        userMessageLocalIds: batch.userMessageLocalIds,
                        providerAcceptancePending: batch.providerAcceptancePending,
                        pendingProviderAction: batch.pendingProviderAction,
                        pendingRequestedAction: batch.pendingRequestedAction,
                    });

                const resolveQueuedPromptForProvider = async (
                    batch: MessageBatch<EnhancedMode, string>,
                    finalize: Awaited<ReturnType<typeof prepareClaudeQueuedPromptForDispatch>>,
                    signal?: AbortSignal,
                ): Promise<string> => {
                    // Complete acceptance-triggered metadata settlement before reading the next
                    // seed snapshot, then bind this exact prompt even when it carries no seed.
                    await replaySeedRetirement.drain();
                    signal?.throwIfAborted();
                    const resolution = await finalize(didReplaySeedBootstrap);
                    signal?.throwIfAborted();
                    didReplaySeedBootstrap = resolution.didBootstrap;
                    replaySeedRetirement.register(
                        readSinglePendingDeliveryLocalId(batch.userMessageLocalIds),
                        resolution.seedApplied
                            ? resolution.settleReplaySeedOnProviderAcceptance
                            : null,
                    );
                    return resolution.message;
                };

                if (waitForMessageBeforeNextLaunch) {
                    waitForMessageBeforeNextLaunch = false;
                    messageBuffer.addMessage('Claude Code exited unexpectedly. Waiting for the next message to retry...', 'status');
                    const msg = await waitForNextBatch();
                    if (!msg) {
                        if (exitReason) {
                            continue;
                        }
                        if (session.queue.isClosed()) {
                            exitReason = 'exit';
                            continue;
                        }
                        // If we were aborted without an explicit exit/switch request (e.g. detached client),
                        // stay parked to avoid a tight retry loop.
                        waitForMessageBeforeNextLaunch = true;
                        continue;
                    }
                    pending = { batch: msg };
                }

                const readyHandler = createClaudeReadyHandler({
                    session: session.client,
                    pushSender: session.pushSender,
                    waitingForCommandLabel: 'Claude',
                    logPrefix: '[remote]',
                    transcriptOrder: messageQueue,
                    assistantPreviewTracker: turnAssistantPreviewTracker,
                    getPending: () => pending?.batch ?? null,
                    getQueueSize: () => session.queue.size(),
                    hasOnlyBlockedPendingWork: () => session.client.hasOnlyBlockedPendingWork?.() === true,
                    accountSettings: session.accountSettings ?? null,
                    settingsSecretsReadKeys: session.accountSettingsSecretsReadKeys,
                    includeAssistantPreviewText:
                        session.accountSettings?.notificationsSettingsV1?.readyIncludeMessageText !== false,
                    shouldSendPush: () => shouldSendReadyPushNotification(session.accountSettings ?? null),
                });
                const unifiedBinding = bindClaudeUnifiedTerminalSession({
                    session: session.client,
                    logPrefix: '[remote]',
                    acceptedPromptEchoWindowMs: configuration.claudeUnifiedTerminalAcceptedPromptEchoWindowMs,
                    onMessage: (message) => {
                        messageQueue.enqueue(message, { sidechainSource: 'live' });
                    },
                    onReady: (context) => {
                        readyHandler(context);
                    },
                    onTurnInterruptChanged: (handler) => {
                        turnInterrupt = handler;
                    },
                    onPromptTurnStarted: () => {
                        // This callback is emitted only for an accepted new turn. In-flight steers stay attached
                        // to the already-active turn, so the hook lifecycle bridge remains the serial task owner.
                        session.setThinkingWithoutTaskLifecycle(true);
                    },
                });
                recordUnifiedPromptTurnCancelled = unifiedBinding.recordPromptTurnCancelled;
                await unifiedBinding.seedPersistedPromptEchoes();
                surfaceUnifiedTerminalRuntimeIssue = async (
                    error: unknown,
                    options?: Readonly<{ deferAmbiguousRuntimeIssue?: boolean | undefined }>,
                ): Promise<ClaudeUnifiedTerminalRuntimeIssueSurfaceResult> =>
                    handleClaudeUnifiedTerminalRuntimeIssuePendingDeliveryBlock({
                        error,
                        providerUnavailableWindow: recentPrimaryProviderUnavailableForPromptDelivery,
                        setProviderUnavailableWindow: (window) => {
                            recentPrimaryProviderUnavailableForPromptDelivery = window;
                        },
                        blockPendingMessageDelivery: session.client.blockPendingMessageDelivery?.bind(session.client),
                        logPrefix: '[remote]',
                        logDebug: (message, logError) => logger.debug(message, logError),
                        deferAmbiguousRuntimeIssue: options?.deferAmbiguousRuntimeIssue,
                        beforeSurfaceRuntimeIssue: () => session.onThinkingChange(false),
                        surfaceRuntimeIssue: (runtimeIssueError) =>
                            surfaceClaudeUnifiedTerminalRuntimeIssue({
                                error: runtimeIssueError,
                                session: session.client,
                                onSurfaceError: (surfaceError) => {
                                    logger.debug('[remote]: failed to surface Claude unified terminal runtime issue (non-fatal)', surfaceError);
                                },
                            }),
                        onSurfacedRuntimeIssue: async () => {
                            unifiedBinding.notePromptTurnTerminal();
                            await session.client.flush().catch((flushError) => {
                                logger.debug('[remote]: failed to flush Claude unified terminal runtime issue surface (non-fatal)', flushError);
                            });
                        },
                    });
                activeUnifiedTranscriptBinding = {
                    isActive: isUnifiedTerminalTranscriptActive,
                    shouldSuppressTranscriptMessage: unifiedBinding.shouldSuppressTranscriptMessage,
                };

                const { mcpServers: baseMcpServers, mcpConfigJson: baseMcpConfigJson } = await session.getOrCreateHappierMcpBridge();
                const claudeSubscriptionAccessTokenRefreshSelection =
                    resolveClaudeSubscriptionRefreshSelectionFromEnv(process.env);

                const launchAbortSignal = abortController.signal;

                const remoteDispatch = await inputConsumer.runProviderInputDispatch({
                    abortSignal: controller.signal,
                    dispatch: async () => {
                        const resumeIdentity = session.getResumableSessionIdentity();
                        return claudeRemoteDispatch({
                    // Only a resumable id may back the remote start plan: a hook-observed
                    // id whose transcript never materialized is provisional and resolves
                    // to null here, so the first remote message starts a fresh Claude
                    // session instead of failing an unrequested resume.
                    sessionId: resumeIdentity?.sessionId ?? null,
                    happySessionId: session.client.sessionId,
                    transcriptPath: resumeIdentity?.transcriptPath ?? null,
                    path: session.path,
                    systemPromptText: session.defaultSystemPromptText,
                    hookSettingsPath: session.hookSettingsPath,
                    hookPluginDir: session.hookPluginDir,
                    jsRuntime: session.jsRuntime,
                    happierMcpServers: baseMcpServers,
                    happierMcpConfigJson: baseMcpConfigJson,
                    claudeSubscriptionAccessTokenRefreshSelection,
                    streamedTranscriptWriter,
                    setTurnInterrupt: unifiedBinding.sessionOptions.setTurnInterrupt,
                    setPermissionModeApplier: async (apply: typeof applyAgentSdkPermissionMode) => {
                        applyAgentSdkPermissionMode = apply;
                        if (!apply) return;
                        // Updates may arrive after the first prompt was dequeued but before
                        // the SDK query registered its live controls. Re-read the same owner.
                        const updated = syncClaudePermissionModeFromMetadata({ session, permissionHandler });
                        if (updated) await apply(updated);
                    },
                    canCallTool: permissionHandler.handleToolCall,
                    onBeforeProviderPrompt: () => captureClaudeRuntimeAuthRequestIdentity(session),
                    isAborted: (toolCallId: string) => {
                        return permissionHandler.isAborted(toolCallId);
                    },
                    // Returned canonical Pending input remains server-owned. Missing or plural
                    // identity is contract-invalid and cannot authorize a local replay.
                    returnUnconsumedMessage: ({ userMessageLocalIds }: {
                        userMessageLocalIds?: readonly string[] | null;
                    }) => {
                        blockUndeliverableProviderPrompt({
                            localIds: userMessageLocalIds,
                            blockPendingMessageDelivery: session.client.blockPendingMessageDelivery?.bind(session.client),
                            blockReason: 'runtime_disposed_before_delivery',
                            logPrefix: '[remote]',
                        });
                    },
                    nextMessage: async (selection?: PendingInputSelection) => {
                        await session.connectedServiceAuthGroupRequestFence?.waitUntilAvailable(controller.signal);
                        const saved = pending;
                        const msg = saved?.batch ?? await waitForNextBatchOrIdleExit(selection);
                        if (!msg) return null;
                        if (saved) pending = null;

                        const finalizeForProvider = async (
                            finalize: Awaited<ReturnType<typeof prepareClaudeQueuedPromptForDispatch>>,
                            signal?: AbortSignal,
                        ) => {
                            signal?.throwIfAborted();
                            // Check if mode has changed
                            const hashChanged = mode !== null
                                && hashClaudeEnhancedModeForLaunch(msg.mode) !== hashClaudeEnhancedModeForLaunch(mode);
                            if (!saved && shouldTreatModeChangeAsRelaunchBoundary(mode, msg.mode, hashChanged, msg.isolate)) {
                                logger.debug('[remote]: mode has changed, pending message');
                                pending = { batch: msg, finalize };
                                return null;
                            }
                            const nextUnifiedTerminalLaunchOptionsHash = msg.mode.claudeUnifiedTerminalEnabled === true
                                ? hashClaudeUnifiedTerminalLaunchOptionsForQueue(msg.mode)
                                : null;
                            const unifiedTerminalLaunchOptionsChanged = Boolean(
                                unifiedTerminalLaunchOptionsHash
                                && nextUnifiedTerminalLaunchOptionsHash
                                && nextUnifiedTerminalLaunchOptionsHash !== unifiedTerminalLaunchOptionsHash,
                            );
                            if (!saved && shouldSurfaceUnifiedTerminalRestartOnlyOptionsNotice(mode, msg.mode, unifiedTerminalLaunchOptionsChanged)) {
                                surfaceUnifiedTerminalRestartOnlyOptionsNotice(mode, msg.mode, nextUnifiedTerminalLaunchOptionsHash ?? msg.hash);
                            }
                            const nextMode = msg.mode;
                            mode = nextMode;
                            unifiedTerminalLaunchOptionsHash = nextUnifiedTerminalLaunchOptionsHash;
                            const startsAtSdkSubmission = selection && msg.pendingProviderAction !== 'steer';
                            if (!startsAtSdkSubmission) permissionHandler.admitPromptPermissionMode(nextMode.permissionMode);
                            const providerMessage = await resolveQueuedPromptForProvider(msg, finalize, signal);
                            signal?.throwIfAborted();
                            if (!startsAtSdkSubmission) {
                                if (msg.pendingProviderAction !== 'steer' && !shouldDeferTurnStartUntilTerminalInjection(nextMode)) {
                                    await beginPromptTurn();
                                } else {
                                    unifiedBinding.noteNextInjectedPromptShouldSuppressEcho();
                                }
                            }

                            launchDeliveredPrompt = true;
                            return {
                                message: providerMessage,
                                mode: msg.mode,
                                ...takeBatchDeliveryAttributionForProvider(msg),
                            };
                        };
                        const prepareForProvider = async (signal?: AbortSignal) => {
                            signal?.throwIfAborted();
                            const finalize = saved?.finalize ?? await prepareClaudeQueuedPromptForDispatch({
                                sessionClient: session.client,
                                sessionDirectory: session.path,
                                batch: msg,
                            });
                            return () => finalizeForProvider(finalize, signal);
                        };
                        if (!selection) {
                            const finalize = await prepareForProvider();
                            return await finalize();
                        }
                        return {
                            message: msg.message,
                            mode: msg.mode,
                            ...takeBatchDeliveryAttributionForProvider(msg),
                            prepareForProvider,
                        };
                    },
                    onSessionFound: (sessionId: string, data: unknown) => {
                        // Update converter's session ID when new session is found
                        sdkToLogConverter.updateSessionId(sessionId);
                        session.onSessionFound(sessionId, data as any);
                        const transcriptPath = typeof (data as any)?.transcript_path === 'string' ? String((data as any).transcript_path) : null;
                        void seedClaudeTranscriptHistory(sessionId, transcriptPath);
                        // Agent-SDK only: now that the transcript path is known, follow it for
                        // goal_status attachments (the SDK stream omits them). No-op for other runners.
                        maybeStartAgentSdkGoalStatusTail(transcriptPath);
                    },
                    onSessionHook: (data: unknown) => {
                        workflowActivitySource?.observeTranscriptMessage(data, { historicalReplay: false, authenticatedHook: true });
                    },
                    loadCommittedClaudeJsonlMessageBaseline: () =>
                        session.client.fetchCommittedClaudeJsonlMessageBaseline?.()
                        ?? { keys: new Set<string>(), complete: true, oldestCoveredAtMs: null },
                    // Unknown canonical state (no accessor) counts as ACTIVE (fail-closed).
                    isCanonicalTurnActive: () => session.client.hasActiveCanonicalTurn?.() ?? true,
                    onCheckpointCaptured: (checkpointId: string) => {
                        updateMetadataBestEffort(
                            session.client,
                            (metadata) => ({
                                ...metadata,
                                claudeLastCheckpointId: checkpointId,
                            }),
                            '[remote]',
                            'checkpoint_captured',
                        );
                    },
                    onCapabilities: (caps: any) => {
                        if (!caps || typeof caps !== 'object') return;
                        goalWorkStateSource.applySlashCommands(caps.slashCommands);
                        updateMetadataBestEffort(
                            session.client,
                            (metadata) => {
                                const modelsMetadata = buildClaudeSessionModelsMetadataFromSupportedModels({
                                    modelsRaw: caps.models,
                                    reconcileModels: session.reconcileSessionModels,
                                    metadata,
                                });
                                return {
                                    ...metadata,
                                    ...(Array.isArray(caps.slashCommands) ? { slashCommands: caps.slashCommands } : {}),
                                    ...(Array.isArray(caps.slashCommandDetails) ? { slashCommandDetails: caps.slashCommandDetails } : {}),
                                    ...(modelsMetadata ?? {}),
                                };
                            },
                            '[remote]',
                            'capabilities_update',
                        );
                    },
                    onThinkingChange: session.onThinkingChange,
                    onProviderTurnFailed: session.failCurrentTaskTurn,
                    claudeArgs: session.claudeArgs,
                    onMessage,
                    onMainStreamEvent: (event: unknown) => sdkToLogConverter.observeMainStreamEvent(event),
                    onProviderEvent: () => session.client.sessionTurnLifecycle?.observeProviderTurnEvent(),
                    onEffectiveModel: (facts: ClaudeEffectiveModelObservation) => applyClaudeEffectiveModelUpdate({
                        client: session.client, reconcileModels: session.reconcileSessionModels,
                        ...facts, source: 'sdk', logPrefix: '[remote]',
                    }),
                    isWorkflowProviderTaskId: (taskId: string) => (
                        workflowActivitySource?.isWorkflowOwnedProviderTaskId(taskId) === true
                    ),
                    // Native Claude `/goal` source (plan H7): on the unified-terminal
                    // runner the goal_status attachment + system/init slash_commands
                    // survive only on the RAW transcript channel (the scanner drops
                    // them before `onMessage`). Feed the centralized goal source from
                    // here; the agent-SDK/legacy runners ignore this option and emit no
                    // goal_status by design (stream-json omits transcript attachments).
                    onRawTranscriptValue: (
                        value: unknown,
                        observation: ClaudeWorkflowActivityObservationContext,
                    ) => {
                        observeClaudeRuntimeAuthTranscript(session, value, observation);
                        goalWorkStateSource.observeTranscriptMessage(value);
                        // Claude workflow ACTIVITY rides the SAME raw transcript channel as the goal
                        // source (workflow task_started/task_progress/task_completed rows).
                        workflowActivitySource?.observeTranscriptMessage(value, observation);
                    },
                    onWorkStateSnapshot: publishWorkStateSnapshot,
                    onRateLimitEvent: async (details: NormalizedProviderUsageLimitDetailsV1) => {
                        await surfaceRemoteRateLimitRuntimeIssue(details);
                    },
                    onQuotaEvidence: async (windows: readonly NormalizedProviderUsageLimitDetailsV1[]) => {
                        await recordRemoteQuotaEvidence(windows);
                    },
                    // Unified terminal usage-limit evidence is detected by the hook lifecycle
                    // bridge and surfaced through onUsageLimitDetails (the legacy/agent-SDK
                    // runners use onRateLimitEvent instead). Without this the unified path
                    // would silently drop hook-detected usage limits.
                    onUsageLimitDetails: async (details: NormalizedProviderUsageLimitDetailsV1) => {
                        try {
                            await surfaceRemoteRateLimitRuntimeIssue(details);
                        } finally {
                            unifiedBinding.notePromptTurnTerminal();
                        }
                    },
                    // Forward unified terminal turn-terminal projection so failed/aborted
                    // turns terminalize the canonical turn instead of being recorded
                    // completed. Parity with the standalone unified launcher.
                    onPromptTurnTerminal: async (
                        event: Parameters<NonNullable<ClaudeUnifiedTerminalSessionOptions['onPromptTurnTerminal']>>[0],
                    ) => {
                        try {
                            if (event.reason === 'aborted') {
                                await unifiedBinding.recordPromptTurnCancelled();
                                session.abortCurrentTaskTurn();
                                return;
                            }
                            if (event.reason === 'failed' && event.source === 'claude_transcript_api_error') {
                                await surfacePrimarySessionRuntimeIssue({
                                    provider: 'claude',
                                    cause: 'status_error',
                                    error: {
                                        code: event.source,
                                        message: event.detail ?? event.source,
                                    },
                                    session: session.client,
                                }).catch((error) => {
                                    logger.debug('[remote]: failed to surface Claude transcript API-error turn failure (non-fatal)', error);
                                    return null;
                                });
                            } else if (event.reason === 'failed' && event.providerAcceptanceFailureObserved !== true) {
                                await surfaceUnifiedTerminalRuntimeIssue(createClaudeUnifiedTerminalUnobservedFailedTurnError());
                            }
                        } finally {
                            // Any non-aborted terminal projection (hook StopFailure, process exit,
                            // unknown) must terminalize the canonical turn; leaving it open keeps the
                            // server turn 'in_progress' forever and permanently blocks daemon
                            // pending-queue draining (QA A-F3/C-F2).
                            await unifiedBinding.recordPromptTurnFailed().catch(() => undefined);
                        }
                    },
                    onRuntimeAuthFailureEvent: async (error: unknown) => {
                        await surfaceClaudeRuntimeAuthFailure(session, error, '[remote]');
                    },
                    runtimeActivityAdapter: session.getProviderTaskRuntimeActivityAdapter(),
                    providerRuntimeActivityEvidence,
                    onWorkflowActivityObserverReady: () => workflowActivitySource?.armStartupReconciliation(),
                    onProviderActivityObservationLost: () => {
                        if (activeRemoteRunnerKind !== 'legacy') return;
                        handleClaudeRuntimeActivityLoss({
                            evidence: providerRuntimeActivityEvidence,
                            logger,
                            logPrefix: '[remote:legacy-hook]',
                            runtimeActivityAdapter: session.getProviderTaskRuntimeActivityAdapter(),
                            reason: 'claude_legacy_required_hook_failed',
                        });
                    },
                    onCompletionEvent: (event: ClaudeCompletionEvent) => {
                        logger.debug('[remote]: Completion event', event);
                        if (typeof event === 'string') {
                            session.client.sendSessionEvent({ type: 'message', message: event });
                        } else {
                            enqueueTranscriptNotice(event);
                        }
                    },
                    onSessionReset: () => {
                        logger.debug('[remote]: Session reset');
                        forceNewSession = true;
                        session.clearSessionId();
                    },
                    onReady: async (outcome?: 'interrupted') => {
                        if (outcome === 'interrupted') {
                            session.abortCurrentTaskTurn();
                            // Send Now can release the SDK's next prompt while its transcript
                            // rows continue through the same ordered queue.
                            void messageQueue.flush().catch((error) => {
                                logger.infoFile('[remote] Failed to drain Claude transcript after interrupt', { error });
                            });
                            return;
                        }
                        await messageQueue.flush();
                        if (isUnifiedTerminalTranscriptActive()) {
                            await unifiedBinding.sessionOptions.onReady?.();
                            return;
                        }
                        try {
                            await session.client.sessionTurnLifecycle?.completeTurn({ provider: 'claude' });
                        } catch (error) {
                            logger.debug('[remote]: Failed to record Claude remote turn completion (non-fatal)', error);
                        }
                        readyHandler(readyTurnContext);
                    },
                    onSubagentFlush: async () => {
                        await messageQueue.flush();
                    },
                    onTerminalPromptInjected: async (
                        acceptedPrompt: Parameters<NonNullable<ClaudeUnifiedTerminalSessionOptions['onTerminalPromptInjected']>>[0],
                    ) => {
                        await unifiedBinding.sessionOptions.onTerminalPromptInjected?.(acceptedPrompt);
                    },
                    onHostPromptSubmitted: (uuid: string) => {
                        session.client.recordClaudeJsonlMessageConsumed?.({ type: 'user', uuid });
                    },
                    onPromptAcceptedByProvider: ({ userMessageLocalIds, appliedModelId }: {
                        maxUserMessageSeq: number | null;
                        userMessageLocalIds: readonly string[];
                        appliedModelId?: string;
                    }) => {
                        remoteProviderInputOutcomes?.observeAccepted(userMessageLocalIds, appliedModelId);
                        replaySeedRetirement.confirmProviderAccepted(userMessageLocalIds);
                        resetUnifiedParkRelaunchBudget();
                    },
                    onPromptTransportFailure: (failure: ClaudeRemoteProviderPromptTransportFailure) => {
                        if (failure.kind === 'rejected_before_effect') {
                            remoteProviderInputOutcomes?.observeRejectedBeforeEffect({
                                userMessageLocalIds: failure.userMessageLocalIds,
                                reason: failure.reason ?? 'provider_unavailable_before_acceptance',
                            });
                            return;
                        }
                        remoteProviderInputOutcomes?.observeEffectMayHaveOccurred({
                            userMessageLocalIds: failure.userMessageLocalIds,
                        });
                    },
                    onInFlightSteerAvailabilityChange: (available: boolean) => {
                        if (activeRemoteRunnerKind !== 'agentSdk') return;
                        const snapshot: ClaudeInFlightSteerAvailabilitySnapshot = {
                            available,
                            reason: available ? null : 'unsafe_window',
                        };
                        inFlightSteerAvailabilitySnapshot = snapshot;
                        agentSdkInFlightSteerCapabilityPublisher?.publish(snapshot);
                    },
                    onProviderPromptStarted: (promptMode?: EnhancedMode) => {
                        if (isUnifiedTerminalTranscriptActive()) {
                            return unifiedBinding.sessionOptions.onProviderPromptStarted?.();
                        }
                        if (activeRemoteRunnerKind === 'agentSdk') {
                            if (promptMode) permissionHandler.admitPromptPermissionMode(promptMode.permissionMode);
                            return beginPromptTurn();
                        }
                        beginReadyNotificationTurn();
                        return undefined;
                    },
                    onTerminalInjectionFailure: surfaceUnifiedTerminalRuntimeIssue,
                    // Capture the selected runner so the workflow `onMessage` feed + goal_status tail
                    // engage only for the SDK-stream runners (the unified runner explicitly reports null).
                    onRunnerSelected: (runner: ClaudeRemoteRunnerKind | null) => {
                        activeRemoteRunnerKind = runner;
                        disposeAgentSdkInFlightSteerCapabilityPublisher(agentSdkInFlightSteerCapabilityPublisher);
                        agentSdkInFlightSteerCapabilityPublisher = null;
                        inFlightSteerAvailabilitySnapshot = { available: false, reason: 'unsafe_window' };
                        if (runner === 'agentSdk') {
                            agentSdkInFlightSteerCapabilityPublisher = createClaudeInFlightSteerCapabilityPublisher({
                                session: session.client,
                                isCanonicalTurnActive: () => session.client.hasActiveCanonicalTurn?.() ?? true,
                                terminalComposerControls: false,
                            });
                            agentSdkInFlightSteerCapabilityPublisher.publish(inFlightSteerAvailabilitySnapshot);
                        }
                        if (runner === 'legacy') {
                            publishClaudeInFlightSteerBackendUnsupported({ session: session.client });
                        }
                        if (runner === null) return;
                        // Accepted prompts commit their transcript row behind the rows queued before them.
                        remoteProviderInputOutcomes = createClaudeRemoteProviderInputOutcomeBridge(session.client, {
                            transcriptCommitOrder: messageQueue,
                        });
                        reportClaudeSubscriptionAccessTokenRefreshCapability(runner);
                        // Resume sessions know the transcript path up front; new sessions learn it via
                        // onSessionFound (which also starts the tail). Idempotent for the same path.
                        maybeStartAgentSdkGoalStatusTail(session.transcriptPath ?? null);
                    },
                    signal: launchAbortSignal,
                }, {
                    claudeUnifiedTerminal: async (dispatchOpts: unknown) => {
                        const unifiedDispatchOpts = dispatchOpts as ClaudeUnifiedTerminalSessionOptions & Readonly<{
                            startupLifecycleIntent?: ClaudeUnifiedStartupLifecycleIntent | undefined;
                        }>;
                        const providerInputOutcomes = createClaudeRemoteUnifiedProviderInputOutcomeGeneration(
                            session.client,
                            {
                                isCurrentRuntimeMode: () => mode?.claudeUnifiedTerminalEnabled === true,
                                transcriptCommitOrder: messageQueue,
                            },
                        );
                        const surfaceGenerationUnifiedTerminalRuntimeIssue = async (
                            error: unknown,
                        ): Promise<
                            | void
                            | Readonly<{ action: 'claimed_pending_delivery' }>
                            | Readonly<{ action: 'surfaced_runtime_issue' }>
                        > => {
                            const effectMayHaveOccurred = isClaudeUnifiedTerminalAmbiguousInjectionFailureError(error);
                            if (effectMayHaveOccurred) {
                                providerInputOutcomes.observeEffectMayHaveOccurred({
                                    userMessageLocalIds: error.userMessageLocalIds,
                                });
                                if (isClaudeUnifiedProviderUnavailablePromptDeliveryWindowActive(
                                    recentPrimaryProviderUnavailableForPromptDelivery,
                                    Date.now(),
                                )) {
                                    return { action: 'surfaced_runtime_issue' };
                                }
                            }
                            const result = await surfaceUnifiedTerminalRuntimeIssue(error, {
                                deferAmbiguousRuntimeIssue: effectMayHaveOccurred,
                            });
                            return result && typeof result === 'object' ? result : undefined;
                        };
                        const startupLifecycleIntent =
                            unifiedDispatchOpts.startupLifecycleIntent ?? { kind: 'new_session' };
                        const startupLifecycle = await prepareClaudeUnifiedStartupLifecycle({
                            intent: startupLifecycleIntent,
                            binding: unifiedBinding,
                        });
                        // Lane P (O-design Seam A): publish live steer availability (+reason) to agentState.
                        const inFlightSteerCapabilityPublisher = createClaudeInFlightSteerCapabilityPublisher({
                            session: session.client,
                            isCanonicalTurnActive: () => session.client.hasActiveCanonicalTurn?.() ?? true,
                        });
                        inFlightSteerCapabilityPublisher.publishPendingInputInterruptAndRunLocalId(null);
                        inFlightSteerAvailabilitySnapshot = { available: false, reason: 'unsafe_window' };
                        const observeInFlightSteerAvailabilitySnapshot = (
                            snapshot: ClaudeInFlightSteerAvailabilitySnapshot,
                        ): void => {
                            inFlightSteerAvailabilitySnapshot = snapshot;
                            inFlightSteerCapabilityPublisher.publish(snapshot);
                        };
                        const sustainedPendingDeliveryBlockHandler = createClaudeUnifiedSustainedPendingDeliveryBlockHandler({
                            blockPendingMessageDelivery: session.client.blockPendingMessageDelivery?.bind(session.client),
                            wakePendingMaterialization: session.client.wakePendingMaterialization?.bind(session.client),
                            logPrefix: '[remote]',
                            logDebug: (message, error) => logger.debug(message, error),
                        });
                        const observeTerminalScreen = (observation: ClaudeUnifiedTerminalScreenObservation): void => {
                            if (observation.screenState.usageLimitDialogVisible) {
                                recentPrimaryProviderUnavailableForPromptDelivery =
                                    resolveClaudeUnifiedProviderUnavailableWindowForUsageLimitDialog(Date.now());
                                usageLimitDialogVisible = true;
                                void sustainedPendingDeliveryBlockHandler.blockForSustainedBlocker({
                                    localIds: observation.userMessageLocalIds,
                                    blocker: {
                                        kind: 'provider_unavailable',
                                        source: 'readiness',
                                        detail: 'claude_usage_limit_dialog',
                                    },
                                    isCanonicalTurnActive: session.client.hasActiveCanonicalTurn?.() ?? true,
                                });
                                return;
                            }
                            if (!usageLimitDialogVisible) return;
                            usageLimitDialogVisible = false;
                            recentPrimaryProviderUnavailableForPromptDelivery = null;
                            sustainedPendingDeliveryBlockHandler.wakePendingMaterialization();
                        };
                        const sharedTerminalCallbacks = createClaudeUnifiedTerminalSharedCallbacks({
                            sessionClient: session.client,
                            reconcileModels: session.reconcileSessionModels,
                            observeInFlightSteerAvailabilitySnapshot,
                            sustainedPendingDeliveryBlockHandler,
                            dialogChoiceBroker,
                            tuiRuntimeControlEnabled,
                            registerStatuslineRuntimeReconciler: (reconcile) =>
                                session.setClaudeStatuslineRuntimeReconciler(reconcile),
                            getMetadataRuntimeModeApplier: () => applyUnifiedTerminalMetadataMode,
                            setMetadataRuntimeModeApplier: (apply) => {
                                applyUnifiedTerminalMetadataMode = apply;
                            },
                            flushPendingMetadataMode: () => applyUnifiedTerminalPermissionMetadata.flushPending(),
                            logPrefix: '[remote]',
                            logDebug: (message, error) => logger.debug(message, error),
                        });
                        // The local native-return record is the only authority that
                        // distinguishes a cross-agent return from an ordinary
                        // Claude resume. Clear only its exact durable projection
                        // until the provider's SessionStart republishes the verified
                        // id/path pair; a typed mismatch invalidates that same record.
                        const trackedNativeReturn = startupLifecycleIntent.kind === 'resume_native'
                            ? await prepareAgentNativeReturnStrictResume({
                                store: createLocalAgentNativeResumeRecordStore(),
                                sessionId: session.client.sessionId,
                                targetAgentId: 'claude',
                                vendorResumeId: startupLifecycleIntent.providerSessionId,
                                updateMetadata: async (updater) => await session.client.updateMetadata((metadata) =>
                                    updater(metadata as Record<string, unknown>) as typeof metadata,
                                ),
                            })
                            : null;
                        try {
                        await trackedNativeReturn?.clearBeforeProviderOpen();
                        return await runClaudeUnifiedTerminalSession({
                            ...unifiedDispatchOpts,
                            happySessionId: session.client.sessionId,
                            expectedProviderResumeSessionId: startupLifecycleIntent.kind === 'resume_native'
                                ? startupLifecycleIntent.providerSessionId
                                : null,
                            dialogChoiceBroker,
                            statuslineForwarder: session.claudeStatuslineForwarder ?? undefined,
                            onProviderLaunchStarting: () => startupLifecycle.onProviderLaunchStarting(),
                            onProviderSessionStarted: () => {
                                unifiedDispatchOpts.onProviderSessionStarted?.();
                                startupLifecycle.onProviderSessionStarted();
                            },
                            onStartupReady: async () => {
                                await unifiedDispatchOpts.onStartupReady?.();
                                await startupLifecycle.onStartupReady();
                            },
                            // Persist a consumed marker for controller-command echoes the runner
                            // suppresses, so they join the committed baseline and cannot replay as
                            // "new" messages after a respawn (resume-replay leak, 2026-06-11).
                            onTranscriptMessageSuppressed: (message: RawJSONLines) => {
                                session.client.recordClaudeJsonlMessageConsumed?.(message, {
                                    suppressedBy: 'control_command_echo',
                                });
                            },
                            onInFlightSteerAvailabilitySnapshot: observeInFlightSteerAvailabilitySnapshot,
                            registerInFlightSteerAvailabilityRefresh: (refresh) => {
                                refreshInFlightSteerAvailability = refresh;
                                return () => {
                                    if (refreshInFlightSteerAvailability === refresh) {
                                        refreshInFlightSteerAvailability = null;
                                    }
                                };
                            },
                            onTerminalScreenObserved: observeTerminalScreen,
                            // A3-HIGH-1 root fix: the delivered-user-message watermark persists at
                            // provider acceptance, not when the row entered volatile memory.
                            onPromptAcceptedByProvider: ({ userMessageLocalIds, appliedModelId }: {
                                maxUserMessageSeq: number | null;
                                userMessageLocalIds: readonly string[];
                                appliedModelId?: string;
                            }) => {
                                providerInputOutcomes.observeAccepted({ userMessageLocalIds, appliedModelId });
                                replaySeedRetirement.confirmProviderAccepted(userMessageLocalIds);
                                resetUnifiedParkRelaunchBudget();
                            },
                            resolvePromptDeliveryState: (batch) => {
                                const localId = readSinglePendingDeliveryLocalId(batch.userMessageLocalIds);
                                if (localId === null) return 'pending';
                                if (session.client.hasPendingProviderInputAcceptance?.(localId) === true) return 'accepted';
                                return session.client.hasCanonicalPendingProviderInputDelivery?.(localId) === false
                                    ? 'retired'
                                    : 'pending';
                            },
                            onTerminalInjectionFailure: surfaceGenerationUnifiedTerminalRuntimeIssue,
                            registerTerminalComposerClearRuntimeControl: (clearTerminalComposer) =>
                                session.client.registerSessionRuntimeControls?.({ clearTerminalComposer }) ?? (() => undefined),
                            onPendingInputInterruptAndRunLocalIdChange:
                                inFlightSteerCapabilityPublisher.publishPendingInputInterruptAndRunLocalId,
                            registerPendingInputInterruptAndRunRuntimeControl: (interruptPendingInputAndRun) =>
                                session.client.registerSessionRuntimeControls?.({ interruptPendingInputAndRun }) ?? (() => undefined),
                            registerGoalRuntimeControl: (controls) =>
                                session.client.registerSessionRuntimeControls?.(controls) ?? (() => undefined),
                            // Claude's live `/goal clear` emits no goal_status, so the clear effector
                            // deterministically removes the goal work-state item via the goal source.
                            clearGoalWorkState: () => goalWorkStateSource.clearGoalWorkState(),
                            // Record the SET epoch when `/goal <objective>` reaches the terminal, so
                            // re-setting the same objective after a clear is accepted (G2).
                            recordGoalSetIntent: () => goalWorkStateSource.recordGoalSetIntent(),
                            initialGoalObjective: consumeInitialGoalObjectiveForUnified(),
                            // C11 (incident cmq8y3nlx): binding-owned registry, seeded from the
                            // persisted prompt store above, so a respawned runner recognizes its
                            // predecessor's leftover composer injection as our own text.
                            ownComposerTexts: unifiedBinding.ownComposerTexts,
                            // Lane X (incident cmq8y3nlx): one honest notice per starvation
                            // episode — the queued message is blocked by a terminal composer draft.
                            onInFlightSteerUserDraftStarvation: () => {
                                observeInFlightSteerAvailabilitySnapshot({ available: false, reason: 'user_terminal_draft' });
                                session.client.sendSessionEvent(createTerminalComposerDraftBlockedEvent('in_flight_steer'));
                            },
                            ...sharedTerminalCallbacks,
                            subscribeClaudeSessionHooks: (callback) => {
                                session.addClaudeSessionHookCallback(callback);
                                return () => {
                                    session.removeClaudeSessionHookCallback(callback);
                                };
                            },
                        });
                        } catch (error) {
                            if (isAgentNativeResumeIdentityMismatchError(error)) {
                                await trackedNativeReturn?.invalidateOnMismatch();
                            }
                            throw error;
                        } finally {
                            refreshInFlightSteerAvailability = null;
                            inFlightSteerAvailabilitySnapshot = { available: false, reason: 'unsafe_window' };
                            await dialogChoiceBroker.dispose();
                            inFlightSteerCapabilityPublisher.dispose();
                        }
                    },
                    });
                    },
                });
                if (remoteDispatch.status === 'cancelled') {
                    continue;
                }

                // Consume one-time Claude flags after spawn
                session.consumeOneTimeFlags();
                
                if (!exitReason && abortController.signal.aborted) {
                    sendAbortNotice();
                }
                if (!exitReason && session.queue.isClosed()) {
                    exitReason = 'exit';
                }
            } catch (e) {
                const abortError = isAbortError(e);
                const executionErrorAfterUserAbort =
                    didUserAbortThisLaunch
                    && !exitReason
                    && isClaudeExecutionErrorAfterUserAbort(e);
                const runtimeTerminationStarted = session.client.hasRuntimeTerminationStarted?.() === true;
                const exitCode = resolveClaudeCodeExitCode(e);
                const userAbort = Boolean(
                    controller.signal.aborted
                    && didUserAbortThisLaunch
                    && !exitReason
                    && (abortError || executionErrorAfterUserAbort),
                );
                const launchErrorInfo = getLaunchErrorInfo(e);
                logger.debug('[remote]: launch error', {
                    ...launchErrorInfo,
                    abortError,
                    executionErrorAfterUserAbort,
                    runtimeTerminationStarted,
                });

                const errorDisposition = resolveClaudeRemoteLaunchErrorDisposition({
                    exitReason,
                    runtimeTerminationStarted,
                    error: e,
                    exitCode,
                    userAbort,
                    sessionIdAtLaunchStart,
                    currentSessionId: session.sessionId,
                });
                if (errorDisposition !== 'ignore' && errorDisposition !== 'terminate' && !userAbort) {
                    logger.infoFile('[remote]: launch error', {
                        error: formatErrorForUi(
                            launchErrorInfo.stack ?? launchErrorInfo.message
                            ?? (typeof e === 'string' ? e : launchErrorInfo.name ?? 'Unknown Claude launch error'),
                        ),
                        code: launchErrorInfo.code,
                        exitCode,
                        disposition: errorDisposition,
                    });
                }
                if (errorDisposition === 'terminate') {
                    // The outer runner is terminating. Do not start another provider launch while
                    // its cleanup owns this session.
                    exitReason = 'exit';
                }
                if (errorDisposition === 'preserve-resume-and-exit') {
                    if (hasUnverifiedProviderTermination(e)) {
                        await surfacePrimarySessionRuntimeIssue({
                            provider: 'claude',
                            cause: 'session_error',
                            error: e,
                            session: session.client,
                            allocateTurnWhenIdle: true,
                        }).catch((surfaceError) => {
                            logger.infoFile('[remote]: failed to record unverified provider termination runtime issue', {
                                error: formatErrorForUi(surfaceError),
                            });
                        });
                    }
                    session.client.sendSessionEvent({
                        type: 'message',
                        message: formatErrorForUi(e, { maxChars: 12_000 }),
                        ...resolveFailedResumeNoticeAction(e),
                    });
                    // A requested resume whose transcript is unavailable cannot consume another
                    // queued prompt safely. Stop this runner and keep the provider identity intact
                    // so a later explicit resume can retry the same conversation.
                    exitReason = 'exit';
                    continue;
                }
                if (errorDisposition === 'ignore' || errorDisposition === 'terminate') {
                    // The launcher or canonical runner lifecycle already owns teardown.
                } else if (abortError || executionErrorAfterUserAbort) {
                    if (controller.signal.aborted) {
                        sendAbortNotice();
                    }
                    if (errorDisposition === 'preserve-resume-and-wait') {
                        // Aborting a resumed turn must not silently replace its conversation. Wait
                        // for another user action before attempting the same provider identity again.
                        waitForMessageBeforeNextLaunch = true;
                    }
                    continue;
                } else {
                    if (await surfaceUnifiedTerminalRuntimeIssue(e)) {
                        if (!consumeUnifiedParkRelaunchBudget()) {
                            exitReason = 'exit';
                            continue;
                        }
                        waitForMessageBeforeNextLaunch = true;
                        continue;
                    }
                    if (exitCode === 1) {
                        const artifacts = resolveClaudeCodeArtifacts(e);
                        const tailText = artifacts ? await formatClaudeCodeArtifactsTailForUi(artifacts) : '';
                        const base = formatErrorForUi(e, { maxChars: 12_000 });
                        const message = tailText
                            ? `${base}\n\n${tailText}`
                            : base;
                        session.client.sendSessionEvent({ type: 'message', message });
                        waitForMessageBeforeNextLaunch = true;
                        continue;
                    } else {
                        session.client.sendSessionEvent({ type: 'message', message: `Claude process error: ${formatErrorForUi(e)}` });
                        continue;
                    }
                }
            } finally {
                logger.debug('[remote]: launch finally');

                // Claude confirmed delivery and the launch then ended — aborted, errored, or
                // relaunched. Retirement is already in flight; drain it here so the next launch
                // does not read a live seed and re-send the whole carry-over context.
                await replaySeedRetirement.drain();

                // A provider launch may finish while its SDK prompt iterator is still waiting for
                // the next Pending row. End that obsolete wait before the next launch reuses this
                // session-owned consumer; otherwise MessageQueue2 correctly rejects a competing
                // waiter and every subsequent relaunch can spin without consuming input.
                controller.abort('claude-remote-provider-launch-finished');
                disposeAgentSdkInFlightSteerCapabilityPublisher(agentSdkInFlightSteerCapabilityPublisher);
                agentSdkInFlightSteerCapabilityPublisher = null;
                refreshInFlightSteerAvailability = null;
                applyAgentSdkPermissionMode = null;
                inFlightSteerAvailabilitySnapshot = { available: false, reason: 'unsafe_window' };
                if (applyActiveLaunchPermissionMetadata === applyUnifiedTerminalPermissionMetadata) {
                    applyActiveLaunchPermissionMetadata = null;
                }

                // Flush any remaining messages in the queue
                logger.debug('[remote]: flushing message queue');
                await messageQueue.flush();
                messageQueue.destroy();
                logger.debug('[remote]: message queue flushed');

                // Reset abort controller and future
                abortController = null;
                abortFuture?.resolve(undefined);
                abortFuture = null;
                turnInterrupt = null;
                recordUnifiedPromptTurnCancelled = null;
                activeUnifiedTranscriptBinding = null;
                logger.debug('[remote]: launch done');
                await permissionHandler.resetAndFlush();
                turnChangeTracker.resetTurn();
                suppressedExplicitDiffCallIds.clear();
                mode = null;
                unifiedTerminalLaunchOptionsHash = null;
                // Session IDs can change during a remote run (system init / resume / fork / compact).
                // Keep previousSessionId in sync so we don't treat the same session as "new" again
                // on the next outer loop iteration.
                previousSessionId = session.sessionId;
            }
        }
    } finally {
        terminationSignal?.removeEventListener('abort', onTermination);

        try {
            await inputConsumer.closeProviderInputAdmissionAndWaitForDispatches();
        } finally {
            session.unregisterProviderInputConsumer(inputConsumer);
        }

        session.removeClaudeSessionHookCallback(observeLegacyProviderActivityHook);

        // G-6: mark an active-but-unmet Claude goal as interrupted on graceful teardown (status stays
        // active; the goal may resume) before the goal source stops observing.
        goalWorkStateSource.finalizeInterruptedGoalOnShutdown();

        // RULING-14: workflow runs, their agents and their `Task` children all live INSIDE the
        // Claude query, so this teardown is the observation that they are over — resolve them
        // (`stopped`/`interrupted` + `cancelled` agents, never `failed`) before draining, exactly as
        // the goal source does three lines above. Without this a run and its agents stay painted as
        // live forever. Happier execution runs are untouched: they own their own backend and query,
        // genuinely outlive this process, and are answered by their pid-backed marker registry.
        if (workflowActivitySource) {
            try {
                workflowActivitySource.finalizeInterruptedActivityOnShutdown();
            } catch (error) {
                logger.debug('[remote]: failed to resolve interrupted Claude workflow activity (non-fatal)', error);
            }
            try {
                await workflowActivitySource.flush();
            } catch (error) {
                logger.debug('[remote]: failed to flush Claude workflow activity (non-fatal)', error);
            }
            workflowActivitySource.dispose();
        }

        // Stop following the transcript for goal_status (agent-SDK side-tail).
        await goalStatusTranscriptTail.stop().catch((error) => {
            logger.debug('[remote]: failed to stop Claude goal_status transcript tail (non-fatal)', error);
        });

        // Clean up permission handler
        await permissionHandler.resetAndFlush();
        permissionHandler.dispose();
        subagentFileCollector.cleanup();
        clearInterval(teamInboxIntervalId);
        teamInboxBridge.cleanup();

        if (inkInstance) {
            inkInstance.unmount();
        }
        if (staticControl) {
            await staticControl.stop();
            staticControl = null;
        }

        // Give Ink a brief moment to release stdin/tty state, then drain any buffered input
        // (e.g. “double space” spam) so it doesn't leak into the next interactive process.
        await cleanupStdinAfterInk({ stdin: process.stdin as any, drainMs: 75 });
        restoreStdinBestEffort({ stdin: process.stdin as any });

        messageBuffer.clear();

        // Resolve abort future
        if (abortFuture) { // Just in case of error
            abortFuture.resolve(undefined);
        }
    }

    return exitReason || 'exit';
}
import { isGenericSubAgentToolName } from '@happier-dev/protocol/tools/v2';
