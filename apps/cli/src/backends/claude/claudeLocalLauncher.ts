import { argvBeforeOptionTerminator, argvOptionIndices } from '@/cli/commands/shared/argvFlags';
import { countClaudeCliOptionValues } from './cli/flagArity';
import { logger } from "@/ui/logger";
import { delayUnrefAbortable } from '@/utils/time';
import { writeConsoleErrorBestEffort } from '@/utils/writeConsoleBestEffort';
import { claudeLocal, ExitCodeError } from "./claudeLocal";
import { Session, type SessionFoundInfo } from "./session";
import { withClaudeSessionModelArgs } from './cli/terminalOptions';
import { Future } from "@/utils/future";
import { createSessionScanner } from "./utils/sessionScanner";
import { formatErrorForUi } from '@/ui/formatErrorForUi';
import type { Metadata, PermissionMode } from "@/api/types";
import { resolveClaudeSdkPermissionModeFromEnhancedMode } from "./utils/permissionMode";
import { inferPermissionIntentFromClaudeArgs } from './utils/inferPermissionIntentFromArgs';
import { discardQueuedAndPendingForLocalSwitch } from '@/agent/localControl/discardQueuedAndPendingForLocalSwitch';
import { discardPendingBeforeSwitchToLocal } from '@/agent/localControl/discardPendingBeforeSwitchToLocal';
import { resolveSwitchRequestTarget } from '@/agent/localControl/switchRequestTarget';
import {
    resolveModelOverrideFromMetadataSnapshot,
    resolvePermissionIntentFromMetadataSnapshot,
    resolveSessionModeOverrideFromMetadataSnapshot,
} from '@/agent/runtime/permission/permissionModeFromMetadata';
import { ensureSessionInfoBeforeSwitch } from '@/backends/claude/utils/ensureSessionInfoBeforeSwitch';
import { configuration } from '@/configuration';
import { resolveClaudeConfigDirOverride } from './utils/resolveClaudeConfigDirOverride';
import { resolveClaudeSessionEnvOverlay } from './spawn/resolveClaudeSessionEnvOverlay';
import {
    createDeferredRemoteSwitchController,
    createLocalTurnLifecycleController,
    type LocalTurnLifecycleEvent,
    type LocalTurnLifecycleSnapshot,
} from '@/agent/localControl/turnLifecycle';
import { startLocalPendingQueueRemoteSwitchWatcher } from '@/agent/localControl/pendingQueue/startLocalPendingQueueRemoteSwitchWatcher';
import { createClaudeLocalLifecycleTracker } from './localControl/claudeLocalLifecycleTracker';
import { isSidechainSessionHook, readSessionHookEventName } from './utils/sessionHookAttribution';
import type { SessionHookData } from './utils/startHookServer';
import { createClaudeReadyHandler } from './ready/createClaudeReadyHandler';
import {
    mapClaudeStopFailureErrorToUsageDetails,
    type NormalizedProviderUsageLimitDetailsV1,
} from './connectedServices/mapClaudeRateLimitEventToUsageDetails';
import { surfaceClaudeRateLimitRuntimeIssue } from './connectedServices/surfaceClaudeRuntimeIssues';
import {
    createClaudeUnifiedTelemetrySink,
    emitClaudeUnifiedLifecycleGapDetected,
} from './unifiedTerminal/telemetry';
import { createClaudeSessionTranscriptProjector } from './localControl/createClaudeSessionTranscriptProjector';
import { createClaudeWorkflowActivitySourceForSession } from './workflows/createClaudeWorkflowActivitySourceForSession';
import { createWorkflowAgentTranscriptRegistrar } from './remote/sidechains/createWorkflowAgentTranscriptRegistrar';
import type { ClaudeRemoteSubagentFileCollector } from './remote/sidechains/claudeRemoteSubagentFileCollector';
import { loadClaudeJsonlReplayBaseline } from './utils/loadClaudeJsonlReplayBaseline';
import { ClaudeNativeProviderExitUnverifiedError, hasUnverifiedProviderTermination } from './sdk/types';

