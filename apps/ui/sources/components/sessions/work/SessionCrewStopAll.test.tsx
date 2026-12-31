import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildSessionStopHoldV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { MetadataSchema } from '@happier-dev/session-core/state';
import { projectSessionDisplayV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayProjectionV1';
import { snapshotSessionRolesAtSpawnV1, type SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import '@/sync/syncEngine';
import type { Session } from '@/sync/domains/state/storageTypes';
import { deriveAgentActivityEntries, toLocalAgentActivityEntry } from '@/sync/domains/session/agentActivity';
import { deriveExecutionRunSubagents } from '@/sync/domains/session/subagents/executionRuns/deriveExecutionRunSubagents';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';

import { projectSessionCrewTree } from './projectSessionCrewTree';
import { SessionCrewTree } from './SessionCrewTree';
import { SessionCrewStopAll } from './SessionCrewStopAll';
import { describeWorkAgents } from './workAgentsLine';
import { describeWorkPaneLine } from './workPaneLine';
import { groupWorkByState, projectWork, type WorkItem } from './workProjection';
import { WorkStandstillNote } from './WorkStandstillNote';
import { SaveWorkAsTasksContext } from './WorkRowEnd';
import { WorkStopsProvider } from './workStops';

const boundary = vi.hoisted(() => ({ stop: vi.fn(), goOn: vi.fn(), confirm: vi.fn(), line: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { confirm: boundary.confirm } }).module);
// The call that leaves for the Home. Which Sessions are asked, and what their answers become, stay real.
vi.mock('@/components/sessions/actions/sessionActionExecution', () => ({ executeSessionLifecycleAction: boundary.stop, executeSessionAction: boundary.goOn }));

vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => async (action: string) => ({ ok: true, result: action === 'session.open' ? { status: 'opened' } : { status: 'accepted', localId: 'go-on' } }) }));
// The line that leaves for the lead's chat.
vi.mock('@/sync/api/session/sessionMessageInvocationApi', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/api/session/sessionMessageInvocationApi')>(), persistSessionEventMessage: boundary.line }));

type Bucket = 'working' | 'needsYou' | 'recent';
const address = { serverId: 'home', expectedAccountId: 'person' } as const;
const binding = { scope: { serverId: 'home', accountId: 'person' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) } as React.ComponentProps<typeof WorkStopsProvider>['binding'];
type Agent = Readonly<{ id: string; bucket: Bucket; parent?: string; run?: true; session?: Partial<Session> }>;

const item = ({ id, bucket, parent, run }: Agent): WorkItem => ({
    key: id, kind: run ? 'background_run' : 'session', parentKey: parent ?? null, title: `Session ${id}`, agentId: null, level: 0, facts: [], progress: null,
    status: { state: bucket, bucket: bucket === 'needsYou' ? 'needs_you' : bucket === 'working' ? 'working' : 'finished', tone: 'neutral', attentionType: null, word: bucket },
    ...(run ? {} : {
        changeAddress: { leadSessionId: 'lead', expectedAccountId: 'person', target: { serverId: 'home', sessionId: id } },
        stopAddress: { leadSessionId: 'lead', target: { key: id, kind: 'session' as const, sessionId: id, ...address } },
    }),
    open: run ? { kind: 'agent_activity', entryId: id, subagentId: null, runId: id } : { kind: 'session', sessionId: id },
});

const initial = storage.getState();
beforeEach(() => {
    boundary.stop.mockReset().mockResolvedValue({ success: true });
    boundary.confirm.mockReset().mockResolvedValue(true);
    boundary.goOn.mockReset().mockImplementation(async ({ target, context }) => ({ success: await context.operations.resumeSession(target.sessionId) }));
    boundary.line.mockReset().mockResolvedValue(undefined);
});
/** What was written into the lead's chat, and whom each line names. */
const lines = () => boundary.line.mock.calls.map(([{ sessionId, data }]) =>
    [sessionId, data.sessionWorkEventV1.kind, ...data.sessionWorkEventV1.helpers.map((helper: { sessionId?: string }) => helper.sessionId)]);
afterEach(() => { storage.setState(initial, true); standardCleanup(); });

const STOPPED: WorkItem['status'] = { state: 'stopped', bucket: 'finished', tone: 'neutral', attentionType: null, word: 'Stopped' };
const WORKING: WorkItem['status'] = { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' };

async function renderCrew(agents: readonly Agent[], lead: Partial<Session> = {}, branchRowId?: string, saveAsTasks: (() => void) | null = null,
    helpers: React.ComponentProps<typeof WorkStopsProvider>['helpers'] = 'known', late: readonly string[] = [], leadNow: WorkItem['status'] = WORKING) {
    const sessions = [{ id: 'lead', session: lead }, ...agents.filter(agent => !agent.run)];
    storage.setState({ sessions: Object.fromEntries(sessions.map(({ id, session }) =>
        [id, createSessionFixture({ id, serverId: 'home', active: true, ...session })])) });
    const rows: SessionCrewRowV1[] = agents.filter(agent => !agent.parent)
        .map(({ id }) => ({ rowId: `row-${id}`, as: 'session', label: id[0]!.toUpperCase() + id.slice(1), job: 'Do the work' }));
    let membership = helpers;
    let hidden: readonly string[] = late;
    const panel = (ended: readonly string[] = []) => {
        const shown = (agent: Agent): WorkItem => ended.includes(agent.id) ? { ...item({ ...agent, bucket: 'recent' }), status: STOPPED } : item(agent);
        const here = agents.filter(agent => !hidden.includes(agent.id));
        const items = here.map(shown);
        const of = (bucket: Bucket) => items.filter((_, index) => (ended.includes(here[index]!.id) ? 'recent' : here[index]!.bucket) === bucket);
        const groups = { needsYou: of('needsYou'), working: of('working'), recent: of('recent'), archived: [] };
        const tree = projectSessionCrewTree({ rows, groups, rowIdByItemKey: new Map(rows.map(row => [row.rowId.slice(4), row.rowId])) });
        const leadStatus = ended.includes('lead') ? STOPPED : leadNow;
        return <WorkStopsProvider sessionId="lead" binding={binding} rows={new Map(items.map(row => [row.key, row]))} leadStatus={leadStatus} helpers={membership}>
            <SaveWorkAsTasksContext.Provider value={saveAsTasks}>
            <SessionCrewTree inner={tree.roots} groups={groups} title="Ship 3.0" sessionId="lead" serverId="home" presented reportsRead leadStatus={leadStatus}
                roles={snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows, ...(branchRowId ? { branchRowId } : {}) } })}
                onPressWaiting={() => {}} onOpenItem={() => {}} readRun={() => null} renderArchivedAction={() => null} />
            </SaveWorkAsTasksContext.Provider>
            <WorkStandstillNote />
        </WorkStopsProvider>;
    };
    const screen = await renderScreen(panel());
    /** What the owners report once those agents ended and all others work. */
    const end = async (ended: readonly string[]) => {
        await act(async () => { storage.setState(state => ({ sessions: Object.fromEntries(Object.entries(state.sessions).map(([id, value]) =>
            [id, ended.includes(id) ? { ...value, active: false, latestTurnStatus: 'cancelled' as const }
                : value.active ? value : { ...value, active: true, latestTurnStatus: 'in_progress' as const }])) })); });
        await screen.update(panel(ended));
    };
    /** The later pages of its helpers arrive, or can't be read. */
    const settle = async (next: typeof helpers, ended: readonly string[] = []) => {
        membership = next;
        if (next === 'known') hidden = [];
        await screen.update(panel(ended));
    };
    const reopen = async () => {
        await screen.update(<></>);
        await screen.update(panel());
    };
    return { screen, end, settle, reopen, control: () => screen.findHostByTestId('session-crew-stop-all'),
        press: () => act(async () => { screen.pressByTestId('session-crew-stop-all'); }) };
}
it.each(['delegate', 'review'] as const)('counts one active OpenCode Run with a completed %s', async (finishedIntent) => {
    const now = Date.now();
    const session = createSessionFixture({
        id: 'lead', serverId: 'home', active: true, activeAt: now,
        metadata: { path: '/work', host: 'runner', flavor: 'opencode' },
        latestTurnStatus: 'completed', latestTurnStatusObservedAt: now - 1_000,
        runtimeActivityState: 'active', runtimeActivityActiveCount: 1,
        runtimeActivityObservedAt: now, runtimeActivityRevision: 7,
    });
    storage.setState({ sessions: { lead: session } });
    const leadStatus = resolveWorkStatusTone({ kind: 'session', facts: readSessionWorkStatusFacts(session, now) });
    expect(leadStatus.state).toBe('background_active');
    const subagents = deriveExecutionRunSubagents({
        messages: [],
        activeExecutionRuns: [
            { runId: 'active', status: 'running', intent: 'agent', startedAtMs: now - 1_000 },
            { runId: 'delegate', status: 'succeeded', intent: 'delegate', startedAtMs: now - 3_000, finishedAtMs: now - 2_000 },
            { runId: 'finished', status: 'succeeded', intent: finishedIntent, startedAtMs: now - 3_000, finishedAtMs: now - 2_000 },
        ].map(run => ({ ...run, runClass: 'bounded', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' } })),
    });
    const { entries } = deriveAgentActivityEntries({
        headline: null, local: subagents.map(subagent => toLocalAgentActivityEntry({ subagent })),
    });
    const projection = projectWork({
        sessionId: 'lead', serverId: 'home', accountId: 'person',
        reportSessions: [], agentEntries: entries, workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        runStops: new Map([['active', {}]]), describeAgentStatus: entry => entry.status,
        describeProgress: ({ completed, total }) => `${completed} of ${total}`,
    });
    const groups = groupWorkByState(projection);
    const screen = await renderScreen(
        <WorkStopsProvider sessionId="lead" binding={binding} rows={new Map(projection.backgroundRuns.map(row => [row.key, row]))} leadStatus={leadStatus}>
            <SessionCrewStopAll sessionId="lead" serverId="home" groups={groups} inner={[]} leadsCrew title="OpenCode" leadStatus={leadStatus} />
        </WorkStopsProvider>,
    );

    const working = t('sessionWork.list.reportsWorking', { count: 1 });
    expect(describeWorkPaneLine(projection.summary)).toContain(working);
    expect(groups.working).toMatchObject([{ open: { runId: 'active' }, stopAddress: { target: { runId: 'active' } } }]);
    expect(groups.recent).toHaveLength(2);
    expect.soft(describeWorkAgents({ projection, leadStatus, silentKeys: new Set(), stopped: false })).toMatchObject({
        agents: 4,
        facts: [{ key: 'working', text: working }, { key: 'back', text: t('stepIn.line.back', { count: 2 }) }],
    });
    expect.soft(Boolean(screen.findHostByTestId('session-crew-stop-all'))).toBe(false);
});

it('counts a lead that has finished its turn while its helpers work, because it is stopped with them', async () => {
    const now = Date.now();
    const lead = createSessionFixture({ id: 'lead', serverId: 'home', active: true, activeAt: now, latestTurnStatus: 'completed',
        latestTurnStatusObservedAt: now - 1_000, managedSessions: { total: 2, working: 2, needsYou: 0, stalled: 0, finished: 0, attentionPrimary: null } });
    const leadStatus = resolveWorkStatusTone({ kind: 'session', facts: readSessionWorkStatusFacts(lead, now) });
    expect(leadStatus.state).toBe('background_active');
    const crew = await renderCrew([{ id: 'hours', bucket: 'working' }, { id: 'holidays', bucket: 'working' }], {}, undefined, null, 'known', [], leadStatus);
    await crew.press();
    expect(boundary.confirm).toHaveBeenCalledWith(t('crews.stopAll', { count: 3 }), t('crews.stopAllWithLead', { count: 2 }), expect.anything());
});

const stopped = () => boundary.stop.mock.calls.map(([action, id, options]) => [action, id, options]);
const RESUMABLE: Partial<Session> = { metadata: { path: '/work', host: 'runner', flavor: 'claude', claudeSessionId: 'native' } };
const guest = { access: createSessionFixture({ accessLevel: 'edit' }).access };

it('stops the lead and every member that works, each once, after one confirmation', async () => {
    const crew = await renderCrew([{ id: 'builder', bucket: 'needsYou' }, { id: 'writer', bucket: 'working' }]);
    expect(crew.screen.getTextContent()).toContain(t('crews.stopAll', { count: 3 }));
    await crew.press();
    expect(boundary.confirm).toHaveBeenCalledWith(t('crews.stopAll', { count: 3 }), t('crews.stopAllWithLead', { count: 2 }), expect.objectContaining({ destructive: true }));
    expect(stopped()).toEqual(['lead', 'builder', 'writer'].map(id => ['session.stop', id, { ...address }]));
});

it('does not call a member the lead in its own list', async () => {
    const crew = await renderCrew([{ id: 'tester', bucket: 'working' }], {}, 'row-builder');
    await crew.press();
    expect(boundary.confirm.mock.calls[0]![1]).toBe(t('crews.stopAllWithMember', { name: 'Ship 3.0', count: 1 }));
});

it('stops nothing when the person cancels', async () => {
    boundary.confirm.mockResolvedValue(false);
    const crew = await renderCrew([{ id: 'builder', bucket: 'working' }]);
    await crew.press();
    expect(boundary.stop).not.toHaveBeenCalled();
    expect(lines()).toEqual([]);
});

it('counts only who works, and is gone when only the lead does', async () => {
    const two = await renderCrew([{ id: 'builder', bucket: 'recent' }, { id: 'writer', bucket: 'working' }]);
    expect(two.screen.getTextContent()).toContain(t('crews.stopAll', { count: 2 }));
    await two.press();
    expect(stopped().map(([, id]) => id)).toEqual(['lead', 'writer']);
    await two.screen.unmount();
    const none = await renderCrew([{ id: 'builder', bucket: 'recent' }]);
    expect(none.control()).toBeNull();
});

it('takes a quiet member along when its own members work, so it cannot start them again', async () => {
    const crew = await renderCrew([{ id: 'builder', bucket: 'recent' }, { id: 'tester', bucket: 'working', parent: 'builder' }]);
    await crew.press();
    expect(stopped().map(([, id]) => id)).toEqual(['lead', 'builder', 'tester']);
});

it('counts a member that runs inside the lead, which ends with the lead', async () => {
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', run: true }, { id: 'writer', bucket: 'working', run: true }]);
    expect(crew.screen.getTextContent()).toContain(t('crews.stopAll', { count: 3 }));
    await crew.press();
    expect(stopped().map(([, id]) => id)).toEqual(['lead']);
});

it('offers a guest only what they may stop, and says who goes on', async () => {
    const none = await renderCrew([{ id: 'builder', bucket: 'working', session: guest }, { id: 'writer', bucket: 'working' }], guest);
    expect(none.control()).toBeNull();
    await none.screen.unmount();
    const own = await renderCrew([{ id: 'builder', bucket: 'working', session: guest }, { id: 'writer', bucket: 'working' }, { id: 'scout', bucket: 'working' }], guest);
    expect(own.screen.getTextContent()).toContain(t('crews.stopSome', { count: 2 }));
    await own.press();
    const message = String(boundary.confirm.mock.calls[0]![1]);
    expect(message).toContain('Ship 3.0');
    expect(message).toContain('Builder');
    expect(message).not.toContain('Writer');
    expect(stopped().map(([, id]) => id)).toEqual(['writer', 'scout']);
});

it('names the one that could not be stopped, and why, in its own row', async () => {
    boundary.stop.mockImplementation(async (_action: string, id: string) => id === 'writer' ? { success: false, message: 'The computer refused.' } : { success: true });
    const crew = await renderCrew([{ id: 'builder', bucket: 'working' }, { id: 'writer', bucket: 'working' }]);
    await crew.press();
    await crew.end(['lead', 'builder']);
    expect(boundary.stop).toHaveBeenCalledTimes(3);
    expect(crew.screen.getTextContent()).toContain('The computer refused.');
    expect(crew.screen.getTextContent()).toContain(t('stepIn.tryAgain', { name: 'Writer' }));
});

it('goes on with everyone from the heading once all stand still', async () => {
    boundary.stop.mockResolvedValue({ success: true, stopped: true });
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: RESUMABLE }, { id: 'writer', bucket: 'working', session: RESUMABLE }], RESUMABLE);
    await crew.press();
    await crew.end(['lead', 'builder', 'writer']);
    expect(crew.control()).toBeNull();
    expect(crew.screen.findHostByTestId('session-crew-standstill')).not.toBeNull();
    expect(crew.screen.getTextContent()).toContain(t('stepIn.goOnAll'));
    // A row's own way on would say the same a second time.
    expect(crew.screen.findHostByTestId('session-crew-go-on:builder')).toBeNull();
    await crew.screen.pressByTestIdAsync('session-crew-go-on');
    expect(boundary.goOn.mock.calls.map(([call]) => call.target.sessionId).sort()).toEqual(['builder', 'lead', 'writer']);
    expect(lines()).toEqual([['lead', 'stopped_all'], ['lead', 'went_on_all']]);
});

