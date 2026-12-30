import * as React from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { SessionWorkBoard } from '@/components/sessions/work/SessionWorkBoard';
import { SessionWorkOverview } from '@/components/sessions/work/SessionWorkOverview';
import { SessionWorkTimelineContent } from '@/components/sessions/work/SessionWorkTimeline';
import type { SessionWorkTimelineHistory } from '@/sync/domains/session/listing/workTimelineHistory';
import { filterWorkProjection, type WorkPieceSource } from '@/components/sessions/work/workPieces';
import { WorkPieceSection } from '@/components/sessions/work/WorkPieceRow';
import { SessionWorkMapView } from '@/components/sessions/work/SessionWorkMapView';
import { projectSessionWorkMap } from '@/components/sessions/work/workMapProducer';
import { useWorkShow } from '@/components/sessions/work/WorkShowFilter';
import { SessionWorkSourcesProvider, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { projectWork, type WorkProjection } from '@/components/sessions/work/workProjection';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { NO_SESSION_AGENT_ACTIVITY_ATTENTION, type AgentActivityEntry } from '@/sync/domains/session/agentActivity';

/**
 * Dev-only specimen of the views of a Session's work, drawn from the real projection: beside the chat and over a
 * page's width, for a job of a few agents and for one of forty. Fixture facts only; no RPC, store or send.
 */

const NOW = Date.now();
const noop = () => {};

type Fixture = readonly [title: string, agentId: string, status: AgentActivityEntry['status'], minutes: number, detail?: string];

const FEW: readonly Fixture[] = [
    ['Page', 'claude', 'running', 26, 'Tries it on a small phone'],
    ['Checkout', 'claude', 'waiting', 41, 'What happens with the rest when somebody doesn’t use a whole card?'],
    ['Email', 'codex', 'running', 12, 'The letter with the code in it'],
    ['Codes', 'codex', 'blocked', 33, 'Waits for Checkout'],
    ['Last year’s orders', 'claude', 'succeeded', 9, 'Most presents cost €25 or €50'],
    ['Old mail programs', 'codex', 'failed', 18, 'Ended without a result'],
];
const PLACES = ['Page', 'Checkout', 'Email', 'Codes', 'Orders', 'Search', 'Account', 'Help'];
const JOBS = ['texts in French', 'texts in Dutch', 'pictures for phones', 'prices with tax', 'old links that still arrive here'];
const STATES: readonly AgentActivityEntry['status'][] = ['running', 'succeeded', 'running', 'blocked', 'succeeded', 'succeeded', 'waiting', 'queued', 'succeeded', 'failed'];
const MANY: readonly Fixture[] = PLACES.flatMap((place, p) => JOBS.map((job, j): Fixture => [
    `${place}: ${job}`, (p + j) % 3 === 0 ? 'codex' : 'claude', STATES[(p * JOBS.length + j) % STATES.length]!, 3 + p * 5 + j,
]));

/** Sessions carry their Agent; a waiting or failed one is work inside the lead's own Session. */
const TURNS: Partial<Record<AgentActivityEntry['status'], 'in_progress' | 'completed' | 'needs_you'>> = { running: 'in_progress', succeeded: 'completed', waiting: 'needs_you' };

function project(fixtures: readonly Fixture[], pieceSources?: readonly WorkPieceSource[]): WorkProjection {
    const rows = fixtures.map(([title, agentId, status, minutes, detail], index) => ({ id: `work-${index}`, title, agentId, status, at: NOW - minutes * 60_000, detail }));
    return projectWork({
        sessionId: 'lead', pieceSources, workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        reportSessions: rows.flatMap(({ id, title, agentId, status, at, detail }) => {
            const turn = TURNS[status];
            return turn ? [{
                sessionId: id, createdAt: at, managerSessionId: 'lead', title, agentId, facts: detail ? [detail] : [], atMs: at, stalled: false, archived: false,
                statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
                    id, active: true, activeAt: at,
                    ...(turn === 'needs_you'
                        ? { latestTurnStatus: undefined, updatedAt: at, hasPendingPermissionRequests: true, pendingRequestObservedAt: at }
                        : { latestTurnStatus: turn, latestTurnStatusObservedAt: at }),
                }), NOW),
            }] : [];
        }),
        agentEntries: rows.filter(row => !TURNS[row.status]).map(({ id, title, status, at, detail }) => ({
            id, kind: 'subagent', status, title, metaDetail: detail ?? null, startedAtMs: at, endedAtMs: status === 'failed' ? NOW - 60_000 : null,
            provenance: 'local', detailState: 'loaded', parentId: null, runId: null, sidechainId: null, subagentId: id,
            attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION,
        })),
        describeAgentStatus: entry => ({ blocked: 'Waiting', queued: 'Queued', failed: 'Failed' } as Record<string, string>)[entry.status] ?? entry.status,
        describeProgress: ({ completed, total }) => `${completed} of ${total}`,
    });
}
const few = project(FEW);
const many = project(MANY);

