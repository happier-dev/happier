import * as React from 'react';
import { shallow } from 'zustand/shallow';

import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { hasProjectedActiveTurnV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { buildExistingSessionMessageActionInput } from '@happier-dev/protocol/sessions/authoring/existingSessionActionInputs';
import { KEEP_GOING_SCOPE_CHANGED_ARM } from '@happier-dev/protocol/workflows/builtins/keepGoing';
import type { WorkflowProgressEnvelopeV1, WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { SessionGoalControlFailureV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';

import { readWorkflowFinalLoopOutcome } from '@/components/workflows/presentation/workflowTriggerRunFoldPresentation';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { projectWorkflowInvocationStructure } from '@/components/workflows/run/workflowInvocationStructure';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { readSessionTurnCompletedAt } from '@/sync/domains/session/sessionLifecycleProjection';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import { EMPTY_STORAGE_SCOPE } from '@/sync/domains/state/storageSubscriptions';
import { readWorkflowRunInvocationProgress, refreshWorkflowRunInvocationHistory } from '@/sync/domains/workflows/workflowInvocationReads';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import {
    selectWorkflowInvocationCurrentOpened,
    selectWorkflowRunWindowInvocations,
    sessionWorkflowRunListFilterId,
    workflowRunListWindowStoreKey,
    workflowRunStoreKey,
} from '@/sync/store/domains/workflowRuns';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { findLast } from '@/utils/findLast';

import { KEEP_GOING_DEFAULT_INPUTS, KEEP_GOING_WORKFLOW_REF } from './sessionGoalContinuation';

export type SessionGoalStopReason = (
    | { code: 'rounds'; rounds: number } | { code: 'noProgress'; checks: number }
    | { code: 'budget' } | { code: 'secondOpinion' } | { code: 'goalChanged' }
    | { code: 'notTaken'; cause: string; failure?: SessionGoalControlFailureV1 } | { code: 'agentFinished' } | { code: 'interrupted' } | { code: 'failed'; cause: unknown }
    /** The Run that checks the Goal was refused before it started. */
    | { code: 'notChecked'; cause: string }
) & { runId?: string };

export type SessionGoalStanding =
    | { kind: 'notStarted'; /** The agent is given the goal once its Session runs. */ waitsForStart?: true } | { kind: 'working' } | { kind: 'reached' }
    | { kind: 'stopped'; reason: SessionGoalStopReason } | { kind: 'unknown' };

const UNKNOWN: SessionGoalStanding = { kind: 'unknown' };
const EMPTY_RUN_KEYS: readonly string[] = [];
const execute = createFrontDoorActionExecute();
const pendingStartsByLifetime = new WeakMap<ServerAccountScopeLifetime, Map<string, Promise<ActionExecuteResult>>>();

function readFiringTurnId(run: WorkflowRunSummaryV1, sessionId: string): string | null {
    const cause = run.origin.kind === 'automation' ? run.origin.cause : undefined;
    if (cause?.kind !== 'trigger' || cause.triggerKind !== 'sessionLifecycle') return null;
    const evidence = cause.evidence;
    return evidence.event === 'parentTurnCompleted' && evidence.sourceSessionId === sessionId ? evidence.sourceTurnId : null;
}

/** A refused Run stored nothing that could be opened: its row is all there is. */
function neverStarted(run: WorkflowRunSummaryV1): boolean {
    return run.state === 'failed' && run.availability.disabledReasons.some(reason => reason.code === 'execution_not_admitted');
}

function stopped(reason: SessionGoalStopReason): SessionGoalStanding {
    return { kind: 'stopped', reason };
}

function readRunStanding(run: WorkflowRunSummaryV1, detail: WorkflowRunGetResultV1,
    outcome: ReturnType<typeof readWorkflowFinalLoopOutcome>, disagreed: boolean): SessionGoalStanding {
    const runId = run.id;
    if (run.state === 'cancelled' || run.state === 'interrupted' || run.state === 'paused') return stopped({ code: 'interrupted', runId });
    if (!isTerminalAutomationRunStateV3(run.state)) return { kind: 'working' };
    if (run.state === 'skipped') return stopped({ code: 'agentFinished', runId });
    if (run.state !== 'succeeded') return stopped({ code: 'failed', cause: run.errorCode ?? run.state, runId });
    if (outcome?.kind === 'exhausted') return stopped({ code: 'rounds', rounds: outcome.rounds, runId });
    if (outcome?.kind !== 'stop_condition') return UNKNOWN;
    if (outcome.arm === KEEP_GOING_SCOPE_CHANGED_ARM) return stopped({ code: 'goalChanged', runId });
    if (outcome.arm === 1) return stopped({ code: 'budget', runId });
    if (outcome.arm === 2) {
        const strikes = detail.acceptedContext.inputs.strikes;
        const checks = typeof strikes === 'number' && Number.isSafeInteger(strikes) && strikes > 0
            ? strikes : KEEP_GOING_DEFAULT_INPUTS.strikes;
        return stopped({ code: 'noProgress', checks, runId });
    }
    return disagreed ? stopped({ code: 'secondOpinion', runId }) : UNKNOWN;
}

export function useSessionGoalStanding(params: Readonly<{
    sessionId: string; serverId?: string | null; goal: SessionWorkStateItem | null; enabled: boolean;
    /** The trigger behind Keep going: a Run it started belongs to the Session only once it was admitted. */
    keepGoingAutomationId?: string | null;
}>): Readonly<{
    standing: SessionGoalStanding;
    /** Somebody else can open this Session too, whoever owns it. Read before a Goal is set as well. */
    othersHere: boolean;
    start: (message: string) => Promise<ActionExecuteResult | null>;
}> {
    const { enabled, goal, serverId, sessionId } = params;
    const reading = enabled && goal !== null;
    const activeServerId = useActiveServerSnapshot(enabled && !!serverId).serverId;
    const lifetime = useActiveServerAccountScopeLifetime(reading);
    const activeScope = lifetime?.scope ?? null;
    const scope = serverId ? selectActiveServerAccountScopeForServer(activeScope, serverId) : activeScope;
    const facts = useStorage((state) => {
        if (!reading) return null;
        const session = selectHomeQualifiedSession(state, sessionId, serverId ?? undefined, activeServerId);
        if (!session) return null;
        const turnId = session.latestTurnId ?? session.sessionTurns?.latestTurnId ?? null;
        const turn = turnId === null ? undefined : findLast(session.sessionTurns?.turns ?? [], value => value.turnId === turnId);
        return {
            turn,
            turnId,
            status: session.latestTurnStatus,
            observedAt: session.latestTurnStatusObservedAt,
            completedAt: turn?.status === 'completed' ? turn.terminalAt ?? readSessionTurnCompletedAt(session) : readSessionTurnCompletedAt(session),
            issue: turn?.lastRuntimeIssue ?? session.lastRuntimeIssue,
        };
    }, reading ? { sessions: [sessionId] } : EMPTY_STORAGE_SCOPE, shallow);
    const othersHere = useStorage(state => enabled
        && selectHomeQualifiedSession(state, sessionId, serverId ?? undefined, activeServerId)?.hasOtherNamedCollaborator === true,
    enabled ? { sessions: [sessionId] } : EMPTY_STORAGE_SCOPE);

    // Use the transcript's retained origin window and exact turn provenance, including a Run
    // that wrote no turn of its own. The Run's accepted source distinguishes it from other triggers.
    const windowKey = scope ? workflowRunListWindowStoreKey(sessionWorkflowRunListFilterId(sessionId, 'origin'), scope) : null;
    const window = useStorage(state => windowKey === null ? undefined : state.workflowRunListWindows[windowKey],
        windowKey === null ? EMPTY_STORAGE_SCOPE : { workflowRunListWindows: [windowKey] });
    const keepGoingWindowId = `automation:${params.keepGoingAutomationId ?? ''}` as const;
    const readsKeepGoing = reading && Boolean(params.keepGoingAutomationId);
    useWorkflowRunWindow(keepGoingWindowId, { accountLifetime: lifetime, enabled: readsKeepGoing });
    const keepGoingWindowKey = readsKeepGoing && scope ? workflowRunListWindowStoreKey(keepGoingWindowId, scope) : null;
    const keepGoingRunId = useStorage(state => keepGoingWindowKey === null ? undefined : state.workflowRunListWindows[keepGoingWindowKey]?.runIds[0],
        keepGoingWindowKey === null ? EMPTY_STORAGE_SCOPE : { workflowRunListWindows: [keepGoingWindowKey] });
    const turnRunId = facts?.turn?.workflowInvocation?.runId;
    const hasSession = facts !== null;
    const runKeys = React.useMemo(() => {
        if (scope === null || !hasSession) return EMPTY_RUN_KEYS;
        return [...new Set([...(turnRunId === undefined ? [] : [turnRunId]), ...(window?.runIds ?? []),
            ...(keepGoingRunId === undefined ? [] : [keepGoingRunId])])]
            .map(runId => workflowRunStoreKey(runId, scope));
    }, [hasSession, keepGoingRunId, scope, turnRunId, window?.runIds]);
    const [run, detail, unreadRunId, refusedRun] = useStorage((state): readonly [
        WorkflowRunSummaryV1 | null, WorkflowRunGetResultV1 | null, string | undefined, WorkflowRunSummaryV1 | null,
    ] => {
        let refused: WorkflowRunSummaryV1 | null = null;
        let unread: string | undefined;
        for (const key of runKeys) {
            const row = state.workflowRunsById[key]?.summary;
            if (!row) {
                if (turnRunId && scope && key === workflowRunStoreKey(turnRunId, scope)) unread ??= turnRunId;
                continue;
            }
            const belongsToTurn = row.id === turnRunId || (facts?.turnId !== null && facts?.turnId !== undefined
                && readFiringTurnId(row, sessionId) === facts.turnId);
            if (!belongsToTurn) continue;
            if (neverStarted(row)) {
                if (row.id === keepGoingRunId) refused = row;
                continue;
            }
            const opened = state.workflowRunDetailsById[key];
            if (opened === undefined) {
                unread ??= row.id;
                continue;
            }
            const source = opened.acceptedContext.source;
            if (source.kind === 'catalog' && source.ref === KEEP_GOING_WORKFLOW_REF) return [row, opened, unread, refused];
        }
        return [null, null, unread, refused];
    }, runKeys.length ? { workflowRunsById: runKeys, workflowRunDetailsById: runKeys } : EMPTY_STORAGE_SCOPE, shallow);
    const detailToRead = run && detail && isTerminalAutomationRunStateV3(run.state) && !isTerminalAutomationRunStateV3(detail.run.state)
        ? run.id : run === null ? unreadRunId : undefined;
    React.useEffect(() => {
        if (!lifetime || detailToRead === undefined) return;
        const controller = new AbortController();
        void createWorkflowRunDetailActions({ accountLifetime: lifetime }).getRun(detailToRead, controller.signal, { includeUsage: false })
            .then(opened => {
                if (!controller.signal.aborted && lifetime.isCurrent()) publishOpenedWorkflowRunDetail(opened, lifetime.scope);
            }).catch(() => undefined);
        return () => controller.abort();
    }, [detailToRead, lifetime]);
    const outcome = run?.state === 'succeeded' && detail?.run.state === 'succeeded'
        ? readWorkflowFinalLoopOutcome(detail.result) : null;
    const reportedDone = outcome?.kind === 'stop_condition' && outcome.arm === 0;
    const invocationKey = reportedDone && run && scope ? workflowRunStoreKey(run.id, scope) : null;
    const invocations = useStorage(state => invocationKey === null ? undefined : state.workflowRunInvocationsByRunId[invocationKey],
        invocationKey === null ? EMPTY_STORAGE_SCOPE : { workflowRunInvocationsByRunId: [invocationKey] });
    const { invocationToRead, disagreed, completion } = React.useMemo((): Readonly<{
        invocationToRead?: string; disagreed?: boolean; completion?: WorkflowProgressEnvelopeV1;
    }> => {
        if (!detail || invocations?.history.loaded !== true) return {};
        const indices = selectWorkflowRunWindowInvocations(invocations, 'history');
        const progressByInvocationId = new Map<string, WorkflowProgressEnvelopeV1>();
        for (const row of indices) {
            const opened = selectWorkflowInvocationCurrentOpened(invocations, row.id);
            if (opened) progressByInvocationId.set(row.id, opened.progress);
        }
        const structure = projectWorkflowInvocationStructure({ definition: detail.definition, invocations: indices, progressByInvocationId });
        const decision = findLast(indices, row => row.lifecycle === 'completed' && structure.get(row.id)?.blockId === 'second-opinion-disagreed');
        const decisionProgress = decision && progressByInvocationId.get(decision.id);
        if (decision && !decisionProgress) return { invocationToRead: decision.id };
        if (decisionProgress?.container?.kind === 'if' && decisionProgress.container.selected === 'then') return { disagreed: true };
        const complete = findLast(indices, row => structure.get(row.id)?.blockId === 'complete-goal' && row.lifecycle !== 'skipped');
        if (!complete) return {};
        const completion = progressByInvocationId.get(complete.id);
        return completion ? { completion } : { invocationToRead: complete.id };
    }, [detail, invocations]);
    const runId = run?.id;
    const historyLoaded = invocations?.history.loaded === true;
    React.useEffect(() => {
        if (!reportedDone || !lifetime || !runId || historyLoaded) return;
        const controller = new AbortController();
        // This is the same history the transcript's second-opinion disclosure uses.
        void refreshWorkflowRunInvocationHistory({
            runId, accountLifetime: lifetime, signal: controller.signal,
        }).catch(() => undefined);
        return () => controller.abort();
    }, [historyLoaded, lifetime, reportedDone, runId]);
    React.useEffect(() => {
        if (!lifetime || !runId || !invocationToRead) return;
        const controller = new AbortController();
        void readWorkflowRunInvocationProgress({
            runId, invocationId: invocationToRead, accountLifetime: lifetime, signal: controller.signal,
        }).catch(() => undefined);
        return () => controller.abort();
    }, [invocationToRead, lifetime, runId]);

    let standing = UNKNOWN;
    if (reading && facts && goal !== null) {
        const completionFailure = completion?.reason;
        // Usage, a budget and a pause move updatedAt; createdAt stays with the sentence. Without it nothing
        // says whether a finished turn worked on this Goal, so the turn says nothing about it.
        const turnAt = facts.turn?.terminalAt ?? facts.observedAt ?? facts.completedAt;
        const turnEnded = turnAt !== null && turnAt !== undefined;
        const turnEndedSinceGoal = turnEnded && goal.createdAt !== undefined && turnAt >= goal.createdAt;
        const turnUntied = turnEnded && goal.createdAt === undefined;
        const application = goal.goalApplication;
        if (application?.status === 'refused') {
            standing = stopped({ code: 'notTaken', cause: application.errorCode,
                ...(application.goalControlFailure ? { failure: application.goalControlFailure } : {}) });
        } else if (application?.status === 'pending' && !hasProjectedActiveTurnV1(facts.status)) standing = { kind: 'notStarted', waitsForStart: true };
        else if (runId && completionFailure && !turnUntied) {
            standing = completionFailure.code === 'goal_revision_conflict' || completionFailure.code === 'currentness_conflict'
                ? stopped({ code: 'goalChanged', runId })
                // The agent said it was done; the Goal's own conditions say it isn't yet.
                : completionFailure.code === 'goal_conditions_open' ? stopped({ code: 'agentFinished', runId })
                : stopped({ code: 'failed', cause: completionFailure.failureCause ?? completionFailure.code, runId });
        } else if (reportedDone && !completion && !disagreed) standing = UNKNOWN;
        else if (goal.status === 'complete') standing = detailToRead === undefined ? { kind: 'reached' } : UNKNOWN;
        else if (goal.statusReason === 'budgetLimited') standing = stopped({ code: 'budget', ...(runId ? { runId } : {}) });
        else if (goal.statusReason === 'interrupted' || goal.status === 'paused' || goal.status === 'cancelled') {
            standing = stopped({ code: 'interrupted', ...(runId ? { runId } : {}) });
        } else if (hasProjectedActiveTurnV1(facts.status)) standing = { kind: 'working' };
        else if (refusedRun && turnEndedSinceGoal) {
            standing = stopped({ code: 'notChecked', cause: refusedRun.errorCode ?? refusedRun.state, runId: refusedRun.id });
        }
        // The agent's own goal says it is done while a condition is still open: the Goal stays open.
        else if (goal.providerStatus === 'complete') standing = stopped({ code: 'agentFinished', ...(runId ? { runId } : {}) });
        else if (run && detail && turnEndedSinceGoal) standing = readRunStanding(run, detail, outcome, disagreed === true);
        else if (facts.status === 'cancelled' && turnEndedSinceGoal) standing = stopped({ code: 'interrupted' });
        else if (facts.status === 'failed' && turnEndedSinceGoal) standing = stopped({ code: 'failed', cause: facts.issue ?? facts.status });
        else if (goal.status === 'unknown' || goal.status === 'blocked') standing = UNKNOWN;
        else if (!turnEndedSinceGoal) standing = turnUntied ? UNKNOWN : { kind: 'notStarted' };
        else if (unreadRunId === undefined && window?.loaded === true) standing = stopped({ code: 'agentFinished' });
    }
    const startBasis = standing.kind !== 'notStarted' || !goal ? undefined
        : goal.createdAt === undefined ? goal.revision : String(goal.createdAt);
    const localPendingStart = React.useRef<Promise<ActionExecuteResult> | null>(null);
    const start = React.useCallback((message: string): Promise<ActionExecuteResult | null> => {
        if (!enabled || goal === null) return Promise.resolve(null);
        // The empty transcript and the Goal overlay share one Start for the same Session.
        let pendingStarts: Map<string, Promise<ActionExecuteResult>> | undefined;
        if (scope && lifetime) {
            pendingStarts = pendingStartsByLifetime.get(lifetime);
            if (!pendingStarts) {
                pendingStarts = new Map();
                pendingStartsByLifetime.set(lifetime, pendingStarts);
            }
        }
        const pending = pendingStarts ? pendingStarts.get(sessionId) : localPendingStart.current;
        if (pending) return pending;
        // Reopening the same saved Goal rejoins its original Session input admission.
        const actionRequestId = startBasis === undefined ? undefined
            : `goal-start:${computeCanonicalDomainSeparatedDigest('happier:session-goal-start:v1', [sessionId, goal.id, startBasis])}`;
        const request = execute(SESSION_MESSAGE_SEND_ACTION_ID_V1,
            buildExistingSessionMessageActionInput({ sessionId, message }),
            { surface: 'ui', defaultSessionId: sessionId, ...(serverId ? { serverId } : {}),
                ...(scope ? { expectedAccountId: scope.accountId } : {}), ...(actionRequestId ? { actionRequestId } : {}) },
        ).finally(() => {
            if (pendingStarts) pendingStarts.delete(sessionId);
            else localPendingStart.current = null;
        });
        if (pendingStarts) pendingStarts.set(sessionId, request);
        else localPendingStart.current = request;
        return request;
    }, [enabled, goal, lifetime, scope, serverId, sessionId, startBasis]);

    return { standing, othersHere, start };
}
