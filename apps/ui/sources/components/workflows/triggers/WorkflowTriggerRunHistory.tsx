import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { AutomationTriggerDispositionEntryV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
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

type DispositionFilterKey = 'all' | 'ran' | 'skipped' | 'failed' | 'gaps';

const WIDE_DISPOSITION_ROW_MIN_WIDTH = 560;

/** Two sentences of one note, the cause first. */
function joinSentences(...sentences: readonly (string | null)[]): string {
    return sentences.filter((sentence): sentence is string => Boolean(sentence)).join(' ');
}

function formatTriggerDispositionTitle(entry: AutomationTriggerDispositionEntryV1): string {
    switch (entry.disposition) {
        case 'source_unavailable':
            return t('workflows.problem.preExecution.selectionUnavailable');
        case 'filter_rejected':
            return t('workflows.triggers.activity.filterRejected');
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

function getDispositionIcon(disposition: AutomationTriggerDispositionEntryV1['disposition']): IconName {
    switch (disposition) {
        case 'admitted_ran':
            return 'check-circle';
        case 'filter_rejected':
            return 'funnel-simple';
        case 'no_matching_event':
            return 'minus-circle';
        case 'source_unavailable':
            return 'cloud-slash';
        case 'failed':
            return 'x-circle';
    }
}

function matchesDispositionFilter(
    entry: AutomationTriggerDispositionEntryV1,
    filter: DispositionFilterKey,
): boolean {
    switch (filter) {
        case 'all':
            return true;
        case 'ran':
            return entry.disposition === 'admitted_ran';
        case 'skipped':
            return entry.disposition === 'filter_rejected' || entry.disposition === 'no_matching_event';
        case 'failed':
            return entry.disposition === 'failed';
        case 'gaps':
            return entry.disposition === 'source_unavailable';
    }
}

function splitDispositionExcerpt(entry: AutomationTriggerDispositionEntryV1): Readonly<{
    subject: string | null;
    detail: string | null;
}> {
    if (entry.contentLocked) {
        return { subject: null, detail: t('workflows.contentUnavailable') };
    }
    const raw = entry.payloadExcerpt?.trim();
    if (!raw) {
        return { subject: null, detail: entry.reasonCode ?? null };
    }
    const sep = raw.indexOf(' · ');
    if (sep > 0) {
        return {
            subject: raw.slice(0, sep),
            detail: raw.slice(sep + 3),
        };
    }
    return { subject: raw, detail: null };
}

function formatObservedTime(observedAt: number): string | null {
    if (!Number.isFinite(observedAt) || observedAt <= 0) return null;
    const date = new Date(observedAt);
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
}

const DISPOSITION_FILTERS = [
    { key: 'all', labelKey: 'workflows.triggers.activity.filters.all' },
    { key: 'ran', labelKey: 'workflows.triggers.activity.filters.ran' },
    { key: 'skipped', labelKey: 'workflows.triggers.activity.filters.skipped' },
    { key: 'failed', labelKey: 'workflows.triggers.activity.filters.failed' },
    { key: 'gaps', labelKey: 'workflows.triggers.activity.filters.gaps' },
] as const;

const dispositionStyles = StyleSheet.create((theme) => ({
    section: {
        gap: theme.space.s10,
    },
    chipsRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s6,
    },
    chip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s4,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.surface.elevated,
    },
    chipActive: {
        backgroundColor: theme.colors.text.primary,
        borderColor: theme.colors.text.primary,
    },
    chipLabel: {
        ...Typography.variant('meta', 'strong'),
        color: theme.colors.text.secondary,
    },
    chipLabelActive: {
        color: theme.colors.surface.base,
    },
    chipCount: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
    },
    chipCountActive: {
        color: theme.colors.surface.base,
        opacity: 0.78,
    },
    listSheet: {
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.surface.elevated,
        overflow: 'hidden',
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        minHeight: 56,
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s10,
    },
    rowNarrow: {
        alignItems: 'flex-start',
    },
    rowDivider: {
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.divider,
    },
    iconWrap: {
        width: 18,
        height: 18,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    outcomeColumn: {
        width: 156,
        flexShrink: 0,
    },
    outcomeText: {
        ...Typography.variant('meta', 'strong'),
        color: theme.colors.text.primary,
    },
    outcomeMuted: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    outcomeWarning: {
        ...Typography.variant('meta', 'strong'),
        color: theme.colors.state.warning.textForeground,
    },
    outcomeDanger: {
        ...Typography.variant('meta', 'strong'),
        color: theme.colors.state.danger.textForeground,
    },
    bodyColumn: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    subjectText: {
        ...Typography.variant('body', 'strong'),
        color: theme.colors.text.primary,
    },
    lockedRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    lockedTitle: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    detailText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    timeText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
        flexShrink: 0,
    },
}));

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
    const { theme } = useUnistyles();
    const width = useWindowWidth();
    const isWide = width >= WIDE_DISPOSITION_ROW_MIN_WIDTH;
    const [dispositionFilter, setDispositionFilter] = React.useState<DispositionFilterKey>('all');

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
    const matchingDispositions = React.useMemo(() => {
        if (!props.dispositions || props.dispositions.length === 0) return null;
        const filtered = props.dispositions.filter(entry => entry.triggerId === props.triggerId);
        return filtered.length > 0 ? filtered : null;
    }, [props.dispositions, props.triggerId]);
    const filteredDispositions = React.useMemo(() => {
        if (!matchingDispositions) return null;
        return matchingDispositions.filter(entry => matchesDispositionFilter(entry, dispositionFilter));
    }, [dispositionFilter, matchingDispositions]);
    const empty = read.rows.length === 0 && matchingDispositions === null && read.status !== 'failed';
    // An empty History with a future occurrence says both in one sentence (07 S4), so the next run isn't said twice.
    const emptyWithNext = empty && read.status !== 'loading' && nextRunAt !== null && nextRunAt > nowMs;
    // Use the same admitted Run as the history row when it has loaded since the trigger snapshot.
    const heldRunId = props.hold && 'runId' in props.hold ? props.hold.runId : undefined;
    const holdingRun = heldRunId === undefined ? undefined : read.rows.find(row => row.id === heldRunId)?.summary;
    const holdPresentation = presentScheduleHold(props.hold, holdingRun);
    const held = holdPresentation !== null && (nextRunAt === null || nextRunAt <= nowMs) ? holdPresentation : null;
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
        {matchingDispositions !== null && filteredDispositions !== null ? (
            <View style={dispositionStyles.section}>
                <View style={dispositionStyles.chipsRow}>
                    {DISPOSITION_FILTERS.map((filter) => {
                        const count = matchingDispositions.filter((entry) =>
                            matchesDispositionFilter(entry, filter.key),
                        ).length;
                        if (filter.key !== 'all' && count === 0) return null;
                        const active = dispositionFilter === filter.key;
                        return (
                            <Pressable
                                key={filter.key}
                                accessibilityRole="button"
                                accessibilityState={{ selected: active }}
                                testID={`session-work-trigger-history:${props.automationId}-disposition-filter:${filter.key}`}
                                onPress={() => setDispositionFilter(filter.key)}
                                style={[
                                    dispositionStyles.chip,
                                    active ? dispositionStyles.chipActive : null,
                                ]}
                            >
                                <Text
                                    style={[
                                        dispositionStyles.chipLabel,
                                        active ? dispositionStyles.chipLabelActive : null,
                                    ]}
                                >
                                    {t(filter.labelKey)}
                                </Text>
                                <Text
                                    style={[
                                        dispositionStyles.chipCount,
                                        active ? dispositionStyles.chipCountActive : null,
                                    ]}
                                >
                                    {String(count)}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>

                <View style={dispositionStyles.listSheet}>
                    {filteredDispositions.map((entry, index) => {
                        const outcomeTitle = formatTriggerDispositionTitle(entry);
                        const excerpt = splitDispositionExcerpt(entry);
                        const timeLabel = formatObservedTime(entry.observedAt);
                        const iconColor = entry.disposition === 'failed'
                            ? theme.colors.state.danger.textForeground
                            : entry.disposition === 'source_unavailable'
                                ? theme.colors.state.warning.textForeground
                                : entry.disposition === 'admitted_ran'
                                    ? theme.colors.text.secondary
                                    : theme.colors.text.tertiary;
                        const outcomeStyle = entry.disposition === 'failed'
                            ? dispositionStyles.outcomeDanger
                            : entry.disposition === 'source_unavailable'
                                ? dispositionStyles.outcomeWarning
                                : entry.disposition === 'admitted_ran'
                                    ? dispositionStyles.outcomeText
                                    : dispositionStyles.outcomeMuted;

                        return (
                            <View
                                key={entry.id}
                                testID={`session-work-trigger-history:${props.automationId}-disposition:${entry.id}`}
                                style={[
                                    dispositionStyles.row,
                                    !isWide ? dispositionStyles.rowNarrow : null,
                                    index > 0 ? dispositionStyles.rowDivider : null,
                                ]}
                            >
                                <View style={dispositionStyles.iconWrap}>
                                    <Icon
                                        name={getDispositionIcon(entry.disposition)}
                                        size={16}
                                        color={iconColor}
                                    />
                                </View>

                                {isWide ? (
                                    <View style={dispositionStyles.outcomeColumn}>
                                        <Text style={outcomeStyle} numberOfLines={2}>
                                            {outcomeTitle}
                                        </Text>
                                    </View>
                                ) : null}

                                <View style={dispositionStyles.bodyColumn}>
                                    {!isWide ? (
                                        <Text style={outcomeStyle} numberOfLines={2}>
                                            {outcomeTitle}
                                        </Text>
                                    ) : null}
                                    {entry.contentLocked ? (
                                        <View style={dispositionStyles.lockedRow}>
                                            <Icon name="lock" size={13} color={theme.colors.text.tertiary} />
                                            <Text style={dispositionStyles.lockedTitle}>
                                                {t('workflows.contentUnavailable')}
                                            </Text>
                                        </View>
                                    ) : (
                                        <>
                                            {excerpt.subject ? (
                                                <Text style={dispositionStyles.subjectText} numberOfLines={2}>
                                                    {excerpt.subject}
                                                </Text>
                                            ) : null}
                                            {excerpt.detail ? (
                                                <Text style={dispositionStyles.detailText} numberOfLines={2}>
                                                    {excerpt.detail}
                                                </Text>
                                            ) : null}
                                        </>
                                    )}
                                </View>

                                {timeLabel ? (
                                    <Text style={dispositionStyles.timeText}>{timeLabel}</Text>
                                ) : null}
                            </View>
                        );
                    })}
                </View>
            </View>
        ) : null}
        {read.hasMore ? <ToolbarButton testID={`session-work-trigger-history:${props.automationId}-loadMore`}
            label={t(read.loadMoreFailed ? 'workflows.retry' : 'workflows.destination.history.loadMore')}
            busy={read.loadingMore} disabled={read.loadingMore} onPress={read.loadMore} /> : null}
    </View>;
});
