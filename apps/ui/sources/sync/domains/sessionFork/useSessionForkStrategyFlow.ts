import * as React from 'react';
import { normalizeSpawnSessionErrorDetail, type SpawnSessionErrorDetail } from '@happier-dev/protocol/spawnSession';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { SessionForkRpcResultSchema } from '@happier-dev/protocol/sessions/fork';
import { type LlmTaskRunnerChoiceV1} from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import { type SessionForkPoint } from '@happier-dev/protocol/sessions/fork';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import { randomUUID } from '@/platform/randomUUID';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { actionOperationPresentationCoordinator } from '@/components/inbox/actionOperations/actionOperationPresentationRuntime';
import { resolveSessionSpawnErrorDetailFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';

import { completeSessionForkNavigation } from './completeSessionForkNavigation';
import {
    classifySessionForkRpcOutcome,
    findForkChildForRequest,
    isForkChildOfRequest,
    isNativeForkPointRefusal,
    type SessionForkChildCandidate,
    type SessionForkOperationRoute,
} from './sessionForkStrategy';

export type SessionForkStrategyRequest = Readonly<{
    parentSessionId: string;
    serverId: string | null;
    machineId: string | null;
    forkPoint: SessionForkPoint;
    replayMaxSeedChars?: number;
    replaySummaryRunner?: LlmTaskRunnerChoiceV1;
    restoredDraftText?: string | null;
    restoredDraftAccountLifetime?: ServerAccountScopeLifetime;
    sourceMessageId?: string | null;
}>;

export type SessionForkStrategyFailure = Readonly<{
    route: SessionForkOperationRoute;
    kind: 'update_required' | 'error';
    message: string | null;
    errorDetail?: SpawnSessionErrorDetail;
    actionFailure?: ActionExecuteFailure;
}>;

type AcknowledgedDraftFallback = Parameters<typeof completeSessionForkNavigation>[0]['acknowledgedDraftFallback'];

/**
 * Presentation phases derived from the request promise and real child
 * hydration. They are not persisted, are not on the wire, and never carry a
 * fabricated percentage — the modal can only truthfully say which of these
 * locally observable milestones it has reached.
 */
export type SessionForkStrategyFlowPhase =
    | Readonly<{ type: 'choosing' }>
    | Readonly<{ type: 'submitting'; route: SessionForkOperationRoute }>
    /** Admission created an approval; no fork mutation has been issued. */
    | Readonly<{ type: 'awaiting_approval'; route: SessionForkOperationRoute; artifactId: string }>
    /** The daemon named the child; it is not visible/navigable here yet. */
    | Readonly<{
        type: 'opening';
        route: SessionForkOperationRoute;
        childSessionId: string;
        stalled: boolean;
        accountLifetime: ServerAccountScopeLifetime | null;
        acknowledgedDraftFallback?: AcknowledgedDraftFallback;
    }>
    /** The request was emitted and its outcome cannot be established. */
    | Readonly<{
        type: 'unknown';
        route: SessionForkOperationRoute;
        checking: boolean;
        lastCheck: 'none' | 'ambiguous' | null;
        accountLifetime: ServerAccountScopeLifetime | null;
    }>
    | Readonly<{ type: 'navigated' }>;

export type SessionForkStrategyFlow = Readonly<{
    phase: SessionForkStrategyFlowPhase;
    failure: SessionForkStrategyFailure | null;
    /** Native can't branch from this message; it stays true while another route is tried. */
    nativePointRefusal: SessionForkStrategyFailure | null;
    /** True while admission, approval custody, an effect or reconciliation is pending. */
    isBusy: boolean;
    /** The existing mounted Action owner has bound this Home's Account. */
    ready: boolean;
    submit: (route: SessionForkOperationRoute) => Promise<void>;
    checkForFork: () => Promise<void>;
    retryOpen: () => Promise<void>;
}>;

function readSessionCandidates(): readonly SessionForkChildCandidate[] {
    const sessions = storage.getState().sessions as Record<string, {
        metadata?: unknown;
        metadataLayoutVersion?: number;
        ownerMetadataView?: unknown;
    } | undefined>;
    const out: SessionForkChildCandidate[] = [];
    for (const [sessionId, session] of Object.entries(sessions)) {
        if (!session) continue;
        out.push({
            sessionId,
            metadata: readSessionOwnerMetadataView({
                metadata: session.metadata ?? null,
                metadataLayoutVersion: session.metadataLayoutVersion,
                ownerMetadataView: session.ownerMetadataView,
            }),
        });
    }
    return out;
}

function readMatchingChildSessionIds(params: Readonly<{
    parentSessionId: string;
    forkPoint: SessionForkPoint;
    route: SessionForkOperationRoute;
    requestId: string;
}>): Set<string> {
    const known = new Set<string>();
    for (const candidate of readSessionCandidates()) {
        if (isForkChildOfRequest(candidate, params)) known.add(candidate.sessionId);
    }
    return known;
}

export function useSessionForkStrategyFlow(params: Readonly<{
    request: SessionForkStrategyRequest;
    navigate: (childSessionId: string, options?: Readonly<{ serverId?: string }>) => void | Promise<void>;
    onNavigated: () => void;
}>): SessionForkStrategyFlow {
    const { request, navigate, onNavigated } = params;
    const [phase, setPhase] = React.useState<SessionForkStrategyFlowPhase>({ type: 'choosing' });
    const [failure, setFailure] = React.useState<SessionForkStrategyFailure | null>(null);
    const [nativePointRefusal, setNativePointRefusal] = React.useState<SessionForkStrategyFailure | null>(null);

    const mountedRef = React.useRef(true);
    React.useEffect(() => () => { mountedRef.current = false; }, []);

    // One key per (modal instance × route). Retrying the same route reuses it so
    // the daemon coalesces onto the in-flight fork instead of committing a
    // second one; choosing the other route is a genuinely different fork and
    // gets its own key.
    const flowIdRef = React.useRef<string | null>(null);
    if (flowIdRef.current === null) flowIdRef.current = randomUUID();
    const requestIdFor = React.useCallback(
        (route: SessionForkOperationRoute) => `${flowIdRef.current}:${route}`,
        [],
    );

    // Children that already existed when the request went out. Newness is proven
    // against this set rather than a daemon-clock timestamp.
    const knownChildrenRef = React.useRef<Set<string>>(new Set());
    const inFlightRef = React.useRef(false);

    const applyPhase = React.useCallback((next: SessionForkStrategyFlowPhase) => {
        if (!mountedRef.current) return;
        setPhase(next);
    }, []);
    const activeRouteRef = React.useRef<SessionForkOperationRoute | null>(null);
    const onApprovalPending = React.useCallback((registration: ActionApprovalContinuation) => {
        const route = activeRouteRef.current;
        if (route) applyPhase({ type: 'awaiting_approval', route, artifactId: registration.artifactId });
    }, [applyPhase]);
    const execution = useMountedActionExecution(request.serverId ?? getStorage().getState().profileScope?.serverId,
        { onApprovalPending });
    const executeAction = execution.execute;
    React.useEffect(() => {
        if (phase.type === 'awaiting_approval' && execution.approval.approvalStatus === 'executing') {
            applyPhase({ type: 'submitting', route: phase.route });
        }
    }, [applyPhase, execution.approval.approvalStatus, phase]);

    const openChild = React.useCallback(async (
        route: SessionForkOperationRoute,
        childSessionId: string,
        accountLifetime: ServerAccountScopeLifetime | null,
        acknowledgedDraftFallback?: AcknowledgedDraftFallback,
    ): Promise<void> => {
        if (!mountedRef.current) return;
        const opening = { type: 'opening', route, childSessionId, stalled: false, accountLifetime, acknowledgedDraftFallback } as const;
        applyPhase(opening);
        try {
            await completeSessionForkNavigation({
                childSessionId,
                parentSessionId: request.parentSessionId,
                serverId: request.serverId,
                accountLifetime,
                navigate: async (targetSessionId, options) => {
                    if (!mountedRef.current) return;
                    await navigate(targetSessionId, options);
                },
                acknowledgedDraftFallback,
            });
        } catch {
            if (!mountedRef.current) return;
            applyPhase({ ...opening, stalled: true });
            return;
        }
        if (!mountedRef.current) return;
        applyPhase({ type: 'navigated' });
        onNavigated();
    }, [applyPhase, navigate, onNavigated, request]);

    const readAcknowledgedDraft = React.useCallback((): AcknowledgedDraftFallback => request.restoredDraftText ? {
        forkPoint: request.forkPoint,
        text: request.restoredDraftText,
        sourceMessageId: request.sourceMessageId,
        accountLifetime: request.restoredDraftAccountLifetime,
    } : undefined, [request]);

    const reconcileFork = React.useCallback(async (
        route: SessionForkOperationRoute,
        checked: boolean,
        accountLifetime: ServerAccountScopeLifetime | null,
    ): Promise<void> => {
        if (!mountedRef.current) return;
        const lookup = findForkChildForRequest({
            candidates: readSessionCandidates(),
            parentSessionId: request.parentSessionId,
            forkPoint: request.forkPoint,
            route,
            requestId: requestIdFor(route),
            knownChildSessionIds: knownChildrenRef.current,
        });
        if (lookup.type === 'found') {
            // Only an exact reconciled request can carry the external Session's typed draft.
            await openChild(route, lookup.childSessionId, accountLifetime,
                request.restoredDraftAccountLifetime ? readAcknowledgedDraft() : undefined);
            return;
        }
        applyPhase({
            type: 'unknown',
            route,
            checking: false,
            lastCheck: lookup.type === 'ambiguous' ? 'ambiguous' : checked ? 'none' : null,
            accountLifetime,
        });
    }, [applyPhase, openChild, readAcknowledgedDraft, request, requestIdFor]);

    const submit = React.useCallback(async (route: SessionForkOperationRoute): Promise<void> => {
        if (!execution.ready || inFlightRef.current) return;
        // An emitted request whose outcome is unknown must never be reissued:
        // that is exactly how a duplicate provider-side fork gets created.
        if (phase.type !== 'choosing') return;

        // The seeded local draft belongs to this Account, not the chooser's reader.
        const accountLifetime = execution.binding ? readServerAccountScopeOwnerLifetime(execution.binding) : null;
        inFlightRef.current = true;
        activeRouteRef.current = route;
        setFailure(null);
        applyPhase({ type: 'submitting', route });
        knownChildrenRef.current = readMatchingChildSessionIds({
            parentSessionId: request.parentSessionId,
            forkPoint: request.forkPoint,
            route,
            requestId: requestIdFor(route),
        });

        const releaseUserRequestLease = sync.acquireUserRequestLease();
        try {
            const requestId = requestIdFor(route);
            const profileScope = getStorage().getState().profileScope;
            actionOperationPresentationCoordinator.register({
                serverId: request.serverId,
                accountId: profileScope?.serverId === request.serverId ? profileScope.accountId : '',
                requestId,
                onStart: 'current',
            });
            const action = await executeAction('session.fork', {
                ...(request.serverId ? { serverId: request.serverId } : {}),
                sessionId: request.parentSessionId,
                forkPoint: request.forkPoint,
                strategy: route,
                requestId,
                ...(typeof request.replayMaxSeedChars === 'number'
                    ? { replayMaxSeedChars: request.replayMaxSeedChars }
                    : {}),
                ...(request.replaySummaryRunner ? { replaySummaryRunner: request.replaySummaryRunner } : {}),
            }, { actionRequestId: requestId });
            if (!action.ok && action.errorCode === 'approval_canceled') {
                // The person declined their own review: nothing failed, so the choices simply return.
                applyPhase({ type: 'choosing' });
                return;
            }
            if (!action.ok && action.errorCode === 'action_disabled') {
                if (mountedRef.current) setFailure({ route, kind: 'error', message: null,
                    actionFailure: { ...action, requestId: action.requestId ?? requestId } });
                applyPhase({ type: 'choosing' });
                return;
            }
            const result = action.ok
                ? SessionForkRpcResultSchema.safeParse(action.result)
                : { success: true as const, data: { ok: false as const, errorCode: action.errorCode, errorMessage: action.error,
                    ...(action.effectAttempted === false ? { effectAttempted: false as const } : {}),
                    errorDetail: normalizeSpawnSessionErrorDetail(action.details && typeof action.details === 'object'
                        ? Reflect.get(action.details, 'errorDetail') : undefined) } };
            const outcome = result.success ? classifySessionForkRpcOutcome(result.data) : { type: 'unknown' } as const;
            if (outcome.type === 'created') {
                await openChild(route, outcome.childSessionId, accountLifetime, readAcknowledgedDraft());
                return;
            }
            if (outcome.type === 'unknown') {
                await reconcileFork(route, false, accountLifetime);
                return;
            }
            if (mountedRef.current) {
                // A creator refusal reads the refused-start sentence, never the daemon's diagnostic text.
                const present = isNativeForkPointRefusal({ route, forkPoint: request.forkPoint, errorCode: outcome.errorCode })
                    ? setNativePointRefusal : setFailure;
                present({ route, kind: outcome.kind,
                    message: resolveSessionSpawnErrorDetailFailureMessage(outcome.errorDetail) ?? outcome.message,
                    ...(outcome.errorDetail ? { errorDetail: outcome.errorDetail } : {}),
                    // The Action's typed refusal (code, cause phase, request) stays whole for the shared presenter.
                    ...(!action.ok && outcome.kind === 'error'
                        ? { actionFailure: { ...action, requestId: action.requestId ?? requestId } } : {}) });
            }
            applyPhase({ type: 'choosing' });
        } catch {
            // The historical request was issued with a stable request id. An
            // ambiguous transport result reconciles that identity and never
            // replays the fork mutation.
            await reconcileFork(route, false, accountLifetime);
        } finally {
            releaseUserRequestLease();
            inFlightRef.current = false;
        }
    }, [applyPhase, executeAction, execution.binding, execution.ready, openChild, phase.type, readAcknowledgedDraft, reconcileFork, request, requestIdFor]);

    const checkForFork = React.useCallback(async (): Promise<void> => {
        if (inFlightRef.current) return;
        if (phase.type !== 'unknown') return;
        const route = phase.route;

        inFlightRef.current = true;
        applyPhase({ ...phase, checking: true });
        try {
            try {
                await sync.refreshSessions({ awaitSessionListHydration: true });
            } catch {
                // A failed refresh only means the local view is still stale; the
                // lookup below simply will not find anything yet.
            }
            await reconcileFork(route, true, phase.accountLifetime);
        } finally {
            inFlightRef.current = false;
        }
    }, [applyPhase, phase, reconcileFork]);

    const retryOpen = React.useCallback(async (): Promise<void> => {
        if (inFlightRef.current) return;
        if (phase.type !== 'opening') return;
        inFlightRef.current = true;
        try {
            await openChild(phase.route, phase.childSessionId, phase.accountLifetime, phase.acknowledgedDraftFallback);
        } finally {
            inFlightRef.current = false;
        }
    }, [openChild, phase]);

    const isBusy = phase.type === 'submitting'
        || phase.type === 'awaiting_approval'
        || (phase.type === 'opening' && !phase.stalled)
        || (phase.type === 'unknown' && phase.checking);

    return { phase, failure, nativePointRefusal, isBusy, ready: execution.ready, submit, checkForFork, retryOpen };
}
