import React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionPlanOfferResponseV1, SessionPlanOfferV1 } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';

import { OfferedPlanTasks, savedPlanTasks, useOpenPlanPage } from '@/components/sessions/plans/OfferedPlanTasks';
import { PlanCard } from '@/components/sessions/plans/PlanCard';
import { changedPlanAnswer } from '@/components/sessions/plans/offeredPlanAnswer';
import { sessionPlanOfferTaskSource } from '@/components/sessions/plans/planChangeRoute';
import type { PlanCardContent, PlanCardModel, PlanCardState } from '@/components/sessions/plans/planCardModel';
import { canSavePlanTasks, planTasksHoldStart } from '@/components/sessions/plans/planTaskSaveState';
import { sendConfirmedPlanAdoption, sendConfirmedPlanInput } from '@/components/sessions/plans/sendPlanAdoption';
import { PlanCardRule } from '@/components/sessions/plans/PlanCardRule';
import { usePlanCardContext } from '@/components/sessions/plans/usePlanCardContext';
import { usePlanInputDelivery } from '@/components/sessions/plans/useNativePlanTaskLinks';
import { usePlanStarter } from '@/components/sessions/plans/usePlanStarter';
import { usePlanStart, type PlanSubmission } from '@/components/sessions/plans/usePlanStart';
import { usePlanStepAgentDraft } from '@/components/sessions/plans/usePlanStepAgents';
import { usePlanTaskSave } from '@/components/sessions/plans/usePlanTaskSave';
import { useSharedSessionTaskItems } from '@/components/sessions/work/sessionWorkTaskItems';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { sessionRespondPlanOffer } from '@/sync/ops/sessions';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';
import { projectPlanOutputContent, usePlanOutputCardText } from './PlanOutputMessageCard';
import { reviseAuthoredPlan } from './reviseAuthoredPlan';
import { AuthoredPlanV1Schema } from '@happier-dev/protocol/messages/structured/planOutputV1';

const NO_TASKS: NonNullable<SessionPlanOfferV1['plan']['tasks']> = [];

