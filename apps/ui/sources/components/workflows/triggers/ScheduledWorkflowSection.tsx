import * as React from 'react';
import { Item } from '@/components/ui/lists/Item';
import { Icon } from '@/components/ui/icons/Icon';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { t } from '@/text';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { presentScheduleHold, readTriggerScheduleHold } from './scheduleHoldPresentation';
import { formatNextScheduledRun, formatNextScheduledRunAccessibilityLabel, formatNextScheduledRunTime, formatTriggerSummary, readNextScheduledRunRefreshAtMs } from './formatTriggerSummary';
import { describeTriggerTarget } from './sessionTriggerGroups';
import { useWorkflowReferenceTitles } from '@/components/workflows/presentation/workflowReferenceOptions';
import type { ScheduledWorkflowRow } from './scheduledWorkflowRows';
import { CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import type { SessionWorkflowContextRead } from './useSessionWorkflowContext';

export type ScheduledWorkflowRowsRead = Readonly<{
    available: boolean;
    rows: readonly ScheduledWorkflowRow[];
    status: SessionWorkflowContextRead['status'];
    retry: SessionWorkflowContextRead['retry'];
    serverId: string | null;
}>;

/**
 * The scheduled rows of one read. Its host owns the load state and recovery, so
 * Session Automations presents a failure exactly once.
 */
export const ScheduledWorkflowRows = React.memo(function ScheduledWorkflowRows(props: Readonly<{
    read: ScheduledWorkflowRowsRead; sessionId: string;
}>) {
    const { read } = props;
    const refs = React.useMemo(() => read.rows.flatMap(row => row.set.target?.kind === 'workflow' ? [row.set.target.ref] : []), [read.rows]);
    const resolveWorkflowTitle = useWorkflowReferenceTitles(refs, read.available);
    const router = useRouter();
    const serverId = read.serverId;
    const open = React.useCallback((row: ScheduledWorkflowRow) => {
        // An upcoming occurrence has no admitted Run id. Open its existing trigger
        // editor, never infer an id or execute work from a navigation gesture.
        const set = row.set;
        if (set.scopeSessionId) router.push({ pathname: '/session/[id]/triggers',
            params: { id: set.scopeSessionId, trigger: set.automationId, ...(serverId ? { serverId } : {}) } } as never);
        else if (set.target?.kind === 'workflow') router.push({ pathname: '/workflows/[id]',
            params: { id: set.target.ref, intent: 'schedule' } } as never);
        else router.push({ pathname: '/workflows', params: { trigger: set.automationId } } as never);
    }, [router, serverId]);
    return <ScheduledWorkflowSectionView rows={read.rows} onOpen={open} resolveWorkflowTitle={resolveWorkflowTitle}
        sessionId={props.sessionId} />;
});

export const ScheduledWorkflowSectionView = React.memo(function ScheduledWorkflowSectionView(props: Readonly<{
    rows: readonly ScheduledWorkflowRow[]; onOpen: (row: ScheduledWorkflowRow) => void;
    resolveWorkflowTitle?: (ref: string) => string | null; sessionId: string;
}>) {
    // The rows in drawn order: the one list-row rule runs between them (a sheet's rows keep their sheet's dividers).
    return <CollectionRows>{props.rows.map(row => <ScheduledRow key={row.key} row={row} onOpen={props.onOpen}
        resolveWorkflowTitle={props.resolveWorkflowTitle} sessionId={props.sessionId} />)}</CollectionRows>;
});

const ScheduledRow = React.memo(function ScheduledRow(props: Readonly<{
    row: ScheduledWorkflowRow; onOpen: (row: ScheduledWorkflowRow) => void;
    resolveWorkflowTitle?: (ref: string) => string | null; sessionId: string;
}>) {
    const { row } = props;
    const readNextRefresh = React.useCallback((nowMs: number) => readNextScheduledRunRefreshAtMs(row.trigger.nextRunAt, nowMs),
        [row.trigger.nextRunAt]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefresh, row.trigger.nextRunAt !== null);
    const title = describeTriggerTarget(row.set.target, props.resolveWorkflowTitle ?? (() => null));
    const enabled = row.set.enabled && row.trigger.enabled;
    const hold = presentScheduleHold(readTriggerScheduleHold(row.set, row.trigger.id));
    const authoredLeaves = row.set.target?.kind === 'inline'
        ? new Map(walkWorkflowBlocks(row.set.target.definition.blocks).map(block => [block.id, block])) : null;
    const steps = row.set.destinations?.leaves.flatMap(leaf => {
        if (leaf.ordinal === undefined || !leaf.sessionIds.includes(props.sessionId)) return [];
        const stepTitle = leaf.name?.trim() || (leaf.sourceKey === '$root' && authoredLeaves?.has(leaf.blockId)
            ? workflowBlockReferenceLabel(authoredLeaves.get(leaf.blockId)!)
            : t('message.provenanceWorkflow'));
        return stepTitle === title.trim() ? [] : [t('sessionWork.scheduled.step', { ordinal: leaf.ordinal, title: stepTitle })];
    }) ?? [];
    const label = [title, formatNextScheduledRun(row.trigger.nextRunAt, enabled, nowMs, hold), ...steps, formatTriggerSummary(row.trigger),
        formatNextScheduledRunAccessibilityLabel(row.trigger.nextRunAt, enabled, nowMs, hold)].join('. ');
    // In a Session's section a hold is a state sentence, too wide for the title line's meta: it leads the quiet line
    // beneath instead, so the title keeps its words on a narrow pane (R11 M8). A time stays beside the title.
    const holdBeneath = hold !== null && enabled
        && (row.trigger.nextRunAt === null || row.trigger.nextRunAt <= nowMs);
    const quiet = [...(holdBeneath ? [formatNextScheduledRunTime(row.trigger.nextRunAt, enabled, nowMs, hold)] : []),
        ...steps, formatTriggerSummary(row.trigger)].join(' · ');
    return <Item testID={`scheduled-workflow:${row.key}`}
        title={title}
        subtitle={quiet}
        subtitleTestID={`scheduled-workflow:${row.key}-subtitle`}
        {...(holdBeneath ? {} : { titleMeta: formatNextScheduledRunTime(row.trigger.nextRunAt, enabled, nowMs, hold) })}
        icon={<Icon name="sign-in" />}
        accessibilityLabel={label} showChevron={false} onPress={() => props.onOpen(row)} />;
});
