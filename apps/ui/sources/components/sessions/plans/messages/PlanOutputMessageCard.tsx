import React from 'react';
import { View, type TextProps } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { readBundledAgentPresentation } from '@happier-dev/agents/presentation';
import { normalizeAgentCatalogId } from '@/agents/backendCatalog/agentCatalogProjection';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { useDaemonMergedProjectionSummary } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { useLayoutPresentationActive, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSessionMachineId, useSessionSelector, useSessionServerId } from '@/sync/store/hooks';
import { useAcpCatalogDataForServer } from '@/sync/store/useAcpCatalog';
import type { PlanOutputV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { PlanCard } from '@/components/sessions/plans/PlanCard';
import type { PlanCardContent, PlanCardModel, PlanCardState } from '@/components/sessions/plans/planCardModel';
import { usePlanCardContext } from '@/components/sessions/plans/usePlanCardContext';
import { usePlanStart } from '@/components/sessions/plans/usePlanStart';
import { usePlanTaskSave } from '@/components/sessions/plans/usePlanTaskSave';
import { OfferedPlanTasks, savedPlanTasks } from '@/components/sessions/plans/OfferedPlanTasks';
import { canSavePlanTasks, planTasksHoldStart } from '@/components/sessions/plans/planTaskSaveState';
import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import {
    ExecutionRunResultLayout,
    type ExecutionRunResultPresentation,
} from '@/components/sessions/runs/ExecutionRunResultLayout';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { StructuredFindText, useStructuredFindState, type StructuredFindTextBlock } from '@/components/sessions/transcript/structured/structuredFindText';
import { Typography } from '@/constants/Typography';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';
import { fireAndForget } from '@/utils/system/fireAndForget';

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

function projectRunPlanContent(payload: PlanOutputV1): PlanCardContent {
    return {
        text: payload.summary,
        groups: [
            ...(payload.sections ?? []).slice(0, 10).map((section, index) => ({
                id: `section:${index}:title`,
                title: section.title,
                items: section.items.slice(0, 12).map((title, itemIndex) => ({
                    id: `section:${index}:item:${itemIndex}`, title,
                })),
            })),
            ...(payload.milestones?.length ? [{
                id: 'milestones:label',
                title: t('session.planOutput.milestones'),
                items: payload.milestones.slice(0, 12).map((milestone, index) => ({
                    id: `milestone:${index}:title`, title: milestone.title, detail: milestone.details,
                })),
            }] : []),
        ],
        watchOut: (payload.risks ?? []).slice(0, 12),
        steps: (payload.tasks ?? []).map(task => ({ id: `task:${task.id}:title`, title: task.title, detail: task.details })),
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
export function projectPlanOutputFindText(payload: PlanOutputV1, options: Readonly<{
    canSendMessages?: boolean;
    presentation?: ExecutionRunResultPresentation;
}> = {}): readonly StructuredFindTextBlock[] {
    const content = projectRunPlanContent(payload);
    const recommendation = buildRecommendedBackend(payload.recommendedBackendId
        ? readBundledAgentPresentation(normalizeAgentCatalogId(payload.recommendedBackendId))?.name ?? null : null);
    const stepBlocks = (step: PlanCardContent['steps'][number]) => [
        runPlanBlock(step.id, step.title),
        ...(step.detail ? [runPlanBlock(`${step.id}:details`, step.detail)] : []),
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

type PlanOutputMessageCardProps = Readonly<{
    payload: PlanOutputV1;
    sessionId: string;
    serverId?: string | null;
    canSendMessages: boolean;
    presentation?: ExecutionRunResultPresentation;
    /** Page only: what closes the result's body (the Run's steps disclosure). */
    after?: React.ReactNode;
}>;

export function PlanOutputMessageCard(props: PlanOutputMessageCardProps) {
    return props.payload.tasks?.length
        ? <PlanOutputWithTasks {...props} />
        : <PlanOutputMessageCardBody {...props} />;
}

function PlanOutputWithTasks(props: PlanOutputMessageCardProps) {
    const presented = useLayoutPresentationActive();
    const taskSave = usePlanTaskSave({
        sessionId: props.sessionId, serverId: props.serverId, source: { kind: 'plan_run', id: props.payload.runRef.runId },
        tasks: props.payload.tasks ?? [], milestones: props.payload.milestones, visible: props.canSendMessages && presented,
    });
    return <PlanOutputMessageCardBody {...props} taskSave={taskSave} />;
}

type PlanOutputBodyProps = PlanOutputMessageCardProps & Readonly<{
    taskSave?: ReturnType<typeof usePlanTaskSave>;
}>;

function useRunPlanCardModel(props: PlanOutputBodyProps): Readonly<{
    model: PlanCardModel;
    offerKey?: string;
}> {
    const { taskSave } = props;
    const runId = props.payload.runRef?.runId;
    const offerKey = runId ? `plan-start:${runId}:${props.payload.generatedAtMs}` : undefined;
    const observedTurnId = useSessionSelector(props.sessionId, props.serverId, session => {
        const input = session?.latestTurnAuthorityInput;
        return offerKey && input?.localId === offerKey ? input.turnId : undefined;
    });
    const { start, state } = usePlanStart(offerKey, observedTurnId);
    const source = useOptionalSessionTranscriptSource();
    const isSharedTranscript = source?.kind === 'readOnly';
    const context = usePlanCardContext(isSharedTranscript ? null : props.sessionId, props.serverId ?? source?.serverId, props.canSendMessages);
    const canSendMessagesRef = React.useRef(props.canSendMessages === true);
    React.useLayoutEffect(() => {
        canSendMessagesRef.current = props.canSendMessages === true;
    }, [props.canSendMessages]);

    const handleStart = () => {
        if (!canSendMessagesRef.current) return;
        fireAndForget(start(async () => {
            const prepared = taskSave ? await taskSave.prepareStart() : null;
            if (taskSave && !prepared) return 'not_released';
            const forAgent = prepared?.forAgent;
            const wire = {
                ...props.payload,
                kind: 'plan_output.v1',
                risks: props.payload.risks ?? [],
                milestones: props.payload.milestones ?? [],
                taskIds: forAgent?.tasks,
                jobTaskId: forAgent?.jobTaskId,
            };
            const text = `@happier/plan.adopt\n${JSON.stringify(wire)}`;
            const delivery = await sync.submitMessage(props.sessionId, text, 'Adopt plan', undefined, {
                callerSurface: 'plan_output_adopt',
                ...(prepared?.forAgent ? { accountLifetime: prepared.account } : {}),
                ...(offerKey ? { localId: offerKey } : {}),
                ...(props.serverId ? { serverId: props.serverId } : {}),
            });
            return delivery.persistence === 'pending' || delivery.providerAcceptancePending ? 'queued_input' : 'delivered_input';
        }).catch(() => undefined), { tag: 'PlanOutputMessageCard.adoptPlan' });
    };

    const cardState: PlanCardState = (() => {
        switch (state.status) {
            case 'observed_turn':
            case 'started': return { kind: 'started' };
            case 'queued': return { kind: 'queued' };
            case 'delivered': return { kind: 'delivered' };
            case 'overtaken': return { kind: 'overtaken' };
            case 'sending': return { kind: 'sending' };
            case 'unconfirmed': return { kind: 'notSent', reason: t('errors.permissionAnswerUnconfirmed') };
            case 'not_sent': return { kind: 'notSent', reason: getErrorMessage(state.error) || t('session.planOutput.failedToAdopt') };
            case 'waiting': return { kind: props.canSendMessages ? 'waiting' : 'readOnly' };
        }
    })();
    return {
        offerKey,
        model: {
            ...context, content: projectRunPlanContent(props.payload),
            state: cardState, primary: 'start', startSaves: Boolean(taskSave && taskSave.state.kind !== 'saved'),
            startHeld: Boolean(taskSave && planTasksHoldStart(taskSave.state)),
            onStart: props.canSendMessages ? handleStart : undefined,
            onSave: props.canSendMessages && taskSave && canSavePlanTasks(taskSave.state)
                ? () => { if (canSendMessagesRef.current) void taskSave.save(); } : undefined,
        },
    };
}

function PlanOutputMessageCardBody(props: PlanOutputBodyProps) {
    const { model, offerKey } = useRunPlanCardModel(props);
    const find = useStructuredFindState();
    const renderField = (id: string, text: string, textProps: TextProps) => {
        const block = runPlanBlock(id, text);
        return block.format === 'markdown'
            ? <MarkdownView markdown={text} profile="document" textStyle={textProps.style}
                findSourceRanges={find.ranges(block.id)} findActive={find.findActive} />
            : <StructuredFindText {...textProps} blockId={block.id} text={text} selectable />;
    };
    return <PlanCard
        key={offerKey}
        model={model}
        renderText={text => renderField('summary', text, { style: stylesheet.lead })}
        renderField={renderField}
        hideHeading={props.presentation === 'page'}
        renderFrame={props.presentation === 'page' ? (body, footer) => (
            <ExecutionRunResultLayout presentation="page" testID="plan-output" after={props.after} footActions={footer}>
                {body}
            </ExecutionRunResultLayout>
        ) : undefined}
        tasks={props.taskSave && props.canSendMessages
            ? <OfferedPlanTasks save={props.taskSave} titles={(props.payload.tasks ?? []).map(task => task.title)} /> : null}
        saved={props.canSendMessages ? savedPlanTasks(props.taskSave) : undefined}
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
