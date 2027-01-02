import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HAPPIER_WIDGET_FRAME_METRICS } from '@happier-dev/plugin-ui/presentation';

import { workReport, workerSession, useSpecimenServerId } from '@/components/dev/workNeedsYou/WorkNeedsYouSpecimen';
import { useSeededClientSessions } from '@/components/dev/workNeedsYou/useSeededClientSessions';
import { InboxWorkItemRow, type InboxFailureRepeat } from '@/components/inbox/workGroups/InboxWorkItemRow';
import { AllowedActionsGroup, type AllowedActions } from '@/components/sessions/companion/overview/AllowedActionsGroup';
import { OverviewGroup, OverviewRowCard } from '@/components/sessions/companion/overview/OverviewGroup';
import { SessionOverviewGroups } from '@/components/sessions/companion/overview/SessionOverviewGroups';
import type { SessionSummaryCardModel } from '@/components/sessions/companion/summary/sessionSummaryProjection';
import { SessionWorkSourcesProvider, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { projectWork } from '@/components/sessions/work/workProjection';
import { t } from '@/text';

const WORK = projectWork({
    sessionId: 'bot-rc',
    reportSessions: [
        workReport('smoke', 'Smoke test on Pixel 8', 'codex', 'needs_you'),
        workReport('notes', 'Release notes for 0.3', 'claude', 'needs_you'),
        workReport('links', 'Check every link on the site', 'codex', 'failed', ['24 of 24 checked · 2 failed']),
        workReport('shots', 'Store screenshots for 0.3', 'claude', 'in_progress', ['Rendering 12 of 30']),
        workReport('review', 'App Store review for rc.2', 'codex', 'in_progress', ['Checks back at 14:00']),
    ],
    agentEntries: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
    describeAgentStatus: () => 'Running',
    describeProgress: ({ completed, total }) => `${completed} of ${total}`,
});

/** A failed Run as a Project's Overview draws it, with what can be done about it. */
const failedRun = (id: string, title: string) => ({
    kind: 'workflow_run', key: id, runId: id,
    row: { id, updatedAt: Date.now() - 14 * 60 * 60 * 1000, metadata: { kind: 'available', value: { title } }, summary: { id, state: 'failed', availability: { inspectExecution: true }, origin: { kind: 'automation', automationId: 'a' } } },
}) as unknown as React.ComponentProps<typeof InboxWorkItemRow>['item'];
const REPEATS: readonly (readonly [ReturnType<typeof failedRun>, InboxFailureRepeat])[] = [
    [failedRun('stock', 'Stock list'), { onPress: () => {} }],
    [failedRun('prices', 'Delivery prices'), { pending: true, onPress: () => {} }],
    [failedRun('letters', 'Thank-you letters'), { running: true }],
    [failedRun('orders', 'Order summary'), { running: true, waiting: { since: 'Waiting since 11:40', detail: 'For Shop computer. It starts when that’s on' } }],
];
const NOTHING = async () => {};

/** What agents changed under "Allow for this Session", over two conversations and one this device doesn't know; one title is longer than its row. */
const DONE: readonly (readonly [string, AllowedActions['entries'][number]['outcome'], string])[] = [
    ['Delete branch release-2', 'done', 'smoke'],
    ['Close issue · PRs & Issues', 'done', 'notes'],
    ['Close issue · PRs & Issues', 'done', 'notes'],
    ['Post to the Discussion “Packaging for the spring collection, the new boxes and what the printer needs by Thursday” · PRs & Issues', 'partly', 'notes'],
    ['Close issue · PRs & Issues', 'done', 'notes'],
    ['Archive a Session', 'unknown', 'not-loaded'],
    ['Label issue · PRs & Issues', 'done', 'notes'],
    ['Label issue · PRs & Issues', 'done', 'notes'],
];
const doneWithoutAsking = (serverId: string, more: boolean): AllowedActions => ({
    loading: false, failed: false, retry: () => {}, hasMore: more, loadMore: () => {},
    entries: [...DONE, ...(more ? [] : ['Set a favorite model', 'Rename a Session', 'Add a label'].map(title => [title, 'done', 'smoke'] as const))].map(([title, outcome, sessionId], index) => ({
        sessionId, rowId: `done-${index}`, title, outcome, settledAtMs: Date.now() - (index + 1) * 5 * 60 * 60 * 1000,
        chatTarget: { serverId, sessionId, jumpToSeq: index + 1 },
    })),
});
const NOT_READ: AllowedActions = { entries: [], loading: false, failed: true, retry: () => {}, hasMore: false, loadMore: () => {} };

/** Overview's groups (Agents at work, plan 03 U2) over two client-local helpers that wait; nothing here is sent. */
export function OverviewSpecimen({ summary, phone }: Readonly<{ summary: SessionSummaryCardModel; phone: boolean }>) {
    const serverId = useSpecimenServerId();
    const sessions = React.useMemo(() => [workerSession('smoke', serverId), workerSession('notes', serverId)], [serverId]);
    const seeded = useSeededClientSessions(serverId, sessions);
    const address = React.useMemo(() => ({ serverId, sessionId: 'bot-rc' }), [serverId]);
    const sources = React.useMemo(() => ({
        sessionId: 'bot-rc', serverId, projection: WORK, agentActivity: { entries: [], subagents: [] },
        managedRuns: { phase: 'loaded', refreshFailed: false, retry: () => {} },
    }) as unknown as SessionWorkSources, [serverId]);
    const done = React.useMemo(() => doneWithoutAsking(serverId, true), [serverId]);
    const allDone = React.useMemo(() => doneWithoutAsking(serverId, false), [serverId]);
    if (!seeded) return null;
    return (
        <SessionWorkSourcesProvider value={sources}>
            <View style={[styles.page, { width: phone ? 390 : 720 }]}>
                <ScrollView contentContainerStyle={styles.content}>
                    <SessionOverviewGroups address={address} session={sessions[0]!} summary={summary} demanded={false} testID="specimen-overview" />
                    <OverviewGroup testID="specimen-repeats" title={t('sessionCompanion.overview.didntWork')}>
                        {REPEATS.map(([item, repeat]) => <OverviewRowCard key={item.key}><InboxWorkItemRow item={item} workflowServerId={serverId} repeat={repeat} placeInHeader presentation="popover"
                            spansHomes={false} identityDisplay="none" navigate={() => {}} settle={NOTHING} setReminder={NOTHING} /></OverviewRowCard>)}
                    </OverviewGroup>
                    <AllowedActionsGroup actions={done} namesConversation testID="specimen-done" />
                    <AllowedActionsGroup actions={allDone} testID="specimen-done-all" />
                    <AllowedActionsGroup actions={NOT_READ} testID="specimen-done-not-read" />
                </ScrollView>
            </View>
        </SessionWorkSourcesProvider>
    );
}

const styles = StyleSheet.create(theme => ({
    page: { backgroundColor: theme.colors.surface.base },
    // As in Overview's own page.
    content: { paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx - HAPPIER_WIDGET_FRAME_METRICS.plainInsetPx },
}));