it('keeps asking for the one that never answered, and goes on with the others', async () => {
    boundary.stop.mockImplementation(async (_action: string, id: string) => {
        if (id === 'writer') throw new Error('connection lost');
        return { success: true, stopped: true };
    });
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: RESUMABLE }, { id: 'writer', bucket: 'working', session: RESUMABLE }], RESUMABLE);
    await crew.press();
    await crew.end(['lead', 'builder']);
    expect(crew.screen.getTextContent()).toContain(t('stepIn.goOnOthers'));
    await crew.screen.pressByTestIdAsync('session-crew-go-on');
    expect(boundary.goOn.mock.calls.map(([call]) => call.target.sessionId).sort()).toEqual(['builder', 'lead']);
    expect(lines()).toEqual([['lead', 'stopped', 'builder'], ['lead', 'went_on_all', 'writer']]);
    boundary.stop.mockClear();
    await crew.screen.pressByTestIdAsync('session-work-stop-again:writer');
    expect(stopped().map(([, id]) => id)).toEqual(['writer']);
    // It had ended although its answer was lost, so it can go on like any stopped helper.
    await crew.end(['writer']);
    expect(crew.screen.findHostByTestId('session-crew-go-on:writer')).not.toBeNull();
});

it('says on the message field who stands still, and goes on from there', async () => {
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: RESUMABLE }, { id: 'writer', bucket: 'working', session: RESUMABLE }], RESUMABLE);
    expect(crew.screen.findHostByTestId('session-work-standstill')).toBeNull();
    await crew.press();
    await crew.end(['lead', 'builder', 'writer']);
    expect(crew.screen.getTextContent()).toContain(t('stepIn.standsStill'));
    await crew.screen.pressByTestIdAsync('session-work-standstill-go-on');
    expect(boundary.goOn.mock.calls.map(([call]) => call.target.sessionId).sort()).toEqual(['builder', 'lead', 'writer']);
    await crew.end([]);
    expect(crew.screen.findHostByTestId('session-work-standstill')).toBeNull();
});

