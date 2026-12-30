import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useTranscriptWorkflowRunCardsAvailable, useTranscriptWorkflowRunNotice } from '@/components/sessions/transcript/source/useTranscriptWorkflowRuns';
import { useTranscriptWorkflowRunAnswer } from '@/components/sessions/transcript/source/TranscriptWorkflowRunAnswer';
import * as React from 'react';
import { View } from 'react-native';
import {
    HAPPIER_WORK_UPDATE_CARD_FACT_ICON_SIZE_PX,
    HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX,
    HappierWorkUpdateCard,
    type HappierWorkUpdateCardFact,
} from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { createExperimentRoute } from '@/components/experiments/experimentRoute';
import { ExperimentRunSummary } from '@/components/experiments/ExperimentRunSummary';
import { isExperimentStartRequest } from '@/components/experiments/experimentStartInputs';
import { ManagedRunMiniMap } from '@/components/sessions/work/WorkItemRow';
import { WORKER_KIND_GLYPHS } from '@/components/sessions/work/workerKindGlyphs';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { renderWorkUpdateCardSurface, useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { describeWorkflowRunProgress } from '@/components/workflows/presentation/workflowRunProgress';
import { useToolFindState } from '@/components/tools/renderers/core/ToolFindText';
import { FindHighlightedText } from '@/components/ui/text/FindHighlightedText';
import { formatWorkflowRunRowTitle } from '@/components/workflows/presentation/workflowRunDisplayName';
import { useWorkflowRunControlSubmit } from '@/components/workflows/run/useWorkflowRunControlSubmit';
import { useSaveRunAsWorkflow } from '@/components/workflows/run/useSaveRunAsWorkflow';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { Typography } from '@/constants/Typography';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ToolCall } from "@happier-dev/session-core/messages";
import { useActiveServerAccountScopeLifetime, useServerScopedMachineLabel, useWorkflowRun } from '@/sync/store/hooks';
import { refreshWorkflowRunById, refreshWorkflowRunSummaries } from '@/sync/engine/workflows/refreshWorkflowRun';
import { workflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';
import { createWorkflowInvocationRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { navigateWithBlurOnWeb } from '@/utils/platform/navigateWithBlurOnWeb';

import { readHappierActionCallInput } from './happierActionToolResult';
import {
    resolveTranscriptWorkflowRunReference,
    TRANSCRIPT_WORKFLOW_RUN_TITLE_BLOCK_ID,
    type TranscriptWorkflowRunReference,
} from './transcriptWorkflowRunReference';

/**
 * The transcript's inline managed workflow Run — the exact Session card of
 * Agent Action -> card -> Run detail.
 *
 * It is a REFERENCE, not a Run view. It reads the one Account-scoped
 * `workflowRunsById` row the change stream already keeps current, so there is
 * no second Run store, poll, subscription or Session-owned lifecycle replica
 * here. The only thing it adds is truth at first sight: when the row is not yet
 * known on this client, it asks the canonical exact-Run refresh owner once, and
 * from then on follows the shared row like every other Run surface.
 *
 * Identity is exact. The row's captured Home must be the active Account's Home
 * before the active store is read or refreshed; the same opaque Run id on
 * another Home is a different Run. A read that lands after the Account
 * lifetime retired is discarded by that owner, never merged.
 */

const stylesheet = StyleSheet.create((theme) => ({
    root: { paddingTop: theme.space.s8 },
    // The head reads "Started a workflow · {name}": the verb quiet, the workflow's name the title.
    title: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
    },
    verb: {
        ...Typography.variant('label'),
        color: theme.colors.text.secondary,
    },
    body: { gap: theme.space.s8 },
    fact: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    progress: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
        color: theme.colors.text.secondary,
    },
}));

const MARK_SIZE = HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX;
const FACT_ICON_SIZE = HAPPIER_WORK_UPDATE_CARD_FACT_ICON_SIZE_PX;

export const WorkflowRunActionResultReference = React.memo(function WorkflowRunActionResultReference(
    props: Readonly<{
        tool: ToolCall;
        messageId?: string;
        /** The row's captured Home. Absent means no reference; never an ambient Home. */
        serverId?: string | null;
    }>,
): React.ReactElement | null {
    const reference = React.useMemo(() => resolveTranscriptWorkflowRunReference({
        toolName: props.tool.name,
        state: props.tool.state,
        input: props.tool.input,
        result: props.tool.result,
    }), [props.tool.name, props.tool.state, props.tool.input, props.tool.result]);
    const serverId = props.serverId ?? null;

    // Only a row that truthfully acknowledged a Run on an exact Home subscribes
    // to anything.
    const experiment = React.useMemo(() => reference !== null && isExperimentStartRequest(readHappierActionCallInput(props.tool.name, props.tool.input)), [props.tool.name, props.tool.input, reference]);
    if (!reference || !serverId) return null;
    return <WorkflowRunReferenceCard reference={reference} serverId={serverId} messageId={props.messageId} experiment={experiment} />;
});

