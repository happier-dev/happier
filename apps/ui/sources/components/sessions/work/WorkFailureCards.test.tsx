import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { NO_SESSION_AGENT_ACTIVITY_ATTENTION } from '@/sync/domains/session/agentActivity';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { sync } from '@/sync/sync';
import '@/sync/syncEngine';
import { t } from '@/text';

import { SessionWorkBoard } from './SessionWorkBoard';
import { projectWork } from './workProjection';
import { WorkPieceSection } from './WorkPieceRow';
import type { WorkPieceSource } from './workPieces';
import { useWorkPieceVerbs, type WorkPieceOutcome } from './useWorkPieceVerbs';
import { useWorkSelection, WorkSelectionProvider } from './workSelection';
import { WorkStopsProvider } from './workStops';

const boundary = vi.hoisted(() => ({ goOn: vi.fn(), sent: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// The call that leaves for the Home. Which Sessions are asked, and what their answers become, stay real.
vi.mock('@/components/sessions/actions/sessionActionExecution', () => ({ executeSessionLifecycleAction: vi.fn(), executeSessionAction: boundary.goOn }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(), createFrontDoorActionExecute: () => boundary.sent }));
vi.mock('@/sync/api/session/sessionMessageInvocationApi', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/api/session/sessionMessageInvocationApi')>(), persistSessionEventMessage: vi.fn() }));

const initial = storage.getState();
const binding = { scope: { serverId: 'home', accountId: 'person' }, isCurrent: () => true } as React.ComponentProps<typeof WorkStopsProvider>['binding'];
beforeEach(() => {
    boundary.goOn.mockReset().mockImplementation(async ({ target, context }) => ({ success: await context.operations.resumeSession(target.sessionId) }));
    boundary.sent.mockReset().mockImplementation(async (_action: string, input: { localId: string }) => ({ ok: true, result: { status: 'accepted', localId: input.localId } }));
});
afterEach(() => { storage.setState(initial, true); standardCleanup(); });

const HELPERS = ['cart', 'delivery'];
/** Two Sessions and one background Run that the same refused key stopped, and a Run that failed for its own reason. */
function readWork(turn: string, signedOut = false) {
    const now = Date.now();
    const sessions = HELPERS.map((id): Session => createSessionFixture({
        id, serverId: 'home', manager: { sessionId: 'lead' }, active: true, activeAt: now, latestTurnStatus: 'failed', latestTurnStatusObservedAt: now, latestTurnId: turn,
        viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }),
    }));
    storage.setState({ sessions: Object.fromEntries([createSessionFixture({ id: 'lead', serverId: 'home', active: true }), ...sessions].map(session => [session.id, session])) });
    const teamCredential = { v: 1, reasonCode: 'source_unavailable', resourceId: 'shared-key' } as const;
    const issue = (id: string) => ({ v: 1, scope: 'primary_session', status: 'failed', source: 'team_credential', occurredAt: now, agentTurnId: id, code: 'team_credential', teamCredential } as const);
    const runs = ['payment', 'summary'];
    const projection = projectWork({
        sessionId: 'lead', managedRuns: [], workflowHeadlineRuns: [], ownTriggerRunIds: new Set(), describeAgentStatus: entry => entry.status, describeProgress: () => '',
        reportSessions: sessions.map(session => ({
            sessionId: session.id, createdAt: now, managerSessionId: 'lead', title: session.id, agentId: 'claude', facts: [], atMs: now, stalled: false, archived: false,
            statusFacts: readSessionWorkStatusFacts(session, now), failureIssue: signedOut ? { v: 1, scope: 'primary_session', status: 'failed', source: 'auth_error', occurredAt: now, code: 'provider_endpoint_auth_required', agentId: 'claude' } as const : issue(turn),
        })),
        agentEntries: runs.map(id => ({ id, kind: 'execution_run', status: 'failed', title: id, metaDetail: null, startedAtMs: now, endedAtMs: now, provenance: 'local', detailState: 'loaded',
            parentId: null, runId: id, sidechainId: null, subagentId: id, attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION })),
        readExecutionRunFailure: id => ({ code: id === 'payment' ? 'team_credential' : 'workspace_unavailable', message: id, ...(id === 'payment' ? { runtimeIssueV1: issue('run') } : {}) }),
        pieceSources: [...HELPERS, ...runs].map((id): WorkPieceSource => ({ ref: { kind: 'task', ownerAccountId: 'person', taskId: id }, title: `Screen ${id}`, classification: { state: 'started' },
            ...(runs.includes(id) ? { workerRunId: id } : { workerKeys: [`session:${id}`] }) })),
    });
    const rows = new Map([...projection.sessions, ...projection.backgroundRuns].map(item => [item.key, item.open.kind !== 'session' ? item
        : { ...item, changeAddress: { leadSessionId: 'lead', expectedAccountId: 'person', target: { serverId: 'home', sessionId: item.open.sessionId } } }] as const));
    return { projection, rows };
}

it('shows those that failed for one cause as one card, chooses them together and goes on with those that can', async () => {
    const view = (work: ReturnType<typeof readWork>, list = false) => (
        <WorkStopsProvider sessionId="lead" binding={binding} rows={work.rows}>
            <WorkSelectionProvider rowKeys={new Set(work.projection.pieces.map(({ key }) => key))}>
                {list ? <WorkPieceSection projection={work.projection} onOpenItem={vi.fn()} /> : <SessionWorkBoard projection={work.projection} layout="stacked" onOpenItem={vi.fn()} />}
            </WorkSelectionProvider>
        </WorkStopsProvider>
    );
    const work = readWork('turn-1');
    const screen = await renderScreen(view(work));
    const text = () => screen.getTextContent();
    expect(text()).toContain(t('sessionWork.failedTogether.title', { count: 3 }));
    const cause = work.projection.pieces[0]!.cause!.summary;
    expect(text().split(cause)).toHaveLength(2);
    // They have no cards beside it; what failed for its own reason keeps its card, and the column counts them all.
    expect(work.projection.pieces.map(({ key }) => screen.findByTestId(`session-work-board-card:${key}`) !== null)).toEqual([false, false, false, true]);
    expect(screen.getTextContent(screen.findHostByTestId('session-work-board:column:waiting')!)).toContain('4');

    await pressTestInstanceAsync(screen.findByTestId('session-work-failed-together-choose')!);
    expect(text()).toContain(t('sessionWork.failedTogether.chosen'));

    // A background Run has no way to go on: the card says how many the press reaches.
    expect(text()).toContain(t('stepIn.coverage', { what: t('sessionWork.workflowCapacity.retry'), applies: 2, total: 3 }));
    await pressTestInstanceAsync(screen.findByTestId('session-work-failed-together-retry')!);
    const asked = () => boundary.sent.mock.calls.map(([, input]) => input.sessionId);
    expect(asked()).toEqual(HELPERS);
    expect(screen.findByTestId('session-work-failed-together-retry')).toBeNull();

    // The same failure again is a new one, and a press goes on with it again.
    await screen.update(view(readWork('turn-2')));
    await act(async () => {});
    await pressTestInstanceAsync(screen.findByTestId('session-work-failed-together-retry')!);
    expect(asked()).toEqual([...HELPERS, ...HELPERS]);

    await screen.update(view(readWork('turn-3'), true));
    expect(text()).toContain(t('sessionWork.failedTogether.title', { count: 3 }));
    await screen.unmount();
}, 180_000);

it('lets those that a missing sign-in stopped go on from the card that needs the person', async () => {
    const { projection, rows } = readWork('turn-1', true);
    const screen = await renderScreen(<WorkStopsProvider sessionId="lead" binding={binding} rows={rows}><SessionWorkBoard projection={projection} layout="stacked" onOpenItem={vi.fn()} /></WorkStopsProvider>);
    const card = screen.findHostByTestId('session-work-waiting-together')!;
    expect(screen.getTextContent(screen.findHostByTestId('session-work-board:column:needs_you')!)).toContain(screen.getTextContent(card));
    expect(screen.getTextContent(card)).toContain(t('sessionWork.waitingTogether.pieces', { count: 2, behind: 0 }));
    await pressTestInstanceAsync(screen.findByTestId('session-work-failed-together-retry')!);
    expect(boundary.sent.mock.calls.map(([, input]) => input.sessionId)).toEqual(HELPERS);
    await screen.unmount();
}, 180_000);

it('goes on with failed ones that ended for being idle and that the App holds only by their list names', async () => {
    const work = readWork('turn-1');
    const whole = storage.getState().sessions;
    storage.setState({ sessions: { lead: whole.lead! }, sessionListRowsByServerId: { home: Object.fromEntries(HELPERS.map(id =>
        [id, { ...buildSessionListRenderableFromSession({ ...whole[id]!, active: false }), metadata: { path: '/work', host: 'runner', name: id } }])) } });
    // The read that leaves for the Home.
    let offline = 'delivery';
    const read = vi.spyOn(sync, 'ensureSessionVisibleForMessageRoute').mockImplementation(async id => {
        if (id === offline) throw new Error('connection lost');
        storage.setState(state => ({ sessions: { ...state.sessions, [id]: { ...whole[id]!, active: false } } }));
        return { kind: 'available' } as Awaited<ReturnType<typeof sync.ensureSessionVisibleForMessageRoute>>;
    });
    const screen = await renderScreen(<WorkStopsProvider sessionId="lead" binding={binding} rows={work.rows}>
        <SessionWorkBoard projection={work.projection} layout="stacked" onOpenItem={vi.fn()} />
    </WorkStopsProvider>);
    const press = () => pressTestInstanceAsync(screen.findByTestId('session-work-failed-together-retry')!);
    const asked = () => boundary.sent.mock.calls.map(([, input]) => input.sessionId);
    try {
        await press();
        expect(asked()).toEqual(['cart']);
        expect(screen.findByTestId('session-work-failed-together-note')).not.toBeNull();
        offline = '';
        await press();
        expect(asked()).toEqual(['cart', 'delivery']);
        await screen.unmount();
    } finally { read.mockRestore(); }
}, 180_000);

it('chooses in the List with the check of a row, and opens with a press unless several are being chosen', async () => {
    const work = readWork('turn-1');
    const onOpenItem = vi.fn();
    let selection!: ReturnType<typeof useWorkSelection>;
    const Probe = () => { selection = useWorkSelection(); return null; };
    const screen = await renderScreen(
        <WorkStopsProvider sessionId="lead" binding={binding} rows={work.rows}>
            <WorkSelectionProvider rowKeys={new Set(work.projection.pieces.map(({ key }) => key))}>
                <Probe /><WorkPieceSection projection={work.projection} onOpenItem={onOpenItem} />
            </WorkSelectionProvider>
        </WorkStopsProvider>
    );
    const { key } = work.projection.pieces[0]!;
    const row = () => screen.findByTestId(`session-work-piece:${key}`)!;
    await pressTestInstanceAsync(screen.findByTestId(`session-work-choose:${key}`)!);
    expect([...selection.keys]).toEqual([key]);
    await pressTestInstanceAsync(row());
    expect(onOpenItem).toHaveBeenCalledTimes(1);
    expect([...selection.keys]).toEqual([key]);
    await act(async () => selection.chooseSeveral());
    await pressTestInstanceAsync(row());
    expect(selection.keys.size).toBe(0);
    // Nobody chosen doesn't end it: the next press chooses again.
    await pressTestInstanceAsync(row());
    expect([...selection.keys]).toEqual([key]);
    expect(onOpenItem).toHaveBeenCalledTimes(1);
    await act(async () => selection.end());
    await pressTestInstanceAsync(row());
    expect(onOpenItem).toHaveBeenCalledTimes(2);
    await screen.unmount();
}, 180_000);

it('tries the chosen ones again that can go on, and says for each what came of it', async () => {
    const work = readWork('turn-1');
    const outcomes: WorkPieceOutcome[] = [];
    let verbs!: ReturnType<typeof useWorkPieceVerbs>;
    const { pieces } = work.projection;
    const Probe = () => { verbs = useWorkPieceVerbs({ pieces, workers: work.projection.agents, selection: new Set(pieces.slice(0, 3).map(({ key }) => key)), onOutcome: outcome => outcomes.push(outcome) }); return null; };
    const screen = await renderScreen(<WorkStopsProvider sessionId="lead" binding={binding} rows={work.rows}><Probe /></WorkStopsProvider>);
    // The background Run has no way to go on, and these aren't Tasks: nothing to accept or leave out.
    expect(verbs.offers).toEqual([{ verb: 'again', applies: 2 }]);
    boundary.sent.mockImplementationOnce(async () => ({ ok: false, errorCode: 'forbidden', error: 'forbidden' }));
    await act(async () => { await verbs.run('again'); });
    expect(outcomes[0]!.rows.map(({ title, status }) => [title, status])).toEqual([['Screen cart', 'failed'], ['Screen delivery', 'ok'], ['Screen payment', 'skipped']]);
    expect(outcomes[0]!.rows[0]!.why).toBeTruthy();
    boundary.sent.mockClear();
    await act(async () => { await verbs.retry(outcomes[0]!); });
    expect(boundary.sent.mock.calls.map(([, input]) => input.sessionId)).toEqual(['cart']);
    expect(outcomes[1]!.rows.map(({ status }) => status)).toEqual(['ok', 'ok', 'skipped']);
    await screen.unmount();
}, 180_000);