it('names on the message field the one that never answered, and asks only that one again', async () => {
    boundary.stop.mockImplementation(async (_action: string, id: string) => {
        if (id === 'writer') throw new Error('connection lost');
        return { success: true };
    });
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: RESUMABLE }, { id: 'writer', bucket: 'working', session: { metadata: { ...RESUMABLE.metadata!, summary: { text: 'Writer', updatedAt: 1 } } } }], RESUMABLE);
    await crew.press();
    await crew.end(['lead', 'builder']);
    expect(crew.screen.getTextContent()).toContain(t('stepIn.someSilent', { stopped: 2, names: 'Writer', count: 1 }));
    boundary.stop.mockClear();
    await crew.screen.pressByTestIdAsync('session-work-standstill-again');
    expect(stopped().map(([, id]) => id)).toEqual(['writer']);
});

it('keeps the message-field note but offers no retry once a newer turn is known', async () => {
    boundary.stop.mockImplementation(async (_action: string, id: string) => {
        if (id === 'writer') throw new Error('connection lost');
        return { success: true };
    });
    const crew = await renderCrew([
        { id: 'builder', bucket: 'working', session: RESUMABLE },
        { id: 'writer', bucket: 'working', session: {
            ...RESUMABLE, latestTurnId: 'A', latestTurnStatus: 'in_progress',
            metadata: { ...RESUMABLE.metadata!, summary: { text: 'Writer', updatedAt: 1 } },
        } },
    ], RESUMABLE);
    await crew.press();
    await crew.end(['lead', 'builder']);
    const note = t('stepIn.someSilent', { stopped: 2, names: 'Writer', count: 1 });
    expect(crew.screen.getTextContent()).toContain(note);

    await act(async () => {
        const state = storage.getState();
        state.applySessions([{ ...state.sessions.writer!, latestTurnId: 'B', latestTurnStatusObservedAt: Date.now() }]);
    });
    await crew.end(['lead', 'builder']);

    expect(crew.screen.getTextContent()).toContain(note);
    expect(crew.screen.findHostByTestId('session-work-standstill-again')).toBeNull();
    expect(crew.screen.findHostByTestId('session-work-stop-again:writer')).toBeNull();
});

