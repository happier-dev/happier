import React from 'react';
import { INTERNAL_TASK_SOURCE_INSTANCE_ID_V1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/triage-protocol/v1';
import { log } from '@/log';
import { writePlanRunPieces } from '@/sync/ops/actions/internalTaskAction';
import { taskFailure } from '@/components/sessions/plans/planTaskTakes';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { isSocketIoAckTimeoutError } from '@happier-dev/sync-client';
import { isMachineRpcTimeoutError } from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcTimeoutError';
import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionPlanOfferResponseV1, SessionPlanOfferV1 } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';

import { OfferedPlanTasks, savedPlanTasks, useOpenPlanPage } from '@/components/sessions/plans/OfferedPlanTasks';
import { PlanCard } from '@/components/sessions/plans/PlanCard';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { editPlanSharedWorkflow, planSharedWorkflowInputs, projectPlanSharedWorkflow, readPlanSharedWorkflowPieces } from '@/components/sessions/plans/planSharedWorkflow';
import { useWorkflowRunDetailRead } from '@/components/workflows/run/useOpenedWorkflowRunDetail';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { derivePlanOfferRunId } from '@/components/sessions/plans/derivePlanOfferRunId';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { useWorkflowRunNowController } from '@/components/workflows/run/useWorkflowRunNowController';
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition, toWorkflowRunDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { changedPlanAnswer } from '@/components/sessions/plans/offeredPlanAnswer';
import { sessionPlanOfferTaskSource } from '@/components/sessions/plans/planChangeRoute';
import type { PlanCardContent, PlanCardModel, PlanCardState } from '@/components/sessions/plans/planCardModel';
import { canSavePlanTasks, planTasksHoldStart } from '@/components/sessions/plans/planTaskSaveState';
import { sendConfirmedPlanAdoption, sendConfirmedPlanInput } from '@/components/sessions/plans/sendPlanAdoption';
import { PlanCardRule } from '@/components/sessions/plans/PlanCardRule';
import { useOfferedPlanJob, usePlannedTracker } from '@/components/sessions/plans/useOfferedPlanJob';
import { usePlanCardContext } from '@/components/sessions/plans/usePlanCardContext';
import { usePlanDraft } from '@/components/sessions/plans/usePlanDraft';
import { usePlanStarter } from '@/components/sessions/plans/usePlanStarter';
import { usePlanStart, type PlanSubmission } from '@/components/sessions/plans/usePlanStart';
import { usePlanStepAgentDraft } from '@/components/sessions/plans/usePlanStepAgents';
import { usePlanTaskSave } from '@/components/sessions/plans/usePlanTaskSave';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useSessionCommittedInputText, useSessionQueuedInputText, useWorkflowRun } from '@/sync/store/hooks';
import { useSharedSessionTaskItems } from '@/components/sessions/work/sessionWorkTaskItems';
import { getSessionInputFailureLabelKey } from '@/components/sessions/pending/sessionInputFailureLabel';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { resolveResumeFailurePresentation } from '@/sync/domains/session/resume/resolveResumeFailurePresentation';
import { sessionRespondPlanOffer, wakeSessionForPlanOffer } from '@/sync/ops/sessions';
import { HappyError } from '@/utils/errors/errors';
import { useSessionSelector } from '@/sync/store/hooks';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';
import { projectPlanOutputContent, usePlanOutputCardText } from './PlanOutputMessageCard';
import { reviseAuthoredPlan } from './reviseAuthoredPlan';
import { AuthoredPlanV1Schema } from '@happier-dev/protocol/messages/structured/planOutputV1';

type OfferDecision = Exclude<SessionPlanOfferResponseV1['decision'], 'check_start'>;

const NO_TASKS: NonNullable<SessionPlanOfferV1['plan']['tasks']> = [];

