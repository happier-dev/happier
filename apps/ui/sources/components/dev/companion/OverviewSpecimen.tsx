import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HAPPIER_WIDGET_FRAME_METRICS } from '@happier-dev/plugin-ui/presentation';

import { workReport, workerSession, useSpecimenServerId } from '@/components/dev/workNeedsYou/WorkNeedsYouSpecimen';
import { useSeededClientSessions } from '@/components/dev/workNeedsYou/useSeededClientSessions';
import { SessionOverviewGroups } from '@/components/sessions/companion/overview/SessionOverviewGroups';
import type { SessionSummaryCardModel } from '@/components/sessions/companion/summary/sessionSummaryProjection';
import { SessionWorkSourcesProvider, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { projectWork } from '@/components/sessions/work/workProjection';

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
    if (!seeded) return null;
    return (
        <SessionWorkSourcesProvider value={sources}>
            <View style={[styles.page, { width: phone ? 390 : 720 }]}>
                <ScrollView contentContainerStyle={styles.content}>
                    <SessionOverviewGroups address={address} session={sessions[0]!} summary={summary} demanded={false} testID="specimen-overview" />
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