const heldBy = (managerSessionId?: string): Partial<Session> => ({ metadata: { ...RESUMABLE.metadata!, sessionExplicitStopV1: {
    v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 1_700_000_000_000, ...(managerSessionId ? { managerSessionId } : {}) } } });

const STOP_REQUESTED = { success: false, code: 'session_stop_requested', recovery: 'wait_for_inactive' } as const;

it('says stopping until the requested helpers end and names the helper left working', async () => {
    boundary.stop.mockImplementation(async (_action: string, id: string) =>
        id === 'builder' ? STOP_REQUESTED : { success: true, stopped: true });
    const crew = await renderCrew([
        { id: 'builder', bucket: 'working', session: RESUMABLE },
        { id: 'writer', bucket: 'working', session: guest },
    ], RESUMABLE);
    await crew.press();
    expect(String(boundary.confirm.mock.calls[0]![1])).toContain('Writer');
    expect(crew.screen.getTextContent()).toContain(t('stepIn.stopping'));
    expect(lines()).toEqual([]);
    await crew.end(['lead', 'builder']);
    expect(crew.screen.getTextContent()).not.toContain(t('stepIn.standsStill'));
    expect(lines()).toEqual([['lead', 'stopped', 'builder']]);
});

it('writes one Stop all after the requested helpers and lead are observed stopped', async () => {
    boundary.stop.mockResolvedValue(STOP_REQUESTED);
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: RESUMABLE }], RESUMABLE);
    await crew.press();
    expect(lines()).toEqual([]);
    await crew.end(['builder']);
    expect(lines()).toEqual([]);
    await crew.end(['lead', 'builder']);
    expect(lines()).toEqual([['lead', 'stopped_all']]);
});

