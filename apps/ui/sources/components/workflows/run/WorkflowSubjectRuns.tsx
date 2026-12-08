import * as React from 'react';
import { WorkflowWaitSummary, type WorkflowWaitPresentation } from '@happier-dev/plugin-ui/presentation';
import type { PluginUiThemeV1 } from '@happier-dev/plugin-sdk/ui';
import type { WorkflowRunPrivateMetadataV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowInvocationDetailV1, WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { useUnistyles } from 'react-native-unistyles';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useWorkRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';
import { describeWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import { WorkflowRunStateMark } from '../presentation/WorkflowLifecycleStatus';
import { projectWorkflowWaitsByRun } from '../presentation/projectWorkflowWaitsByRun';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '../presentation/workflowRunDisplayName';
import { describeWorkflowRunProgress } from '../presentation/workflowRunProgress';
import type { WorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';

type WorkflowSubjectRunsPage = Readonly<{
    runs: readonly WorkflowRunSummaryV1[];
    metadataByRunId: Readonly<Record<string, WorkflowRunPrivateMetadataV1 | null>>;
    /** Opened and access-filtered with this page. */
    activeWaits?: readonly WorkflowInvocationDetailV1[];
    hasMore: boolean;
}>;

type WorkflowSubjectRunsRead = Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'unavailable'; problem: WorkflowProblemPresentation; onRepair?: () => void }>
    | (Readonly<{ kind: 'ready' }> & WorkflowSubjectRunsPage)
    | (Readonly<{ kind: 'offline' }> & Partial<WorkflowSubjectRunsPage>);

type WorkflowSubjectRunsProps = Readonly<{
    read: WorkflowSubjectRunsRead;
    onOpenRun: (id: string) => void;
    onOpenWait: (runId: string, invocationId: string) => void;
    onStart?: (event?: unknown) => void;
    onLoadMore: () => void;
    loadingMore?: boolean;
}>;

const EMPTY_RUNS: readonly WorkflowRunSummaryV1[] = [];

/** Displays just the selected subject's accepted page. The host owns demand and all Workflow actions. */
export function WorkflowSubjectRuns({ read, onOpenRun, onOpenWait, onStart, onLoadMore, loadingMore }: WorkflowSubjectRunsProps) {
    const { theme } = useUnistyles();
    const waitTheme = usePluginUiTheme(theme);
    const page = read.kind === 'ready' || read.kind === 'offline' ? read : undefined;
    const runs = page?.runs ?? EMPTY_RUNS;
    const activeWaits = page?.activeWaits;
    const waitsByRunId = React.useMemo(() => projectWorkflowWaitsByRun(activeWaits), [activeWaits]);
    const openRun = useEventCallback(onOpenRun);
    const openWait = useEventCallback(onOpenWait);
    const canStart = read.kind === 'ready' && onStart !== undefined;
    return (
        <ItemGroup testID="workflow-subject-runs" title={t('server.retention.automationRuns')}
            // The count says how many Runs this subject has; a page with more to load has no count yet.
            titleAccessory={runs.length > 0 && page?.hasMore === false
                ? <Text variant="meta" style={{ color: theme.colors.text.tertiary, ...Typography.tabular() }}>{runs.length}</Text> : undefined}
            surface={runs.length === 0 ? 'none' : 'sheet'}
            action={canStart ? <SectionActionButton testID="workflow-subject-runs:start" title={t('workflows.destination.thenRunWorkflow')}
                icon="play" onPress={onStart} /> : undefined}>
            {read.kind === 'loading' ? <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} /> : null}
            {read.kind === 'unavailable' ? <SurfaceStateCard kind="unavailable" size="line" title={read.problem.title}
                reason={read.problem.message} diagnosticCode={read.problem.code} accessibilitySemantics={read.problem.accessibilitySemantics}
                action={read.onRepair && read.problem.repairLabel ? { label: read.problem.repairLabel, onPress: read.onRepair } : undefined} /> : null}
            {read.kind === 'offline' && (runs.length > 0
                ? <SurfaceFreshnessLine testID="workflow-subject-runs:offline" reason={t('workflows.destination.offline')} tone="warning" />
                : <SurfaceStateCard testID="workflow-subject-runs:offline" kind="unavailable" size="line" title={t('workflows.destination.offline')} />)}
            {read.kind === 'ready' && runs.length === 0
                ? <SurfaceStateCard kind="empty" size="line" title={t('workflows.destination.runsEmpty')} /> : null}
            {runs.map(run => <SubjectRunRow key={run.id} run={run} metadata={page?.metadataByRunId?.[run.id]} onOpen={openRun}
                waits={waitsByRunId.get(run.id)} waitTheme={waitTheme} onOpenWait={openWait} />)}
            {read.kind === 'ready' && read.hasMore ? <Item testID="workflow-subject-runs:more"
                title={t('workflows.destination.history.loadMore')} loading={loadingMore} onPress={onLoadMore} /> : null}
        </ItemGroup>
    );
}

/** The age is a leaf of the shared clock: a minute passing repaints this text, never the row. */
const SubjectRunAge = React.memo(function SubjectRunAge({ timestamp }: Readonly<{ timestamp: number }>) {
    const { theme } = useUnistyles();
    const age = useWorkRelativeTime(timestamp);
    return <Text variant="meta" numberOfLines={1} style={{ color: theme.colors.text.tertiary, ...Typography.tabular() }}>{age}</Text>;
});

const SubjectRunRow = React.memo(function SubjectRunRow({ run, metadata, onOpen, waits, waitTheme, onOpenWait, showDivider }: Readonly<{
    run: WorkflowRunSummaryV1;
    metadata: WorkflowRunPrivateMetadataV1 | null | undefined;
    onOpen: (id: string) => void;
    /** The Run's open asks, read under its title as part of the row (each opens its own wait). */
    waits: readonly WorkflowWaitPresentation[] | undefined;
    waitTheme: PluginUiThemeV1;
    onOpenWait: (runId: string, invocationId: string) => void;
    /** The section's shared row-position owner supplies this on grouped surfaces. */
    showDivider?: boolean;
}>) {
    const title = formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(metadata), run.state);
    const { theme } = useUnistyles();
    // The Run state owner decides the word, mark and tone, as every Run row reads them; this row only draws them.
    const status = describeWorkflowRunState(run);
    const progress = run.state === 'running' ? describeWorkflowRunProgress(run.stepProgress) : null;
    // Records in a list: the state leads as its glyph, the age closes the line in the meta column (no chevron).
    return <Item testID={`workflow-subject-runs:${run.id}`} title={title} showDivider={showDivider}
        icon={<WorkflowRunStateMark presentation={status} size={ICON_SIZE.sm} testID={`workflow-subject-runs:${run.id}:state`} />}
        subtitle={progress === null ? status.label : `${status.label} · ${progress}`}
        subtitleStyle={status.variant === 'neutral' ? undefined : { color: theme.colors.state[status.variant].textForeground }}
        rightElement={<SubjectRunAge timestamp={Date.parse(run.finishedAt ?? run.updatedAt)} />}
        showChevron={false}
        bottomElement={waits && waits.length > 0 ? waits.map(wait => <WorkflowWaitSummary key={wait.invocationId} wait={wait}
            theme={waitTheme} actionLabel={t('workflows.destination.history.review')}
            onOpen={() => onOpenWait(run.id, wait.invocationId)} />) : undefined}
        bottomElementInset="text"
        bottomElementOutsidePressable
        onPress={() => onOpen(run.id)} />;
});
