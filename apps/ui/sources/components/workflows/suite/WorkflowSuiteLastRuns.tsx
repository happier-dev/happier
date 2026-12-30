import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { formatElapsedDuration } from '@/components/machines/durationWords';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { countCalendarDaysAgo } from '@/sync/domains/session/listing/sessionListDateGroups';
import { createWorkflowRunListRowRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { WorkflowRunWindow } from '../library/workflowLibraryReads';
import { WorkflowRunStateMark } from '../presentation/WorkflowLifecycleStatus';
import { describeWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import { countWorkflowSuiteTests, describeWorkflowSuiteTestStatus, formatWorkflowSuiteCounts } from '../run/workflowSuiteResult';
import type { WorkflowSuiteRunResults } from './useWorkflowSuiteRunResults';
import { readSuiteRunTests } from './workflowSuitePage';

export const SHOWN_SUITE_RUNS = 3;

/** "Today 02:00", "Yesterday 02:00", then the date with its time. */
function formatRunMoment(at: number, now: number): string {
    const days = countCalendarDaysAgo(at, now);
    if (days > 1) return formatWithCachedDateTimeFormatter(at, undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return `${t(days <= 0 ? 'sessionHistory.today' : 'sessionHistory.yesterday')} ${formatWithCachedDateTimeFormatter(at, undefined, { timeStyle: 'short' })}`;
}

/** The suite's newest Runs, each with what its tests came to. A row opens that Run. */
export function WorkflowSuiteLastRuns(props: Readonly<{
    /** `null`: the suite was never saved, so it can't have run. */
    runs: WorkflowRunWindow | null;
    results: WorkflowSuiteRunResults;
    expanded: boolean;
    onChangeExpanded: (expanded: boolean) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { runs } = props;
    const { theme } = useUnistyles();
    const router = useRouter();
    const rows = runs?.rows ?? [];
    const shown = props.expanded ? rows : rows.slice(0, SHOWN_SUITE_RUNS);
    const more = rows.length > SHOWN_SUITE_RUNS || runs?.hasMore === true;
    const now = Date.now();
    const testID = `${props.testIDPrefix}-runs`;
    return (
        <ItemGroup title={t('workflowSuites.page.lastRuns')} constrainToContentWidth={false}
            action={!more || rows.length === 0 ? undefined : (
                <RoundButton testID={`${testID}-${props.expanded ? 'less' : 'all'}`} size="small" display="ghost"
                    title={t(props.expanded ? 'workflowSuites.page.seeLess' : 'workflowSuites.page.seeAll')}
                    onPress={() => props.onChangeExpanded(!props.expanded)} />
            )}>
            {rows.length > 0 ? null : runs?.status === 'failed' ? (
                <ItemLoadStateRows testID={`${testID}-failed`} state={{ kind: 'failed', reason: t('workflowSuites.page.runsUnavailable'), onRetry: runs.retry }} />
            ) : runs === null || runs.status === 'loaded' && !runs.hasMore ? (
                <Item testID={`${testID}-none`} mode="info" title={t('workflowSuites.page.noRuns')} titleStyle={{ color: theme.colors.text.secondary }} showChevron={false} />
            ) : <ItemLoadStateRows testID={`${testID}-loading`} state={{ kind: 'loading' }} />}
            {shown.map((row) => {
                const { summary } = row;
                if (summary === null) return null;
                const read = props.results.get(row.id);
                const counts = read === undefined || read.length === 0 ? null : countWorkflowSuiteTests(readSuiteRunTests(read));
                const allPassed = counts !== null && counts.passed + counts.flaky === counts.total;
                const state = describeWorkflowRunState(summary);
                const words = counts === null || summary.state === 'running' ? state.label
                    : allPassed && summary.state === 'succeeded' ? t('workflowSuites.headline.allPassed', { count: counts.total }) : formatWorkflowSuiteCounts(counts);
                const failed = counts === null ? state.variant === 'danger' : counts.failed > 0;
                const mark = counts === null ? state : describeWorkflowSuiteTestStatus(counts.failed > 0 ? 'failed' : counts.not_set_up > 0 ? 'not_set_up'
                    : allPassed ? 'passed' : 'not_run');
                const started = Date.parse(summary.createdAt);
                const finished = summary.finishedAt === null ? null : Date.parse(summary.finishedAt);
                const moment = formatRunMoment(started, now);
                return (
                    <Item key={row.id} testID={`${testID}-${row.id}`} title={moment}
                        icon={<WorkflowRunStateMark presentation={mark} size={ICON_SIZE.sm} />}
                        subtitle={finished === null ? undefined : formatElapsedDuration(finished - started)}
                        detail={words} detailStyle={failed ? { color: theme.colors.state.danger.textForeground } : undefined}
                        accessibilityLabel={`${moment} · ${words}`}
                        onPress={() => router.push(createWorkflowRunListRowRoute(row, runs?.serverId, runs?.accountLifetime?.scope.accountId) as never)} />
                );
            })}
            {!props.expanded || runs === null || !runs.hasMore ? null : (
                <Item testID={`${testID}-more`} title={runs.loadMoreFailed ? t('common.retry') : t('automations.detail.loadMoreRuns')} loading={runs.loadingMore}
                    quietTitle showChevron={false} onPress={() => { void runs.loadMore(); }} />
            )}
        </ItemGroup>
    );
}