it('after a lost Stop reply and reopening, only an observed end restores Go on', async () => {
    boundary.stop.mockRejectedValue(new Error('connection lost'));
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: heldBy() }], heldBy());
    await crew.press();
    expect(stopped().map(([, id]) => id)).toEqual(['lead', 'builder']);
    await crew.reopen();
    expect(lines()).toEqual([]);
    expect(crew.screen.findHostByTestId('session-crew-go-on')).toBeNull();
    await crew.end(['lead', 'builder']);
    expect(crew.screen.findHostByTestId('session-crew-go-on')).not.toBeNull();
    expect(lines()).toEqual([]);
});

it('goes on with everyone a person stopped, also after the App was opened again', async () => {
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: heldBy() }, { id: 'writer', bucket: 'working', session: heldBy('lead') }], heldBy());
    await crew.end(['lead', 'builder', 'writer']);
    expect(crew.screen.findHostByTestId('session-crew-standstill')).not.toBeNull();
    await crew.screen.pressByTestIdAsync('session-crew-go-on');
    // The lead itself stopped the writer, so whether it goes on stays the lead's decision.
    expect(boundary.goOn.mock.calls.map(([call]) => call.target.sessionId).sort()).toEqual(['builder', 'lead']);
});

it('never says that everything stands still while a helper works', async () => {
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: heldBy() }, { id: 'writer', bucket: 'working' }], heldBy());
    await crew.end(['lead', 'builder']);
    expect(crew.screen.getTextContent()).not.toContain(t('stepIn.standsStill'));
    await crew.end(['lead', 'builder', 'writer']);
    expect(crew.screen.getTextContent()).toContain(t('stepIn.standsStill'));
});

