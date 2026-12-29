import { DEMO_UNAVAILABLE, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import * as React from 'react';
import { isActionApprovalDeclinedErrorCode, isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScopeLifetime, useAutomationRunById } from '@/sync/domains/state/storage';
import { getStorage } from '@/sync/domains/state/storageStore';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { sync } from '@/sync/sync';
import { Modal } from '@/modal';
import { t } from '@/text';
import { formatAutomationErrorMessage } from '@/components/automations/automationErrorFormatting';
import { readAutomationRunDetailConversationTrigger, type AutomationRunDetailRouteInspection } from '@/sync/domains/automations/automationRunDetailInspection';
import type { WorkflowRunRouteTarget } from '@/sync/domains/workflows/workflowRunRoute';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { executeOccurrenceRunAction } from './occurrenceRunActions';
import { resolveWorkflowRunProblemPresentation } from '../presentation/workflowProblemPresentation';

type RouteScopedState<T> = Readonly<{
    generation: number;
    value: T;
}>;

type AccountScopedRouteState<T> = RouteScopedState<T> & Readonly<{
    accountLifetime: ServerAccountScopeLifetime | null;
}>;

function presentOccurrenceActionFailure(error: unknown): void {
    const fallbackMessage = t('automations.detail.runFailed');
    if (!isActionExecuteFailure(error)) {
        Modal.alert(t('common.error'), formatAutomationErrorMessage(error, fallbackMessage));
        return;
    }
    if (!isActionApprovalDeclinedErrorCode(error.errorCode)) alertActionExecutionFailure(error, { fallbackMessage });
}

/** One exact occurrence reader and recovery owner, shared by legacy and managed Run presentation. */
export function useWorkflowOccurrenceRunDetail(props: Readonly<{
    target: Extract<WorkflowRunRouteTarget, { kind: 'occurrence' }>;
    serverId: string | null;
    accountScope?: ServerAccountScope;
    active?: boolean;
    eventOnly?: boolean;
}>) {
    const { automationId, runId } = props.target;
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const directHome = props.accountScope === undefined ? props.serverId : null;
    const { binding, resolution } = useServerCredentialAccountScopeBinding(directHome);
    const accountLifetime = props.accountScope
        ? (areServerAccountScopesEqual(props.accountScope, activeLifetime?.scope) ? activeLifetime : null)
        : directHome ? binding : activeLifetime;
    const scopeUnavailable = props.accountScope ? accountLifetime === null
        : directHome !== null && resolution.kind !== 'resolving' && binding === null;
    // Resolved from the one Account-scoped Run row owner by exact `runId`. The
    // Automation is route provenance here, not the key: a Run reached by deep
    // link or notification resolves the same body with no list loaded.
    const activeCachedRun = useAutomationRunById(runId);
    const cachedRun = areServerAccountScopesEqual(activeLifetime?.scope, accountLifetime?.scope) ? activeCachedRun : null;
    const cachedRunRef = React.useRef(cachedRun);
    cachedRunRef.current = cachedRun;
    const routeCurrentRef = React.useRef({
        automationId,
        runId,
        accountLifetime,
        generation: 0,
        mounted: true,
    });
    // Direct reads started before a mutation must not reclaim this route
    // after its fresh post-mutation projection arrives.
    const directReadEpochRef = React.useRef(0);
    if (
        routeCurrentRef.current.automationId !== automationId
        || routeCurrentRef.current.runId !== runId
        || routeCurrentRef.current.accountLifetime !== accountLifetime
    ) {
        routeCurrentRef.current = {
            automationId,
            runId,
            accountLifetime,
            generation: routeCurrentRef.current.generation + 1,
            mounted: routeCurrentRef.current.mounted,
        };
    }
    const routeGeneration = routeCurrentRef.current.generation;
    React.useEffect(() => {
        routeCurrentRef.current.mounted = true;
        return () => {
            routeCurrentRef.current.mounted = false;
        };
    }, []);
    const isCurrentRoute = React.useCallback((expectedAutomationId: string | null, expectedRunId: string | null, expectedGeneration: number): boolean => {
        const current = routeCurrentRef.current;
        return current.mounted
            && current.accountLifetime?.isCurrent() === true
            && current.automationId === expectedAutomationId
            && current.runId === expectedRunId
            && current.generation === expectedGeneration;
    }, []);
    const [directDetailState, setDirectDetailState] = React.useState<AccountScopedRouteState<AutomationRunDetailRouteInspection | null>>({
        generation: routeGeneration,
        accountLifetime,
        value: null,
    });
    const [loadingState, setLoadingState] = React.useState<RouteScopedState<boolean>>({
        generation: routeGeneration,
        value: true,
    });
    const [loadFailureState, setLoadFailureState] = React.useState<
        RouteScopedState<false | Readonly<{ code: string | null }>> & Readonly<{ historyFailed?: boolean }>
    >({
        generation: routeGeneration,
        value: false,
    });
    const [cancellingState, setCancellingState] = React.useState<RouteScopedState<boolean>>({
        generation: routeGeneration,
        value: false,
    });
    const [retryingReplyHandoffState, setRetryingReplyHandoffState] = React.useState<RouteScopedState<boolean>>({
        generation: routeGeneration,
        value: false,
    });
    const [redeliveringResultState, setRedeliveringResultState] = React.useState<RouteScopedState<boolean>>({
        generation: routeGeneration,
        value: false,
    });
    const directDetail = directDetailState.generation === routeGeneration
        && directDetailState.accountLifetime === accountLifetime
        && accountLifetime?.isCurrent() === true
        ? directDetailState.value
        : null;
    const directDetailIsCurrent = directDetail !== null
        && (!cachedRun || directDetail.detail.revision > cachedRun.revision
            || (directDetail.detail.revision === cachedRun.revision
                && directDetail.detail.updatedAt >= cachedRun.updatedAt));
    const run = directDetailIsCurrent
        ? directDetail.detail
        : cachedRun;
    const privateContent = directDetailIsCurrent
        ? directDetail.privateContent
        : null;
    const runProblem = run ? resolveWorkflowRunProblemPresentation(run,
        privateContent?.failureDetail.kind === 'available' ? privateContent.failureDetail.failureCause : undefined) : null;
    // The occurrence's start is immutable: a newer cached status never makes it stale, so it keeps its
    // last opened value instead of falling back to the bare cause between direct reads.
    const conversationTrigger = readAutomationRunDetailConversationTrigger(directDetail?.privateContent);
    // A read in progress is loading only while no Run is on screen; a refresh can release the cached Run at any moment.
    const loading = run === null && (loadingState.generation !== routeGeneration || loadingState.value
        || (directHome !== null && resolution.kind === 'resolving'));
    const loadFailure = loadFailureState.generation === routeGeneration ? loadFailureState.value : false;
    const loadFailed = loadFailure !== false;
    const historyLoadFailed = loadFailureState.generation === routeGeneration && loadFailureState.historyFailed === true;
    const readinessHold = directDetailIsCurrent && directDetail.detail.state === 'queued'
        ? directDetail.detail.retainedReadinessHold : undefined;
    const heldMachineId = React.useRef<string | undefined>(undefined);
    heldMachineId.current = readinessHold?.reason === 'machine_delivery_pending' ? readinessHold.machineId : undefined;
    const readNotCurrent = React.useRef(false);
    readNotCurrent.current = loadFailed || directDetail === null;
    const cancelling = cancellingState.generation === routeGeneration && cancellingState.value;
    const retryingReplyHandoff = retryingReplyHandoffState.generation === routeGeneration
        && retryingReplyHandoffState.value;
    const redeliveringResult = redeliveringResultState.generation === routeGeneration
        && redeliveringResultState.value;

    React.useEffect(() => {
        const retirement = accountLifetime?.onRetire(() => {
            directReadEpochRef.current += 1;
            setDirectDetailState((current) => (
                current.accountLifetime === accountLifetime
                    ? { ...current, value: null }
                    : current
            ));
        });
        return () => retirement?.dispose();
    }, [accountLifetime]);

    const refreshHistory = React.useCallback(() => {
        if (!automationId || props.serverId || !isCurrentRoute(automationId, runId, routeGeneration)) return;
        const settle = (historyFailed: boolean) => {
            if (!isCurrentRoute(automationId, runId, routeGeneration)) return;
            setLoadFailureState(current => current.generation === routeGeneration
                ? { ...current, historyFailed }
                : { generation: routeGeneration, value: false, historyFailed });
        };
        void sync.fetchAutomationRuns(automationId).then(() => settle(false), () => settle(true));
    }, [automationId, isCurrentRoute, props.serverId, routeGeneration, runId]);

    const refresh = React.useCallback(() => {
        const request = {
            automationId,
            runId,
            generation: routeGeneration,
            directReadEpoch: directReadEpochRef.current,
            accountLifetime,
        };
        const isCurrentRequest = () => (
            isCurrentRoute(request.automationId, request.runId, request.generation)
            && request.accountLifetime?.isCurrent() === true
            && directReadEpochRef.current === request.directReadEpoch
        );
        if (!automationId || !runId || !request.accountLifetime?.isCurrent()) {
            if (isCurrentRoute(request.automationId, request.runId, request.generation)) {
                setDirectDetailState({
                    generation: request.generation,
                    accountLifetime: request.accountLifetime,
                    value: null,
                });
                setLoadingState({ generation: request.generation, value: false });
                setLoadFailureState({ generation: request.generation, value: false });
            }
            return;
        }

        const settleDetail = (value: typeof loadFailure) => setLoadFailureState(current => ({
            ...(current.generation === request.generation ? current : {}),
            generation: request.generation,
            value,
        }));
        settleDetail(false);
        setLoadingState({ generation: request.generation, value: true });
        void sync.getAutomationRunDetailInspection(automationId, runId, {
            ...(props.serverId ? { accountLifetime } : {}),
            ...(props.eventOnly ? { eventOnly: true } : {}),
        })
            .then((detail) => {
                if (!isCurrentRequest()) return;
                settleDetail(false);
                setDirectDetailState({
                    generation: request.generation,
                    accountLifetime: request.accountLifetime,
                    value: detail,
                });
            })
            // A direct route read may fail, but Account material/currentness
            // unavailability is represented by the route projection itself.
            // Keep the bounded cached Run projection visible on transport
            // failure and never surface raw envelope bytes.
            .catch((error: unknown) => {
                if (isCurrentRequest()) {
                    settleDetail({ code: isDemoUnavailable(error) ? DEMO_UNAVAILABLE : null });
                }
            })
            .finally(() => {
                if (isCurrentRequest()) {
                    setLoadingState({ generation: request.generation, value: false });
                }
            });
        if (!cachedRunRef.current) refreshHistory();
    }, [accountLifetime, automationId, isCurrentRoute, props.eventOnly, props.serverId, refreshHistory, routeGeneration, runId]);

    React.useEffect(() => {
        if (props.active !== false) refresh();
    }, [props.active, refresh]);
    React.useEffect(() => {
        // A link that names no Home shows the active one, and its Run changes just the same.
        if (props.active === false || !accountLifetime || !automationId || !runId) return;
        return subscribeVisibleWorkflowRunListInvalidation({
            lifetime: accountLifetime,
            runId,
            occurrence: {
                automationId,
                readNotCurrent: () => readNotCurrent.current,
                getHeldMachineId: () => heldMachineId.current,
            },
            sourceArtifactIds: () => {
                const summary = getStorage().getState().workflowRunsById[workflowRunStoreKey(runId, accountLifetime.scope)]?.summary;
                return summary?.sourceArtifactId ? [summary.sourceArtifactId] : [];
            },
            isVisibleWindowLoaded: () => true,
            invalidate: refresh,
        });
    }, [props.active, accountLifetime, automationId, runId, refresh]);

    const handleCancel = React.useCallback(async () => {
        if (!runId || !run) return;
        const request = { automationId, runId, generation: routeGeneration };
        if (!isCurrentRoute(request.automationId, request.runId, request.generation)) return;
        try {
            setCancellingState({ generation: request.generation, value: true });
            if (!await executeOccurrenceRunAction('workflow.run.cancel', { runId: request.runId, expectedRevision: run.revision }, accountLifetime)) return;
            if (!isCurrentRoute(request.automationId, request.runId, request.generation)) return;
            directReadEpochRef.current += 1;
            refresh();
        } catch (error) {
            if (!isCurrentRoute(request.automationId, request.runId, request.generation)) return;
            presentOccurrenceActionFailure(error);
        } finally {
            if (isCurrentRoute(request.automationId, request.runId, request.generation)) {
                setCancellingState({ generation: request.generation, value: false });
            }
        }
    }, [accountLifetime, automationId, isCurrentRoute, refresh, routeGeneration, run, runId]);

    const handleRetryReplyHandoff = React.useCallback(async () => {
        if (!runId) return;
        const request = { automationId, runId, generation: routeGeneration };
        try {
            setRetryingReplyHandoffState({ generation: request.generation, value: true });
            if (!await executeOccurrenceRunAction('automation.run.reply_handoff.retry', { runId: request.runId }, accountLifetime)) return;
            if (!isCurrentRoute(request.automationId, request.runId, request.generation)) return;
            directReadEpochRef.current += 1;
            if (props.serverId) { refresh(); return; }
            setDirectDetailState({
                generation: request.generation,
                accountLifetime,
                value: null,
            });
        } catch (error) {
            if (!isCurrentRoute(request.automationId, request.runId, request.generation)) return;
            presentOccurrenceActionFailure(error);
        } finally {
            if (isCurrentRoute(request.automationId, request.runId, request.generation)) {
                setRetryingReplyHandoffState({ generation: request.generation, value: false });
            }
        }
    }, [accountLifetime, automationId, isCurrentRoute, props.serverId, refresh, routeGeneration, runId]);

    /**
     * Sends the same result to the same conversation as a new delivery. It is
     * offered only for custody the channel already accepted, because that is
     * the one outcome the product cannot confirm for the user: a retry there
     * would rejoin the delivery they are unsure about and change nothing.
     * The revision shown on screen is what is authorized, so a second press
     * after the Run moved is refused instead of sending twice.
     */
    const handleDeliverResultAgain = React.useCallback(async (expectedRevision: number) => {
        if (!runId) return;
        const request = { automationId, runId, generation: routeGeneration };
        if (!isCurrentRoute(request.automationId, request.runId, request.generation)) return;
        try {
            setRedeliveringResultState({ generation: request.generation, value: true });
            if (!await executeOccurrenceRunAction('automation.run.result.redeliver', { runId: request.runId, expectedRevision }, accountLifetime)) return;
            if (!isCurrentRoute(request.automationId, request.runId, request.generation)) return;
            directReadEpochRef.current += 1;
            if (props.serverId) { refresh(); return; }
            setDirectDetailState({
                generation: request.generation,
                accountLifetime,
                value: null,
            });
        } catch (error) {
            if (!isCurrentRoute(request.automationId, request.runId, request.generation)) return;
            presentOccurrenceActionFailure(error);
        } finally {
            if (isCurrentRoute(request.automationId, request.runId, request.generation)) {
                setRedeliveringResultState({ generation: request.generation, value: false });
            }
        }
    }, [accountLifetime, automationId, isCurrentRoute, props.serverId, refresh, routeGeneration, runId]);

    return { accountLifetime, scopeUnavailable, run, runProblem, privateContent, conversationTrigger, readinessHold,
        currentDetail: directDetailIsCurrent ? directDetail : null,
        loading, loadFailed, loadFailureCode: loadFailure === false ? null : loadFailure.code, cancelling, retryingReplyHandoff, redeliveringResult,
        historyLoadFailed, refreshHistory, refresh, handleCancel, handleRetryReplyHandoff, handleDeliverResultAgain };
}