function upsertClaudePermissionModeArgs(
    args: string[] | undefined,
    mode: { permissionMode: PermissionMode; agentModeId?: string | null },
): string[] | undefined {
    const argv = args ?? [];
    const input = argvBeforeOptionTerminator(argv);
    const inferredPermissionIntent = inferPermissionIntentFromClaudeArgs(input);
    const removed = new Set<number>();
    for (const index of argvOptionIndices(input, countClaudeCliOptionValues)) {
        const arg = input[index];
        if (arg === '--permission-mode') {
            removed.add(index);
            if (index + 1 < input.length) removed.add(index + 1);
        } else if (arg.startsWith('--permission-mode=') || arg === '--dangerously-skip-permissions') {
            removed.add(index);
        }
    }
    const filtered = input.filter((_, index) => !removed.has(index));

    const claudeMode = resolveClaudeSdkPermissionModeFromEnhancedMode(
        mode.permissionMode === 'default' && typeof inferredPermissionIntent === 'string'
            ? { ...mode, permissionMode: inferredPermissionIntent }
            : mode,
    );
    if (claudeMode !== 'default') {
        filtered.push('--permission-mode', claudeMode);
    }

    const next = [...filtered, ...(args?.slice(input.length) ?? [])];
    return next.length > 0 ? next : undefined;
}

export type LauncherResult = { type: 'switch' } | { type: 'exit', code: number };