it('says nothing of a standstill while one that confirmed the Stop still runs', async () => {
    boundary.stop.mockResolvedValue({ success: true, stopped: true });
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: heldBy() }, { id: 'writer', bucket: 'working', session: heldBy() }], heldBy());
    await crew.press();
    await crew.end(['builder', 'writer']);
    expect(crew.screen.findHostByTestId('session-work-standstill')).toBeNull();
    expect(crew.control()?.props.accessibilityState?.disabled ?? crew.control()?.props.disabled).toBe(true);
    await crew.end(['lead', 'builder', 'writer']);
    expect(crew.screen.getTextContent()).toContain(t('stepIn.standsStill'));
    // Written to again, the lead works; its helpers still stand.
    await act(async () => { storage.setState(state => ({ sessions: { ...state.sessions, lead: { ...state.sessions.lead!, metadata: RESUMABLE.metadata! } } })); });
    await crew.end(['builder', 'writer']);
    expect(crew.screen.findHostByTestId('session-work-standstill-go-on')).not.toBeNull();
});

it('stops the known helpers at once and the late ones with the same press', async () => {
    boundary.stop.mockResolvedValue({ success: true, stopped: true });
    const helpers = ['builder', 'writer', 'codes', 'tests'];
    const crew = await renderCrew(helpers.map(id => ({ id, bucket: 'working', session: RESUMABLE })), RESUMABLE, undefined, null, 'reading', ['codes', 'tests']);
    await crew.press();
    expect(stopped().map(([, id]) => id)).toEqual(['lead', 'builder', 'writer']);
    await crew.end(['lead', 'builder', 'writer']);
    const words = crew.screen.getTextContent();
    expect(words).not.toContain(t('stepIn.standsStill'));
    expect(words).toContain(t('stepIn.line.stopped', { count: 3 }));
    await crew.settle('known', ['lead', 'builder', 'writer']);
    expect(stopped().map(([, id]) => id)).toEqual(['lead', 'builder', 'writer', 'codes', 'tests']);
    expect(crew.screen.getTextContent()).not.toContain(t('stepIn.standsStill'));
    await crew.end(['lead', ...helpers]);
    expect(crew.screen.getTextContent()).toContain(t('stepIn.standsStill'));
    // One press, one question, one line.
    expect(boundary.confirm).toHaveBeenCalledOnce();
    expect(lines()).toEqual([['lead', 'stopped_all']]);
    // Whoever works again later was not meant by it.
    await crew.end(['lead', 'builder', 'writer', 'codes']);
    expect(stopped()).toHaveLength(5);
});

it('says that others may run when the Home could not name every helper', async () => {
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: heldBy() }], heldBy(), undefined, null, 'unknown');
    await crew.press();
    expect(boundary.confirm.mock.calls[0]![1]).toContain(t('stepIn.othersUnknown'));
    await crew.end(['lead', 'builder']);
    const words = crew.screen.getTextContent();
    expect(words).not.toContain(t('stepIn.standsStill'));
    expect(words).toContain(t('stepIn.othersUnknown'));
});

