import React from 'react';
import { View, type TextProps } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { readBundledAgentPresentation } from '@happier-dev/agents/presentation';
import { buildMessageRouteId } from '@happier-dev/session-core/messages';
import { normalizeAgentCatalogId } from '@/agents/backendCatalog/agentCatalogProjection';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { useDaemonMergedProjectionSummary } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { useLayoutPresentationActive, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSessionCommittedInputText, useSessionQueuedInputText, useSessionMachineId, useSessionMessagesById, useSessionSelector, useSessionServerId } from '@/sync/store/hooks';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useAcpCatalogDataForServer } from '@/sync/store/useAcpCatalog';
import { parsePlanOutputV1, PlanOutputV1Schema, type AuthoredPlanV1, type PlanOutputV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { buildSessionExecutionRunRouteHref } from '@/components/sessions/agents/navigation/buildSessionExecutionRunRouteHref';
import { readMessageHappierMetaEnvelope } from '@/components/sessions/transcript/structured/happierMetaEnvelope';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { PlanCard } from '@/components/sessions/plans/PlanCard';
import type { PlanCardContent, PlanCardModel, PlanCardState, PlanSavedJob } from '@/components/sessions/plans/planCardModel';
import { useSharedSessionTaskItems } from '@/components/sessions/work/sessionWorkTaskItems';
import { usePlanCardContext } from '@/components/sessions/plans/usePlanCardContext';
import { useOfferedPlanJob } from '@/components/sessions/plans/useOfferedPlanJob';
import { usePlanStart } from '@/components/sessions/plans/usePlanStart';
import { usePlanStarter } from '@/components/sessions/plans/usePlanStarter';
import { readNewestRunPlan } from '@/components/sessions/plans/useOfferedPlan';
import { usePlanTaskSave } from '@/components/sessions/plans/usePlanTaskSave';
import { planTaskStepId, usePlanStepAgentDraft } from '@/components/sessions/plans/usePlanStepAgents';
import { OfferedPlanTasks, savedPlanTasks, useOpenPlanPage } from '@/components/sessions/plans/OfferedPlanTasks';
import { canSavePlanTasks, planTasksHoldStart } from '@/components/sessions/plans/planTaskSaveState';
import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import {
    ExecutionRunResultLayout,
    type ExecutionRunResultPresentation,
} from '@/components/sessions/runs/ExecutionRunResultLayout';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { StructuredFindText, useStructuredFindState, type StructuredFindTextBlock } from '@/components/sessions/transcript/structured/structuredFindText';
import { Typography } from '@/constants/Typography';
import { readAdoptedRunPlan, sendPlanAdoption, sendPlanInput } from '../sendPlanAdoption';
import { declinedPlanAnswer, isDeclinedPlanAnswer } from '../offeredPlanAnswer';
import { isChangedPlan } from '../changedPlanText';
import { reviseAuthoredPlan } from './reviseAuthoredPlan';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getSessionDraftSnapshot, prepareLocalSessionDraftScope, subscribeSessionDraft, writeRunPlanDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { useSessionPendingMessagesRead } from '@/components/sessions/transcript/source/useSessionPendingMessagesRead';
import { sync } from '@/sync/sync';
import { hasQueuedSessionInputAtHome, readCommittedSessionInputText } from '@/sync/api/session/sessionMessageInvocationApi';
import { t } from '@/text';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** What the Run a plan came from answered: its newest plan was compared, or its computer no longer has it. */
type RunSourceKind = 'checked' | 'gone';

function buildRecommendedBackend(title: string | null) {
    return title ? {
        label: { id: 'structured-plan-recommendedBackend:label', text: t('session.planOutput.recommendedBackend') },
        value: { id: 'structured-plan-recommendedBackend:value', text: title },
    } : null;
}

function PlanRecommendedBackend({ backendId, sessionId }: Readonly<{ backendId: string; sessionId: string }>) {
    const source = useOptionalSessionTranscriptSource();
    const sourceServerId = source?.sessionId === sessionId ? source.serverId : null;
    const sessionServerId = useSessionServerId(sessionId, sourceServerId === null);
    const serverId = sourceServerId ?? sessionServerId;
    const machineId = useSessionMachineId(sessionId);
    const gate = useLayoutPresentationSignal();
    const { inputs } = useDaemonMergedProjectionSummary({ machineId, serverId, gate });
    const normalizedId = normalizeAgentCatalogId(backendId);
    const bundled = readBundledAgentPresentation(normalizedId);
    const accountCatalog = useAcpCatalogDataForServer(serverId, undefined, { enabled: bundled === null });
    const title = getResolvedBackendCatalogEntries({
        enabledAgentIds: bundled ? [normalizedId] : [],
        retainedAcpCatalogRecord: accountCatalog,
        mergedBackendProjectionById: inputs?.mergedBackendProjectionById,
        mergedProviderProjectionById: inputs?.mergedProviderProjectionById,
    }).find(entry => entry.backendId === normalizedId || entry.backendTargetKey === backendId)?.title
        ?? bundled?.name ?? null;
    const content = buildRecommendedBackend(title);
    if (!content) return null;
    return (
        <View style={stylesheet.section}>
            <StructuredFindText blockId={content.label.id} text={content.label.text} selectable accessibilityRole="header" style={stylesheet.sectionTitle} />
            <StructuredFindText blockId={content.value.id} text={content.value.text} selectable style={stylesheet.sectionItem} />
        </View>
    );
}

export function projectPlanOutputContent(payload: AuthoredPlanV1, complete = false): PlanCardContent {
    const visible = <T,>(items: readonly T[], limit: number) => complete ? items : items.slice(0, limit);
    return {
        text: payload.summary,
        groups: [
            ...visible(payload.sections ?? [], 10).map((section, index) => ({
                id: `section:${index}:title`,
                title: section.title,
                items: visible(section.items, 12).map((title, itemIndex) => ({
                    id: `section:${index}:item:${itemIndex}`, title,
                })),
            })),
            ...(payload.milestones?.length ? [{
                id: 'milestones:label',
                title: t('session.planOutput.milestones'),
                items: visible(payload.milestones, 12).map((milestone, index) => ({
                    id: `milestone:${index}:title`, title: milestone.title, detail: milestone.details,
                })),
            }] : []),
        ],
        watchOut: visible(payload.risks ?? [], 12),
        steps: (payload.tasks ?? []).map(task => ({
            id: planTaskStepId(task.id), title: task.title, detail: task.details, howTested: task.howTested ?? (complete ? '' : undefined),
            blockedBy: (task.blockedBy ?? []).map(planTaskStepId), parts: task.parts,
        })),
        checks: (payload.checks ?? []).map((check, index) => ({ id: `check:${index}`, ...check })),
    };
}

function runPlanBlock(id: string, text: string): StructuredFindTextBlock {
    // Preserve the established Find IDs for retained Run results.
    const blockId = id.endsWith(':title:details') ? id.replace(/:title:details$/, ':details') : id;
    const markdown = id === 'summary' || id.startsWith('risk:') || (id.startsWith('section:') && id.includes(':item:')) || id.endsWith(':details');
    return { id: `structured-plan-${blockId}`, text, ...(markdown ? { format: 'markdown' } : {}) };
}

/** The same plan fields drive the card and the transcript's Find index. */
export function projectPlanOutputFindText(payload: AuthoredPlanV1 & Pick<PlanOutputV1, 'recommendedBackendId'>, options: Readonly<{
    canSendMessages?: boolean;
    complete?: boolean;
    presentation?: ExecutionRunResultPresentation;
}> = {}): readonly StructuredFindTextBlock[] {
    const content = projectPlanOutputContent(payload, options.complete);
    const recommendation = buildRecommendedBackend(payload.recommendedBackendId
        ? readBundledAgentPresentation(normalizeAgentCatalogId(payload.recommendedBackendId))?.name ?? null : null);
    const stepBlocks = (step: PlanCardContent['steps'][number]) => [
        runPlanBlock(step.id, step.title),
        ...(step.detail ? [runPlanBlock(`${step.id}:details`, step.detail)] : []),
        ...(step.howTested ? [runPlanBlock(`${step.id}:howTested`, `${t('session.planOutput.howTested')}: ${step.howTested}`)] : []),
    ];
    return [
        ...(options.presentation === 'page' ? [] : [runPlanBlock('header', t('session.planOutput.title'))]),
        runPlanBlock('summary', content.text),
        ...content.steps.flatMap(stepBlocks),
        ...content.groups.flatMap(group => [runPlanBlock(group.id, group.title), ...group.items.flatMap(stepBlocks)]),
        ...content.watchOut.map((line, index) => runPlanBlock(`risk:${index}`, line)),
        ...(content.checks.length ? [
            runPlanBlock('checks:label', t('session.planOutput.howWeKnow')),
            ...content.checks.flatMap(check => [runPlanBlock(check.id, check.name),
                ...(check.measure ? [runPlanBlock(`${check.id}:measure`, check.measure)] : [])]),
        ] : []),
        ...(recommendation ? [recommendation.label, recommendation.value] : []),
    ];
}

function readRunPlanAnswer(text: string | undefined) {
    if (text === undefined) return { kind: 'unanswered' } as const;
    if (isDeclinedPlanAnswer(text)) return { kind: 'declined' } as const;
    if (isChangedPlan(text)) return { kind: 'changed' } as const;
    const plan = readAdoptedRunPlan(text);
    return plan ? { kind: 'started', plan } as const : { kind: 'unreadable' } as const;
}

type PlanOutputMessageCardProps = Readonly<{
    payload: PlanOutputV1;
    sessionId: string;
    serverId?: string | null;
    canSendMessages: boolean;
    /** Original, validated words retained by the transcript's structured-message owner. */
    retainedMessagePlan?: PlanOutputV1;
    presentation?: ExecutionRunResultPresentation;
    /** Page only: what closes the result's body (the Run's steps disclosure). */
    after?: React.ReactNode;
}>;

export function PlanOutputMessageCard(props: PlanOutputMessageCardProps) {
    const { sessionId, payload: original } = props;
    const runId = original.runRef?.runId;
    const generatedAtMs = original.generatedAtMs;
    const offerKey = runId ? `plan-start:${runId}:${generatedAtMs}` : undefined;
    const source = useOptionalSessionTranscriptSource();
    const isSharedTranscript = source?.kind === 'readOnly';
    const explicitServerId = props.serverId ?? (source?.sessionId === sessionId ? source.serverId : null);
    const cachedServerId = useSessionServerId(sessionId, !isSharedTranscript);
    const serverId = explicitServerId ?? cachedServerId;
    const { binding } = useServerCredentialAccountScopeBinding(offerKey && !isSharedTranscript ? serverId : null);
    const [preparedDraftScope, setPreparedDraftScope] = React.useState<typeof binding>();
    React.useEffect(() => {
        if (!binding || !props.canSendMessages) return;
        let active = true;
        fireAndForget(prepareLocalSessionDraftScope(binding.scope).then(() => {
            if (active && binding.isCurrent()) setPreparedDraftScope(binding);
        }), { tag: 'PlanOutputMessageCard.prepareDraft' });
        return () => { active = false; };
    }, [binding, props.canSendMessages]);
    const scope = preparedDraftScope === binding ? binding?.scope : undefined;
    const address = React.useMemo(() => runId ? { kind: 'run' as const, sessionId, runId } : null, [sessionId, runId]);
    const readDraft = React.useCallback(() => {
        if (!scope || !address) return undefined;
        const draft = getSessionDraftSnapshot(scope, address)?.localSupplement.runPlan;
        return draft?.generatedAtMs === generatedAtMs ? draft : undefined;
    }, [address, generatedAtMs, scope]);
    const subscribeDraft = React.useCallback((listener: () => void) => scope && address
        ? subscribeSessionDraft(scope, address, listener) : () => undefined, [address, scope]);
    const draft = React.useSyncExternalStore(subscribeDraft, readDraft, readDraft);
    const writeDraft = React.useCallback((plan: PlanOutputV1 | null) => {
        if (scope && runId && binding?.isCurrent()) writeRunPlanDraft({ scope, sessionId, runId, generatedAtMs, plan });
    }, [binding, generatedAtMs, runId, scope, sessionId]);

    const observedTurnId = useSessionSelector(sessionId, serverId, session => {
        const input = session?.latestTurnAuthorityInput;
        return offerKey && !isSharedTranscript && input?.localId === offerKey ? input.turnId : undefined;
    });
    const text = useSessionCommittedInputText(sessionId, serverId, isSharedTranscript ? undefined : offerKey);
    const [opened, setOpened] = React.useState<{ binding: typeof binding; key: string; sessionId: string; text: string }>();
    const planText = text ?? (opened && opened.key === offerKey && opened.sessionId === sessionId && opened.binding === binding ? opened.text : undefined);
    const answer = React.useMemo(() => readRunPlanAnswer(planText), [planText]);
    const declined = answer.kind === 'declined';
    const changed = answer.kind === 'changed';
    const startedPlan = answer.kind === 'started' ? answer.plan : null;
    const recordAnswer = React.useCallback((answerText: string) => {
        if (offerKey) setOpened({ binding, key: offerKey, sessionId, text: answerText });
    }, [binding, offerKey, sessionId]);

    const presented = useLayoutPresentationActive();
    const queuedText = useSessionQueuedInputText(sessionId, binding?.scope, offerKey);
    const queued = !observedTurnId && queuedText !== undefined;
    const queuedRefusal = isDeclinedPlanAnswer(queuedText);
    useSessionPendingMessagesRead(sessionId, binding ?? null, Boolean(presented && offerKey && !declined && !changed && !startedPlan && !observedTurnId));
    React.useEffect(() => {
        // A Run page or an older card can open with its Start outside the loaded transcript.
        if (!binding || !offerKey || !presented || text !== undefined) return;
        let active = true;
        const isCurrent = () => active && binding.isCurrent();
        fireAndForget(readCommittedSessionInputText({ scope: binding.scope, sessionId, localId: offerKey, isCurrent }).then(input => {
            if (input !== undefined && isCurrent()) recordAnswer(input);
        }).catch(() => undefined), { tag: 'PlanOutputMessageCard.readStart' });
        return () => { active = false; };
    }, [binding, observedTurnId, offerKey, presented, recordAnswer, sessionId, text]);
    React.useEffect(() => {
        if (draft && (startedPlan || declined || changed)) writeDraft(null);
    }, [changed, declined, draft, startedPlan, writeDraft]);

    const retained = props.retainedMessagePlan;
    const mayReadRetainedSource = Boolean(retained && props.canSendMessages && !isSharedTranscript
        && !startedPlan && !declined && !changed && !queued && !observedTurnId);
    const [openedSource, setOpenedSource] = React.useState<{
        plan: PlanOutputV1; sessionId: string; binding: typeof binding; kind: RunSourceKind;
    }>();
    const sourceChecked = openedSource && openedSource.plan === retained
        && openedSource.sessionId === sessionId && openedSource.binding === binding ? openedSource.kind : undefined;
    const recordSource = React.useCallback((kind: RunSourceKind) => {
        if (retained) setOpenedSource({ plan: retained, sessionId, binding, kind });
    }, [binding, retained, sessionId]);
    React.useEffect(() => {
        if (!retained || !mayReadRetainedSource || !presented || sourceChecked) return;
        const reading = new AbortController();
        const tellCard = (kind: RunSourceKind) => {
            if (!reading.signal.aborted && (!binding || binding.isCurrent())) recordSource(kind);
        };
        void readNewestRunPlan(sessionId, retained.runRef.runId, { serverId, scope: binding?.scope, signal: reading.signal }).then(
            result => tellCard(result.kind === 'gone' ? 'gone' : 'checked'),
            () => tellCard('checked'),
        );
        return () => reading.abort();
    }, [binding, mayReadRetainedSource, presented, recordSource, retained, serverId, sessionId, sourceChecked]);
    const archived = sourceChecked === 'gone';
    const payload = startedPlan ?? (archived ? retained : draft) ?? original;
    const runs = {
        offerKey, observedTurnId, started: Boolean(startedPlan), declined, changed, queued, queuedRefusal, summary: original.summary,
        sameLocalHome: !explicitServerId || Boolean(cachedServerId && areServerProfileIdentifiersEquivalent(cachedServerId, explicitServerId)),
        onEdit: props.canSendMessages && scope && !startedPlan && !declined && !changed && !queued && !observedTurnId
            ? (content: PlanCardContent) => writeDraft(PlanOutputV1Schema.parse(reviseAuthoredPlan(payload, content)))
            : undefined,
        onCancelEdit: () => writeDraft(null),
    };
    const body = { ...props, payload, serverId, runs, isSharedTranscript, sourceChecked, recordSource, recordAnswer };
    return payload.tasks?.length ? <PlanOutputWithTasks key={offerKey} {...body} /> : <PlanOutputMessageCardBody {...body} />;
}

type RunPlanPresentation = Readonly<{
    offerKey?: string;
    observedTurnId?: string;
    started: boolean;
    declined: boolean;
    changed: boolean;
    queued: boolean;
    queuedRefusal: boolean;
    summary: string;
    sameLocalHome: boolean;
    onEdit?: PlanCardModel['onEdit'];
    onCancelEdit: () => void;
}>;

type PlanOutputBodyProps = PlanOutputMessageCardProps & Readonly<{
    runs: RunPlanPresentation;
    isSharedTranscript: boolean;
    sourceChecked?: 'checked' | 'gone';
    recordSource: (kind: 'gone') => void;
    recordAnswer: (text: string) => void;
    taskSave?: ReturnType<typeof usePlanTaskSave>;
    stepAgents?: ReturnType<typeof usePlanStepAgentDraft>;
    draftTasks?: PlanOutputV1['tasks'];
    savedJob?: PlanSavedJob;
}>;

function PlanOutputWithTasks(props: PlanOutputBodyProps) {
    const presented = useLayoutPresentationActive();
    const taskSave = usePlanTaskSave({
        sessionId: props.sessionId, serverId: props.serverId, source: { kind: 'plan_run', id: props.payload.runRef.runId },
        tasks: props.payload.tasks ?? [], milestones: props.payload.milestones,
        visible: props.canSendMessages && presented, answered: props.runs.started || props.runs.declined || props.runs.changed || Boolean(props.runs.observedTurnId),
    });
    const stepAgents = usePlanStepAgentDraft({
        tasks: props.payload.tasks,
        sessionId: props.sessionId,
        taskSave,
        serverId: props.serverId,
        version: props.payload.generatedAtMs,
        editable: props.canSendMessages && !props.runs.started && !props.runs.declined && !props.runs.changed && !props.runs.queued && !props.runs.observedTurnId,
    });
    const savedJob = useOfferedPlanJob(props.sessionId, taskSave);
    return <PlanOutputMessageCardBody {...props} savedJob={savedJob} taskSave={taskSave} stepAgents={stepAgents} draftTasks={stepAgents.draftTasks} />;
}

function useRunPlanCardModel(props: PlanOutputBodyProps): Readonly<{
    model: PlanCardModel;
    saveAsNew: (() => Promise<void>) | null;
}> {
    const { taskSave, isSharedTranscript, runs, serverId } = props;
    const runId = props.payload.runRef?.runId;
    const { offerKey, observedTurnId } = runs;
    const { start, state } = usePlanStart(offerKey, observedTurnId);
    const archived = props.sourceChecked === 'gone';
    const projectReplacement = Boolean(runId && props.canSendMessages && !isSharedTranscript
        && (archived || state.status === 'waiting' || state.status === 'not_sent' || state.status === 'overtaken')
        && runs.sameLocalHome);
    const messages = useSessionMessagesById(props.sessionId, projectReplacement, { textUpdates: false });
    let replacement: Readonly<{ routeId: string; generatedAtMs: number }> | undefined;
    for (const message of Object.values(messages)) {
        const envelope = readMessageHappierMetaEnvelope(message);
        const plan = envelope?.kind === 'plan_output.v1' ? parsePlanOutputV1(envelope.payload) : null;
        if (plan && plan.runRef.runId === runId
            && plan.generatedAtMs > (replacement?.generatedAtMs ?? props.payload.generatedAtMs)) {
            replacement = { routeId: buildMessageRouteId(message), generatedAtMs: plan.generatedAtMs };
        }
    }
    const openCurrent = useOpenPlanPage(replacement
        ? buildScopedSessionRouteHref({ sessionId: props.sessionId, serverId, suffix: `/message/${encodeURIComponent(replacement.routeId)}` })
        : runId ? buildSessionExecutionRunRouteHref({ sessionId: props.sessionId, serverId, runId }) : null);
    const overtaken: PlanCardState = { kind: 'overtaken', onOpenCurrent: openCurrent };
    const context = usePlanCardContext(isSharedTranscript ? null : props.sessionId, serverId, props.canSendMessages);
    const outsideEntry = useSharedSessionTaskItems(taskSave?.account?.scope, props.sessionId)?.outsideEntry;
    const canDecide = props.canSendMessages && !replacement && !runs.started && !runs.declined && !runs.queued && !observedTurnId
        && state.status !== 'declined_offer' && state.status !== 'overtaken';
    const retainedTasks = archived && props.payload.summary.trim() && Boolean(props.payload.tasks?.length);
    const changed = runs.changed || state.status === 'changed_offer';
    const canStart = canDecide && !changed && !archived && (!props.retainedMessagePlan || props.sourceChecked === 'checked');
    const canSave = canStart || Boolean(canDecide && !runs.changed && retainedTasks);
    const currentDecision = React.useRef({ canStart, canSave });
    React.useLayoutEffect(() => {
        currentDecision.current = { canStart, canSave };
        return () => { currentDecision.current = { canStart: false, canSave: false }; };
    }, [canStart, canSave]);

    const [starting, setStarting] = React.useState(false);
    const runUnlessOvertaken = (
        perform: (account: ServerAccountScopeLifetime | null) => ReturnType<Parameters<typeof start>[0]>,
        operation: 'start' | 'decline' | 'save',
    ) => {
        if (!(operation === 'save' ? currentDecision.current.canSave : currentDecision.current.canStart)) return Promise.resolve(false);
        const account = taskSave?.account ?? (serverId ? readCurrentServerCredentialAccountScopeLifetime(serverId) : null);
        return start(async () => {
            if (runId) {
                // Asked before any Task is saved. When the Run should say and doesn't, nothing is saved or sent.
                const newest = await readNewestRunPlan(props.sessionId, runId, { serverId, scope: account?.scope });
                if (newest.kind === 'unreadable') throw new Error(t('session.planOutput.newestUnknown'));
                if (newest.kind === 'read' && newest.plan.generatedAtMs > props.payload.generatedAtMs) return 'overtaken';
                if (newest.kind === 'gone') {
                    if (account && !account.isCurrent()) return 'not_released';
                    props.recordSource(newest.kind);
                    if (operation !== 'save' || !retainedTasks) return 'changed_offer';
                }
            }
            if (account && !account.isCurrent()) return 'not_released';
            const savingArchived = operation === 'save' && archived;
            if (savingArchived && (!offerKey || !account)) throw new Error(t('session.planOutput.newestUnknown'));
            if (operation !== 'decline' && taskSave && offerKey && account) {
                const input = { scope: account.scope, sessionId: props.sessionId, localId: offerKey, isCurrent: account.isCurrent };
                let queued: boolean;
                let answerText: string | undefined;
                try {
                    queued = await hasQueuedSessionInputAtHome(input);
                    // A Pending answer can become committed between the two Home reads.
                    if (savingArchived) answerText = await readCommittedSessionInputText(input);
                } catch (error) {
                    if (!savingArchived) throw error;
                    if (!account.isCurrent()) return 'not_released';
                    throw new Error(t('session.planOutput.newestUnknown'));
                }
                if (savingArchived && (!account.isCurrent() || !currentDecision.current.canSave)) return 'not_released';
                if (answerText !== undefined) {
                    if (readRunPlanAnswer(answerText).kind === 'unreadable') throw new Error(t('session.planOutput.newestUnknown'));
                    props.recordAnswer(answerText);
                    return 'not_released';
                }
                if (queued) {
                    await sync.fetchPendingMessages(props.sessionId, account.scope, undefined, { accountLifetime: account, invalidateSnapshot: true });
                    return 'not_released';
                }
            }
            return perform(account);
        });
    };
    const handleStart = () => {
        setStarting(true);
        fireAndForget(runUnlessOvertaken(async account => {
            const prepared = taskSave ? await taskSave.prepareStart(account ?? undefined, props.draftTasks, props.stepAgents?.assignments) : null;
            if (taskSave && !prepared) return 'not_released';
            const delivery = await sendPlanAdoption({
                sessionId: props.sessionId, serverId, localId: offerKey,
                plan: props.payload, saved: prepared?.forAgent ?? null,
                included: prepared?.included, displayText: t('session.planOutput.startPlanMessage'),
                accountLifetime: prepared?.account ?? account ?? undefined,
            });
            return delivery.persistence === 'pending' || delivery.providerAcceptancePending ? 'queued_input' : 'delivered_input';
        }, 'start').catch(() => undefined), { tag: 'PlanOutputMessageCard.adoptPlan' });
    };

    const handleDecline = async () => {
        setStarting(false);
        if (!offerKey) return;
        await runUnlessOvertaken(async account => {
            const delivery = await sendPlanInput({
                sessionId: props.sessionId, serverId, localId: offerKey, accountLifetime: account ?? undefined,
            }, declinedPlanAnswer({ summary: runs.summary, key: offerKey }), t('session.planOutput.decline'));
            return delivery.persistence === 'pending' || delivery.providerAcceptancePending ? 'revision_requested' : 'declined_offer';
        }, 'decline').catch(() => undefined);
    };

    const saveTasks = async (save: NonNullable<typeof taskSave>['save']) => {
        setStarting(false);
        await runUnlessOvertaken(async account => {
            await save(account ?? undefined, archived ? undefined : props.draftTasks, archived ? undefined : props.stepAgents?.assignments);
            return 'not_released';
        }, 'save').catch(() => undefined);
    };

    const starter = usePlanStarter(props.sessionId, serverId, isSharedTranscript ? undefined : offerKey);
    const cardState: PlanCardState = runs.declined || state.status === 'declined_offer' ? { kind: 'closed' }
        : runs.started ? { kind: 'started', words: starter }
        : runs.changed ? { kind: 'changed' }
        : runs.queued ? { kind: 'queued', ...(runs.queuedRefusal ? { note: t('session.pendingActivation.queued.title') } : {}) }
        : replacement && !observedTurnId ? overtaken
        : archived && (state.status === 'waiting' || state.status === 'changed_offer') ? { kind: 'changed', note: t('session.planOutput.closed') } : (() => {
        switch (state.status) {
            case 'observed_turn': return { kind: 'delivered' };
            case 'started': return { kind: 'started', words: starter };
            case 'queued': return { kind: 'queued' };
            case 'delivered': return { kind: 'delivered' };
            case 'overtaken': return overtaken;
            case 'sending': return { kind: 'sending', starts: starting };
            case 'unconfirmed': return { kind: 'notSent', reason: t('errors.permissionAnswerUnconfirmed') };
            case 'not_sent': return { kind: 'notSent', reason: getErrorMessage(state.error) || t('session.planOutput.failedToAdopt') };
            case 'changed_offer': return { kind: 'changed' };
            case 'waiting': return { kind: props.canSendMessages ? 'waiting' : 'readOnly' };
        }
    })();
    const content = projectPlanOutputContent(props.payload);
    return {
        saveAsNew: canSave && taskSave && (cardState.kind === 'waiting' || cardState.kind === 'notSent' || (archived && cardState.kind === 'changed'))
            ? () => saveTasks(taskSave.saveAsNew) : null,
        model: {
            ...context, outsideEntry,
            content: !archived && props.stepAgents ? { ...content, steps: props.stepAgents.decorate(content.steps) } : content,
            renderStepAgentPicker: canStart ? props.stepAgents?.renderPicker : undefined,
            editContent: canStart && runs.onEdit ? projectPlanOutputContent(props.payload, true) : undefined,
            onEdit: canStart ? runs.onEdit : undefined,
            onCancelEdit: runs.onCancelEdit,
            state: cardState, primary: archived ? 'save' : context.primary,
            startHeld: Boolean(taskSave && planTasksHoldStart(taskSave.state)),
            onStart: canStart && taskSave?.hasWorkToStart !== false ? handleStart : undefined,
            onDecline: canStart && offerKey ? handleDecline : undefined,
            onSave: canSave && taskSave && canSavePlanTasks(taskSave.state)
                ? () => { void saveTasks(taskSave.save); } : undefined,
        },
    };
}

export function usePlanOutputCardText(): Pick<React.ComponentProps<typeof PlanCard>, 'renderText' | 'renderField' | 'findActive'> {
    const find = useStructuredFindState();
    const renderField = (id: string, text: string, textProps: TextProps) => {
        const block = runPlanBlock(id, text);
        return block.format === 'markdown'
            ? <MarkdownView markdown={text} profile="document" textStyle={textProps.style}
                findSourceRanges={find.ranges(block.id)} findActive={find.findActive} />
            : <StructuredFindText {...textProps} blockId={block.id} text={text} selectable />;
    };
    return { renderText: text => renderField('summary', text, { style: stylesheet.lead }), renderField, findActive: find.findActive };
}

function PlanOutputMessageCardBody(props: PlanOutputBodyProps) {
    const { model, saveAsNew } = useRunPlanCardModel(props);
    const text = usePlanOutputCardText();
    return <PlanCard
        key={props.runs.offerKey}
        model={model}
        goalSession={{ sessionId: props.sessionId, serverId: props.serverId ?? null }}
        {...text}
        hideHeading={props.presentation === 'page'}
        renderFrame={props.presentation === 'page' ? (body, footer) => (
            <ExecutionRunResultLayout presentation="page" testID="plan-output" after={props.after} footActions={footer}>
                {body}
            </ExecutionRunResultLayout>
        ) : undefined}
        tasks={props.taskSave && props.canSendMessages
            ? <OfferedPlanTasks save={props.taskSave} titles={(props.payload.tasks ?? []).map(task => task.title)} onSaveAsNew={saveAsNew} /> : null}
        savedJob={props.canSendMessages ? props.savedJob : undefined}
        saved={props.canSendMessages && model.state.kind !== 'overtaken' ? savedPlanTasks(props.taskSave) : undefined}
        supplement={<>
            {props.payload.recommendedBackendId ? (
                <PlanRecommendedBackend backendId={props.payload.recommendedBackendId} sessionId={props.sessionId} />
            ) : null}
        </>}
    />;
}

const stylesheet = StyleSheet.create((theme) => ({
    lead: {
        ...Typography.default(),
        color: theme.colors.text.primary,
        fontSize: 15,
        lineHeight: 22,
    },
    section: {
        gap: theme.space.s6,
    },
    sectionTitle: {
        color: theme.colors.text.primary,
        ...Typography.variant('label', 'semiBold'),
    },
    sectionItem: {
        color: theme.colors.text.secondary,
        ...Typography.variant('body'),
    },
}));