export function SessionPlanOfferMessageCard({ offer, sessionId, serverId, canSendMessages }: Readonly<{
    offer: SessionPlanOfferV1;
    sessionId: string;
    serverId?: string | null;
    canSendMessages: boolean;
}>) {
    const { offerId, plan } = offer;
    const transcript = useSessionTranscriptSource();
    const appTranscript = transcript.kind === 'app';
    const startMessageId = appTranscript ? `plan-offer-start:${offerId}` : undefined;
    const content = React.useMemo(() => projectPlanOutputContent(plan, true), [plan]);
    const text = usePlanOutputCardText();
    const context = usePlanCardContext(sessionId, serverId, canSendMessages);
    const presented = useLayoutPresentationActive();
    const continuing = offer.status === 'continuing';
    const hasBegun = offer.begunParts !== undefined || continuing;
    const notice = offer.held || continuing ? undefined : t('session.planOutput.offerAgentToolsUnheld');
    const tasks = plan.tasks ?? NO_TASKS;
    const begunTaskIds = React.useMemo(() => new Set(offer.begunParts?.flatMap(part => part.taskId === undefined ? [] : [part.taskId])), [offer.begunParts]);
    const startsTasks = tasks.some(task => !begunTaskIds.has(task.id));
    const openCurrent = useOpenPlanPage(offer.replacedByOfferId ? buildScopedSessionRouteHref({
        sessionId, serverId, suffix: `/message/${encodeURIComponent(`local:${offer.replacedByOfferId}`)}`,
    }) : null);
    const source = sessionPlanOfferTaskSource(offer);
    const trackerDestination = useSessionSelector(sessionId, serverId, session => {
        const admitted = session?.agentState?.waitingSessionPlanOfferV1?.offer;
        return admitted?.offerId === offerId ? admitted.plan.trackerDestination : undefined;
    });
    const taskSave = usePlanTaskSave({
        begunTaskIds, trackerDestination,
        sessionId, serverId, source, tasks, milestones: plan.milestones, visible: canSendMessages && presented,
        answered: offer.status !== 'waiting' && !continuing,
        started: offer.status === 'started',
        deliveryKey: `plan-offer:${offerId}`,
    });
    const { account, input } = taskSave;
    const router = useRouter();
    const isSessionOwner = useSessionSelector(sessionId, serverId, session => session !== null && isSessionAccessOwner(session.access, session.accessLevel));
    const canStart = !plan.sharedWorkflow || isSessionOwner;
    const sharedStartId = plan.sharedWorkflow && (offer.status === 'waiting' || continuing)
        && canSendMessages && isSessionOwner && account ? derivePlanOfferRunId(account.scope, sessionId, offerId) : null;
    const runId = plan.sharedWorkflow && offer.status === 'started' ? offer.responseId ?? null : sharedStartId;
    const observedRun = useWorkflowRun(runId, { enabled: account !== null, scope: account?.scope ?? null });
    const run = sharedStartId && (observedRun?.summary?.ownerAccountId !== account?.scope.accountId
        || observedRun?.summary?.origin.originSessionId !== sessionId) ? null : observedRun;
    const runRead = useWorkflowRunDetailRead(runId, account, observedRun === null);
    const runReadCode = readActionErrorCodeV1(runRead.failure?.error);
    const runNotFound = run === null && runReadCode === 'run_not_found';
    const runUnreadable = runReadCode === 'run_access_denied' || runReadCode === 'history_not_readable'
        || runReadCode === 'encryption_setup_required' || runReadCode === 'waiting_for_keys';
    const runNow = useWorkflowRunNowController(plan.sharedWorkflow ? account : null, sharedStartId ?? undefined);
    const [draft, setPlanDraft] = usePlanDraft(plan.sharedWorkflow ? account : null, taskSave.draftAddress, 'workflow', [offerId]);
    const sharedWorkflow = React.useMemo(() => plan.sharedWorkflow === undefined || draft === undefined
        ? plan.sharedWorkflow : buildWorkflowDefinitionCandidate(draft), [draft, plan.sharedWorkflow]);
    const sharedRows = React.useMemo(() => sharedWorkflow === undefined ? undefined : projectPlanSharedWorkflow(sharedWorkflow, plan.sharedWorkflow), [sharedWorkflow, plan.sharedWorkflow]);
    const openWorkflow = (editingPlan: boolean) => {
        if (!account?.isCurrent() || !sharedWorkflow) return;
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({
            name: draft?.name ?? plan.summary,
            definition: sharedWorkflow,
            ...(editingPlan ? {
                draft, onPlanDraftChange: (changed: WorkflowEditorDraft) => setPlanDraft(() => changed),
            } : {}),
        }, account);
        router.pushRetainingCurrent({ pathname: '/workflows/new', params: { definitionDraftSeedId, serverId: account.scope.serverId } });
    };
    const savedJob = useOfferedPlanJob(sessionId, taskSave);
    const plannedTracker = usePlannedTracker({ sessionId, serverId, destination: taskSave.trackerDestination, tasks });
    const outsideEntry = useSharedSessionTaskItems(account?.scope, sessionId)?.outsideEntry;
    const stepAgents = usePlanStepAgentDraft({
        tasks: sharedWorkflow ? undefined : tasks, taskSave: sharedWorkflow ? null : taskSave, serverId, sessionId, begunTaskIds,
        editable: canSendMessages && (offer.status === 'waiting' || offer.status === 'started' || continuing),
        savedAssignmentsPending: !sharedWorkflow && offer.status === 'started' && canSendMessages && taskSave.savedAssignments === undefined,
    });
    const planTasks = sharedWorkflow ? tasks : stepAgents.draftTasks;
    const assignments = sharedWorkflow ? undefined : stepAgents.assignments;
    const operation = usePlanStart(offerId);
    const sentDecision = React.useRef<OfferDecision>('start');
    const wake = async (pressedAccount: NonNullable<typeof account>) => {
        const refusal = await wakeSessionForPlanOffer(sessionId, pressedAccount);
        if (refusal) requireActionSuccess({ ...refusal, effectAttempted: false });
    };
    const giveBackSharedRunPieces = async (pressedAccount: NonNullable<typeof account>, runId: string, taskIds: readonly string[]) => {
        if (taskIds.length === 0) return;
        try {
            await writePlanRunPieces(pressedAccount, { attempt: { sessionId, runId }, change: { kind: 'give_back', taskIds } });
        } catch (error) {
            log.log(`[PlanStart] Task release failed: ${readActionErrorCodeV1(error) ?? 'unknown'}`);
        }
    };
    const attemptedSharedAnswer = React.useRef<{ runId: string; account: NonNullable<typeof account> } | null>(null);
    const deliverSharedAnswer = (pressedAccount: NonNullable<typeof account>, admitted: WorkflowRunSummaryV1): Promise<PlanSubmission> => {
        const responseId = admitted.id;
        attemptedSharedAnswer.current = { runId: responseId, account: pressedAccount };
        const retained = input.delivery?.status === 'waiting' ? input.delivery.offerAnswer : undefined;
        if (retained?.responseId === responseId) return retained.retry();
        let inFlight: Promise<PlanSubmission> | undefined;
        const answer = async (): Promise<PlanSubmission> => {
            try {
                await wake(pressedAccount);
                await sessionRespondPlanOffer(sessionId, { offerId, decision: 'start', responseId }, pressedAccount);
            } catch (error) {
                const state = readStaleOffer(error);
                if (state?.status === 'started' && state.responseId === responseId) {
                    settle?.(true);
                    return 'native_answer';
                }
                if (state?.status !== 'declined' && state?.status !== 'changed' && state?.status !== 'replaced'
                    && !(state?.status === 'started' && typeof state.responseId === 'string')) throw error;
                try {
                    await createWorkflowRunDetailActions({ accountLifetime: pressedAccount }).cancelCurrentRun(
                        { runId: responseId, expectedRevision: admitted.revision }, pressedAccount.isCurrent,
                    );
                } catch (stopError) {
                    if (pressedAccount.isCurrent()) publishPresentationNotice({
                        key: `workflow-run-cancel:${responseId}`, severity: 'error', message: formatWorkflowProblemMessage(stopError),
                    });
                }
                settle?.(false);
                if (state.status === 'declined') return 'declined_offer';
                if (state.status === 'changed') return 'changed_offer';
                if (state.status === 'started') return 'native_answer';
                return 'overtaken';
            }
            settle?.(true);
            return 'native_answer';
        };
        const retry = () => inFlight ??= answer().finally(() => { inFlight = undefined; });
        const settle = input.stage(pressedAccount, async () => {}, {
            offerAnswer: { responseId, retry, taskSave: taskSave.offer },
        });
        return settle ? retry() : Promise.resolve('not_released');
    };
    const decide = async (decision: OfferDecision, edited?: PlanCardContent) => {
        if (!canSendMessages || !account?.isCurrent() || (decision === 'start' && !canStart)) return false;
        try {
            return await operation.start(async () => {
                sentDecision.current = decision;
                const submitsInput = decision === 'start' || decision === 'change';
                const revisedPlan = edited ? AuthoredPlanV1Schema.parse(reviseAuthoredPlan({
                    ...plan, tasks: planTasks, sharedWorkflow,
                }, edited)) : undefined;
                if (decision === 'change' && !revisedPlan) return 'not_released';
                await wake(account);
                const sharedStart = decision === 'start' && sharedWorkflow && sharedStartId;
                const responseId = sharedStart || (submitsInput ? randomUUID() : undefined);
                const acceptedStatus = decision === 'start' ? 'started' : 'changed';
                const accepted = decision === 'start' ? 'native_answer' : 'changed_offer';
                let settle: ((approved: boolean) => void) | null = null;
                let releaseAcquired: (() => Promise<void>) | undefined;
                const respond = async (responseDecision: SessionPlanOfferResponseV1['decision']): Promise<PlanSubmission | undefined> => {
                    const checking = responseDecision === 'check_start';
                    try {
                        await sessionRespondPlanOffer(sessionId, { offerId, decision: responseDecision, ...(responseId ? { responseId } : {}) }, account);
                    } catch (error) {
                        const code = readActionErrorCodeV1(error);
                        if (code === 'plan_offer_stale') {
                            const stale = readStaleOffer(error);
                            const status = stale?.status;
                            if (!checking && responseId && status === undefined) throw error;
                            const ours = !checking && responseId && stale?.responseId === responseId
                                && (status === acceptedStatus || (decision === 'change' && status === 'replaced'));
                            settle?.(Boolean(ours));
                            if (ours) return accepted;
                            // A winning Start may have rejoined the same Takes.
                            if (status === 'started') return 'native_answer';
                            if (status === 'declined' || status === 'changed') {
                                const giveBack = releaseAcquired;
                                releaseAcquired = undefined;
                                await giveBack?.();
                            }
                            if (status === 'changed') return 'changed_offer';
                            if (status === 'declined') return 'declined_offer';
                            return 'overtaken';
                        }
                        if (checking && (isActionOutcomeUnknownErrorCodeV1(code) || isSocketIoAckTimeoutError(error) || isMachineRpcTimeoutError(error)
                            || code === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE || code === RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE
                            || code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE || code === RPC_ERROR_CODES.METHOD_NOT_FOUND
                            || code === 'session_interaction_response_invalid')) {
                            throw new Error(t('session.abortFailed.unreachable'), { cause: error });
                        }
                        if (code === 'plan_offer_response_forbidden' || code === 'plan_offer_response_invalid'
                            || code === 'plan_offer_response_cancelled') {
                            settle?.(false);
                        }
                        throw error;
                    }
                };
                const answer = async (): Promise<PlanSubmission> => {
                    const alreadyAnswered = await respond(decision);
                    if (alreadyAnswered) return alreadyAnswered;
                    if (decision === 'decline' && sharedStartId && sharedWorkflow) {
                        try {
                            await createWorkflowRunDetailActions({ accountLifetime: account }).getRun(sharedStartId, undefined, { includeUsage: false });
                        } catch (error) {
                            if (readActionErrorCodeV1(error) === 'run_not_found' && account.isCurrent()) {
                                const savedTasks = await taskSave.readSavedTasks(account);
                                if (account.isCurrent()) await giveBackSharedRunPieces(account, sharedStartId, savedTasks.map(({ taskId }) => taskId));
                            }
                        }
                    }
                    settle?.(true);
                    if (decision === 'wait') return 'revision_requested';
                    return submitsInput ? accepted : 'declined_offer';
                };
                if (responseId) {
                    const target = { sessionId, serverId: account.scope.serverId, accountLifetime: account,
                        localId: `plan-offer-${decision}:${offerId}` };
                    const startsTasks = decision === 'start' && tasks.length > 0;
                    if (startsTasks || sharedStart) {
                        const closed = await respond('check_start');
                        if (closed) return closed;
                    }
                    const work = startsTasks
                        ? await taskSave.prepareStart(account, planTasks, assignments,
                            sharedWorkflow ? 'workflow' : 'offer', plannedTracker?.destination)
                        : null;
                    if (startsTasks && !work) return 'not_released';
                    releaseAcquired = work?.releaseAcquired;
                    if (sharedStart && sharedWorkflow) {
                        await work?.afterRelease?.();
                        const title = plan.summary.trim();
                        const saved = work?.forAgent;
                        const jobTaskId = saved && 'jobTaskId' in saved ? saved.jobTaskId : undefined;
                        const inputs = planSharedWorkflowInputs(sharedWorkflow, saved?.tasks ?? []);
                        const taskIds = readPlanSharedWorkflowPieces(sharedWorkflow, inputs).map(({ taskId }) => taskId);
                        let takeFailure: Error | undefined;
                        let acquiredTaskIds: readonly string[] = [];
                        const admitted = await runNow.runNow({
                            runId: sharedStart, refusal: 'inline',
                            onAdmissionRefused: () => giveBackSharedRunPieces(account, sharedStart, acquiredTaskIds),
                            beforeAdmission: async (runId) => {
                                try {
                                    acquiredTaskIds = await writePlanRunPieces(account, { attempt: { sessionId, runId }, change: { kind: 'take', taskIds } });
                                } catch (error) {
                                    takeFailure = taskFailure(readActionErrorCodeV1(error) ?? 'unknown');
                                    throw takeFailure;
                                }
                            },
                            prepareRequest: async () => ({ ...(title ? { metadata: { title } } : {}),
                                    source: { kind: 'inline', definition: toWorkflowRunDefinition(sharedWorkflow) }, inputs,
                                    originSessionId: sessionId, onComplete: { kind: 'originating_session' },
                                    ...(jobTaskId ? { subject: {
                                        entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(jobTaskId) },
                                        sourceInstanceId: INTERNAL_TASK_SOURCE_INSTANCE_ID_V1,
                                    } } : {}),
                                    confirmed: true, rejoinOnConflict: true }),
                        });
                        if (!admitted && takeFailure) throw takeFailure;
                        return admitted && account.isCurrent() ? deliverSharedAnswer(account, admitted.run) : 'not_released';
                    }
                    let afterRelease = work?.afterRelease;
                    const submit = revisedPlan
                        ? () => sendConfirmedPlanInput(target, changedPlanAnswer('session_plan_offer', revisedPlan), t('session.planOutput.changedInChat'))
                        : async () => {
                            const release = afterRelease;
                            afterRelease = undefined;
                            await release?.();
                            if (work?.included?.size === 0) return;
                            await sendConfirmedPlanAdoption({
                                ...target, included: work?.included, saved: work?.forAgent ?? null,
                                opening: hasBegun ? 'The person approved the remaining work. Continue from the work already begun.' : 'The person started this plan.',
                                plan, begunParts: offer.begunParts, displayText: t('session.planOutput.startPlanMessage'),
                            });
                        };
                    const retry = async () => {
                        await wake(account);
                        return answer();
                    };
                    settle = input.stage(account, submit, { offerAnswer: { responseId, retry, ...(decision === 'start' ? { taskSave: taskSave.offer } : {}) } });
                    if (!settle) return 'not_released';
                }
                return await answer();
            });
        } catch {
            return false; // usePlanStart retains the typed failure.
        }
    };

    const starter = usePlanStarter(sessionId, serverId, sharedWorkflow ? undefined : startMessageId);
    const committedStart = useSessionCommittedInputText(sessionId, serverId, !sharedWorkflow && offer.status === 'started' ? startMessageId : undefined);
    const queuedStart = useSessionQueuedInputText(sessionId, account?.scope, !sharedWorkflow && offer.status === 'started' ? startMessageId : undefined);
    const history = transcript.history.useState();
    const latestLoaded = history.isLoaded && !history.hasNewer && !history.targetWindow;
    const localStatus = operation.state.status;
    const { delivery, sendWaiting } = input;
    const rejoinSharedAnswer = React.useEffectEvent((pressedAccount: NonNullable<typeof account>, admitted: WorkflowRunSummaryV1) => {
        void operation.start(() => deliverSharedAnswer(pressedAccount, admitted)).catch(() => {});
    });
    React.useEffect(() => {
        if (!presented || !sharedStartId || !account?.isCurrent() || !run?.summary || localStatus === 'sending') return;
        const attempted = attemptedSharedAnswer.current;
        if (attempted?.runId === sharedStartId && attempted.account === account) return;
        if (delivery?.status === 'complete' || delivery?.status === 'sending') return;
        rejoinSharedAnswer(account, run.summary);
    }, [account, delivery?.status, localStatus, presented, run?.summary, sharedStartId]);
    const pendingAnswer = delivery?.status === 'waiting' ? delivery.offerAnswer : undefined;
    React.useEffect(() => {
        if (!canSendMessages || localStatus === 'sending' || delivery?.status !== 'waiting' || !pendingAnswer) return;
        if ((offer.status === 'started' || offer.status === 'changed' || offer.status === 'replaced')
            && offer.responseId === pendingAnswer.responseId) {
            sendWaiting(delivery, true);
        }
    }, [canSendMessages, delivery, localStatus, offer.responseId, offer.status, pendingAnswer, sendWaiting]);

    const retryAnswer = pendingAnswer && localStatus !== 'sending' ? () => {
        void operation.start(pendingAnswer.retry).catch(() => {});
    } : undefined;
    const missingRun = offer.status === 'started' && runNotFound;
    const runForOffer = sharedStartId && localStatus === 'started' && !delivery ? null : run;
    const retry = canSendMessages && account && !missingRun
        && (run === null || (sharedStartId === pendingAnswer?.responseId && isSessionOwner && localStatus !== 'started'))
        ? input.retry ?? retryAnswer : undefined;
    const changed = offer.status === 'changed' || localStatus === 'changed_offer';
    const failure = operation.state.status === 'not_sent' ? planOfferFailureMessage(operation.state.error)
        : localStatus === 'unconfirmed' ? t('errors.permissionAnswerUnconfirmed') : runNow.refusal?.message;
    let state: PlanCardState;
    if (offer.replacedByOfferId || offer.status === 'replaced' || localStatus === 'overtaken') state = { kind: 'overtaken', onOpenCurrent: openCurrent };
    else if (offer.status === 'declined' || localStatus === 'declined_offer') state = { kind: 'closed' };
    else if (sharedWorkflow && changed) state = { kind: 'changed', note: failure };
    else if (run !== null || (offer.status === 'started' && !sharedWorkflow && !appTranscript)) {
        state = { kind: 'started', words: pendingAnswer && (localStatus === 'not_sent' || localStatus === 'unconfirmed')
            ? failure : undefined };
    }
    else if (missingRun) state = { kind: 'readOnly', reason: t('session.planOutput.sharedSteps.runNotFound') };
    else if (localStatus === 'sending' || delivery?.status === 'sending') state = { kind: 'sending', starts: sentDecision.current === 'start' };
    else if (delivery?.status === 'failed') {
        const label = getSessionInputFailureLabelKey(delivery.error);
        state = { kind: 'notSent', reason: label ? t(label) : getErrorMessage(delivery.error) || t('session.planOutput.failedToAdopt') };
    }
    else if (pendingAnswer) state = { kind: 'notSent', reason: t('errors.permissionAnswerUnconfirmed') };
    else if (sharedWorkflow && offer.status === 'started') {
        if (delivery?.status === 'complete' || runId === null || runUnreadable) state = { kind: 'started' };
        else if (runRead.failure || !account) state = { kind: 'notSent', reason: t('session.askRecord.unsure') };
        else state = { kind: 'readOnly', reason: '' };
    }
    else if (committedStart !== undefined || starter || localStatus === 'started' || delivery?.status === 'complete') state = { kind: 'started', words: starter };
    else if (offer.status === 'started') {
        if (queuedStart !== undefined) state = { kind: 'queued' };
        else if (!latestLoaded || taskSave.lookupPending) state = { kind: 'readOnly', reason: '' };
        else if (taskSave.hasWorkToStart === false) state = { kind: 'started' };
        else state = { kind: 'notSent', reason: t('session.askRecord.unsure') };
    }
    else if (changed) state = { kind: 'changed', note: failure };
    else if (failure) state = { kind: 'notSent', reason: failure };
    else if (continuing) state = { kind: 'continuing' };
    else if (!canSendMessages) state = { kind: 'readOnly' };
    else state = { kind: 'waiting', note: hasBegun ? t('session.planOutput.waitingForYou') : undefined };

    const canDecide = canSendMessages && account !== null;
    const offerActions = canDecide && !delivery && !changed && offer.status !== 'started';
    const resumeOnly = hasBegun && !startsTasks;
    const model: PlanCardModel = {
        content: sharedWorkflow ? content : { ...content, steps: stepAgents.decorate(content.steps) },
        ...(sharedWorkflow === undefined || sharedRows === undefined ? {} : { sharedWorkflow: {
            ...sharedRows,
            ...(account ? { home: { scope: account.scope, sessionId } } : {}),
            ...(offerActions && account?.isCurrent() ? {
                onEdit: command => {
                    const next = editPlanSharedWorkflow(sharedWorkflow, command);
                    if (next === sharedWorkflow) return;
                    setPlanDraft(previous => buildWorkflowEditorDraftFromDefinition({
                        draftId: previous?.draftId ?? randomUUID(), name: previous?.name ?? plan.summary, definition: next,
                    }));
                },
                onOpenAsWorkflow: () => openWorkflow(true),
            } : {}),
            ...(canDecide && (state.kind === 'started' || missingRun)
                ? { onUseAgain: () => openWorkflow(false) } : {}),
            ...(state.kind === 'started' && account && runForOffer && runId ? { onOpenRun: () => {
                if (account.isCurrent()) router.pushRetainingCurrent(createWorkflowRunRoute(runId, account.scope.serverId));
            } } : {}),
        } }),
        renderStepAgentPicker: sharedWorkflow ? undefined : stepAgents.renderPicker,
        ...context, outsideEntry,
        tracker: taskSave.state.kind === 'saved' ? savedJob?.tracker : plannedTracker?.copy,
        state,
        primary: continuing ? 'save' : context.primary,
        startHeld: startsTasks && taskSave.state.kind !== 'unsure' && planTasksHoldStart(taskSave.state),
        startLabel: resumeOnly ? t('common.continue') : undefined,
        taskSaveNews: taskSave.state.kind === 'saved',
        onStart: offerActions && canStart && (!continuing || startsTasks) ? async () => { await decide('start'); } : undefined,
        onWait: offerActions && continuing ? async () => { await decide('wait'); } : undefined,
        onSave: offerActions && tasks.length > 0 && canSavePlanTasks(taskSave.state) ? () => { void taskSave.save(undefined, planTasks, assignments, plannedTracker?.destination); } : undefined,
        onEdit: offerActions ? edited => decide('change', edited) : undefined,
        onRetry: retry,
        onDecline: canDecide && !delivery && offer.status !== 'started' && !continuing ? async () => { await decide('decline'); } : undefined,
    };
    return <PlanCard
        key={offerId}
        model={model}
        {...text}
        tasks={canSendMessages && tasks.length > 0 && ((offer.status === 'waiting' || continuing) && !changed || taskSave.state.kind === 'saved' || (delivery?.status === 'failed' && sentDecision.current === 'start'))
            ? <OfferedPlanTasks save={taskSave} titles={tasks.map(task => task.title)} fromEarlierPlan={state.kind === 'overtaken'} onSaveAsNew={async () => {
                await taskSave.saveAsNew(undefined, planTasks, assignments, plannedTracker?.destination);
            }} /> : null}
        savedJob={canSendMessages ? savedJob : undefined}
        saved={canSendMessages ? savedPlanTasks(taskSave) : undefined}
        supplement={<>
            {state.kind !== 'started' && hasBegun ? <PlanCardRule style={styles.begun}>
                <Fact icon="play-circle">{t('session.planOutput.agentBegun')}</Fact>
                {offer.begunParts?.map((part, index) => <Text key={index} selectable style={styles.part}>{part.title}</Text>)}
            </PlanCardRule> : null}
            {offer.status === 'waiting' && notice ? <Fact icon="warning-circle">{notice}</Fact> : null}
        </>}
    />;
}

