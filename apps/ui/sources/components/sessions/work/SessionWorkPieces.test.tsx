import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { NO_SESSION_AGENT_ACTIVITY_ATTENTION, type AgentActivityEntry } from '@/sync/domains/session/agentActivity';

import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { InternalTaskCreateOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { PluginWorkItemsResolveResultV1Schema } from '@happier-dev/protocol/plugins/contributions/workItems';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { createTestkitEmptyInternalTaskSource } from '../../../../../../packages/plugins/triage/src/corpus/testkit/internalTaskSource.test-support';
import { createConfiguredTaskSourceStorage } from '../../../../../../packages/plugins/triage/src/corpus/testkit/taskWrites.test-support';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../../../../../packages/plugins/triage/src/internalTasks/configuration';
import { findLinkedTriageWorkItems, resolveTriageWorkItems } from '../../../../../../packages/plugins/triage/src/workItems/runtime';
import type { SessionWorkSources } from './sessionWorkSources';
import type { WorkPieceSource } from './workPieces';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const routerPush = vi.hoisted(() => vi.fn());

installSessionSubagentCommonModuleMocks({
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/session/lead', router: { push: routerPush } }).module;
});
afterEach(async () => { await standardCleanup(); routerPush.mockClear(); });

const agent = (id: string, status: AgentActivityEntry['status']): AgentActivityEntry => ({
    id, status, title: id, kind: 'subagent', metaDetail: null, startedAtMs: null, endedAtMs: null,
    provenance: 'local', detailState: 'loaded', parentId: null, runId: null, sidechainId: null,
    subagentId: id, attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION,
});
const task = (taskId: string, state: WorkPieceSource['classification']['state'], workers: readonly string[] = []): WorkPieceSource => ({
    ref: { kind: 'task', ownerAccountId: 'nora', taskId }, title: taskId, href: `/tasks/${taskId}`,
    classification: { state }, workerKeys: workers.map(id => `agent:${id}`),
});

async function setup() {
    const { projectWork } = await import('./workProjection');
    const projection = projectWork({
        sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        agentEntries: [agent('writer', 'running'), agent('second-look', 'succeeded'), agent('asker', 'waiting'), agent('reader', 'running')],
        pieceSources: [
            task('Basket', 'started', ['second-look', 'writer']), task('Prices', 'started', ['writer']),
            task('Checkout', 'started', ['asker']), task('Pictures', 'completed'),
        ],
        describeAgentStatus: entry => entry.status, describeProgress: () => '',
    });
    return { projection, sources: { sessionId: 'lead', serverId: 'home', projection, agentActivity: { subagents: [] } } as unknown as SessionWorkSources };
}

describe('pieces and agents in the views of a Session’s work', () => {
    it('keeps a piece, its mark and its time in one row however narrow the pane is', async () => {
        const { WorkPieceRow } = await import('./WorkPieceRow');
        const { projection } = await setup();
        const prices = projection.pieces.find(({ title }) => title === 'Prices')!;
        const screen = await renderScreen(<WorkPieceRow piece={prices} workers={projection.agents.filter(({ title }) => title === 'writer')} onOpen={() => {}} />);
        const measured = () => screen.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function');
        expect(measured()).toHaveLength(2);
        await act(async () => { measured().forEach((node, index) => node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: index === 0 ? 220 : 60, height: 50 } } })); });
        expect(JSON.stringify(measured()[1]!.props.style)).not.toContain('absolute');
    });

    it('shows each piece once with whoever is on it, and an agent as a card only where it has none or Agents is chosen', async () => {
        const { SessionWorkBoard } = await import('./SessionWorkBoard');
        const { SessionWorkSourcesProvider } = await import('./sessionWorkSources');
        const { projection, sources } = await setup();
        const onOpenItem = vi.fn();
        const board = (show: 'everything' | 'work' | 'agents') => <SessionWorkSourcesProvider value={sources}>
            <SessionWorkBoard projection={projection} show={show} layout="stacked" onOpenItem={onOpenItem} />
        </SessionWorkSourcesProvider>;
        const screen = await renderScreen(board('everything'));
        const card = (key: string) => screen.findByTestId(`session-work-board-card:${key}`);
        const basket = projection.pieces.find(({ title }) => title === 'Basket')!;
        const checkout = projection.pieces.find(({ title }) => title === 'Checkout')!;
        expect(card(basket.key)?.props.accessibilityLabel).toContain('writer, second-look');
        expect(card('agent:reader')).not.toBeNull();
        expect(card('agent:writer')).toBeNull();

        await pressTestInstanceAsync(card(basket.key)!);
        expect(routerPush).toHaveBeenCalledWith('/tasks/Basket');
        // Somebody on it asks: the piece needs the person, and leads to the question instead of its page.
        expect(checkout.group).toBe('needs_you');
        await pressTestInstanceAsync(card(checkout.key)!);
        expect(onOpenItem).toHaveBeenCalledWith(projection.agents.find(({ title }) => title === 'asker'));
        expect(routerPush).toHaveBeenCalledTimes(1);

        await screen.update(board('work'));
        expect(card('agent:reader')).toBeNull();
        await screen.update(board('agents'));
        expect(card(basket.key)).toBeNull();
        expect(card('agent:writer')).not.toBeNull();
        expect(screen.findHostByTestId('session-work-piece-marks:agent:writer')).not.toBeNull();
        await screen.unmount();
    }, 180_000);

    it('shows the existing loading section until the saved Tasks can replace the standalone helper', async () => {
        const { SessionWorkBoard } = await import('./SessionWorkBoard');
        const { projectWork } = await import('./workProjection');
        const input = {
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set<string>(),
            agentEntries: [agent('helper', 'succeeded')], describeAgentStatus: (entry: AgentActivityEntry) => entry.status,
            describeProgress: () => '',
        };
        const board = (projection: ReturnType<typeof projectWork>) =>
            <SessionWorkBoard projection={projection} layout="stacked" onOpenItem={() => {}} />;
        const chat = projectWork(input);
        const screen = await renderScreen(board(chat));
        const helper = 'session-work-board-card:agent:helper';
        const loading = 'session-work-board-loading';
        expect(screen.findByTestId(helper)).not.toBeNull();
        expect(screen.findByTestId(loading)).toBeNull();

        const pending = projectWork({ ...input, savedTaskPiecesRead: 'loading' }, chat);
        await screen.update(board(pending));
        expect(screen.findByTestId(loading)).not.toBeNull();
        expect(screen.findByTestId(helper)).toBeNull();

        const failure = projectWork({ ...input, savedTaskPiecesRead: 'failed' }, pending);
        await screen.update(board(failure));
        expect(screen.findByTestId(loading)).toBeNull();
        expect(screen.findByTestId(helper)).toBeNull();

        const review = projectWork({ ...input, pieceSources: [task('Review', 'ready_for_review', ['helper'])] }, failure);
        await screen.update(board(review));
        expect(screen.findByTestId(loading)).toBeNull();
        expect(screen.findByTestId(`session-work-board-card:${review.pieces[0]!.key}`)).not.toBeNull();
        await screen.unmount();
    }, 180_000);

    it('shows the Run-based estimate until paused or the last finish becomes stale', async () => {
        const { SessionWorkOverview } = await import('./SessionWorkOverview');
        const { projectWork } = await import('./workProjection');
        const start = Date.now();
        const firstFinish = start + 20 * 60_000;
        const lastFinish = start + 40 * 60_000;
        const staleAt = lastFinish + 40 * 60_000 + 1;
        const managedRuns = ['first', 'second', 'active'].map((id, index) => ({
            run: createWorkflowRunSummaryFixture({
                id, state: index === 2 ? 'running' : 'succeeded',
                createdAt: new Date(start + index * 60_000).toISOString(),
                finishedAt: index === 2 ? null : new Date(index === 0 ? firstFinish : lastFinish).toISOString(),
            }),
            title: id, word: id,
        }));
        const projection = projectWork({
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns, ownTriggerRunIds: new Set(),
            agentEntries: [], describeAgentStatus: entry => entry.status, describeProgress: () => '',
            pieceSources: [...managedRuns.map(({ run }): WorkPieceSource => ({
                ref: { kind: 'task', ownerAccountId: 'owner', taskId: run.id }, title: run.id, workerRunId: run.id,
                classification: { state: run.state === 'succeeded' ? 'completed' : 'started' },
            })), ...['a', 'b', 'c', 'd'].map(id => task(id, 'completed'))],
        });
        const overview = (pauseLabel?: string) => <SessionWorkOverview projection={projection} size="pane" pauseLabel={pauseLabel} onOpenItem={() => {}} />;
        vi.useFakeTimers({ now: staleAt - 1, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        try {
            const screen = await renderScreen(overview());
            const estimate = () => screen.getTextContent(screen.findHostByTestId('session-work-overview')!);
            expect(estimate()).toContain('sessionWork.timeToGo');
            await screen.update(overview('Paused'));
            expect(estimate()).not.toContain('sessionWork.timeToGo');
            await screen.update(overview());
            expect(estimate()).toContain('sessionWork.timeToGo');
            await act(async () => { await vi.advanceTimersByTimeAsync(1); });
            expect(estimate()).not.toContain('sessionWork.timeToGo');
            await screen.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it('shows time to go from the Tasks helpers returned through Triage, skipping a retaken Task and a person’s completion', async () => {
        const { SessionWorkOverview } = await import('./SessionWorkOverview');
        const { projectWork } = await import('./workProjection');
        const { projectSessionWorkTaskPieces } = await import('./sessionWorkTaskItems');
        const { readWorkMinutesRemaining, readWorkPace } = await import('./workPieces');
        const scope = { serverId: 'home', accountId: 'account' };
        const rows = new Map<string, { value: unknown; version: number }>();
        const port: AccountJsonKvCollectionPort = {
            read: async key => rows.get(key) ?? { value: null, version: -1 },
            list: async prefix => [...rows].flatMap(([key, row]) => key.startsWith(prefix) ? [{ key, ...row }] : []),
            mutate: async mutations => ({ success: true, results: mutations.map(({ key, value, version }) => {
                expect(rows.get(key)?.version ?? -1).toBe(version);
                rows.set(key, { value, version: version + 1 });
                return { key, version: version + 1 };
            }) }),
        };
        let nextId = 0;
        const execute = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown, claimant?: { sessionId: string }) =>
            executeInternalTaskAction({ actionId, input, claimant, scope, port, requireCurrent() {}, createId: () => `pace-${++nextId}` });
        const at = (minute: number) => Date.UTC(2026, 0, 1) + minute * 60_000;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(at(0));
        try {
            const saved = InternalTaskCreateOutputSchema.parse(await execute('tasks.internal.create', { plan: {
                source: { kind: 'session_work', id: 'pace' }, sessionId: 'lead', title: 'Pace',
                tasks: ['first', 'second', 'retaken', 'by-hand', 'by-lead', 'before-start', 'by-hand-too'].map(id => ({ id, title: id })),
            } }));
            if (saved.status !== 'plan_applied') throw new Error('Expected the saved job');
            const change = async (id: string, minute: number, state: string, claim?: object, sessionId?: string) => {
                clock.mockReturnValue(at(minute));
                const taskId = saved.tasks.find(({ planTaskId }) => planTaskId === id)!.taskId;
                const expectedVersion = rows.get(`todo.${taskId}`)!.version;
                await expect(execute('tasks.internal.transition', { taskId, expectedVersion, state, claim },
                    sessionId ? { sessionId } : undefined)).resolves.toMatchObject({ status: 'applied' });
            };
            await change('before-start', 0.25, 'started', { kind: 'take' }, 'second-helper');
            await change('before-start', 0.5, 'completed', { kind: 'result' }, 'second-helper');
            await change('first', 2, 'started', { kind: 'take' }, 'first-helper');
            await change('second', 4, 'started', { kind: 'take' }, 'second-helper');
            await change('first', 21, 'completed', { kind: 'result' }, 'first-helper');
            await change('retaken', 23, 'started', { kind: 'take' }, 'second-helper');
            await change('retaken', 30, 'ready_for_review', { kind: 'result' }, 'second-helper');
            await change('second', 41, 'ready_for_review', { kind: 'result' }, 'second-helper');
            await change('retaken', 42, 'unstarted');
            await change('retaken', 43, 'started', { kind: 'take' }, 'active-helper');
            await change('by-hand', 45, 'completed');
            await change('second', 47, 'completed');
            await change('by-hand-too', 48, 'completed');
            await change('by-lead', 48, 'started', { kind: 'take' }, 'lead');
            await change('by-lead', 49, 'completed', { kind: 'result' }, 'lead');

            const { contribution } = createTestkitEmptyInternalTaskSource();
            const context = {
                signal: new AbortController().signal, invokedAtMs: Date.now(),
                services: {
                    storage: createConfiguredTaskSourceStorage(INTERNAL_TASK_SOURCE_RECORD_V1.value.configured),
                    targetedContributions: { observeForSelf: () => ({
                        readCurrent: async () => ({ contributions: [contribution] }), dispose() {},
                    }) },
                    actions: { execute },
                },
            } as unknown as Parameters<typeof resolveTriageWorkItems>[1]; // Host services at the Account transport boundary.
            const request = { serverId: scope.serverId, sessionIds: ['lead'], includeNativeTaskFacts: true as const };
            const { itemIds } = await findLinkedTriageWorkItems(request, context);
            const resolved = PluginWorkItemsResolveResultV1Schema.parse(await resolveTriageWorkItems({ ...request, itemIds }, context));
            const refs = itemIds.map(id => ({ kind: 'task' as const, pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
                qualifiedId: { serverId: scope.serverId, id } }));
            const items = new Map(refs.map(ref => [buildWorkBoardItemKeyV1(ref), resolved[ref.qualifiedId.id]!]));
            const pieceSources = projectSessionWorkTaskPieces({ sessionId: 'lead', scope, links: [],
                items: { refs, linkedRefs: refs, items, complete: true, settled: true } });
            const report = (sessionId: string, minute: number, active = false) => ({
                sessionId, managerSessionId: 'lead', title: sessionId, agentId: null, facts: [], createdAt: at(minute),
                statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
                    active: true, activeAt: Date.now(), latestTurnStatus: active ? 'in_progress' : 'completed',
                    latestTurnStatusObservedAt: Date.now(),
                }), Date.now()),
                stalled: false, archived: false,
            });
            const projection = projectWork({
                sessionId: 'lead', reportSessions: [report('first-helper', 1), report('second-helper', 3), report('active-helper', 40, true)],
                pieceSessions: [report('lead', -30)],
                workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set<string>(),
                agentEntries: [], describeAgentStatus: entry => entry.status, describeProgress: () => '', pieceSources,
            });
            const screen = await renderScreen(<SessionWorkOverview projection={projection} size="pane" onOpenItem={() => {}} />);
            try {
                const overview = screen.findHostByTestId('session-work-overview');
                expect(overview).toBeTruthy();
                expect.soft(screen.getTextContent(overview!)).toContain('sessionWork.timeToGo');
                expect(readWorkMinutesRemaining(readWorkPace(projection, false), Date.now())).toBe(20);
            } finally {
                await screen.unmount();
            }
        } finally {
            clock.mockRestore();
        }
    });

    it('says over the crew how far the job is and explains only the blocks somebody’s row shows', async () => {
        const { SessionWorkProgress } = await import('./SessionWorkProgress');
        const { projection } = await setup();
        const screen = await renderScreen(<SessionWorkProgress crew rowKeys={null} projection={projection} />);
        expect(screen.getTextContent()).toMatch(/^1 /);
        // Two pieces stand as blocks on the writer's row, both begun. The finished one is nobody's block.
        expect(screen.getTextContent()).toContain('stepIn.progress.begun');
        expect(screen.getTextContent()).not.toContain('stepIn.progress.done');
        // Where that row isn't drawn there is no block to explain.
        await screen.update(<SessionWorkProgress crew rowKeys={new Set(['agent:asker'])} projection={projection} />);
        expect(screen.findByTestId('session-work-progress-legend')).toBeNull();
        await screen.update(<SessionWorkProgress crew rowKeys={null} projection={{ ...projection, pieces: [], piecesByWorkerKey: new Map() }} />);
        expect(screen.getTextContent()).toBe('stepIn.progress.atWork');
        await screen.unmount();
    }, 180_000);

    it('lists what needs the person first and opens a piece where the Board does', async () => {
        const { WorkPieceSection } = await import('./WorkPieceRow');
        const { projection } = await setup();
        const screen = await renderScreen(<WorkPieceSection projection={projection} onOpenItem={() => {}} />);
        const text = screen.getTextContent();
        const order = ['Checkout', 'Basket', 'Pictures'].map(title => text.indexOf(title));
        expect(order.every(index => index >= 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        const pictures = projection.pieces.find(({ title }) => title === 'Pictures')!;
        const group = (column: string) => screen.getTextContent(screen.findHostByTestId(`session-work-piece-section:${column}`)!);
        expect([group('needs_you').includes('Checkout'), group('working').includes('Basket'), group('done').includes('Pictures')]).toEqual([true, true, true]);
        await pressTestInstanceAsync(screen.findByTestId(`session-work-piece:${pictures.key}`)!);
        expect(routerPush).toHaveBeenCalledWith('/tasks/Pictures');

        // Whoever is on no piece stands under the pieces of the same group, also where there is no piece.
        const { groupWorkByColumn } = await import('./workBoardEntries');
        const agents = groupWorkByColumn(projection.agents.filter(({ title }) => title === 'reader' || title === 'second-look'));
        await screen.update(<WorkPieceSection projection={{ ...projection, pieces: projection.pieces.filter(piece => piece !== pictures) }} onOpenItem={() => {}}
            agents={agents} renderAgents={(_, items) => items.map(({ key, title }) => <React.Fragment key={key}>{title}</React.Fragment>)} />);
        expect(group('working')).toMatch(/Basket.*reader/);
        expect(group('working')).not.toContain('second-look');
        expect(group('done')).toContain('second-look');
        // Where only agents stand, no count of pieces does.
        expect(group('done')).not.toContain('andAgents');
        expect(group('working')).toContain('andAgents');
        await screen.unmount();
    }, 180_000);

    it('takes a Task’s state from a Session only once that Session has taken the Task', async () => {
        const { projectWork } = await import('./workProjection');
        const { projectSessionWorkTaskPieces } = await import('./sessionWorkTaskItems');
        const { SessionWorkBoard } = await import('./SessionWorkBoard');
        const { SessionWorkSourcesProvider } = await import('./sessionWorkSources');
        const { buildWorkBoardItemKeyV1 } = await import('@happier-dev/protocol/boards/workBoardV1');
        const now = 100;
        const statusFacts = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
            active: true, activeAt: now, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now,
        }), now);
        const facts = [
            ['Taken', { state: 'started', claim: { sessionId: 'busy' }, steps: { completed: 1, total: 2, children: [] } }],
            ['Given', { state: 'unstarted', readiness: { ready: true }, steps: { completed: 1, total: 2, children: [] } }],
            ['Given while started', { state: 'started' }],
        ] as const;
        const linkedRefs = facts.map(([id]) => ({ kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId: 'home', id } }) as const);
        const items = new Map(facts.map(([title, task], index) => [buildWorkBoardItemKeyV1(linkedRefs[index]!), {
            title, task: { address: { ownerAccountId: 'nora', taskId: title }, assigneeSessionId: 'busy', ...task },
        }]));
        const projection = projectWork({
            sessionId: 'lead', workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), agentEntries: [],
            reportSessions: [{ sessionId: 'busy', managerSessionId: 'lead', title: 'Busy helper', agentId: null, facts: [], statusFacts, stalled: false, archived: false }],
            pieceSources: projectSessionWorkTaskPieces({ sessionId: 'lead', scope: { serverId: 'home', accountId: 'nora' },
                items: { items, linkedRefs } } as unknown as Parameters<typeof projectSessionWorkTaskPieces>[0]),
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        expect(projection.pieces.map(({ title, group }) => [title, group])).toEqual([
            ['Taken', 'working'], ['Given', 'can_start'], ['Given while started', 'working'],
        ]);
        const sources = { sessionId: 'lead', serverId: 'home', projection, agentActivity: { subagents: [] } } as unknown as SessionWorkSources;
        const board = (value: typeof projection) => <SessionWorkSourcesProvider value={sources}>
            <SessionWorkBoard projection={value} layout="stacked" onOpenItem={() => {}} />
        </SessionWorkSourcesProvider>;
        const screen = await renderScreen(board(projection));
        const given = projection.pieces[1]!;
        expect(screen.findByTestId(`session-work-board-card:${given.key}`)?.props.accessibilityLabel).toContain('Busy helper');
        expect(screen.findByTestId('session-work-board-card:session:busy')).toBeNull();
        // The card names whoever has the Task, unless that is the Task's own name again.
        const { describePieceForReaders, describePieceWork } = await import('./WorkPieceRow');
        const busy = projection.sessions;
        expect(given.assignedKey).toBe(busy[0]!.key);
        expect(describePieceWork(projection.pieces[0]!, busy)).toContain('sessionWork.progress');
        // What goes on now is said; how many steps are done is in the mark, the lines beside it and the card's words for readers.
        const atWork = busy.map(worker => ({ ...worker, doing: 'Trying it on a small phone' }));
        expect(describePieceWork(projection.pieces[0]!, atWork)).toContain('Trying it on a small phone');
        expect(describePieceForReaders(projection.pieces[0]!, atWork)).toContain('sessionWork.progress');
        expect(screen.findByTestId(`session-work-piece-steps:${projection.pieces[0]!.key}`)).not.toBeNull();
        expect(screen.findByTestId(`session-work-piece-steps:${given.key}`)).toBeNull();
        expect(describePieceWork(given, busy)).toContain('Busy helper');
        expect(describePieceWork({ ...given, title: 'Busy helper' }, busy) ?? '').not.toContain('Busy helper');
        const named = { ...given, title: 'Busy helper' };
        expect(describePieceForReaders(given, busy)).toContain('Busy helper');
        expect(describePieceForReaders(named, busy)).toBe(describePieceForReaders(named, []));
        // Back without a word: the agent's mark never stands alone.
        const back = { ...given, title: 'Busy helper', group: 'ready_for_review' as const };
        expect(describePieceWork(back, projection.sessions.map(({ doing: _doing, steps: _steps, ...worker }) => worker))).toBe('stepIn.notChecked');
        // With nothing taken, what the Session does itself keeps its own card.
        await screen.update(board(projectWork({
            sessionId: 'lead', workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), agentEntries: [],
            reportSessions: [{ sessionId: 'busy', managerSessionId: 'lead', title: 'Busy helper', agentId: null, facts: [], statusFacts, stalled: false, archived: false }],
            pieceSources: [{ ref: given.ref, title: given.title, classification: { state: 'unstarted', readiness: { ready: true } }, assignedKey: 'session:busy' }],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        })));
        expect(screen.findByTestId('session-work-board-card:session:busy')).not.toBeNull();
        await screen.unmount();
    }, 180_000);

    it('keeps a started Task out of review when its worker finishes a turn without returning it', async () => {
        const { projectWork } = await import('./workProjection');
        const now = 100;
        const report = (id: string, facts: Parameters<typeof createSessionListRenderableSessionFixture>[0]) => ({
            sessionId: id, managerSessionId: 'lead', title: id, agentId: null, facts: [], stalled: false, archived: false,
            statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture(facts), now),
        });
        const read = { active: true, activeAt: now, latestTurnStatus: 'completed', latestTurnStatusObservedAt: now } as const;
        const rested = { ...read, viewer: createSessionViewerFixture({
            attention: { needsAttention: true, reasons: ['unread'], primary: 'unread', presentation: 'full' },
        }) } as const;
        const taken = (title: string): WorkPieceSource => ({ ...task(title, 'started'), workerKeys: [`session:${title}`] });
        const projection = projectWork({
            sessionId: 'lead', workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), agentEntries: [],
            reportSessions: [
                report('back', rested), report('read', read), report('leads', rested), { ...report('below', { active: true, activeAt: now, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now }), managerSessionId: 'leads' },
                report('asleep', { active: false, activeAt: 0, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now }),
            ],
            pieceSources: [taken('back'), taken('read'), taken('leads'), taken('asleep'), taken('nobody')],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        expect(projection.pieces.map(({ title, group }) => [title, group])).toEqual([
            ['back', 'working'], ['read', 'working'], ['leads', 'working'], ['asleep', 'working'], ['nobody', 'working'],
        ]);
        expect(projection.sessions.find(({ key }) => key === 'session:back')?.status.state).toBe('unread');
    }, 180_000);

    it('never folds an agent that failed or stopped behind the rest, and puts it first', async () => {
        const { groupWorkByState, projectWork } = await import('./workProjection');
        const { WORK_STATE_SECTIONS, WorkStateSection } = await import('./WorkStateSection');
        const read = (agentEntries: readonly AgentActivityEntry[]) => groupWorkByState(projectWork({
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), agentEntries,
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        })).recent;
        const done = ['one', 'two', 'three', 'four', 'five'].map(id => agent(id, 'succeeded'));
        const roster = { sessionId: 'lead', serverId: 'home', rowByEntryId: new Map(), onOpenItem: () => {} } as unknown as React.ComponentProps<typeof WorkStateSection>['roster'];
        const section = (items: ReturnType<typeof read>) => <WorkStateSection section={WORK_STATE_SECTIONS.find(({ key }) => key === 'recent')!}
            items={items} loading={false} titleTailStartByKey={new Map()} roster={roster} />;
        const screen = await renderScreen(section(read([...done, agent('broken', 'failed'), agent('halted', 'cancelled')])));
        const shown = () => ['broken', 'halted', 'one', 'two', 'three', 'four', 'five'].filter(id => screen.getTextContent().includes(id));
        expect(shown()).toEqual(['broken', 'halted', 'one', 'two']);
        expect(screen.getTextContent().indexOf('broken')).toBeLessThan(screen.getTextContent().indexOf('one'));
        // More of them than the fold holds: all of them stay, and only what is settled folds.
        await screen.update(section(read([...done, ...done.map(({ id }) => agent(`broken-${id}`, 'failed'))])));
        for (const { id } of done) expect(screen.getTextContent()).toContain(`broken-${id}`);
        expect(screen.findByTestId('session-work-state-recent-more')).not.toBeNull();
        await screen.unmount();
    }, 180_000);

    it('says what a piece still waits for, and in Flow what holds up the most, what a pressed piece waits for, and what waits for nothing', async () => {
        const { projectWork } = await import('./workProjection');
        const { WorkPieceSection } = await import('./WorkPieceRow');
        const { SessionWorkFlow } = await import('./SessionWorkFlow');
        const waits = (taskId: string, blockers: readonly string[]): WorkPieceSource => ({
            ...task(taskId, 'unstarted'), classification: { state: 'unstarted', readiness: { ready: false, reason: 'blocker_not_terminal' } },
            blockedBy: blockers.map(id => ({ ownerAccountId: 'nora', taskId: id })),
        });
        const projection = projectWork({
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            agentEntries: [agent('writer', 'running')],
            pieceSources: [
                waits('Receipt', ['Checkout', 'Basket']), waits('Checkout', ['Prices', 'Basket']),
                { ...task('Pictures', 'unstarted'), classification: { state: 'unstarted', readiness: { ready: true } } }, task('Basket', 'started', ['writer']), task('Prices', 'completed'),
            ],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const piece = (title: string) => projection.pieces.find(entry => entry.title === title)!;
        // What is done holds nothing up any more.
        expect(piece('Checkout').waitsFor).toEqual({ title: 'Basket', more: 0 });
        expect(piece('Receipt').waitsFor).toEqual({ title: 'Checkout', more: 1 });
        const list = await renderScreen(<WorkPieceSection projection={projection} onOpenItem={() => {}} />);
        // What could start stands with what waits, before it, and says so.
        const waiting = list.getTextContent(list.findHostByTestId('session-work-piece-section:waiting')!);
        expect(waiting).toContain('sessionWork.pieces.waitsFor');
        expect(waiting).toMatch(/Pictures (workStatus\.pieces\.can_start|Can start) Receipt/);
        await list.unmount();

        // What everything else waits for is said first and stands first; what neither waits nor holds up stands apart.
        const flow = await renderScreen(<SessionWorkFlow projection={projection} onOpenItem={() => {}} />);
        const layout = (screen: typeof flow, width: number) => React.act(async () =>
            screen.findHostByTestId('session-work-flow')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 600 } } }));
        await layout(flow, 900);
        expect(flow.getTextContent(flow.findHostByTestId('session-work-flow-head')!)).toContain('stepIn.flow.holdsMost');
        for (const title of ['Prices', 'Basket', 'Checkout', 'Receipt', 'Pictures']) expect(flow.getTextContent()).toContain(title);
        expect(flow.getTextContent()).toContain('stepIn.flow.waitForNoOther');
        expect(flow.findHostByTestId('session-work-flow-all')).toBeNull();
        // A press tells what a piece waits for instead, and the way back.
        const node = (key: string) => flow.root.findAll(({ props }) => typeof props.testID === 'string' && props.testID.includes('flow-node-') && props.testID.endsWith(key) && props.onPress !== undefined)[0]!;
        await pressTestInstanceAsync(node(piece('Receipt').key));
        expect(flow.getTextContent(flow.findHostByTestId('session-work-flow-head')!)).toContain('stepIn.flow.waitsFor');
        await pressTestInstanceAsync(flow.findByTestId('session-work-flow-all')!);
        expect(flow.getTextContent(flow.findHostByTestId('session-work-flow-head')!)).toContain('stepIn.flow.holdsMost');
        await flow.unmount();

        // A phone has no lines: what can go on now, then what comes after it.
        const phone = await renderScreen(<SessionWorkFlow projection={projection} onOpenItem={() => {}} />);
        await layout(phone, 390);
        const text = phone.getTextContent();
        const order = ['stepIn.flow.now', 'Pictures', 'stepIn.flow.afterThat', 'Receipt'].map(words => text.indexOf(words));
        expect(order.every(index => index >= 0)).toBe(true);
        expect(order).toEqual([...order].sort((left, right) => left - right));
        await phone.unmount();
    }, 180_000);

    it('puts a piece with only a finished prerequisite in Now alongside other available work', async () => {
        const { projectWork } = await import('./workProjection');
        const { SessionWorkFlow } = await import('./SessionWorkFlow');
        const open = (id: string, blockedBy: WorkPieceSource['blockedBy'] = []): WorkPieceSource => ({
            ...task(id, 'unstarted'), classification: { state: 'unstarted', readiness: { ready: true } }, blockedBy,
        });
        const projection = projectWork({
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            agentEntries: [], pieceSources: [
                open('Next available', [{ ownerAccountId: 'nora', taskId: 'Settled prerequisite' }]),
                open('Other available'), task('Settled prerequisite', 'completed'),
            ],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const phone = await renderScreen(<SessionWorkFlow projection={projection} onOpenItem={() => {}} />);
        try {
            await React.act(async () => phone.findHostByTestId('session-work-flow')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } }));
            const text = phone.getTextContent();
            expect(text).toContain('Next available');
            expect(text).toContain('Other available');
            expect(text).toContain('stepIn.flow.now');
            expect(text).not.toContain('stepIn.flow.afterThat');
        } finally { await phone.unmount(); }
    });

    it('has the List over the whole width too, where whoever gave no word stands first and Flow leads to them', async () => {
        const { projectWork } = await import('./workProjection');
        const { SessionWorkMapDetailsView } = await import('./SessionWorkMapDetailsView');
        const { SessionWorkSourcesProvider } = await import('./sessionWorkSources');
        const { SessionWorkFlow } = await import('./SessionWorkFlow');
        const job = projectWork({
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            agentEntries: [agent('writer', 'running'), agent('copier', 'running'), agent('reader', 'running')],
            pieceSources: [task('Basket', 'started', ['writer']), task('Prices', 'started', ['copier']),
                { ...task('Checkout', 'unstarted'), blockedBy: [{ ownerAccountId: 'nora', taskId: 'Prices' }] },
                ...['Receipt', 'Email', 'Pictures', 'Texts'].map(title => task(title, 'unstarted'))],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const projection = { ...job, agents: job.agents.map(item => item.title === 'copier' ? { ...item, quietSinceMs: Date.now() - 900_000 } : item) };
        const sources = { sessionId: 'lead', serverId: 'home', projection, agentActivity: { subagents: [] } } as unknown as SessionWorkSources;
        const wide = await renderScreen(<SessionWorkSourcesProvider value={sources}>
            <SessionWorkMapDetailsView sessionId="lead" serverId="home" scopeId="scope" />
        </SessionWorkSourcesProvider>);
        await pressTestInstanceAsync(wide.findByTestId('session-work-wide-view:list')!);
        await React.act(async () => wide.findHostByTestId('session-work-wide-width')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 0 } } }));
        const list = wide.getTextContent(wide.findHostByTestId('session-work-wide-list')!);
        const order = ['Prices', 'stepIn.flow.noWord', 'Basket', 'reader', 'Checkout'].map(words => list.indexOf(words));
        expect(order.every(index => index >= 0)).toBe(true);
        expect(order).toEqual([...order].sort((left, right) => left - right));
        expect(list.split('stepIn.flow.noWord')).toHaveLength(2);
        await pressTestInstanceAsync(wide.findByTestId('session-work-wide-view:board')!);
        expect(wide.getTextContent(wide.findHostByTestId('session-work-overview')!)).toContain('stepIn.flow.noWordFrom');
        await wide.unmount();

        const onOpenItem = vi.fn();
        const flow = await renderScreen(<SessionWorkFlow projection={projection} onOpenItem={onOpenItem} />);
        await React.act(async () => flow.findHostByTestId('session-work-flow')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } }));
        await pressTestInstanceAsync(flow.findByTestId('session-work-flow-quiet')!);
        expect(onOpenItem).toHaveBeenCalledWith(projection.agents.find(({ title }) => title === 'copier'));
        await flow.unmount();
    }, 180_000);

    it('draws an agent’s pieces at it on the Map, also where the agents stand side by side', async () => {
        const { projectSessionWorkMap } = await import('./workMapProducer');
        const { SessionWorkMapView } = await import('./SessionWorkMapView');
        const { projection } = await setup();
        const screen = await renderScreen(<SessionWorkMapView showFacts={false} testIDPrefix="map" projection={projection} onOpenItem={() => {}}
            map={projectSessionWorkMap({ managerSessionId: 'lead', leadTitle: 'Lead', projection })} />);
        await React.act(async () => screen.findHostByTestId('map')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 400 } } }));
        expect(screen.findHostByTestId('session-work-piece-marks:agent:writer')).not.toBeNull();
        expect(screen.findHostByTestId('session-work-piece-marks:agent:reader')).toBeNull();
        await screen.unmount();
    }, 180_000);

    it('leaves on the Map only whoever is on a piece, and who leads them', async () => {
        const { filterWorkProjection } = await import('./workPieces');
        const { projection } = await setup();
        expect(filterWorkProjection(projection, 'work').agents.map(({ title }) => title).sort()).toEqual(['asker', 'second-look', 'writer']);
        expect(filterWorkProjection(projection, 'everything')).toBe(projection);
    });
});