/** A job of saved Tasks: four agents on them (one on several, one that asks), and one that only reads. */
const TASKS = ['The total jumps after a refresh', 'Save for later empties it', 'The house number is cut off', 'Austria is missing', 'Asks for the phone number twice',
    'Enter sends the order too early', 'Sold-out pieces come first', 'Back loses the filter', 'Search closes the keyboard', 'The invoice has no tax number',
    'Pictures load twice', 'The shelf jumps on a phone', 'Delivery on a holiday', 'A gift card pays shipping', 'Prices without a space'];
const TASK_STATES = ['started', 'started', 'started', 'ready_for_review', 'unstarted', 'started', 'unstarted', 'completed', 'completed', 'completed', 'completed', 'canceled', 'unstarted', 'completed', 'unstarted'] as const;
const TASK_WORKERS: Partial<Record<number, readonly string[]>> = { 0: ['work-0', 'work-3'], 1: ['work-1'], 2: ['work-2'], 3: ['work-3'], 5: ['work-0'], 7: ['work-4'], 8: ['work-4'] };
const tasks = project(FEW, TASKS.map((title, index): WorkPieceSource => ({
    ref: { kind: 'task', ownerAccountId: 'nora', taskId: `task-${index}` }, title, href: '/dev/work-sections',
    classification: { state: TASK_STATES[index], readiness: { ready: index % 2 === 0 } },
    workerKeys: (TASK_WORKERS[index] ?? []).flatMap(id => [`session:${id}`, `agent:${id}`]),
})));

const styles = StyleSheet.create(theme => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.inset },
    content: { gap: theme.space.s24, padding: theme.space.s24, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start' },
    phone: { padding: 0 },
    pane: { gap: theme.space.s16, width: 390, maxWidth: '100%', backgroundColor: theme.colors.surface.base, paddingHorizontal: HAPPIER_WORK_PANE_METRICS.contentInsetPx, paddingVertical: theme.space.s16 },
    row: { flexDirection: 'row', paddingBottom: theme.space.s12 },
    pageInset: { paddingHorizontal: theme.space.s24 },
    page: { width: '100%', backgroundColor: theme.colors.surface.base, paddingVertical: theme.space.s16 },
}));

const lead = { key: 'session:lead', title: 'Gift cards', agentId: 'claude', startedAtMs: NOW - 50 * 60_000 };

/** What the Home records of the same few agents: a message, a person's note, another model and two that came back. */
const at = (minutes: number) => NOW - minutes * 60_000;
const member = (sessionId: string, minutes: number, agentId: string, endedAt: number | null = null, models: readonly (readonly [string, number])[] = []) => ({
    sessionId, starterSessionId: sessionId === 'lead' ? null : 'lead', startedAt: at(minutes), endedAt,
    turns: [{ turnId: `${sessionId}-1`, agentId, initiator: null, status: 'completed' as const, startedAt: at(minutes), endedAt }],
    models: models.map(([modelId, observed]) => ({ modelId, agentId, observedAt: at(observed) })),
});
const message = (sender: string, recipient: string, minutes: number, returned = false) => ({
    kind: 'delivered' as const, senderSessionId: sender, recipient: { sessionId: recipient, messageId: `${sender}-${minutes}`, seq: minutes }, observedAt: at(minutes), returned,
});
const told = { serverId: null, onRetry: noop, history: { kind: 'ready', pages: [{
    nextCursor: null,
    members: [member('lead', 50, 'claude'), member('work-1', 41, 'claude', null, [['claude-sonnet-5', 40], ['claude-opus-5', 28]]), member('work-0', 26, 'claude'), member('work-2', 24, 'codex'), member('work-4', 39, 'claude', at(9))],
    exchanges: [message('work-1', 'work-2', 19), message('work-4', 'lead', 9, true), { kind: 'withheld' as const, sessionId: 'work-0' }],
    personInputs: [{ locator: { sessionId: 'work-0', messageId: 'person-1', seq: 4 }, at: at(15) }],
}] } satisfies SessionWorkTimelineHistory };
const older = { serverId: null, onRetry: noop, history: { kind: 'older_home' } as const };