/** After a reload with only the chat open: the App holds the lead and one helper whole, the others by their list names. */
async function reopenChat(readable: (id: string) => boolean) {
    const helpers = ['builder', 'writer', 'tester', 'mailer', 'painter', 'checker'];
    const crew = await renderCrew(helpers.map(id => ({ id, bucket: 'working', session: heldBy() })), heldBy());
    const whole = storage.getState().sessions;
    const listed = (id: string) => ({ ...buildSessionListRenderableFromSession({ ...whole[id]!, active: false, latestTurnStatus: 'cancelled' }), metadata: { path: '/work', host: 'runner', name: id } });
    storage.setState({ sessions: { lead: whole.lead!, builder: whole.builder! },
        sessionListRowsByServerId: { home: Object.fromEntries(helpers.slice(1).map(id => [id, listed(id)])) } });
    await crew.end(['lead', ...helpers]);
    // The read that leaves for the Home.
    const read = vi.spyOn(sync, 'readSessionSnapshots').mockImplementation(async ids => {
        return new Map(ids.filter(readable).map(id => [id, { ...whole[id]!, active: false, latestTurnStatus: 'cancelled' }]));
    });
    return { ...crew, helpers, read };
}
const asked = () => boundary.goOn.mock.calls.map(([call]) => call.target.sessionId).sort();

it('goes on with everyone after a reload with only the chat open', async () => {
    const { screen, helpers, read } = await reopenChat(() => true);
    try {
        expect(screen.getTextContent()).toContain(t('stepIn.standsStill'));
        await screen.pressByTestIdAsync('session-work-standstill-go-on');
        expect(asked()).toEqual(['lead', ...helpers].sort());
        expect(lines()).toEqual([['lead', 'went_on_all']]);
    } finally { read.mockRestore(); }
});

it('names the one it could not read, and goes on with only that one from there', async () => {
    let offline = 'mailer';
    const { screen, end, helpers, read } = await reopenChat(id => id !== offline);
    try {
        await screen.pressByTestIdAsync('session-work-standstill-go-on');
        expect(asked()).toEqual(['lead', ...helpers].filter(id => id !== 'mailer').sort());
        expect(lines()).toEqual([['lead', 'went_on_all', 'mailer']]);
        await end(['mailer']);
        const note = screen.getTextContent();
        expect(note).toContain(t('stepIn.noAnswer'));
        expect(note).toMatch(/Go on with [^.]*mailer/i);
        boundary.goOn.mockClear();
        offline = '';
        await screen.pressByTestIdAsync('session-work-standstill-go-on');
        expect(asked()).toEqual(['mailer']);
    } finally { read.mockRestore(); }
});

it('offers Go on from the owner displays and reads only the chosen helper on press', async () => {
    const stopped = buildSessionStopHoldV1({ rawSession: { id: 'builder' }, executionAuthority: 'present_user',
        stopIntent: 'explicit_stop', requestId: 'private-stop', requestedAtMs: 1_700_000_000_000 });
    if (stopped.kind !== 'hold') throw new Error('Expected the person’s Stop to hold');
    const helper = { metadata: { ...RESUMABLE.metadata!, sessionExplicitStopV1: stopped.stop } };
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: helper },
        { id: 'writer', bucket: 'working', session: helper }, { id: 'tester', bucket: 'working', session: helper }]);
    await crew.end(['builder', 'writer', 'tester']);
    const { lead, builder, writer, tester } = storage.getState().sessions;
    const listed = (session: Session, older = false) => {
        const owner = createSessionOwnerMetadataV1({ metadata: session.metadata! });
        if (!owner.ok) throw new Error('Expected valid owner metadata');
        const shared = projectSessionSharedMetadataV1({ metadata: session.metadata });
        const display = projectSessionDisplayV1({ sharedMetadata: shared, ownerMetadata: owner.ownerMetadata });
        return buildSessionListRenderableFromSession({ ...session, metadata: MetadataSchema.parse({ ...session.metadata, ...shared }), metadataLayoutVersion: 1 },
            undefined, undefined, undefined, older ? { ...display, owner: { ...display.owner!, personExplicitStopAtMs: undefined } } : display);
    };
    const read = vi.spyOn(sync, 'readSessionSnapshots').mockImplementation(async () => {
        return new Map([['builder', builder!]]);
    });
    try {
        await crew.reopen();
        await act(async () => { storage.setState({ sessions: { lead: lead! },
            sessionListRowsByServerId: { home: { builder: listed(builder!), writer: listed(writer!), tester: listed(tester!, true) } } }); });
        await crew.end(['builder', 'writer', 'tester']);
        expect(read).not.toHaveBeenCalled();
        expect(crew.screen.findHostByTestId('session-crew-go-on:builder')).not.toBeNull();
        expect(crew.screen.findHostByTestId('session-crew-go-on:writer')).not.toBeNull();
        expect(crew.screen.findHostByTestId('session-crew-go-on:tester')).toBeNull();
        await crew.screen.pressByTestIdAsync('session-crew-go-on:builder');
        expect(read.mock.calls.map(([ids]) => ids)).toEqual([['builder']]);
        expect(asked()).toEqual(['builder']);
    } finally { read.mockRestore(); }
});