export function SessionPlanOfferMessageCard({ offer, sessionId, serverId, canSendMessages }: Readonly<{
    offer: SessionPlanOfferV1;
    sessionId: string;
    serverId?: string | null;
    canSendMessages: boolean;
}>) {
    const { offerId, plan } = offer;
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
    const taskSave = usePlanTaskSave({
        begunTaskIds,
        sessionId, serverId, source, tasks, milestones: plan.milestones, visible: canSendMessages && presented,
        answered: offer.status !== 'waiting' && !continuing,
    });
    const { account } = taskSave;
    const outsideEntry = useSharedSessionTaskItems(account?.scope, sessionId)?.outsideEntry;
    const stepAgents = usePlanStepAgentDraft({
        tasks, taskSave, serverId, sessionId, begunTaskIds,
        editable: canSendMessages && (offer.status === 'waiting' || continuing),
    });
    const input = usePlanInputDelivery(account, sessionId, `plan-offer:${offerId}`);
    const operation = usePlanStart(offerId);
    const sentDecision = React.useRef<SessionPlanOfferResponseV1['decision']>('start');
    const decide = async (decision: SessionPlanOfferResponseV1['decision'], edited?: PlanCardContent) => {
        if (!canSendMessages || !account?.isCurrent()) return false;
        try {
            return await operation.start(async () => {
                sentDecision.current = decision;
                const submitsInput = decision === 'start' || decision === 'change';
                const revisedPlan = edited ? AuthoredPlanV1Schema.parse(reviseAuthoredPlan({ ...plan, tasks: stepAgents.draftTasks }, edited)) : undefined;
                if (decision === 'change' && !revisedPlan) return 'not_released';
                const prepared = decision === 'start' && tasks.length ? await taskSave.prepareStart(account, stepAgents.draftTasks, stepAgents.assignments) : undefined;
                if (prepared === null) return 'not_released';
                const admittedAccount = prepared?.account ?? account;
                const responseId = submitsInput ? randomUUID() : undefined;
                const acceptedStatus = decision === 'start' ? 'started' : 'changed';
                const accepted = decision === 'start' ? 'native_answer' : 'changed_offer';
                let settle: ((approved: boolean) => void) | null = null;
                const answer = async (): Promise<PlanSubmission> => {
                    try {
                        await sessionRespondPlanOffer(sessionId, { offerId, decision, ...(responseId ? { responseId } : {}) }, admittedAccount);
                    } catch (error) {
                        const code = readActionErrorCodeV1(error);
                        if (code === 'plan_offer_stale') {
                            const status = error instanceof Error && 'offerStatus' in error ? error.offerStatus : undefined;
                            if (responseId && status === undefined) throw error;
                            const ours = responseId && error instanceof Error && 'offerResponseId' in error
                                && error.offerResponseId === responseId
                                && (status === acceptedStatus || (decision === 'change' && status === 'replaced'));
                            settle?.(Boolean(ours));
                            if (ours) return accepted;
                            if (prepared?.release && (status === 'replaced' || status === 'declined' || status === 'changed')) {
                                await prepared.release();
                            }
                            if (status === 'started') return 'native_answer';
                            if (status === 'changed') return 'changed_offer';
                            if (status === 'declined') return 'declined_offer';
                            return 'overtaken';
                        }
                        if (code === 'plan_offer_response_forbidden' || code === 'plan_offer_response_invalid'
                            || code === 'plan_offer_response_cancelled') {
                            settle?.(false);
                            await prepared?.release?.();
                        }
                        throw error;
                    }
                    settle?.(true);
                    if (decision === 'wait') return 'revision_requested';
                    return submitsInput ? accepted : 'declined_offer';
                };
                if (responseId) {
                    const target = { sessionId, serverId: admittedAccount.scope.serverId, accountLifetime: admittedAccount,
                        localId: `plan-offer-${decision}:${offerId}` };
                    const submit = revisedPlan
                        ? () => sendConfirmedPlanInput(target, changedPlanAnswer('session_plan_offer', revisedPlan), t('session.planOutput.changedInChat'))
                        : () => sendConfirmedPlanAdoption({
                            ...target, opening: hasBegun ? 'The person approved the remaining work. Continue from the work already begun.' : 'The person started this plan.',
                            plan, included: prepared?.included, begunParts: offer.begunParts, saved: prepared?.forAgent ?? null, displayText: t('session.planOutput.startPlanMessage'),
                        });
                    settle = input.stage(admittedAccount, submit, { offerAnswer: { responseId, retry: answer } });
                    if (!settle) return 'not_released';
                }
                return await answer();
            });
        } catch {
            return false; // usePlanStart retains the typed failure.
        }
    };

    const starter = usePlanStarter(sessionId, serverId, `plan-offer-start:${offerId}`);
    const localStatus = operation.state.status;
    const { delivery, sendWaiting } = input;
    const pendingAnswer = delivery?.status === 'waiting' ? delivery.offerAnswer : undefined;
    React.useEffect(() => {
        if (!canSendMessages || localStatus === 'sending' || !delivery || !pendingAnswer) return;
        if ((offer.status === 'started' || offer.status === 'changed' || offer.status === 'replaced')
            && offer.responseId === pendingAnswer.responseId) {
            sendWaiting(delivery, true);
        }
    }, [canSendMessages, delivery, localStatus, offer.responseId, offer.status, pendingAnswer, sendWaiting]);

    const retryAnswer = pendingAnswer && localStatus !== 'sending' ? () => {
        void operation.start(pendingAnswer.retry).catch(() => {});
    } : undefined;
    const retry = canSendMessages ? input.retry ?? retryAnswer : undefined;
    const changed = offer.status === 'changed' || localStatus === 'changed_offer';
    const failure = operation.state.status === 'not_sent' ? getErrorMessage(operation.state.error) || t('session.planOutput.failedToAdopt')
        : localStatus === 'unconfirmed' ? t('errors.permissionAnswerUnconfirmed') : undefined;
    let state: PlanCardState;
    if (offer.replacedByOfferId || offer.status === 'replaced' || localStatus === 'overtaken') state = { kind: 'overtaken', onOpenCurrent: openCurrent };
    else if (offer.status === 'declined' || localStatus === 'declined_offer') state = { kind: 'closed' };
    else if (localStatus === 'sending' || delivery?.status === 'sending') state = { kind: 'sending', starts: sentDecision.current === 'start' };
    else if (delivery?.status === 'failed' || pendingAnswer) {
        state = { kind: 'notSent', reason: pendingAnswer ? t('errors.permissionAnswerUnconfirmed') : t('session.planOutput.failedToAdopt') };
    }
    else if (offer.status === 'started' || localStatus === 'started') state = { kind: 'started', words: starter };
    else if (changed) state = { kind: 'changed', note: failure };
    else if (failure) state = { kind: 'notSent', reason: failure };
    else if (continuing) state = { kind: 'continuing' };
    else if (!canSendMessages) state = { kind: 'readOnly' };
    else state = { kind: 'waiting', note: hasBegun ? t('session.planOutput.waitingForYou') : undefined };

    const canDecide = canSendMessages && account !== null;
    const offerActions = canDecide && !delivery && !changed;
    const resumeOnly = hasBegun && !startsTasks;
    const model: PlanCardModel = {
        content: { ...content, steps: stepAgents.decorate(content.steps) },
        renderStepAgentPicker: stepAgents.renderPicker,
        ...context, outsideEntry,
        state,
        primary: continuing ? 'save' : 'start',
        startHeld: startsTasks && planTasksHoldStart(taskSave.state),
        startLabel: resumeOnly ? t('common.continue') : undefined,
        taskSaveNews: taskSave.state.kind === 'saved',
        onStart: offerActions && (!continuing || startsTasks) && taskSave.hasWorkToStart !== false ? async () => { await decide('start'); } : undefined,
        onWait: offerActions && continuing ? async () => { await decide('wait'); } : undefined,
        onSave: offerActions && tasks.length > 0 && canSavePlanTasks(taskSave.state) ? () => { void taskSave.save(undefined, stepAgents.draftTasks, stepAgents.assignments); } : undefined,
        onEdit: offerActions ? edited => decide('change', edited) : undefined,
        onRetry: retry,
        onDecline: canDecide && !delivery && !continuing ? async () => { await decide('decline'); } : undefined,
    };
    return <PlanCard
        key={offerId}
        model={model}
        {...text}
        tasks={canSendMessages && tasks.length > 0 && ((offer.status === 'waiting' || continuing) && !changed || taskSave.state.kind === 'saved')
            ? <OfferedPlanTasks save={taskSave} titles={tasks.map(task => task.title)} fromEarlierPlan={state.kind === 'overtaken'} onSaveAsNew={async () => {
                await taskSave.saveAsNew(undefined, stepAgents.draftTasks, stepAgents.assignments);
            }} /> : null}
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
