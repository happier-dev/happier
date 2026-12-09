import * as React from 'react';
import { View } from 'react-native';
import type { AutomationTriggerDispositionEntryV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { WorkflowRunWindowRow } from '../library/WorkflowRunWindowRow';
import { Item } from '@/components/ui/lists/Item';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { formatNextScheduledRun, formatNextScheduledRunAccessibilityLabel, formatNextScheduledRunTime, readNextScheduledRunRefreshAtMs } from './formatTriggerSummary';
import { isSpentOnceSchedule, presentSpentOnceSchedule, type OnceScheduleSource } from './triggerSchedule';

import { useReportTriggerHistoryRuns } from './SessionTriggerHistoryScope';
import { AutomationHistoryGapRecoveryAction } from '@/components/automations/screens/AutomationHistoryGapRecoveryAction';
import { useAutomation } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { formatAutomationTriggerObservationWarning } from '@/components/automations/list/automationListFormatting';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { presentScheduleHold, type ScheduleHold } from './scheduleHoldPresentation';
import { formatWorkflowRunMissedCause } from '../presentation/workflowProblemPresentation';

/** Two sentences of one note, the cause first. */
function joinSentences(...sentences: readonly (string | null)[]): string {
    return sentences.filter((sentence): sentence is string => Boolean(sentence)).join(' ');
}

function formatTriggerDispositionTitle(entry: AutomationTriggerDispositionEntryV1): string {
    switch (entry.disposition) {
        case 'source_unavailable':
            return t('workflows.problem.preExecution.selectionUnavailable');
        case 'filter_rejected':
            return t('workflows.triggers.activity.noMatch');
        case 'no_matching_event':
            if (entry.reasonCode === 'outsideFreshness') {
                return t('workflows.triggers.activity.tooOld');
            }
            if (entry.reasonCode && entry.reasonCode !== 'observed') {
                return t('workflows.runState.skipped');
            }
            return t('workflows.triggers.activity.noMatch');
        case 'admitted_ran':
            return entry.reasonCode === 'admitted' || entry.reasonCode === 'rejoined'
                ? t('workflows.run.occurrenceTechnical.admitted')
                : t('workflows.runState.completed');
        case 'failed':
            return t('workflows.runState.failed');
    }
}

function formatTriggerDispositionSubtitle(entry: AutomationTriggerDispositionEntryV1): string | undefined {
    if (entry.contentLocked) {
        return t('workflows.contentUnavailable');
    }
    return entry.payloadExcerpt ?? entry.reasonCode;
}

/** Mounted only for the expanded trigger; the shared Run window owns reads and pagination. */
export const WorkflowTriggerRunHistory = React.memo(function WorkflowTriggerRunHistory(props: Readonly<{
    automationId: string;
    triggerId: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** The trigger's name: it names a Run whose own title cannot be read. */
    triggerName?: string;
    /** Exact saved scheduler occurrence for this trigger, absent on older summaries. */
    nextRunAt?: number | null;
    /** The saved trigger: a spent one-time schedule heads its History with its occurrence outcome. */
    trigger?: OnceScheduleSource;
    /** The server's reason this recurring schedule waits, from the same trigger set read. */
    hold?: ScheduleHold;
    /** Optional bounded trigger disposition trail entries; omitted/empty renders at zero cost. */
    dispositions?: readonly AutomationTriggerDispositionEntryV1[];
}>) {
    const read = useWorkflowRunWindow(`trigger:${props.triggerId}`, { accountLifetime: props.accountLifetime });
    const automation = useAutomation(props.automationId, { serverId: props.accountLifetime?.scope.serverId });
    const observationWarning = formatAutomationTriggerObservationWarning(
        automation?.triggers.find(trigger => trigger.id === props.triggerId), automation?.enabled,
    );
    const isCurrentRoute = useEventCallback(() => read.accountLifetime?.isCurrent() === true);
    useReportTriggerHistoryRuns(props.automationId, read.runIds);
    const serverId = read.serverId;
    const nextRunAt = props.nextRunAt ?? null;
    const readNextRefresh = React.useCallback((nowMs: number) => readNextScheduledRunRefreshAtMs(nextRunAt, nowMs), [nextRunAt]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefresh, nextRunAt !== null);
    const trigger = props.trigger;
    const spentTrigger = trigger && isSpentOnceSchedule(trigger) ? trigger : null;
    const latest = read.rows[0]?.summary;
    const occurrence = spentTrigger === null ? undefined : read.rows.find(({ summary }) => {
        const cause = summary?.origin.kind === 'automation' ? summary.origin.cause : undefined;
        return cause?.kind === 'trigger' && cause.triggerKind === 'schedule' && cause.triggerId === props.triggerId
            && (spentTrigger.revision === undefined || cause.triggerRevision === spentTrigger.revision)
            && cause.evidence.scheduledFor === spentTrigger.schedule?.scheduledAt;
    })?.summary ?? (latest?.origin.kind === 'automation' && latest.origin.cause === undefined ? latest : undefined);
    const spent = spentTrigger ? presentSpentOnceSchedule(spentTrigger, occurrence?.state) : null;
    const empty = read.rows.length === 0 && read.status !== 'failed';
    // An empty History with a future occurrence says both in one sentence (07 S4), so the next run isn't said twice.
    const emptyWithNext = empty && read.status !== 'loading' && nextRunAt !== null && nextRunAt > nowMs;
    // Use the same admitted Run as the history row when it has loaded since the trigger snapshot.
    const heldRunId = props.hold && 'runId' in props.hold ? props.hold.runId : undefined;
    const holdingRun = heldRunId === undefined ? undefined : read.rows.find(row => row.id === heldRunId)?.summary;
    const holdPresentation = presentScheduleHold(props.hold, holdingRun);
    const held = holdPresentation !== null && (nextRunAt === null || nextRunAt <= nowMs) ? holdPresentation : null;
    const matchingDispositions = React.useMemo(() => {
        if (!props.dispositions || props.dispositions.length === 0) return null;
        const filtered = props.dispositions.filter(entry => entry.triggerId === props.triggerId);
        return filtered.length > 0 ? filtered : null;
    }, [props.dispositions, props.triggerId]);
    const router = useRouter();
    const holdingRunId = held?.runId ?? null;
    const openHoldingRun = useEventCallback(() => {
        if (holdingRunId !== null) router.push(createWorkflowRunRoute({ kind: 'occurrence', automationId: props.automationId,
            runId: holdingRunId }, serverId) as never);
    });
    return <View testID={`session-work-trigger-history:${props.automationId}`}>
        {automation ? <AutomationHistoryGapRecoveryAction automation={automation} triggerId={props.triggerId}
            isCurrentRoute={isCurrentRoute} rereadAutomationStatus={sync.refreshAutomations} /> : null}
        {observationWarning ? <SurfaceFreshnessLine testID={`session-work-trigger-history:${props.automationId}-observation`}
            tone="warning" reason={observationWarning} /> : null}
        {/* The hold says why in full: it wraps, and Open run moves beneath it when the row is narrow (R11 M8). */}
        {held ? <Item testID={`session-work-trigger-history:${props.automationId}-held`} title={held.text} mode="info"
            titleLines={0} accessoryLayout="adaptive"
            rightElement={<ToolbarButton testID={`session-work-trigger-history:${props.automationId}-open-run`}
                label={t('workflows.events.openRun')} onPress={openHoldingRun} />} />
            : nextRunAt !== null && !emptyWithNext ? <Item title={formatNextScheduledRun(nextRunAt, true, nowMs)} mode="info"
                accessibilityLabel={formatNextScheduledRunAccessibilityLabel(nextRunAt, true, nowMs)} /> : null}
        {/* A spent one-time trigger states how it ended once, then the one way on (R12 M12). */}
        {spent ? <Item testID={`session-work-trigger-history:${props.automationId}-once`} mode="info"
            title={spent.line} titleLines={0} subtitle={joinSentences(
                spent.state === 'missed' && occurrence ? formatWorkflowRunMissedCause(occurrence) : null,
                t('workflows.triggers.once.runAgain'))} subtitleLines={0} /> : null}
        {read.status === 'failed' ? <SurfaceFreshnessLine
            tone="warning" reason={t('workflows.destination.history.loadFailedTitle')}
            action={{ label: t('workflows.retry'), onPress: read.retry }} /> : null}
        {empty ? <SurfaceStateCard
            size="line" kind={read.status === 'loading' ? 'loading' : 'empty'}
            title={read.status === 'loading' ? t('common.loading') : emptyWithNext
                ? t('workflows.destination.history.triggerEmpty', { when: formatNextScheduledRunTime(nextRunAt, true, nowMs) })
                : t('workflows.empty.runsTitle')} /> : null}
        {/* History's Runs are rows of its page section wherever the section is hosted (the editor's When card,
            a Session's or the Account's triggers): flat on the section's edge, and on a narrow row their name and
            progress wrap rather than clip (QA-LAYOUT H1). */}
        {serverId !== null ? <ListPresentationProvider value="page">{read.rows.map(row => <WorkflowRunWindowRow
            key={row.id} row={row} serverId={serverId} accountLifetime={read.accountLifetime}
            fallbackName={props.triggerName} inTriggerHistory
            outcomeStated={spent !== null && spent.state !== 'unknown' && row.id === occurrence?.id} testID={`session-work-trigger-history-row:${row.id}`} />)}</ListPresentationProvider> : null}
        {matchingDispositions !== null ? <ListPresentationProvider value="page">{matchingDispositions.map(entry => <Item
            key={entry.id}
            testID={`session-work-trigger-history:${props.automationId}-disposition:${entry.id}`}
            mode="info"
            title={formatTriggerDispositionTitle(entry)}
            titleLines={0}
            subtitle={formatTriggerDispositionSubtitle(entry)}
            subtitleLines={0}
        />)}</ListPresentationProvider> : null}
        {read.hasMore ? <ToolbarButton testID={`session-work-trigger-history:${props.automationId}-loadMore`}
            label={t(read.loadMoreFailed ? 'workflows.retry' : 'workflows.destination.history.loadMore')}
            busy={read.loadingMore} disabled={read.loadingMore} onPress={read.loadMore} /> : null}
    </View>;
});