it('goes on with a helper stopped here whose Session the App holds only by its list name by now', async () => {
    const builderAndWriter = [{ id: 'builder', bucket: 'working', session: RESUMABLE }, { id: 'writer', bucket: 'working', session: RESUMABLE }] as const;
    const crew = await renderCrew(builderAndWriter, RESUMABLE);
    await crew.press();
    await crew.end(['lead', 'builder', 'writer']);
    expect(crew.screen.getTextContent()).toContain(t('stepIn.standsStill'));
    // A newer page of the list took the helpers' own data away; nothing on the screen changed.
    const whole = storage.getState().sessions;
    const listed = (id: string) => ({ ...buildSessionListRenderableFromSession(whole[id]!), metadata: { path: '/work', host: 'runner', name: id } });
    await act(async () => { storage.setState({ sessions: { lead: whole.lead! },
        sessionListRowsByServerId: { home: { builder: listed('builder'), writer: listed('writer') } } }); });
    const read = vi.spyOn(sync, 'readSessionSnapshots').mockImplementation(async ids => {
        return new Map(ids.filter(id => id !== 'writer').map(id => [id, whole[id]!]));
    });
    try {
        await crew.screen.pressByTestIdAsync('session-work-standstill-go-on');
        expect(asked()).toEqual(['builder', 'lead']);
        // The one it could not read is named, with the reason, and can be asked again.
        const note = crew.screen.getTextContent();
        expect(note).toContain(t('stepIn.noAnswer'));
        expect(note).toMatch(/Go on with writer/i);
    } finally { read.mockRestore(); }
});

it('offers one helper a person stopped earlier to go on while the others work', async () => {
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: heldBy() }, { id: 'writer', bucket: 'working' }]);
    await crew.end(['builder']);
    expect(crew.screen.findHostByTestId('session-crew-standstill')).toBeNull();
    await crew.screen.pressByTestIdAsync('session-crew-go-on:builder');
    expect(boundary.goOn.mock.calls.map(([call]) => call.target.sessionId)).toEqual(['builder']);
    expect(lines()).toEqual([['lead', 'went_on', 'builder']]);
});

it('explains why a helper can no longer go on by the time of the press', async () => {
    const crew = await renderCrew([{ id: 'builder', bucket: 'working', session: heldBy() }, { id: 'writer', bucket: 'working' }]);
    await crew.end(['builder']);
    await act(async () => { storage.setState(state => ({ sessions: { ...state.sessions, builder: { ...state.sessions.builder!, archivedAt: 1 } } })); });
    await crew.screen.pressByTestIdAsync('session-crew-go-on:builder');
    expect(boundary.goOn).not.toHaveBeenCalled();
    expect(crew.screen.getTextContent()).toContain(t('session.participants.bulk.reasonCannotResume'));
});

it('leaves a lead that was stopped alone to its own chat', async () => {
    const crew = await renderCrew([{ id: 'builder', bucket: 'recent' }], heldBy());
    await crew.end(['lead']);
    expect(crew.screen.findHostByTestId('session-work-standstill')).toBeNull();
});

it('saves the work as Tasks from the helper that has none to hold', async () => {
    const save = vi.fn();
    const { screen } = await renderCrew([{ id: 'builder', bucket: 'working' }], {}, undefined, save);
    const menu = screen.findAllByType(DropdownMenu).find(node => node.props.items?.some((entry: { testID?: string }) => entry.testID === 'session-work-pause:builder'))!;
    await act(async () => menu.props.onSelect('pause-new'));
    await screen.pressByTestIdAsync('session-work-pause-save:builder');
    expect(save).toHaveBeenCalledOnce();
    expect(screen.findHostByTestId('session-work-cannot-pause:builder')).toBeNull();
});

it('says that a helper without saved Tasks cannot be held, and stops only that one from there', async () => {
    const { screen } = await renderCrew([{ id: 'builder', bucket: 'working' }, { id: 'writer', bucket: 'working' }]);
    const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.items?.some((entry: { testID?: string }) => entry.testID === 'session-work-pause:builder'))!;
    await act(async () => menu().props.onSelect('pause-new'));
    expect(screen.findHostByTestId('session-work-cannot-pause:builder')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('stepIn.pause.byItself', { name: 'Builder' }));
    expect(boundary.stop).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('session-work-pause-stop:builder');
    expect(stopped().map(([, id]) => id)).toEqual(['builder']);
    expect(screen.findHostByTestId('session-work-cannot-pause:builder')).toBeNull();
});