/** The same job of Tasks as a Board, a List and a Map, for one choice of Show. */
function WorkPiecesSpecimen(props: Readonly<{ phone: boolean }>) {
    const { show, filter } = useWorkShow(tasks, null, 'lead');
    const shown = filterWorkProjection(tasks, show);
    const map = projectSessionWorkMap({ managerSessionId: 'lead', leadTitle: lead.title, leadAgentId: lead.agentId, projection: shown });
    // Only the projection is read here.
    const sources = { sessionId: 'lead', serverId: null, projection: tasks } as unknown as SessionWorkSources;
    return (
        <SessionWorkSourcesProvider value={sources}>
            <ScrollView style={styles.root} contentContainerStyle={[styles.content, props.phone ? styles.phone : null]}>
                {props.phone ? null : <View style={[styles.page, styles.pageInset]}><View style={styles.row}>{filter}</View><SessionWorkOverview projection={tasks} size="page" onOpenItem={noop} /><SessionWorkBoard projection={tasks} show={show} layout="columns" onOpenItem={noop} /></View>}
                <View style={styles.pane}>{props.phone ? <View style={styles.row}>{filter}</View> : null}<SessionWorkOverview projection={tasks} size="pane" onOpenItem={noop} /><SessionWorkBoard projection={tasks} show={show} layout={props.phone ? 'tabs' : 'stacked'} onOpenItem={noop} /></View>
                <View style={styles.pane}><WorkPieceSection projection={tasks} onOpenItem={noop} /></View>
                <View style={styles.pane}><SessionWorkMapView map={map} projection={shown} showFacts={false} testIDPrefix="specimen-map" onOpenItem={noop} /></View>
            </ScrollView>
        </SessionWorkSourcesProvider>
    );
}

export function WorkViewsSpecimen(props: Readonly<{ timeline?: boolean; pieces?: boolean }>) {
    const phone = useWindowDimensions().width < 700;
    if (props.pieces) return <WorkPiecesSpecimen phone={phone} />;
    if (props.timeline) return (
        <ScrollView style={styles.root} contentContainerStyle={[styles.content, phone ? styles.phone : null]}>
            <View style={styles.pane}><SessionWorkTimelineContent {...told} lead={lead} live projection={few} size={phone ? 'phone' : 'pane'} onOpenItem={noop} /></View>
            <View style={styles.pane}><SessionWorkTimelineContent {...older} lead={lead} live projection={many} size={phone ? 'phone' : 'pane'} onOpenItem={noop} /></View>
            {phone ? null : <View style={[styles.page, styles.pageInset]}><SessionWorkTimelineContent {...told} lead={lead} live={false} projection={few} size="page" onOpenItem={noop} /></View>}
        </ScrollView>
    );
    return (
        <ScrollView style={styles.root} contentContainerStyle={[styles.content, phone ? styles.phone : null]}>
            {phone ? null : <View style={[styles.page, styles.pageInset]}><SessionWorkOverview projection={many} size="page" onOpenItem={noop} /><SessionWorkBoard projection={many} layout="columns" onOpenItem={noop} /></View>}
            <View style={styles.pane}><SessionWorkBoard projection={few} layout="stacked" onOpenItem={noop} /></View>
            <View style={styles.pane}><SessionWorkOverview projection={many} size="pane" onOpenItem={noop} /><SessionWorkBoard projection={many} layout="stacked" onOpenItem={noop} /></View>
        </ScrollView>
    );
}
