import { createHash, randomUUID } from 'node:crypto';

import { isSessionRuntimeIssueSignInFailure } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { readActionRequestIdFromPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import type { SessionTurnProgressV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/turnProgress';
import { projectAutomationSessionLifecycleLaunchProfileId } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { isForegroundTurnRuntimeTranscriptEvent } from './runtimeTranscriptScope.js';
import type { AgentSessionRuntimeEvent, SessionRuntimeIssueV1, SessionTurnFactsV1, SessionTurnHelpersOutV1 } from '@happier-dev/protocol';
import { SessionTurnPublicationRejectedError, type RuntimeSessionTurnMutationV1 } from './sessionTurnPublication.js';
import type { RuntimeRollbackBoundaryObservation } from './runtimeTurnOperations.js';
import {
    readTestRunCallEvidence, readToolCallPullRequestEvidence,
    resolvePullRequestCallResult, resolveTestRunCallResults,
    projectPullRequestFacts, testInvocationCovers, type PullRequestObservation,
} from './turnToolFacts.js';

export type SessionTurnLifecycleMutationPort = Readonly<{
    sessionId: string;
    getMetadataSnapshot?: () => Readonly<{ profileId?: string | null }> | null;
    readQuestionWaitTurnId?: () => string | null;
    enqueueSessionTurnMutation?: (
        mutation: RuntimeSessionTurnMutationV1,
        transcriptPreview?: string,
    ) => void | Readonly<{ terminalStatusOverride: 'failed' }> | Promise<void | Readonly<{ terminalStatusOverride: 'failed' }>>;
    awaitTurnPublication?: (turnId: string, signal: AbortSignal) => Promise<void>;
}>;

export type SessionTurnLifecycleParams = Readonly<{
    classifyTurnFailure: (event: Pick<Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>,
        'agentTurnId' | 'diagnostic' | 'emittedAtMs'>) => SessionRuntimeIssueV1;
    enrichTurnFailure?: (
        mutation: Extract<RuntimeSessionTurnMutationV1, { action: 'fail' }>,
        event: Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }> | undefined,
    ) => Promise<SessionRuntimeIssueV1>;
    debug?: (message: string) => void;
    onPublicationFailure?: (input: Readonly<{
        turnId: string;
        action: RuntimeSessionTurnMutationV1['action'];
        reason: 'mutation_failed' | 'marker_failed';
    }>) => void;
    session: SessionTurnLifecycleMutationPort;
    agentId?: string;
    cloudTranscript?: true;
    readTurnFacts?: () => SessionTurnFactsV1;
    /** Exact native start cause, not the mutable active input of a later steer. */
    readStartingInput?: (turnId: string) => Readonly<{ inputId: string; turnId: string }> | null;
    /** The native owner's current admitted source, including accepted steers and continuations. */
    readCurrentTurnInput?: () => Readonly<{ inputId: string; turnId: string }> | null;
    readHelpersOut?: (input: Readonly<{ turnId: string; event: 'complete' | 'fail' | 'cancel' }>) => SessionTurnHelpersOutV1 | undefined;
    onTurnFactsChanged?: (input: Readonly<{
        turnId: string;
        facts: SessionTurnFactsV1 | null;
        beginEnqueued?: Promise<void>;
    }>) => void;
    /** Notify a host wait after foreground-turn custody is acquired or released. */
    onActiveTurnChanged?: () => void;
    onTurnProgressChanged?: (input: Readonly<{ progress: SessionTurnProgressV1 | null; observedAt: number }>) => void;
    prepareTurnFailure?: (event: Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>, issue: SessionRuntimeIssueV1) => Readonly<{
        issue: SessionRuntimeIssueV1;
        nativeSignInRefused?: true;
        accepted: (issue: SessionRuntimeIssueV1) => void | Promise<void>;
        rejected: () => void;
    }> | undefined;
    onAcceptedTurnFailure?: (event: Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>, issue: SessionRuntimeIssueV1) => Promise<void>;
    onTurnAdmissionRejected?: (input: Readonly<{ turnId: string; error: SessionTurnPublicationRejectedError }>) => void;
    onAcceptedTurnLifecycle?: (input: Readonly<{
        event: 'task_started' | 'assistant_message_end' | 'turn_cancelled';
        turnId: string;
        terminalStatus?: 'completed' | 'failed';
        /** The provider reported output for this turn. An Agent can also finish a turn by itself. */
        providerAnswered?: true;
        nativeSignInRefused?: true;
    }>) => void | Promise<void>;
}>;

export type SessionTurnLifecycle = Readonly<{
    confirmSessionOpened(): Promise<void>;
    observeRuntimeEvent(event: AgentSessionRuntimeEvent, transcriptPreview?: string): void;
    observeRollbackBoundary(input: RuntimeRollbackBoundaryObservation): void;
    /**
     * The Agent took over an input whose turn it hasn't announced yet: the Session works from here on.
     * The returned call ends that turn if the Agent never started it.
     */
    beginHandedOverTurn(turnId: string): () => void;
    failTurn(input: Readonly<{
        issue: SessionRuntimeIssueV1;
        occurredAt?: number;
        allocateWhenIdle?: boolean;
        transcriptPreview?: string;
    }>): Promise<boolean>;
    hasActiveTurn(turnId?: string): boolean;
    dispose(): void;
    retireAcceptedLifecyclePublication(): void;
    drainHomeLifecycle(): Promise<void>;
    drainAcceptedLifecycle(): Promise<void>;
}>;

function stableMutationId(params: Readonly<{
    sessionId: string;
    action: RuntimeSessionTurnMutationV1['action'];
    event: AgentSessionRuntimeEvent;
    startingInputId?: string;
}>): string {
    const digest = createHash('sha256')
        .update(JSON.stringify({
            sessionId: params.sessionId,
            action: params.action,
            kind: params.event.kind,
            emittedAtMs: params.event.emittedAtMs,
            turnId: 'turnId' in params.event ? params.event.turnId : null,
            agentTurnId: 'agentTurnId' in params.event ? params.event.agentTurnId ?? null : null,
            ...(params.event.kind === 'input-accepted' ? { inputIds: params.event.inputIds } : {}),
            ...(params.startingInputId !== undefined ? { startingInputId: params.startingInputId } : {}),
        }))
        .digest('hex')
        .slice(0, 32);
    return `session-turn-${digest}`;
}

function buildMutationBase(params: Readonly<{
    session: SessionTurnLifecycleMutationPort;
    agentId?: string;
    action: RuntimeSessionTurnMutationV1['action'];
    event: AgentSessionRuntimeEvent;
    startingInputId?: string;
}>): Pick<RuntimeSessionTurnMutationV1, 'v' | 'sessionId' | 'mutationId' | 'observedAt' | 'agentId'> {
    return {
        v: 1,
        sessionId: params.session.sessionId,
        mutationId: stableMutationId({ ...params, sessionId: params.session.sessionId }),
        observedAt: params.event.emittedAtMs,
        ...(params.agentId ? { agentId: params.agentId } : {}),
    };
}

export function createSessionTurnLifecycle(params: SessionTurnLifecycleParams): SessionTurnLifecycle {
    const readHelpersOut = (turnId: string, event: 'complete' | 'fail' | 'cancel'): Readonly<{ helpersOut?: SessionTurnHelpersOutV1 }> => {
        try {
            const helpersOut = params.readHelpersOut?.({ turnId, event });
            return helpersOut === undefined ? {} : { helpersOut };
        } catch {
            return {};
        }
    };
    /** Kept across turns: an Agent need not report its context again in a short turn. */
    let contextUsagePercent: number | undefined;
    const pullRequestObservations: PullRequestObservation[] = [];
    /** Started tool calls that only count once they succeed. */
    const pendingPullRequestCalls = new Map<string, NonNullable<ReturnType<typeof readToolCallPullRequestEvidence>>>();
    const failedTestCommands = new Set<string>();
    const pendingTestRunCalls = new Map<string, NonNullable<ReturnType<typeof readTestRunCallEvidence>>>();
    const readCoveredTestFailures = (invocationKey: string) =>
        [...failedTestCommands].filter(key => testInvocationCovers(invocationKey, key));
    const readAutomationLifecycleFacts = (turnEnded: boolean) => {
        const metadata = params.session.getMetadataSnapshot?.();
        const facts = {
            ...(metadata ? { launchProfileId: typeof metadata.profileId === 'string'
                ? projectAutomationSessionLifecycleLaunchProfileId(metadata.profileId) : null } : {}),
            ...(turnEnded && contextUsagePercent !== undefined ? { contextUsagePercent } : {}),
            ...(turnEnded ? projectPullRequestFacts(pullRequestObservations) : {}),
            ...(turnEnded && failedTestCommands.size > 0 ? { testsFailed: true as const } : {}),
        };
        return Object.keys(facts).length > 0 ? facts : undefined;
    };
    let activeTurnId: string | null = null;
    function setActiveTurn(turnId: string | null): void {
        const wasActive = activeTurnId !== null;
        activeTurnId = turnId;
        if (wasActive !== (turnId !== null)) params.onActiveTurnChanged?.();
    }
    /** Begun when its input was handed over; the Agent hasn't announced it yet. */
    let handedOverTurnId: string | null = null;
    let authorityInputId: string | null = null;
    let activeSendRequestId: string | undefined;
    let toolsRan: boolean | undefined;
    let providerAnswered = false;
    // Unknown until first observation: remove any fact retained from a prior runner.
    let turnProgress: SessionTurnProgressV1 | null | undefined;
    let homeLifecycleTail = Promise.resolve();
    let markerLifecycleTail = Promise.resolve();
    let acceptedLifecyclePublicationRetired = false;
    const turnPublicationAbortController = new AbortController();
    const turnsWithoutAcceptedBegin = new Set<string>();
    /** The Home had no place for this turn. It knows the turn only through the failure recorded for it. */
    let refusedTurnId: string | null = null;
    let failedTurnId: string | null = null;

    function reportRejectedBegin(mutation: RuntimeSessionTurnMutationV1, error: unknown): void {
        if (mutation.action !== 'begin' || !(error instanceof SessionTurnPublicationRejectedError)
            || error.failureCause.code !== 'concurrent_interactive_runs_limit') return;
        if (activeTurnId !== null && activeTurnId !== mutation.turnId) return;
        refusedTurnId = mutation.turnId;
        try { params.onTurnAdmissionRejected?.({ turnId: mutation.turnId, error }); }
        catch { params.debug?.('[session-turn] Turn admission refusal observer failed'); }
    }

    function projectTurnProgress(progress: SessionTurnProgressV1 | null, observedAt: number): void {
        if (turnProgress === progress || (turnProgress && progress
            && turnProgress.turnId === progress.turnId && turnProgress.phase === progress.phase
            && turnProgress.attempt === progress.attempt && turnProgress.reason === progress.reason
            && turnProgress.nextRetryAtMs === progress.nextRetryAtMs)) return;
        turnProgress = progress;
        try {
            params.onTurnProgressChanged?.({ progress, observedAt });
        } catch {
            // Presentation persistence cannot acquire or delay turn ownership.
            params.debug?.('[session-turn] Progress projection unavailable');
        }
    }

    function recordPublicationFailure(
        mutation: RuntimeSessionTurnMutationV1,
        reason: 'mutation_failed' | 'marker_failed',
    ): void {
        if (!['begin', 'complete', 'fail', 'cancel', 'wait'].includes(mutation.action) || !('turnId' in mutation) || mutation.turnId === undefined) return;
        try {
            params.onPublicationFailure?.({ turnId: mutation.turnId, action: mutation.action, reason });
        } catch { /* Diagnostics cannot change lifecycle custody. */ }
    }

    function publish(
        mutation: RuntimeSessionTurnMutationV1,
        acceptedLifecycle?: Readonly<{
            event: 'task_started' | 'assistant_message_end' | 'turn_cancelled';
            turnId: string;
            terminalStatus?: 'completed' | 'failed';
            providerAnswered?: true;
        }>,
        failedEvent?: Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>,
        transcriptPreview?: string,
    ): Promise<void> | undefined {
        if (mutation.action === 'begin' || mutation.action === 'complete' || mutation.action === 'fail' || mutation.action === 'cancel') {
            const facts = readAutomationLifecycleFacts(mutation.action !== 'begin');
            if (facts) mutation = { ...mutation, automationLifecycleFacts: facts };
        }
        const enqueue = params.session.enqueueSessionTurnMutation;
        if (!enqueue) return;
        const sendRequestId = mutation.action === 'fail' ? activeSendRequestId : undefined;
        // Reserve any local recovery admission before the next provider input can be taken.
        let preparedFailure: ReturnType<NonNullable<SessionTurnLifecycleParams['prepareTurnFailure']>> | undefined;
        if (failedEvent && mutation.action === 'fail') {
            try {
                preparedFailure = params.prepareTurnFailure?.(failedEvent, mutation.issue);
                if (preparedFailure) mutation = { ...mutation, issue: preparedFailure.issue };
            } catch {
                // Optional recovery preparation cannot prevent publication of the failed turn.
            }
        }
        const enqueueResolvedMutation = async () => {
            if (mutation.action === 'fail' && params.enrichTurnFailure) {
                // Refusal evidence belongs to the turn the daemon has already recorded.
                await markerLifecycleTail;
                mutation = { ...mutation, issue: await params.enrichTurnFailure(mutation, failedEvent) };
            }
            if (mutation.action === 'fail' && sendRequestId !== undefined) {
                const cause = mutation.issue.failureCause ?? {
                    phase: 'turn',
                    failureReason: mutation.issue.source === 'usage_limit' ? 'usage_limit' : 'unknown',
                } as const;
                mutation = { ...mutation, issue: { ...mutation.issue, failureCause: { ...cause, requestId: sendRequestId } } };
            }
            const result = await (transcriptPreview === undefined
                ? enqueue.call(params.session, mutation)
                : enqueue.call(params.session, mutation, transcriptPreview));
            if (mutation.action === 'begin' && params.session.awaitTurnPublication) {
                void params.session.awaitTurnPublication(mutation.turnId, turnPublicationAbortController.signal)
                    .catch(error => reportRejectedBegin(mutation, error));
            }
            return result;
        };

        const notifyMarker = params.onAcceptedTurnLifecycle;
        const enqueueMarker = (marker: NonNullable<typeof acceptedLifecycle>) => {
            if (!notifyMarker) return;
            markerLifecycleTail = markerLifecycleTail.then(async () => {
                if (marker.event === 'task_started' && acceptedLifecyclePublicationRetired) return;
                try {
                    await notifyMarker(marker);
                } catch {
                    recordPublicationFailure(mutation, 'marker_failed');
                }
            });
        };
        homeLifecycleTail = homeLifecycleTail.then(async () => {
            const mutationTurnId = 'turnId' in mutation ? mutation.turnId : null;
            const begin = notifyMarker && acceptedLifecycle?.event === 'task_started';
            if (begin) {
                turnsWithoutAcceptedBegin.add(acceptedLifecycle.turnId);
                enqueueMarker(acceptedLifecycle);
            } else if (mutationTurnId && turnsWithoutAcceptedBegin.has(mutationTurnId)) {
                preparedFailure?.rejected();
                return;
            }
            let admission: void | Readonly<{ terminalStatusOverride: 'failed' }>;
            try {
                admission = await enqueueResolvedMutation();
            } catch (error) {
                recordPublicationFailure(mutation, 'mutation_failed');
                reportRejectedBegin(mutation, error);
                preparedFailure?.rejected();
                return;
            }
            if (begin) {
                turnsWithoutAcceptedBegin.delete(acceptedLifecycle.turnId);
            } else if (acceptedLifecycle && acceptedLifecycle.event !== 'task_started') {
                enqueueMarker({
                    ...acceptedLifecycle,
                    ...(admission?.terminalStatusOverride === 'failed' && acceptedLifecycle.event === 'assistant_message_end'
                        ? { terminalStatus: 'failed' as const } : {}),
                    ...(preparedFailure?.nativeSignInRefused ? { nativeSignInRefused: true as const } : {}),
                });
            }
            if (notifyMarker && !acceptedLifecycle) {
                preparedFailure?.rejected();
                return;
            }
            if (failedEvent && mutation.action === 'fail' && (preparedFailure || params.onAcceptedTurnFailure)) {
                const issue = mutation.issue;
                const reportFailure = async () => {
                    await preparedFailure?.accepted(issue);
                    await params.onAcceptedTurnFailure?.(failedEvent, issue);
                };
                if (notifyMarker) {
                    void markerLifecycleTail.then(reportFailure).catch(() => undefined);
                } else {
                    await reportFailure();
                }
            }
        });
        return homeLifecycleTail;
    }

    const lifecycle: SessionTurnLifecycle = {
        observeRollbackBoundary({ event, startUserMessageSeq }) {
            publish({
                ...buildMutationBase({ session: params.session, agentId: params.agentId, action: 'mark_rollback_eligible', event }),
                action: 'mark_rollback_eligible',
                turnId: event.turnId,
                ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
                ...(typeof event.agentRollbackOrdinal === 'number'
                    ? { agentRollbackOrdinal: event.agentRollbackOrdinal } : {}),
                transcriptAnchors: {
                    startUserMessageSeq,
                    ...(event.providerCheckpoint !== undefined
                        ? { providerCheckpoint: event.providerCheckpoint } : {}),
                },
            });
        },
        async confirmSessionOpened() {
            await homeLifecycleTail;
            // A provider may already have started a turn while opening the Session.
            if (activeTurnId === null) projectTurnProgress(null, Date.now());
            try {
                await params.session.enqueueSessionTurnMutation?.({
                    v: 1,
                    sessionId: params.session.sessionId,
                    mutationId: randomUUID(),
                    action: 'session_opened',
                    observedAt: Date.now(),
                    ...(params.agentId ? { agentId: params.agentId } : {}),
                });
            } catch {
                // As with turn publication, failed local custody must not tear
                // down an opened runtime. Accepted mutations retain outbox retry.
            }
        },
        dispose() { turnPublicationAbortController.abort(); },
        retireAcceptedLifecyclePublication() {
            acceptedLifecyclePublicationRetired = true;
        },

        drainHomeLifecycle() {
            return homeLifecycleTail;
        },

        async drainAcceptedLifecycle() {
            await homeLifecycleTail;
            await markerLifecycleTail;
        },

        hasActiveTurn(turnId) {
            return activeTurnId !== null && (turnId === undefined || activeTurnId === turnId);
        },

        beginHandedOverTurn(turnId) {
            if (activeTurnId !== null) return () => undefined;
            const event = () => ({ sessionId: params.session.sessionId, sequence: 0, emittedAtMs: Date.now(), turnId });
            lifecycle.observeRuntimeEvent({ ...event(), kind: 'turn-start', startedBy: 'host' });
            handedOverTurnId = turnId;
            return () => {
                if (handedOverTurnId !== turnId) return;
                if (activeTurnId === null) setActiveTurn(turnId);
                lifecycle.observeRuntimeEvent({ ...event(), kind: 'turn-cancelled', cause: 'unknown' });
            };
        },

        async failTurn(input) {
            if (activeTurnId === null && refusedTurnId !== null
                && input.issue.failureCause?.code === 'concurrent_interactive_runs_limit') {
                // The refusal belongs to the refused turn. A turn begun to report it would be refused as well.
                if (failedTurnId === refusedTurnId) return true;
                setActiveTurn(refusedTurnId);
            }
            if (activeTurnId === null && input.allocateWhenIdle !== true) return false;
            const turnId = activeTurnId ?? `session-turn:${randomUUID()}`;
            const emittedAtMs = typeof input.occurredAt === 'number' && Number.isSafeInteger(input.occurredAt)
                ? input.occurredAt
                : Date.now();
            if (activeTurnId === null) {
                lifecycle.observeRuntimeEvent({
                    sequence: 0,
                    sessionId: params.session.sessionId,
                    emittedAtMs,
                    kind: 'turn-start',
                    turnId,
                    startedBy: 'host',
                });
            }
            lifecycle.observeRuntimeEvent({
                sequence: 1,
                sessionId: params.session.sessionId,
                emittedAtMs,
                kind: 'turn-failed',
                turnId,
                ...(input.issue.agentTurnId ? { agentTurnId: input.issue.agentTurnId } : {}),
                diagnostic: {
                    code: input.issue.code,
                    severity: 'error',
                    ...(input.issue.sanitizedPreview ? { message: input.issue.sanitizedPreview } : {}),
                    details: {
                        v: 1,
                        source: input.issue.source,
                        occurredAt: input.issue.occurredAt,
                        ...(input.issue.agentId ? { agentId: input.issue.agentId } : {}),
                        ...(input.issue.agentTurnId ? { agentTurnId: input.issue.agentTurnId } : {}),
                        ...(input.issue.failureCause ? { failureCause: input.issue.failureCause } : {}),
                    },
                },
            }, input.transcriptPreview);
            await lifecycle.drainHomeLifecycle();
            return true;
        },

        observeRuntimeEvent(event, transcriptPreview) {
            if (event.sessionId !== params.session.sessionId) return;

            const announcesHandedOverTurn = event.kind === 'turn-start' && handedOverTurnId === event.turnId
                && activeTurnId === event.turnId;
            if ((event.kind === 'turn-start' || event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled')
                && event.turnId === handedOverTurnId) handedOverTurnId = null;

            if (event.kind === 'turn-start') {
                if (activeTurnId !== event.turnId || announcesHandedOverTurn) {
                    // The native host stamps startingInputId from the admitted input.
                    activeSendRequestId = event.startingInputId === undefined
                        ? undefined : readActionRequestIdFromPendingLocalId(event.startingInputId);
                    projectTurnProgress(null, event.emittedAtMs);
                    // A provider-started or continued turn can include earlier, unobserved tool activity.
                    toolsRan = event.startedBy === 'host' && !event.continuationId ? false : undefined;
                    providerAnswered = false;
                    pullRequestObservations.length = 0;
                    pendingPullRequestCalls.clear();
                    failedTestCommands.clear();
                    pendingTestRunCalls.clear();
                }
                setActiveTurn(event.turnId);
                const facts = params.readTurnFacts?.();
                const startingInput = params.readStartingInput?.(event.turnId);
                const startingInputId = startingInput?.turnId === event.turnId ? startingInput.inputId : undefined;
                const currentInput = params.readCurrentTurnInput?.();
                authorityInputId = currentInput?.turnId === event.turnId ? currentInput.inputId : null;
                // Home already has this turn; only what the Agent's start adds is worth another write.
                if (announcesHandedOverTurn && !event.agentTurnId && startingInputId === undefined) return;
                const beginEnqueued = publish(
                    {
                        ...buildMutationBase({ session: params.session, agentId: params.agentId, action: 'begin', event, startingInputId }),
                        action: 'begin',
                        turnId: event.turnId,
                        ...(startingInputId !== undefined ? { startingInputId } : {}),
                        ...(currentInput?.turnId === event.turnId
                            ? { currentAuthorityInputId: currentInput.inputId } : {}),
                        ...facts,
                        ...(params.cloudTranscript ? { transcriptAnchors: { cloudTranscript: true as const } } : {}),
                        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
                    } satisfies RuntimeSessionTurnMutationV1,
                    announcesHandedOverTurn ? undefined : { event: 'task_started', turnId: event.turnId },
                );
                if (facts) params.onTurnFactsChanged?.({ turnId: event.turnId, facts, beginEnqueued });
                return;
            }

            if (event.kind === 'input-accepted' && event.delivery.kind === 'steer') {
                const currentInput = params.readCurrentTurnInput?.();
                if (currentInput && currentInput.turnId === activeTurnId && event.delivery.turnId === activeTurnId
                    && currentInput.inputId !== authorityInputId) {
                    authorityInputId = currentInput.inputId;
                    publish({
                        ...buildMutationBase({ session: params.session, agentId: params.agentId, action: 'touch_active', event }),
                        action: 'touch_active', turnId: activeTurnId,
                        currentAuthorityInputId: currentInput.inputId,
                    });
                }
                return;
            }

            if (event.kind === 'turn-progress') {
                if (activeTurnId !== event.turnId) return;
                // Progress is liveness, not a turn state change: it stays with presence and is never a
                // durable mutation (one server receipt + one viewer push each).
                projectTurnProgress(event.retry
                    ? { turnId: event.turnId, phase: 'retrying', ...event.retry }
                    : null, event.emittedAtMs);
                return;
            }

            if (activeTurnId !== null && (
                ((event.kind === 'tool-call' || event.kind === 'tool-progress' || event.kind === 'tool-result'
                    || event.kind === 'file-edit') && (event.turnId === undefined || event.turnId === activeTurnId))
                || (event.kind === 'mcp-tool-usage' && event.turnId === activeTurnId
                    && event.servers.some(server => server.toolCallCount > 0))
            )) toolsRan = true;

            const isForegroundTurn = isForegroundTurnRuntimeTranscriptEvent(event) && event.turnId === activeTurnId;
            if (isForegroundTurn && event.kind === 'tool-call') {
                const evidence = readToolCallPullRequestEvidence(event.toolName, event.input);
                if (evidence) pendingPullRequestCalls.set(event.toolCallId, evidence);
                const testRun = readTestRunCallEvidence(event.input);
                if (testRun) pendingTestRunCalls.set(event.toolCallId, testRun);
            }
            if (isForegroundTurn && event.kind === 'tool-result') {
                const evidence = pendingPullRequestCalls.get(event.toolCallId);
                if (evidence) {
                    pullRequestObservations.push(...resolvePullRequestCallResult(evidence, event.output, event.isError === true));
                }
                const testRun = pendingTestRunCalls.get(event.toolCallId);
                if (testRun) {
                    for (const { invocationKey, failed } of resolveTestRunCallResults(
                        testRun, event.output, event.isError === true, key => readCoveredTestFailures(key).length > 0,
                    )) {
                        if (failed) failedTestCommands.add(invocationKey);
                        else for (const key of readCoveredTestFailures(invocationKey)) failedTestCommands.delete(key);
                    }
                }
            }

            if (event.kind === 'usage-observed' && event.context?.windowTokens) {
                contextUsagePercent = Math.min(100, event.context.usedTokens / event.context.windowTokens * 100);
            }

            // Text is no proof: a local command's output is a message too. A running total can be a replay.
            if (event.kind === 'usage-observed' && activeTurnId !== null && event.turnId === activeTurnId
                && event.scope === 'turn_delta' && (event.tokens?.output ?? 0) > 0) providerAnswered = true;

            if (isForegroundTurn) {
                const hasContent = event.kind === 'message-delta'
                    ? event.text.length > 0
                    : event.kind === 'transcript-message-committed'
                        ? event.role !== 'user' && event.text.length > 0
                        : true;
                if (hasContent) projectTurnProgress(null, event.emittedAtMs);
                return;
            }

            if (event.kind === 'turn-agent-id-observed') {
                if (activeTurnId !== event.turnId) return;
                publish({
                        ...buildMutationBase({ session: params.session, agentId: params.agentId, action: 'attach_agent_turn_id', event }),
                        action: 'attach_agent_turn_id',
                        turnId: event.turnId,
                        agentTurnId: event.agentTurnId,
                    } satisfies RuntimeSessionTurnMutationV1,
                );
                return;
            }

            if ((event.kind === 'turn-complete' || event.kind === 'turn-cancelled')
                && activeTurnId === event.turnId && params.session.readQuestionWaitTurnId?.() === event.turnId) {
                publish({
                    ...buildMutationBase({ session: params.session, agentId: params.agentId, action: 'wait', event }),
                    action: 'wait',
                    turnId: event.turnId,
                    ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
                } satisfies RuntimeSessionTurnMutationV1,
                // End exact daemon marker custody without claiming work completion or Stop.
                { event: 'assistant_message_end', turnId: event.turnId, ...(providerAnswered ? { providerAnswered } : {}) });
                params.onTurnFactsChanged?.({ turnId: event.turnId, facts: null });
                projectTurnProgress(null, event.emittedAtMs);
                setActiveTurn(null);
                return;
            }

            if (event.kind === 'turn-complete') {
                if (activeTurnId !== event.turnId) return;
                publish(
                    {
                        ...buildMutationBase({ session: params.session, agentId: params.agentId, action: 'complete', event }),
                        action: 'complete',
                        turnId: event.turnId,
                        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
                        ...(toolsRan === undefined ? {} : { transcriptAnchors: { toolsRan } }),
                        ...readHelpersOut(event.turnId, 'complete'),
                    } satisfies RuntimeSessionTurnMutationV1,
                    { event: 'assistant_message_end', turnId: event.turnId, terminalStatus: 'completed',
                        ...(providerAnswered ? { providerAnswered } : {}) },
                );
                if (activeTurnId === event.turnId) {
                    projectTurnProgress(null, event.emittedAtMs);
                    params.onTurnFactsChanged?.({ turnId: event.turnId, facts: null });
                    setActiveTurn(null);
                }
                return;
            }

            if (event.kind === 'turn-failed') {
                if (activeTurnId !== event.turnId) return;
                failedTurnId = event.turnId;
                publish(
                    {
                        ...buildMutationBase({ session: params.session, agentId: params.agentId, action: 'fail', event }),
                        action: 'fail',
                        turnId: event.turnId,
                        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
                        issue: params.classifyTurnFailure(event),
                        ...readHelpersOut(event.turnId, 'fail'),
                    } satisfies RuntimeSessionTurnMutationV1,
                    { event: 'assistant_message_end', turnId: event.turnId, terminalStatus: 'failed' },
                    event,
                    transcriptPreview,
                );
                if (activeTurnId === event.turnId) {
                    projectTurnProgress(null, event.emittedAtMs);
                    params.onTurnFactsChanged?.({ turnId: event.turnId, facts: null });
                    setActiveTurn(null);
                }
                return;
            }

            if (event.kind === 'turn-cancelled') {
                if (activeTurnId !== event.turnId) return;
                const issue = event.cause === 'user' && event.diagnostic?.details
                    ? params.classifyTurnFailure({
                        agentTurnId: event.agentTurnId, diagnostic: event.diagnostic, emittedAtMs: event.emittedAtMs,
                    })
                    : null;
                const credentialRefusal = issue && isSessionRuntimeIssueSignInFailure(issue) ? issue : null;
                publish(
                    {
                        ...buildMutationBase({ session: params.session, agentId: params.agentId, action: 'cancel', event }),
                        action: 'cancel',
                        turnId: event.turnId,
                        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
                        reason: credentialRefusal ? 'explicit_stop' : event.cause,
                        ...(credentialRefusal ? { credentialRefusal } : {}),
                        ...readHelpersOut(event.turnId, 'cancel'),
                    } satisfies RuntimeSessionTurnMutationV1,
                    { event: 'turn_cancelled', turnId: event.turnId },
                );
                if (activeTurnId === event.turnId) {
                    projectTurnProgress(null, event.emittedAtMs);
                    params.onTurnFactsChanged?.({ turnId: event.turnId, facts: null });
                    setActiveTurn(null);
                }
                return;
            }

            if (event.kind === 'runtime-ended') {
                projectTurnProgress(null, event.emittedAtMs);
                if (!activeTurnId) return;
                lifecycle.observeRuntimeEvent({
                    kind: 'turn-failed',
                    sessionId: event.sessionId,
                    sequence: event.sequence,
                    emittedAtMs: event.emittedAtMs,
                    turnId: activeTurnId,
                    diagnostic: event.diagnostic ?? { code: 'provider_runtime_ended', severity: 'error' },
                });
            }
        },
    };
    return lifecycle;
}