/** The card of one started Run: at the Agent's own start, or at the approval that let it start. */
export function WorkflowRunReferenceCard(props: Readonly<{
    reference: TranscriptWorkflowRunReference;
    serverId: string;
    messageId?: string;
    /** The start asked for an experiment; the Run says so itself once it is read. */
    experiment?: boolean;
}>): React.ReactElement | null {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const workTheme = useWorkTheme();
    const transcriptSource = useSessionTranscriptSource();
    const { runId } = props.reference;
    // The card answers the one canonical Workflows decision its destination
    // route answers. A historical start result outlives the feature being
    // turned off; while Workflows are unavailable — or not yet known to be
    // available — it neither advertises the Run nor reads it.
    const readable = useTranscriptWorkflowRunCardsAvailable(props.serverId);
    const row = useWorkflowRun(readable ? runId : null);
    const titleMatches = useToolFindState(props.messageId).ranges(TRANSCRIPT_WORKFLOW_RUN_TITLE_BLOCK_ID);
    const { asked, canOpen } = useTranscriptWorkflowRunAnswer(runId, row !== null);
    const summary = row?.summary ?? null;
    // An experiment's card shows its path, not its steps.
    const experiment = props.experiment === true || summary?.starterOrigin === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN;
    // In somebody else's Session the transcript asks once for all its unknown Runs.
    const needsInitialSummary = summary === null && !(asked && row === null);
    const needsHeldStep = summary?.invocationAttentionRequired === true && summary.heldStep === undefined;
    const notice = useTranscriptWorkflowRunNotice(transcriptSource.sessionId, props.serverId,
        readable && transcriptSource.kind === 'app' ? runId : null);

    React.useEffect(() => {
        if (readable && needsInitialSummary) void refreshWorkflowRunSummaries([{ runId }]).catch(() => undefined);
    }, [readable, runId, needsInitialSummary]);

    React.useEffect(() => {
        if (!readable || !needsHeldStep) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (lifetime === null) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        // Broad lists omit the held step. Read by runId when the card needs it.
        // The change stream owns subsequent updates.
        // A failed read leaves the link truthful and the status unknown rather
        // than inventing a state, and the Account-change applier retries the
        // durable invalidation on its own cursor.
        void refreshWorkflowRunById(runId, { signal: controller.signal, fence: lifetime }).catch(() => undefined);
        return () => {
            retirement.dispose();
            controller.abort();
        };
    }, [readable, runId, needsHeldStep]);

    const accountLifetime = useActiveServerAccountScopeLifetime();
    const ownsControl = experiment && transcriptSource.kind === 'app' && !row?.callerAccess?.historyOnly;
    const { submitControl, pendingControl, controlError } = useWorkflowRunControlSubmit({ runId, revision: summary?.revision, accountLifetime, canEdit: ownsControl });

    if (!readable) return null;

    const title = formatWorkflowRunRowTitle(row);
    const status = summary ? resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(summary) })
        : notice ? resolveWorkStatusTone({ kind: 'worker_update', facts: { update: notice } }) : null;
    const progress = summary ? describeWorkflowRunProgress(summary.stepProgress) : null;
    const control = !ownsControl ? null : summary?.availability.pause ? 'pause' as const : summary?.availability.resumeBoundary ? 'resume' as const : null;
    const canNavigate = transcriptSource.navigate !== null && canOpen;
    const open = (): void => {
        navigateWithBlurOnWeb(() => {
            transcriptSource.navigate?.(createWorkflowRunRoute(runId, props.serverId));
        });
    };
    const openTry = (tryId: string): void => navigateWithBlurOnWeb(() => transcriptSource.navigate?.(createExperimentRoute(runId, props.serverId, tryId)));
    const pointer = notice?.transcriptPointer;
    const held = summary?.heldStep;
    const permission = held?.kind === 'child_session_permission' ? held : null;
    const reviewInvocationId = (permission === null ? held?.invocationId : undefined)
        ?? (notice?.wake === 'needs_you' && pointer?.kind === 'workflow_run' && pointer.runId === runId
            ? pointer.invocationRecordId : undefined);
    const attentionHref = permission !== null
        ? buildScopedSessionRouteHref({ sessionId: permission.sessionId, serverId: props.serverId })
        : reviewInvocationId ? createWorkflowInvocationRoute(runId, reviewInvocationId, props.serverId) : null;
    const openLabel = experiment ? t('experiments.openOne') : t('workflows.run.open');
    // A workflow written for this task has no source in the library; only it can be saved as one.
    const sourceless = summary?.sourceArtifactId === null;
    const facts: HappierWorkUpdateCardFact[] = summary?.machineId != null ? [{
        id: 'machine',
        icon: <Icon name="laptop" size={FACT_ICON_SIZE} color={theme.colors.text.tertiary} />,
        label: <RunMachineLabel serverId={props.serverId} machineId={summary.machineId} />,
    }] : [];

    const steps = summary === null ? null : (
        <>
            {sourceless ? <Text style={styles.fact}>{t('workflows.transcriptCard.writtenForTask')}</Text> : null}
            <ManagedRunMiniMap runId={runId} serverId={props.serverId}
                testIDPrefix={`transcript-workflow-run-${runId}-map`} onOpen={open} />
            {progress ? <Text testID={`transcript-workflow-run-${runId}-progress`} style={styles.progress}>{progress}</Text> : null}
        </>
    );

    return (
        <View style={styles.root}>
            <HappierWorkUpdateCard
                testID={`transcript-workflow-run-${runId}`}
                slotTestIDPrefix={`transcript-workflow-run-${runId}`}
                tone={status?.tone ?? 'neutral'}
                theme={workTheme}
                host={WORK_HOST}
                renderSurface={renderWorkUpdateCardSurface}
                mark={<Icon name={WORKER_KIND_GLYPHS.workflow_run} size={MARK_SIZE} color={theme.colors.text.secondary} />}
                title={(
                    // A long Workflow name wraps to a second line rather than clipping on a phone (R12 taste).
                    <Text numberOfLines={2} style={styles.title}>
                        <Text style={styles.verb}>{`${t(experiment ? 'experiments.startedOne' : 'workflows.transcriptCard.startedWorkflow')} \u00b7 `}</Text>
                        {titleMatches?.length ? <FindHighlightedText text={title} ranges={titleMatches} /> : title}
                    </Text>
                )}
                state={status?.word}
                meta={summary ? formatShortRelativeTime(Date.parse(summary.createdAt)) : undefined}
                facts={facts}
                actions={canNavigate ? (
                    <>
                        {control === null ? null : <RoundButton testID={`transcript-workflow-run-${runId}-${control}`} size="small" display="inverted"
                            title={t(`experiments.${control}`)} loading={pendingControl !== null} onPress={() => { void submitControl(control); }} />}
                        {sourceless && !experiment && summary && !row?.callerAccess?.historyOnly ? <SaveRunAsWorkflowAction runId={runId} serverId={props.serverId} /> : null}
                        {/* An experiment asks its question itself; the step behind it says nothing more. */}
                        {status?.bucket === 'needs_you' && attentionHref !== null && !(experiment && permission === null)
                            ? <RoundButton testID={`transcript-workflow-run-${runId}-review`} size="small" display="default"
                                title={permission === null ? t('inbox.work.rows.review') : t('runs.openSession')}
                                onPress={() => navigateWithBlurOnWeb(() => transcriptSource.navigate?.(attentionHref))} />
                            : <RoundButton testID={`transcript-workflow-run-${runId}-open`} size="small" display="secondary"
                                title={openLabel} accessibilityLabel={[openLabel, title].join(', ')} onPress={open} />}
                    </>
                ) : undefined}
            >
                {summary ? (
                    <View style={styles.body}>
                        {experiment && accountLifetime !== null ? <ExperimentRunSummary run={summary} accountLifetime={accountLifetime} title={title} fallback={steps} onOpen={openTry} canAnswer={ownsControl} /> : steps}
                        {controlError ? <Text style={styles.fact}>{controlError.message}</Text> : null}
                    </View>
                ) : null}
            </HappierWorkUpdateCard>
        </View>
    );
}