export async function claudeLocalLauncher(
    session: Session,
    opts?: {
        /**
         * Indicates why we are entering local mode.
         *
         * - `initial`: first local launch for this process (must not block spawn on server pending-queue inspection)
         * - `switch`: switching from remote → local (must enforce discard/pending safety before switching)
         */
        entry?: 'initial' | 'switch';
        /** Session model selected at startup, available before the session metadata snapshot. */
        startupModelId?: string;
        /**
         * Enables the legacy local→remote takeover path. Claude unified terminal owns
         * UI input through terminal-host injection and must not enter legacy remote mode.
         */
        remoteSwitchingEnabled?: boolean;
        /**
         * Runner termination. Aborting stops the local Claude child through the launcher's own
         * process abort and returns `exit` (never a remote switch), so the launcher teardown runs
         * before the caller closes the session transport.
         */
        signal?: AbortSignal;
    },
): Promise<LauncherResult> {

        const entry = opts?.entry ?? 'initial';
        const remoteSwitchingEnabled = opts?.remoteSwitchingEnabled !== false;
        let firstPromptHandoff = remoteSwitchingEnabled && session.initialPrompt !== undefined ? new Future<void>() : null;
        let firstPromptTurnStarted = false;
        const getFirstPromptUnconfirmedNotice = (): string | null => (
            firstPromptHandoff !== null && session.initialPrompt === undefined && !firstPromptTurnStarted
                ? 'Could not confirm Claude started the first prompt. Check the conversation before resending it.'
                : null
        );
        const releaseFirstPromptHandoff = () => {
            firstPromptHandoff?.resolve(undefined);
            firstPromptHandoff = null;
        };
        // Centralized Claude Dynamic Workflow ACTIVITY source (CWF2/CWF3/CWF4). Built at the launcher
        // (which owns credentials + stored-content encryption) and handed to the projector, which feeds
        // it the SAME raw transcript channel as the goal source and applies its CWF4 owned-id filter at
        // the work-state merge chokepoint. Null when no credentials are available yet — the goal /
        // work-state path is unaffected.
        // The scanner that owns this session's ONE sidechain importer is created further down (it
        // needs the projector this source feeds), so the source reaches the importer through this
        // holder rather than the other way round. A workflow run cannot start before the scanner
        // exists — nothing observes a transcript until then — and the registrar FAILS rather than
        // assuming it, so no agent is ever stamped with an id for an import that did not happen.
        let subagentFileCollectorRef: ClaudeRemoteSubagentFileCollector | null = null;
        const workflowActivitySource = await createClaudeWorkflowActivitySourceForSession({
            session,
            logPrefix: '[local]',
            // Workflow agent transcripts ride the SAME importer as `Task` sub-agent transcripts: one
            // follower budget, one dedupe, one `isSidechain`/`sidechainId` marking rule.
            registerWorkflowAgentTranscript: createWorkflowAgentTranscriptRegistrar({
                getCollector: () => subagentFileCollectorRef,
            }),
            getCurrentClaudeSessionId: () => {
                const claudeSessionId = session.client.getMetadataSnapshot?.()?.claudeSessionId;
                return typeof claudeSessionId === 'string' && claudeSessionId.trim().length > 0 ? claudeSessionId.trim() : null;
            },
        });
        const transcriptProjector = createClaudeSessionTranscriptProjector({ session, logPrefix: '[local]', workflowActivitySource });
        const readyHandler = createClaudeReadyHandler({
            session: session.client,
            pushSender: null,
            waitingForCommandLabel: 'Claude',
            logPrefix: '[local]',
            getPending: () => null,
            getQueueSize: () => session.queue.size(),
            hasOnlyBlockedPendingWork: () => session.client.hasOnlyBlockedPendingWork?.() === true,
        });
        const surfaceRateLimit = (details: NormalizedProviderUsageLimitDetailsV1): void => {
            void surfaceClaudeRateLimitRuntimeIssue(session, details, '[local]').catch((error) => {
                logger.debug('[local]: failed to surface Claude rate-limit runtime issue', error);
            });
        };
        const turnLifecycle = createLocalTurnLifecycleController({
            completionQuiescenceMs: configuration.claudeLocalTurnCompletionQuiescenceMs,
            onStateChange: (snapshot: LocalTurnLifecycleSnapshot, event: LocalTurnLifecycleEvent) => {
                if (snapshot.active && !snapshot.terminal) {
                    session.onThinkingChange(true);
                    return;
                }
                if (!snapshot.terminal) return;
                if (snapshot.lastTerminalReason === 'aborted') {
                    session.abortCurrentTaskTurn();
                } else {
                    session.onThinkingChange(false);
                }
                if (snapshot.lastTerminalReason === 'completed') {
                    readyHandler();
                }
                if (event.type === 'turn_terminal' && event.source === 'claude_hook_stop_failure') {
                    const details = mapClaudeStopFailureErrorToUsageDetails(event.detail);
                    if (details) surfaceRateLimit(details);
                }
            },
        });
        const applyFd3ThinkingFallback = (thinking: boolean): void => {
            const snapshot = turnLifecycle.snapshot();
            // Claude's legacy terminal thinking signal can briefly flip back to busy
            // for post-result task notifications/background output. Once the hook
            // lifecycle has terminalized the foreground turn, only a real hook
            // turn-start should open the next foreground lifecycle.
            if (thinking && snapshot.terminal && !snapshot.active) return;
            if (!thinking && snapshot.active && !snapshot.terminal) return;
            session.onThinkingChange(thinking);
        };
        const lifecycleTracker = createClaudeLocalLifecycleTracker({
            lifecycle: turnLifecycle,
            onProviderEvent: () => session.client.sessionTurnLifecycle?.observeProviderTurnEvent(),
            onUserTurnStarted: () => {
                if (!firstPromptHandoff) return;
                firstPromptTurnStarted = true;
                if (session.initialPrompt === undefined) releaseFirstPromptHandoff();
            },
            readProviderSessionId: () => session.sessionId,
            runtimeActivityAdapter: session.getProviderTaskRuntimeActivityAdapter(),
            providerActivityLedger: session.getProviderTaskActivityLedger() ?? undefined,
        });
        const unifiedTelemetry = createClaudeUnifiedTelemetrySink();

        const initialResumeIdentity = session.getResumableSessionIdentity();
        const resumesKnownClaudeSession = initialResumeIdentity !== null;
        const replayBaseline = resumesKnownClaudeSession
            ? await loadClaudeJsonlReplayBaseline({
                loadCommittedBaseline: session.client.fetchCommittedClaudeJsonlMessageBaseline?.bind(session.client),
                resumesKnownClaudeSession: true,
                logPrefix: '[local]',
            })
            : null;

        // Create scanner
            const scanner = await createSessionScanner({
        sessionId: initialResumeIdentity?.sessionId ?? null,
        transcriptPath: initialResumeIdentity?.transcriptPath ?? null,
        claudeConfigDir: resolveClaudeConfigDirOverride(process.env),
        workingDirectory: session.path,
        initialProcessedMessageKeys: replayBaseline?.initialProcessedMessageKeys,
        replayInitialMessages: resumesKnownClaudeSession,
        replaySuppressRowsBeforeMs: replayBaseline?.replaySuppressRowsBeforeMs ?? null,
        onMessage: async (message, observation) => {
            if (observation?.historicalReplay) {
                await transcriptProjector.observeCommitted(message);
            } else {
                lifecycleTracker.observeTranscript(message);
                await transcriptProjector.observe(message);
            }
        },
        // Native Claude `/goal` source (plan H7): goal_status attachments + the
        // system/init slash_commands are dropped before `onMessage` (F2 gate), so
        // the goal source must observe them on the RAW channel. The projector keeps
        // them out of the visible transcript.
        onRawJsonlValue: (value, observation) => {
            transcriptProjector.observeRaw(value, observation);
        },
        onMainTranscriptMaterialized: ({ sessionId, transcriptPath }) => {
            if (sessionId === session.sessionId) {
                session.onSessionFound(sessionId, { transcript_path: transcriptPath });
            }
        },
        onLiveJsonlValue: ({ sessionId, value }) => {
            lifecycleTracker.observeLiveProviderActivityRow(value, sessionId);
        },
        onLiveJsonlObservationLost: ({ reason }) => {
            lifecycleTracker.handleProviderActivityObservationLoss(reason);
        },
        onTranscriptMissing: () => {
            session.client.sendSessionEvent({
                type: 'message',
                message: 'Claude transcript not available yet — waiting for it to appear…'
            });
        },
        transcriptMissingWarningMs: configuration.claudeTranscriptMissingWarningMs,
    });
    // The scanner owns this session's one sidechain importer; the workflow journal follower can now
    // hand its `agent-<id>.jsonl` sidecars to it.
    subagentFileCollectorRef = scanner.subagentFileCollector;

    // Register callback to notify scanner when session ID is found via hook
    // This is important for --continue/--resume where session ID is not known upfront
    const scannerSessionCallback = (info: SessionFoundInfo) => {
        scanner.onNewSession({ sessionId: info.sessionId, transcriptPath: info.transcriptPath });
    };
    session.addSessionFoundCallback(scannerSessionCallback);
    const markFirstPromptAttempted = () => {
        if (session.initialPrompt === undefined) return;
        // The provider owns the argv now. Replaying it could repeat the first turn.
        session.consumeInitialPrompt();
        // A hook can arrive before native spawn confirmation over the launcher IPC channel.
        if (firstPromptTurnStarted) releaseFirstPromptHandoff();
    };
    const lifecycleHookCallback = (data: SessionHookData) => {
        transcriptProjector.observeRaw(data, { historicalReplay: false, authenticatedHook: true });
        lifecycleTracker.observeHook(data);
        // A shell wrapper's spawn does not prove that Claude itself started.
        if (session.initialPrompt !== undefined && readSessionHookEventName(data) === 'SessionStart' && !isSidechainSessionHook(data)) {
            markFirstPromptAttempted();
        }
    };
    session.addClaudeSessionHookCallback(lifecycleHookCallback);

    // Handle abort
    let exitReason: LauncherResult | null = null;
    let abortingForModeSwitch = false;
    let terminationRequested = false;
    const processAbortController = new AbortController();
    const terminationSignal = opts?.signal;
    const onTermination = () => {
        logger.debug('[local]: runner termination requested');
        terminationRequested = true;
        abortingForModeSwitch = false;
        exitReason = { type: 'exit', code: 0 };
        if (!processAbortController.signal.aborted) {
            processAbortController.abort(terminationSignal?.reason ?? 'claude-runner-termination');
        }
    };
    if (terminationSignal?.aborted) {
        onTermination();
    } else {
        terminationSignal?.addEventListener('abort', onTermination, { once: true });
    }
    const exitFuture = new Future<LauncherResult | undefined>();
    let outcome: LauncherResult | undefined;
    let syncLastPermissionModeFromMetadata: (() => void) | null = null;
    let deferredRemoteSwitch: { dispose: () => void } | null = null;
    let pendingQueueWatcher: { stop: () => void } | null = null;
    try {
        workflowActivitySource?.armStartupReconciliation();
        const clientEmitter = session.client as unknown as {
            getMetadataSnapshot?: () => Metadata | null | undefined;
            on?: (event: string, listener: () => void) => void;
            off?: (event: string, listener: () => void) => void;
        };

        syncLastPermissionModeFromMetadata = () => {
            if (!clientEmitter || typeof clientEmitter.getMetadataSnapshot !== 'function') {
                return;
            }
            const resolved = resolvePermissionIntentFromMetadataSnapshot({
                metadata: clientEmitter.getMetadataSnapshot(),
            });
            if (!resolved) return;
            session.adoptLastPermissionModeFromMetadata(resolved.intent, resolved.updatedAt);
        };

        // Seed from metadata so local Claude spawns always reflect the latest app-selected mode.
        syncLastPermissionModeFromMetadata();

        // While we can't change Claude's local permission mode mid-process, we still adopt updates
        // so that any subsequent spawn (fork/retry/local restart) uses the latest intent.
        if (clientEmitter && typeof clientEmitter.on === 'function') {
            clientEmitter.on('metadata-updated', syncLastPermissionModeFromMetadata);
        }

        async function abort() {

            // Send abort signal
            if (!processAbortController.signal.aborted) {
                processAbortController.abort();
            }

            // Await the confirmed launch outcome.
            return await exitFuture.promise;
        }

        function canSwitchToLegacyRemote(): boolean {
            if (!remoteSwitchingEnabled) return false;
            if (!firstPromptHandoff) return true;
            session.client.sendSessionEvent({
                type: 'message',
                message: 'Claude has not started with the first prompt. Wait for Claude to start locally, retry if startup failed, or enable Claude unified terminal to start remotely.',
            });
            return false;
        }

        async function doAbort() {
            logger.debug('[local]: doAbort');
            session.noteUserAbortRequested();

            // Before the first turn starts, cancel the local process without a remote handoff.
            const switchToRemote = remoteSwitchingEnabled && firstPromptHandoff === null;
            if (!exitReason) {
                exitReason = switchToRemote ? { type: 'switch' } : { type: 'exit', code: 0 };
            }
            abortingForModeSwitch = switchToRemote;
            terminationRequested ||= !switchToRemote;

            session.queue.reset();
            if (switchToRemote) await ensureSessionInfoBeforeSwitch({ session });
            const result = await abort();
            return switchToRemote ? result?.type === 'switch' : result?.type === 'exit' && result.code === 0;
        }

        async function doSwitch() {
            logger.debug('[local]: doSwitch');
            if (!canSwitchToLegacyRemote()) return false;

            // Switching to remote mode
            if (!exitReason) {
                exitReason = { type: 'switch' };
            }
            abortingForModeSwitch = true;

            // Abort
            await ensureSessionInfoBeforeSwitch({ session });
            return (await abort())?.type === 'switch';
        }

        const remoteSwitchController = createDeferredRemoteSwitchController({
            lifecycle: turnLifecycle,
            providerLabel: 'Claude',
            requestSwitchToRemote: doSwitch,
        });
        deferredRemoteSwitch = remoteSwitchController;

        async function requestRemoteSwitch(source: 'queued_message' | 'server_pending_queue' | 'rpc_switch'): Promise<boolean> {
            if (firstPromptHandoff) {
                // Receiving argv does not start a turn. Wait for Claude's user-turn evidence so
                // the shared controller can defer the handoff until that turn has settled.
                await firstPromptHandoff.promise;
                if (exitReason || firstPromptHandoff) return false;
            }
            return await remoteSwitchController.requestRemoteSwitch(source);
        }

        // When to abort
        session.client.rpcHandlerManager.registerHandler('abort', doAbort); // Abort current process, clean queue and switch to remote mode
        session.client.rpcHandlerManager.registerHandler('switch', async (params: any) => {
            // Newer clients send a target mode. Older clients send no params.
            // Local launcher is already in local mode, so {to:'local'} is a no-op.
            const to = resolveSwitchRequestTarget(params);
            if (to === 'local') return true;
            if (!remoteSwitchingEnabled || (session.initialPrompt !== undefined && !canSwitchToLegacyRemote())) return false;
            return await requestRemoteSwitch('rpc_switch');
        }); // When user wants to switch to remote mode
        session.queue.setOnMessage((_message, mode) => {
            session.setLastPermissionMode(mode.permissionMode);
            if (remoteSwitchingEnabled) void requestRemoteSwitch('queued_message').catch(() => undefined);
        }); // When any message is received, wait for a safe local-turn boundary, then switch to remote mode

        if (remoteSwitchingEnabled && entry === 'switch') {
            const autoConfirmDiscardForE2e =
                process.env.HAPPIER_E2E_PROVIDERS === '1' || process.env.HAPPY_E2E_PROVIDERS === '1';
            const pendingGateStartMs = configuration.startupTimingEnabled ? Date.now() : null;
            const discardResult = await discardQueuedAndPendingForLocalSwitch({
                signal: processAbortController.signal,
                queue: session.queue,
                getServerPendingCount: () => session.client.peekPendingMessageQueueV2Count({ reconcileWhenEmpty: 'force', reason: 'manual-check' }),
                discardServerPending: () =>
                    session.client.discardPendingMessageQueueV2All({ reason: 'switch_to_local' }),
                markQueuedAsDiscarded: (localIds) =>
                    session.client.discardCommittedMessageLocalIds({ localIds: [...localIds], reason: 'switch_to_local' }),
                sendStatusMessage: (message) => {
                    session.client.sendSessionEvent({ type: 'message', message });
                },
                formatError: formatErrorForUi,
                ...(autoConfirmDiscardForE2e
                    ? {
                        discardController: (args) =>
                            discardPendingBeforeSwitchToLocal({
                                ...args,
                                confirmDiscard: async () => true,
                            }),
                    }
                    : {}),
            });
            if (pendingGateStartMs !== null) {
                logger.debug(`[claude-startup] claude_pending_queue_switch_gate=${Math.max(0, Date.now() - pendingGateStartMs)}ms`);
            }

            if (discardResult !== 'proceed') {
                outcome = exitReason ?? { type: 'switch' };
                return outcome;
            }
        }

        pendingQueueWatcher = remoteSwitchingEnabled ? startLocalPendingQueueRemoteSwitchWatcher({
            peekPendingCount: async () => {
                const lifecycleSnapshot = turnLifecycle.snapshot();
                if (lifecycleSnapshot.active && !lifecycleSnapshot.terminal) {
                    await turnLifecycle.waitForSafeRemoteHandoff();
                }
                return session.client.peekPendingMessageQueueV2Count({ reconcileWhenEmpty: 'skip', reason: 'passive-wait' });
            },
            requestRemoteSwitch: () => requestRemoteSwitch('server_pending_queue'),
            waitForPendingQueueUpdate: (signal) => session.client.waitForPendingEligibilityUpdate(signal),
        }) : null;

        // Handle session start
        const handleSessionStart = (sessionId: string) => {
            session.onSessionFound(sessionId);
            scanner.onNewSession({ sessionId, transcriptPath: session.transcriptPath });
        };

        // Run local mode
        let errorCount = 0;
        const maxRetries = 5;
        while (true) {
            if (exitReason) break;

            const resumeIdentity = session.getResumableSessionIdentity();
            const resumeFromSessionId = resumeIdentity?.sessionId ?? null;
            const resumeFromTranscriptPath = resumeIdentity?.transcriptPath ?? null;
            const expectsFork = resumeFromSessionId !== null;
            let clearedIdentity: ReturnType<typeof session.clearSessionId> = null;
            const restoreUnconfirmedFork = () => {
                if (expectsFork && session.sessionId === null && clearedIdentity) {
                    // Restore through the Session API so the cleared identity's
                    // requested-resume semantics survive the rollback instead of
                    // silently turning provisional.
                    session.restoreClearedSessionIdentity(clearedIdentity);
                }
            };
            if (expectsFork) {
                // Starting local mode from an existing session uses `--resume`, which forks
                // to a new Claude session ID and transcript file. Clear the current
                // session info so a fast local→remote switch waits for the new hook data,
                // instead of resuming the stale pre-fork sessionId/transcriptPath.
                clearedIdentity = session.clearSessionId();
            }

            // Launch
            logger.debug('[local]: launch');
            // No callback means creation failed; an observed wrapper exit can still be unqualified.
            let providerStopped: boolean | undefined;
            try {
                syncLastPermissionModeFromMetadata?.();

                // Ensure local Claude Code is spawned with the current session permission mode.
                // This is essential for remote → local switches where the app-selected mode must carry over.
                const metadataSnapshot =
                    typeof clientEmitter?.getMetadataSnapshot === 'function'
                        ? clientEmitter.getMetadataSnapshot()
                        : null;
                const resolvedAgentMode = resolveSessionModeOverrideFromMetadataSnapshot({
                    metadata: metadataSnapshot,
                });
                session.claudeArgs = upsertClaudePermissionModeArgs(session.claudeArgs, {
                    permissionMode: session.lastPermissionMode,
                    agentModeId: resolvedAgentMode ? resolvedAgentMode.modeId : null,
                });
                // The session model (seeded at startup, then changed from the app) lives in metadata.
                // Add it to this spawn only: session.claudeArgs is reused by remote launches, where a
                // `--model` would pin the model and ignore later changes from the app.
                const localClaudeArgs = withClaudeSessionModelArgs(
                    session.claudeArgs,
                    metadataSnapshot
                        ? resolveModelOverrideFromMetadataSnapshot({ metadata: metadataSnapshot })?.modelId
                        : opts?.startupModelId,
                );

                const { mcpConfigJson: baseMcpConfigJson } = await session.getOrCreateHappierMcpBridge();
                try {
                    // Every local attempt owns a fresh process. Reconcile its prelaunch inventory
                    // through the same owner as Remote before reactivating the installed scanner.
                    const runtimeActivity = session.getProviderTaskRuntimeActivityAdapter();
                    await runtimeActivity?.publishBeforeRuntimeStart('claude-local-provider-not-started');
                    await runtimeActivity?.activateObservation('claude-local-provider-observer-installed');
                    await claudeLocal({
                        path: session.path,
                        sessionId: resumeFromSessionId,
                        onSessionFound: handleSessionStart,
                        onProviderStarted: markFirstPromptAttempted,
                        onProcessExit: result => {
                            providerStopped = result.providerStopped;
                            if (providerStopped) markFirstPromptAttempted();
                        },
                        onThinkingChange: applyFd3ThinkingFallback,
                        onLifecycleGapDetected: (event) => emitClaudeUnifiedLifecycleGapDetected(unifiedTelemetry, event),
                        abort: processAbortController.signal,
                        claudeArgs: localClaudeArgs,
                        initialPrompt: session.initialPrompt,
                        happierSessionId: session.client.sessionId,
                        systemPromptText: session.defaultSystemPromptText,
                        envOverlay: {
                            ...resolveClaudeSessionEnvOverlay({
                                claudeCodeExperimentalAgentTeamsEnabled: session.claudeCodeExperimentalAgentTeamsEnabled,
                                claudeCodeIncludeInNativeHistory: session.claudeCodeIncludeInNativeHistory,
                            }),
                        },
                        happierMcpConfigJson: baseMcpConfigJson,
                        hookSettingsPath: session.hookSettingsPath,
                        hookPluginDir: session.hookPluginDir,
                    });
                } finally {
                    lifecycleTracker.observeProcessExit({ providerStopped: providerStopped === true });
                    await Promise.resolve();
                }
                // A cancelled pre-spawn attempt has no child exit and cannot have forked the
                // native session. Keep the prior resume identity and unconsumed launch flags.
                if (processAbortController.signal.aborted && providerStopped === undefined) {
                    restoreUnconfirmedFork();
                    break;
                }
                if (providerStopped === false && (abortingForModeSwitch || terminationRequested)) {
                    throw new ClaudeNativeProviderExitUnverifiedError();
                }

                // Consume one-time Claude flags after spawn
                // For example we don't want to pass --resume flag after first spawn
                session.consumeOneTimeFlags();
                errorCount = 0;
            } catch (e) {
                logger.debug('[local]: launch error', e);
                const requiresVerifiedProviderExit = abortingForModeSwitch || terminationRequested || (!exitReason && !(e instanceof ExitCodeError));
                const launchError = providerStopped === false && requiresVerifiedProviderExit && !hasUnverifiedProviderTermination(e)
                    ? new AggregateError([e, new ClaudeNativeProviderExitUnverifiedError()],
                        'Claude local launcher could not verify provider termination', { cause: e })
                    : e;
                if (hasUnverifiedProviderTermination(launchError)) {
                    restoreUnconfirmedFork();
                    session.client.sendSessionEvent({ type: 'message', message: formatErrorForUi(launchError) });
                    exitReason = { type: 'exit', code: 1 };
                    break;
                }
                const firstPromptNotice = getFirstPromptUnconfirmedNotice();
                // If Claude exited with non-zero exit code, propagate it
                if (e instanceof ExitCodeError) {
                    // When switching modes, we abort the local Claude process (SIGTERM → exit code 143).
                    // Treat that termination as expected and keep the switch exit reason intact.
                    if (processAbortController.signal.aborted && abortingForModeSwitch) {
                        logger.debug('[local]: Claude exited due to mode switch abort', { exitCode: e.exitCode });
                        break;
                    }
                    if (terminationRequested) {
                        logger.debug('[local]: Claude exited due to runner termination', { exitCode: e.exitCode });
                        break;
                    }
                    if (firstPromptNotice) session.client.sendSessionEvent({ type: 'message', message: firstPromptNotice });
                    exitReason = { type: 'exit', code: e.exitCode };
                    break;
                }
                // A launch that never proved its fork must preserve the previous resume identity.
                restoreUnconfirmedFork();
                if (!exitReason) {
                    // A retry can hand off once the previous attempt is verified stopped.
                    if (providerStopped) releaseFirstPromptHandoff();
                    transcriptProjector.reset();
                    errorCount += 1;
                    const failure = `Claude process error (${errorCount}/${maxRetries}): ${formatErrorForUi(e)}`;
                    session.client.sendSessionEvent({
                        type: 'message',
                        message: firstPromptNotice ? `${failure}\n${firstPromptNotice}` : failure,
                    });

                    if (errorCount >= maxRetries) {
                        const switchToRemote = canSwitchToLegacyRemote();
                        session.client.sendSessionEvent({
                            type: 'message',
                            message: switchToRemote
                                ? `Claude process failed ${maxRetries} times. Switching back to remote mode.`
                                : `Claude process failed ${maxRetries} times.`,
                        });
                        exitReason = switchToRemote ? { type: 'switch' } : { type: 'exit', code: 1 };
                        break;
                    }

                    // Backoff to avoid tight retry loops and log spam. Ends early when the process
                    // abort fires (runner termination or mode switch); the loop head then returns.
                    await delayUnrefAbortable(Math.min(1000 * errorCount, 5000), processAbortController.signal);
                    continue;
                } else {
                    break;
                }
            }
            if (!exitReason) {
                const firstPromptNotice = getFirstPromptUnconfirmedNotice();
                if (firstPromptNotice) {
                    if (session.startedBy === 'terminal') writeConsoleErrorBestEffort(firstPromptNotice);
                    session.client.sendSessionEvent({ type: 'message', message: firstPromptNotice });
                }
                exitReason = { type: 'exit', code: 0 };
                break;
            }
            logger.debug('[local]: launch done');
        }
        outcome = exitReason ?? { type: 'exit', code: 0 };
    } finally {
        try {
            terminationSignal?.removeEventListener('abort', onTermination);
            const clientEmitter = session.client as unknown as {
                off?: (event: string, listener: () => void) => void;
            };
            if (clientEmitter && typeof clientEmitter.off === 'function' && syncLastPermissionModeFromMetadata) {
                // Best-effort: some test stubs don't implement EventEmitter.
                clientEmitter.off('metadata-updated', syncLastPermissionModeFromMetadata);
            }

            firstPromptHandoff?.resolve(undefined);

            // Set handlers to no-op
            session.client.rpcHandlerManager.registerHandler('abort', async () => { });
            session.client.rpcHandlerManager.registerHandler('switch', async () => false);
            session.queue.setOnMessage(null);

            // Remove session found callback
            session.removeSessionFoundCallback(scannerSessionCallback);
            session.removeClaudeSessionHookCallback(lifecycleHookCallback);
            pendingQueueWatcher?.stop();
            deferredRemoteSwitch?.dispose();
            turnLifecycle.dispose();

            // This teardown is the OBSERVATION that the provider process is gone: resolve every
            // shutdown-sensitive source the projector owns before the sources are drained and disposed.
            // G-6 marks an active-but-unmet goal interrupted; RULING-14 resolves live workflow runs and
            // their agents so they stop reading as "Working" forever.
            transcriptProjector.finalizeInterruptedWorkOnShutdown();
        } catch (error) {
            outcome = undefined;
            throw error;
        } finally {
            // Abort and switch acknowledge the process outcome before any network drain.
            exitFuture.resolve(outcome);
        }

        // Drain any pending workflow-activity writes, then stop scheduling (dispose via reset()).
        await transcriptProjector.flushWorkflowActivity();
        transcriptProjector.reset();

        // Cleanup. The importer dies with the scanner, so withdraw it first: a late journal entry
        // must fail to register rather than attach a follower nothing will ever stop.
        subagentFileCollectorRef = null;
        await scanner.cleanup();
    }

    return outcome;
}