function readStaleOffer(error: unknown) {
    if (!(error instanceof Error) || readActionErrorCodeV1(error) !== 'plan_offer_stale') return undefined;
    return {
        status: 'offerStatus' in error ? error.offerStatus : undefined,
        responseId: 'offerResponseId' in error ? error.offerResponseId : undefined,
    };
}

function planOfferFailureMessage(error: unknown): string {
    if (error instanceof HappyError && error.effectAttempted === false) {
        const reason = resolveResumeFailurePresentation({
            errorCode: error.code, errorMessage: error.message, details: error.details, failureCause: error.failureCause,
        }, t('session.resumeFailed'));
        if (reason.kind === 'directory_missing') return t('errors.workspaceFolderMissing');
        return 'message' in reason ? reason.message : t('session.resumeFailed');
    }
    const fallback = t('session.planOutput.failedToAdopt');
    return getErrorMessage(error, { bareCodeFallback: fallback }) || fallback;
}

/** One quiet line about the Agent, on the card's own two columns. */
function Fact({ icon, children }: Readonly<{ icon: IconName; children: string }>) {
    const { theme } = useUnistyles();
    return <View style={styles.fact}>
        <View style={styles.mark}><Icon name={icon} size={16} color={theme.colors.text.secondary} /></View>
        <Text style={styles.words}>{children}</Text>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    begun: { gap: theme.space.s4 },
    fact: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10 },
    mark: { width: 16, minHeight: 20, alignItems: 'center', justifyContent: 'center' },
    words: { flex: 1, minWidth: 0, color: theme.colors.text.secondary, ...Typography.variant('body') },
    part: { paddingLeft: 16 + theme.space.s10, color: theme.colors.text.primary, ...Typography.variant('body') },
}));