const RunMachineLabel = React.memo(function RunMachineLabel(props: Readonly<{ serverId: string; machineId: string }>) {
    const label = useServerScopedMachineLabel(props.serverId, props.machineId);
    return label ? <Text numberOfLines={1} style={stylesheet.fact}>{label}</Text> : null;
});

/**
 * Save as workflow (07 S15): opens the run's workflow as an unsaved draft for review, with zero writes.
 * The draft needs the accepted definition and context, which the exact Run read carries; the card reads
 * it only when the person asks, then hands it to the one Save owner the Run page uses.
 */
const SaveRunAsWorkflowAction = React.memo(function SaveRunAsWorkflowAction(props: Readonly<{ runId: string; serverId: string }>) {
    const accountLifetime = useActiveServerAccountScopeLifetime();
    const isCurrent = React.useCallback(() => true, []);
    const save = useSaveRunAsWorkflow({ accountLifetime, serverId: props.serverId, isCurrent });
    const [reading, setReading] = React.useState(false);
    const press = (): void => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (lifetime === null || reading) return;
        setReading(true);
        void workflowRunDetailActions.getRun(props.runId).then((opened) => {
            if (!lifetime.isCurrent() || opened.callerAccess.historyOnly) return;
            save({ run: opened.run, definition: opened.authoredDefinition, acceptedContext: opened.acceptedContext });
        }, () => undefined).finally(() => setReading(false));
    };
    return (
        <RoundButton testID={`transcript-workflow-run-${props.runId}-save`} size="small" display="inverted"
            title={t('workflows.run.saveAsWorkflow')} loading={reading} onPress={press} />
    );
});
