import * as React from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { SessionWorkBoard, WorkAskingCauses } from '@/components/sessions/work/SessionWorkBoard';
import { SessionWorkOverview } from '@/components/sessions/work/SessionWorkOverview';
import { SessionWorkTimelineContent } from '@/components/sessions/work/SessionWorkTimeline';
import type { SessionWorkTimelineHistory } from '@/sync/domains/session/listing/workTimelineHistory';
import { filterWorkProjection, type WorkPieceSource } from '@/components/sessions/work/workPieces';
import { Text } from '@/components/ui/text/Text';
import { WorkPieceSection } from '@/components/sessions/work/WorkPieceRow';
import { SessionWorkMapView } from '@/components/sessions/work/SessionWorkMapView';
import { projectSessionWorkMap } from '@/components/sessions/work/workMapProducer';
import { WorkSelectionProvider } from '@/components/sessions/work/workSelection';
import { useWorkShow } from '@/components/sessions/work/WorkShowFilter';
import { SessionWorkSourcesProvider, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { projectWork, type WorkManagedRunSource, type WorkProjection } from '@/components/sessions/work/workProjection';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { NO_SESSION_AGENT_ACTIVITY_ATTENTION, type AgentActivityEntry } from '@/sync/domains/session/agentActivity';

/**
 * Dev-only specimen of the views of a Session's work, drawn from the real projection: beside the chat and over a
 * page's width, for a job of a few agents and for one of forty. Fixture facts only; no RPC, store or send.
 */

const NOW = Date.now();
const noop = () => {};

export type Fixture = readonly [title: string, agentId: string, status: AgentActivityEntry['status'], minutes: number, detail?: string];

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

/** A helper that one refused key stopped, with every other one of it. */
const KEY_REFUSED = 'key-refused';
/** A helper whose Agent isn't signed in on its computer. */
const SIGNED_OUT = 'signed-out';
/** One helper that asks for everything it has. */
const PRICES_ASKED = 'Should sale prices be rounded to whole euros?';

export function project(fixtures: readonly Fixture[], pieceSources?: readonly WorkPieceSource[], managerOf: (index: number) => string = () => 'lead', managedRuns: readonly WorkManagedRunSource[] = []): WorkProjection {
    const rows = fixtures.map(([title, agentId, status, minutes, detail], index) => ({ id: `work-${index}`, title, agentId, status, at: NOW - minutes * 60_000, detail, managerSessionId: managerOf(index) }));
    return projectWork({
        sessionId: 'lead', serverId: 'specimen-work-home', accountId: 'nora', pieceSources, workflowHeadlineRuns: [], managedRuns, ownTriggerRunIds: new Set(),
        reportSessions: rows.flatMap(({ id, title, agentId, status, at, detail, managerSessionId }) => {
            const signedOut = detail === SIGNED_OUT;
            const refused = detail === KEY_REFUSED || signedOut;
            const turn = refused ? 'failed' as const : TURNS[status];
            return turn ? [{
                sessionId: id, createdAt: at, managerSessionId, title, agentId, facts: [], ...(detail && !refused ? { activity: detail } : {}), atMs: at, stalled: false, archived: false,
                statusFacts: { ...readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
                    id, active: true, activeAt: at,
                    ...(turn === 'needs_you'
                        ? { latestTurnStatus: undefined, updatedAt: at, hasPendingPermissionRequests: true, pendingRequestObservedAt: at }
                        : { latestTurnStatus: turn, latestTurnStatusObservedAt: at }),
                    ...(refused ? { viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }) } : {}),
                }), NOW), ...(detail === PRICES_ASKED ? { currentRequestRef: { kind: 'question' as const, requestId: id }, currentRequest: { id, kind: 'user_action' as const, tool: 'AskUserQuestion', createdAt: at,
                    arguments: { questions: [{ id: 'rounding', selection: 'single', required: true, question: detail, options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }] } } } : {}) },
                ...(signedOut ? { machineId: 'specimen-mini', failureIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'auth_error', occurredAt: at, code: 'provider_endpoint_auth_required', agentId } }
                    : refused ? { failureIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'team_credential', occurredAt: at, code: 'team_credential',
                    teamCredential: { v: 1, reasonCode: 'source_unavailable', resourceId: 'shop-key' } } } : {}),
            }] : [];
        }),
        agentEntries: rows.filter(row => !TURNS[row.status] && row.detail !== KEY_REFUSED && row.detail !== SIGNED_OUT).map(({ id, title, status, at, detail }) => ({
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
/** Three helpers that lead agents of their own: more at work than one column shows, nobody who waits for you. */
const CREWS = ['Payments', 'Shipping', 'Search'];
const crews = project([...CREWS.map((title, c): Fixture => [title, 'claude', 'running', 62 - c]), ...Array.from({ length: 48 }, (_, i): Fixture =>
    [`${CREWS[i % 3]}: ${JOBS[i % JOBS.length]} ${i + 1}`, i % 2 ? 'codex' : 'claude', i % 4 === 3 ? 'succeeded' : 'running', 4 + i])],
undefined, index => index < 3 ? 'lead' : `work-${(index - 3) % 3}`);

/** A job of saved Tasks: four agents on them (one on several, one that asks), and one that only reads. */
const TASKS = ['The total jumps after a refresh', 'Save for later empties it', 'The house number is cut off', 'Austria is missing', 'Asks for the phone number twice',
    'Enter sends the order too early', 'Sold-out pieces come first', 'Back loses the filter', 'Search closes the keyboard', 'The invoice has no tax number',
    'Pictures load twice', 'The shelf jumps on a phone', 'Delivery on a holiday', 'A gift card pays shipping', 'Prices without a space'];
const TASK_STATES = ['started', 'started', 'started', 'ready_for_review', 'unstarted', 'started', 'unstarted', 'completed', 'completed', 'completed', 'completed', 'canceled', 'unstarted', 'completed', 'unstarted'] as const;
const TASK_WORKERS: Partial<Record<number, readonly string[]>> = { 0: ['work-0', 'work-3'], 1: ['work-1'], 2: ['work-2'], 3: ['work-3'], 5: ['work-0'], 7: ['work-4'], 8: ['work-4'] };
const tasks = project(FEW, TASKS.map((title, index): WorkPieceSource => ({
    ref: { kind: 'task', ownerAccountId: 'nora', taskId: `task-${index}` }, title, href: '/dev/work-sections',
    classification: { state: TASK_STATES[index], readiness: index % 2 === 0 ? { ready: true } : { ready: false, reason: 'task_terminal' } },
    workerKeys: (TASK_WORKERS[index] ?? []).flatMap(id => [`session:${id}`, `agent:${id}`]),
})));

/** The same shop as a job of 64 screens in seven parts, with an agent on each that somebody has begun (lab s=7, Code). */
const SCREENS: readonly (readonly [part: string, names: readonly string[], done: number, back: number, working: number])[] = [
    ['Shared', ['Button', 'Menu', 'Card', 'Form', 'Table', 'Dialog'], 3, 0, 3],
    ['Account', ['Sign in', 'Profile', 'Addresses', 'Notifications', 'Password', 'Payment cards', 'Sign up', 'Welcome', 'Language', 'Close the account'], 2, 1, 3],
    ['Checkout', ['Cart', 'Empty cart', 'Delivery', 'Payment', 'Vouchers', 'Address', 'Summary', 'Thank you', 'Card refused', 'Pick up'], 1, 1, 3],
    ['Orders', ['Order again', 'Reviews', 'Order', 'Returns', 'All orders', 'Invoice', 'Track a parcel', 'Cancel', 'Refund', 'Gift note'], 0, 2, 2],
    ['Search', ['Search results', 'Filters', 'No results', 'Suggestions', 'Recent', 'Sort', 'By colour', 'By price', 'On a phone'], 1, 2, 4],
    ['Products', ['Product', 'Pictures', 'Sizes', 'Reviews of others', 'Sold out', 'Compare', 'Bundles', 'Care', 'Shelf', 'Video', 'New in'], 1, 0, 10],
    ['Admin', ['Stock', 'Prices', 'People', 'Reports', 'Opening hours', 'Labels', 'Taxes', 'Exports'], 0, 0, 0],
];
const SCREEN_WORK = SCREENS.flatMap(([part, names, done, back, working]) => names.map((title, index) => ({ part, title,
    state: index < done ? 'completed' as const : index < done + back ? 'ready_for_review' as const : index < done + back + working ? 'started' as const : 'unstarted' as const })));
const DOING = ['Moves it to the new buttons', 'Tries it on a small phone', 'Reads what the old one did', 'Runs the tests'];
const BEGUN = SCREEN_WORK.filter(({ state }) => state !== 'unstarted');
/** Five of the products failed the same way (lab s=7, `same`). */
const REFUSED = new Set(BEGUN.flatMap(({ part, state }, index) => part === 'Products' && state === 'started' ? [index] : []).slice(-5));
const screensAnywhere = project([
    ...BEGUN.map(({ title, state }, index): Fixture => [title, index % 3 ? 'claude' : 'codex',
        REFUSED.has(index) ? 'failed' : state === 'started' ? 'running' : 'succeeded', 2 + index % 21, REFUSED.has(index) ? KEY_REFUSED : state === 'started' ? DOING[index % DOING.length] : undefined]),
    ...Array.from({ length: 36 }, (_, index): Fixture => [`Second look ${index + 1}`, index % 2 ? 'codex' : 'claude', index < 9 ? 'running' : 'succeeded', 3 + index]),
], SCREEN_WORK.map((screen, index): WorkPieceSource => { const { part, title, state } = screen; return {
    ref: { kind: 'task', ownerAccountId: 'nora', taskId: `screen-${index}` }, title, href: '/dev/work-sections', phase: { key: part, title: part },
    classification: { state, readiness: { ready: false, reason: 'blocker_not_terminal' } }, ...(state === 'unstarted' ? { blockedBy: [{ ownerAccountId: 'nora', taskId: 'screen-3' }] } : { workerKeys: [`session:work-${BEGUN.indexOf(screen)}`] }),
}; }));

/** The same screens where eight wait for one sign-in, four for one answer, seven for one full computer and five were refused by one key (lab s=7, `repair`). */
const ASKED = new Set(SCREEN_WORK.flatMap(({ state }, index) => state === 'unstarted' ? [index] : []).slice(0, 12));
const NO_ROOM = new Set(SCREEN_WORK.flatMap(({ state }, index) => state === 'unstarted' ? [index] : []).slice(12, 19));
const WITHOUT_FORM = SCREEN_WORK.flatMap(({ state }, index) => state === 'unstarted' ? [index] : []).slice(19);
const waits = project([...BEGUN.map(({ title, state }, index): Fixture => [title, index % 3 ? 'claude' : 'codex',
    REFUSED.has(index) ? 'failed' : state === 'started' ? 'running' : 'succeeded', 2 + index % 21, REFUSED.has(index) ? KEY_REFUSED : state === 'started' ? DOING[index % DOING.length] : undefined]),
['Prices', 'claude', 'waiting', 4, PRICES_ASKED], ['Pictures', 'claude', 'failed', 6, SIGNED_OUT], ...WITHOUT_FORM.map((index): Fixture => [SCREEN_WORK[index]!.title, 'claude', 'succeeded', 5])], SCREEN_WORK.map((screen, index): WorkPieceSource => ({
    ref: { kind: 'task', ownerAccountId: 'nora', taskId: `screen-${index}` }, title: screen.title, href: '/dev/work-sections', phase: { key: screen.part, title: screen.part },
    classification: { state: screen.state === 'unstarted' ? 'started' : screen.state, readiness: { ready: false, reason: 'blocker_not_terminal' } },
    ...(NO_ROOM.has(index) ? { workerRunId: `screen-run-${index}` } : ASKED.has(index) ? { workerKeys: [`session:work-${BEGUN.length + ([...ASKED].indexOf(index) < 8 ? 1 : 0)}`] }
        : screen.state === 'unstarted' ? { blockedBy: [{ ownerAccountId: 'nora', taskId: 'screen-3' }], workerKeys: [`session:work-${BEGUN.length + 2 + WITHOUT_FORM.indexOf(index)}`] } : { workerKeys: [`session:work-${BEGUN.indexOf(screen)}`] }),
})), undefined, [...NO_ROOM].map(index => ({ title: SCREEN_WORK[index]!.title, word: 'Waits for Workshop Mini', machineName: 'Workshop Mini',
    run: createWorkflowRunSummaryFixture({ id: `screen-run-${index}`, state: 'running', startWaitReason: 'machine_start_capacity', machineId: 'specimen-mini', origin: { kind: 'direct', originSessionId: 'lead' } }) })));

/** Three parts of them where each piece counts its steps: two came from finished Runs, so the time still to go is known, and one is a Run at its third step (lab s=7, `c3`). */
const COUNTED_DOING = ['Moving it', 'Testing it now', 'Reading it now'];
const COUNTED = SCREEN_WORK.filter(({ part }) => part === 'Shared' || part === 'Account' || part === 'Checkout');
const COUNTED_RUNS = [[10, 6, 4], [7, 1, 4], [5, null, 2]] as const;
const countedRunOf = ({ title }: (typeof COUNTED)[number]) => ['Button', 'Sign in', 'Dialog'].indexOf(title);
const COUNTED_BEGUN = COUNTED.filter(screen => screen.state !== 'unstarted' && countedRunOf(screen) < 0);
const countedAnywhere = project(COUNTED_BEGUN.map(({ title, state }, index): Fixture => [title, index % 3 ? 'claude' : 'codex', state === 'started' ? 'running' : 'succeeded', 2 + index,
    state === 'started' ? COUNTED_DOING[index % 3] : undefined]), COUNTED.map((screen, index): WorkPieceSource => {
    const run = countedRunOf(screen);
    const worker = COUNTED_BEGUN.indexOf(screen);
    return {
        ref: { kind: 'task', ownerAccountId: 'nora', taskId: `counted-${index}` }, title: screen.title, href: '/dev/work-sections', phase: { key: screen.part, title: screen.part },
        classification: { state: screen.state, readiness: { ready: false, reason: 'blocker_not_terminal' } },
        ...(screen.state === 'unstarted' ? { blockedBy: [{ ownerAccountId: 'nora', taskId: 'counted-3' }] }
            : run >= 0 ? { workerRunId: `counted-run-${run}` } : { workerKeys: [`session:work-${worker}`] }),
        ...(run < 0 && screen.state !== 'unstarted' ? { taskSteps: { completed: screen.state === 'completed' ? 3 : screen.state === 'ready_for_review' ? 2 : worker % 3, total: 3, children: [] } } : {}),
    };
}), undefined, COUNTED_RUNS.map(([from, until, completed], index) => ({ title: ['Button', 'Sign in', 'Dialog'][index]!, word: until === null ? 'Working' : 'Done',
    run: createWorkflowRunSummaryFixture({ id: `counted-run-${index}`, state: until === null ? 'running' : 'succeeded', stepProgress: { completed, total: 4 }, origin: { kind: 'direct', originSessionId: 'lead' },
        createdAt: new Date(NOW - from * 60_000).toISOString(), finishedAt: until === null ? null : new Date(NOW - until * 60_000).toISOString() }) })));

/** Where they work (lab: its strip of computers over the Board). */
const COMPUTERS = { 'specimen-laptop': ['Nora’s laptop', 'darwin'], 'specimen-shop': ['Shop computer', 'linux'], 'specimen-mini': ['Workshop Mini', 'darwin'] } as const;
const COMPUTER_IDS = Object.keys(COMPUTERS);
const HOME = 'specimen-work-home';
export const screens: WorkProjection = { ...screensAnywhere, sessions: screensAnywhere.sessions.map((item, index) => ({ ...item, machineId: COMPUTER_IDS[index % 5 === 0 ? 0 : index % 5 < 3 ? 1 : 2]! })) };
export const HOME_BINDING = { scope: { serverId: HOME, accountId: 'nora' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };

/** The strip reads its computers' names from the store, as in the App. */
export function useComputerNames(): void {
    React.useLayoutEffect(() => storage.getState().applyMachines(Object.entries(COMPUTERS).map(([id, [displayName, platform]]) =>
        createMachineFixture({ id, metadata: createMachineMetadataFixture({ host: id, displayName, platform }) })), true, { sourceServerId: HOME }), []);
}

const styles = StyleSheet.create(theme => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.inset },
    content: { gap: theme.space.s24, padding: theme.space.s24, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start' },
    phone: { padding: 0 },
    // The edges SessionWorkView gives its Board: 20 in a pane, 16 on a phone.
    board: { gap: 18, marginHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx - theme.space.s16 },
    flow: { paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx },
    phoneEdge: { paddingHorizontal: theme.space.s16 - HAPPIER_WORK_PANE_METRICS.rowInsetPx },
    pane: { gap: theme.space.s16, width: 390, maxWidth: '100%', backgroundColor: theme.colors.surface.base, paddingHorizontal: HAPPIER_WORK_PANE_METRICS.contentInsetPx, paddingVertical: theme.space.s16 },
    count: { flex: 1, color: theme.colors.text.secondary },
    row: { flexDirection: 'row', alignItems: 'center', paddingBottom: theme.space.s12 },
    pageInset: { paddingHorizontal: theme.space.s24 },
    page: { width: '100%', gap: theme.space.s16, backgroundColor: theme.colors.surface.base, paddingVertical: theme.space.s16 },
}));

const lead = { key: 'session:lead', title: 'Gift cards', agentId: 'claude', startedAtMs: NOW - 50 * 60_000 };

/** What the Home records of the same few agents: a message, a person's note, another model and two that came back. */
const at = (minutes: number) => NOW - minutes * 60_000;
const member = (sessionId: string, minutes: number, agentId: string, endedAt: number | null = null, models: readonly (readonly [string, number])[] = []) => ({
    sessionId, starterSessionId: sessionId === 'lead' ? null : 'lead', startedAt: at(minutes), endedAt,
    turns: [{ turnId: `${sessionId}-1`, agentId, initiator: null, status: 'completed' as const, startedAt: at(minutes), endedAt }],
    models: models.map(([modelId, observed]) => ({ modelId, agentId, observedAt: at(observed) })),
});
const message = (sender: string, recipient: string, minutes: number, returned = false, messageKind?: 'ask' | 'answer' | 'report') => ({
    kind: 'delivered' as const, senderSessionId: sender, recipient: { sessionId: recipient, messageId: `${sender}-${minutes}`, seq: minutes }, observedAt: at(minutes), returned, ...(messageKind ? { messageKind } : {}),
});
const told = { serverId: null, onRetry: noop, history: { kind: 'ready', pages: [{
    nextCursor: null,
    members: [member('lead', 50, 'claude'), member('work-1', 41, 'claude', null, [['claude-sonnet-5', 40], ['claude-opus-5', 28]]), member('work-0', 26, 'claude'), member('work-2', 24, 'codex'), member('work-4', 39, 'claude', at(9))],
    exchanges: [message('work-1', 'lead', 30, false, 'report'), message('work-1', 'work-2', 23, false, 'ask'), message('work-2', 'work-1', 21, false, 'answer'), message('work-1', 'work-2', 19), message('work-4', 'lead', 9, true), { kind: 'withheld' as const, sessionId: 'work-0' }],
    personInputs: [{ locator: { sessionId: 'work-0', messageId: 'person-1', seq: 4 }, at: at(15) }],
}] } satisfies SessionWorkTimelineHistory };
/** Everybody on the 64 screens, begun one after the other. */
const crowd = { serverId: null, onRetry: noop, history: { kind: 'ready', pages: [{
    nextCursor: null, exchanges: [], personInputs: [],
    members: [member('lead', 50, 'claude'), ...screens.sessions.map(({ open }, index) => member(open.kind === 'session' ? open.sessionId : '', 48 - index * 0.3, index % 3 ? 'claude' : 'codex',
        BEGUN[index]?.state === 'started' ? null : at(8 - index * 0.05)))],
}] } satisfies SessionWorkTimelineHistory };
const older = { serverId: null, onRetry: noop, history: { kind: 'older_home' } as const };

/** The same job of Tasks as a Board, a List and a Map, for one choice of Show. */
function WorkPiecesSpecimen(props: Readonly<{ phone: boolean; job?: WorkProjection; /** The same numbers once more with new work held. */ paused?: boolean }>) {
    const { job = tasks } = props;
    const { show, filter, count } = useWorkShow(job, null, 'lead');
    const shown = filterWorkProjection(job, show);
    const map = projectSessionWorkMap({ managerSessionId: 'lead', leadTitle: lead.title, leadAgentId: lead.agentId, projection: shown });
    // Only the projection is read here.
    useComputerNames();
    const sources = { sessionId: 'lead', serverId: HOME, projection: job, operationBinding: HOME_BINDING } as unknown as SessionWorkSources;
    return (
        <SessionWorkSourcesProvider value={sources}><WorkSelectionProvider checksAtRest rowKeys={new Set(job.pieces.map(({ key }) => key))}>
            <ScrollView style={styles.root} contentContainerStyle={[styles.content, props.phone ? styles.phone : null]}>
                {props.phone ? null : <View style={[styles.page, styles.pageInset]}><View style={styles.row}>{filter}</View><SessionWorkOverview projection={job} size="page" onOpenItem={noop} /><SessionWorkBoard projection={job} show={show} layout="columns" onOpenItem={noop} /></View>}
                <View style={[styles.pane, props.phone ? styles.phoneEdge : null]}>{props.phone ? <View style={styles.row}><Text variant="body" style={styles.count}>{count}</Text>{filter}</View> : null}<View style={styles.board}><SessionWorkOverview projection={job} size="pane" onOpenItem={noop} asking={props.phone ? <WorkAskingCauses projection={job} onOpenItem={noop} /> : undefined} /><SessionWorkBoard projection={job} show={show} layout={props.phone ? 'tabs' : 'stacked'} onOpenItem={noop} /></View></View>
                <View style={[styles.pane, props.phone ? styles.phoneEdge : null]}><WorkPieceSection projection={job} onOpenItem={noop} /></View>
                {props.paused ? <View style={[styles.pane, props.phone ? styles.phoneEdge : null]}><View style={styles.board}><SessionWorkOverview projection={job} size="pane" pauseLabel={t('stepIn.newPaused', { count: 9 })} onOpenItem={noop} /></View></View> : null}
                <View style={[styles.pane, props.phone ? styles.phoneEdge : null]}><View style={props.phone ? styles.flow : null}><SessionWorkMapView map={map} projection={shown} showFacts={false} testIDPrefix="specimen-map" onOpenItem={noop} /></View></View>
            </ScrollView>
        </WorkSelectionProvider></SessionWorkSourcesProvider>
    );
}

/** Each of them on a computer, as above. */
const counted: WorkProjection = { ...countedAnywhere, sessions: countedAnywhere.sessions.map((item, index) => ({ ...item, machineId: COMPUTER_IDS[index % 3]! })) };

/** The same screens under three who lead agents of their own (lab s=7, Map). */
const LEADS = ['Screens', 'Tests', 'Review'];
const mapped = project([...LEADS.map((title, index): Fixture => [title, index === 1 ? 'codex' : 'claude', 'running', 60]),
    ...BEGUN.map(({ title, state }, index): Fixture => [title, 'claude', state === 'started' ? 'running' : 'succeeded', 2 + index % 21, state === 'started' ? DOING[index % DOING.length] : undefined]),
    ...Array.from({ length: 30 }, (_, index): Fixture => [`Second look ${index + 1}`, index % 2 ? 'codex' : 'claude', index < 9 ? 'running' : index === 12 ? 'waiting' : 'succeeded', 3 + index])],
SCREEN_WORK.map((screen, index): WorkPieceSource => ({
    ref: { kind: 'task', ownerAccountId: 'nora', taskId: `screen-${index}` }, title: screen.title, href: '/dev/work-sections', phase: { key: screen.part, title: screen.part },
    classification: { state: screen.state, readiness: { ready: false, reason: 'blocker_not_terminal' } }, ...(screen.state === 'unstarted' ? {} : { workerKeys: [`session:work-${BEGUN.indexOf(screen) + 3}`] }),
})), index => index < 3 ? 'lead' : index < 3 + BEGUN.length ? 'work-0' : index % 3 === 0 ? 'work-2' : 'work-1');

function WorkMapSpecimen(props: Readonly<{ phone: boolean; job: WorkProjection }>) {
    const { show, filter } = useWorkShow(props.job, null, 'lead');
    const shown = filterWorkProjection(props.job, show);
    const map = projectSessionWorkMap({ managerSessionId: 'lead', leadTitle: lead.title, leadAgentId: lead.agentId, projection: shown });
    return <View style={props.phone ? styles.pane : [styles.page, styles.pageInset]}><View style={styles.row}>{filter}</View>
        <SessionWorkMapView map={map} projection={shown} showFacts={!props.phone} agentsOnly={show === 'agents'} testIDPrefix="specimen-grouped-map" onOpenItem={noop} /></View>;
}

export function WorkViewsSpecimen(props: Readonly<{ timeline?: boolean; pieces?: boolean; job?: boolean; map?: boolean; waits?: boolean; steps?: boolean }>) {
    const phone = useWindowDimensions().width < 700;
    if (props.map) return <ScrollView style={styles.root} contentContainerStyle={[styles.content, phone ? styles.phone : null]}>{[mapped, crews, screens].map((job, index) => <WorkMapSpecimen key={index} phone={phone} job={job} />)}</ScrollView>;
    if (props.pieces) return <WorkPiecesSpecimen phone={phone} />;
    if (props.steps) return <WorkPiecesSpecimen phone={phone} job={counted} paused />;
    if (props.waits) return <WorkPiecesSpecimen phone={phone} job={waits} />;
    if (props.job) return <WorkPiecesSpecimen phone={phone} job={screens} />;
    if (props.timeline) return (
        <ScrollView style={styles.root} contentContainerStyle={[styles.content, phone ? styles.phone : null]}>
            <View style={styles.pane}><SessionWorkTimelineContent {...told} lead={lead} live projection={few} size={phone ? 'phone' : 'pane'} onOpenItem={noop} /></View>
            <View style={styles.pane}><SessionWorkTimelineContent {...older} lead={lead} live projection={many} size={phone ? 'phone' : 'pane'} onOpenItem={noop} /></View>
            <View style={styles.pane}><SessionWorkTimelineContent {...crowd} lead={lead} live projection={screens} size={phone ? 'phone' : 'pane'} onOpenItem={noop} /></View>
            {phone ? null : <View style={[styles.page, styles.pageInset]}><SessionWorkTimelineContent {...told} lead={lead} live={false} projection={few} size="page" onOpenItem={noop} /></View>}
        </ScrollView>
    );
    return (
        <ScrollView style={styles.root} contentContainerStyle={[styles.content, phone ? styles.phone : null]}>
            {phone ? null : <View style={[styles.page, styles.pageInset]}><SessionWorkOverview projection={many} size="page" onOpenItem={noop} /><SessionWorkBoard projection={many} layout="columns" onOpenItem={noop} /></View>}
            {phone ? null : <View style={[styles.page, styles.pageInset]}><SessionWorkOverview projection={crews} size="page" onOpenItem={noop} /><SessionWorkBoard projection={crews} layout="columns" onOpenItem={noop} /></View>}
            <View style={[styles.pane, phone ? styles.phoneEdge : null]}><View style={styles.board}><SessionWorkBoard projection={few} layout="stacked" onOpenItem={noop} /></View></View>
            <View style={[styles.pane, phone ? styles.phoneEdge : null]}><View style={styles.board}><SessionWorkOverview projection={many} size="pane" onOpenItem={noop} /><SessionWorkBoard projection={many} layout={phone ? 'tabs' : 'stacked'} onOpenItem={noop} /></View></View>
            <View style={[styles.pane, phone ? styles.phoneEdge : null]}><View style={styles.board}><SessionWorkOverview projection={crews} size="pane" onOpenItem={noop} /><SessionWorkBoard projection={crews} layout={phone ? 'tabs' : 'stacked'} onOpenItem={noop} /></View></View>
        </ScrollView>
    );
}
