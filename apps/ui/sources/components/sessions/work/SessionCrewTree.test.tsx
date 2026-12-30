import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { snapshotSessionRolesAtSpawnV1, type SessionCrewRosterV1, type SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { SESSION_WORK_EVENT_LOCAL_ID_PREFIX, SESSION_WORK_EVENT_SIDECAR_KEY } from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { renderScreen, standardCleanup } from '@/dev/testkit';

import { ExecutionRunPublicStateSchema, type ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { getResolvedAgentCatalogEntries } from '@/agents/backendCatalog/agentCatalogProjection';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { subscribeRunningExecutionRunRoster } from '@/sync/runtime/executionRuns/executionRunActivityBus';

import type { SessionAgentActivityRow } from '@/components/sessions/agents/presentation/sessionAgentActivityRows';

import { projectSessionCrewTree } from './projectSessionCrewTree';
import { SessionCrewTree } from './SessionCrewTree';
import type { WorkItem } from './workProjection';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
afterEach(standardCleanup);

const session = (key: string): WorkItem => ({
    key, kind: 'session', parentKey: null, title: key, agentId: null, level: 0, facts: [], progress: null,
    status: { state: 'working', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
    open: { kind: 'session', sessionId: key },
});

it('draws the started rows as elbows under the lead, then who has not started, then the closing line', async () => {
    const rows: SessionCrewRowV1[] = ['planner', 'builder', 'writer'].map(rowId => ({ rowId, as: 'session', label: rowId, job: 'Do the work' }));
    const started = [session('planner-session'), session('builder-session')];
    const tree = projectSessionCrewTree({ rows, rowIdByItemKey: new Map([['planner-session', 'planner'], ['builder-session', 'builder']]),
        groups: { needsYou: [], working: started, recent: [], archived: [] } });
    const onEditRow = vi.fn();
    const screen = await renderScreen(<SessionCrewTree onEditRow={onEditRow} inner={tree.roots} groups={tree.groups} title="Ship 3.0" sessionId="lead" serverId="home" presented reportsRead
        roles={snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows } })}
        onPressWaiting={() => {}} onOpenItem={() => {}} readRun={() => null} renderArchivedAction={() => null}
        footer={React.createElement('CrewFooter', { testID: 'closing-line' })} />);
    const guide = (id: string) => screen.findAllByType(Item).find(row => row.props.testID === id)?.props.treeGuide;
    expect(guide('session-crew-open:planner-session')).toEqual({ continues: [], last: false });
    expect(guide('session-crew-open:builder-session')).toEqual({ continues: [], last: true });
    const order = screen.findAll(node => ['session-crew-lead', 'session-crew-open:planner-session', 'session-crew-pending', 'closing-line']
        .includes(String(node.props.testID))).map(node => String(node.props.testID));
    expect([...new Set(order)]).toEqual(['session-crew-lead', 'session-crew-open:planner-session', 'session-crew-pending', 'closing-line']);
    // Who has not started opens to its row, and that row to its own form.
    await act(async () => { screen.findAllByType(ExpandableItem).find(row => row.props.testID === 'session-crew-pending')!.props.onExpandedChange(true); });
    await act(async () => { screen.findAllByType(Item).find(row => row.props.testID === 'session-crew-pending-row:writer')!.props.onPress!(); });
    expect(onEditRow).toHaveBeenCalledWith(rows[2]);
});

it('shows the member that needs the person\u2019s own account and connects one on its row', async () => {
    const rows: SessionCrewRowV1[] = [{ rowId: 'writer', as: 'session', label: 'Writer', job: 'Write it' }];
    const tree = projectSessionCrewTree({ rows, rowIdByItemKey: new Map(), groups: NO_WORK });
    const claude = getResolvedAgentCatalogEntries({ enabledAgentIds: ['claude'] })[0]!;
    const { purpose, service } = claude.connectedAccounts[0]!;
    const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://crew-account.test', serverIdentityId: 'srv_crew_account', accountId: 'person',
        request: async url => new URL(String(url)).pathname === '/v1/account/encryption'
            ? Response.json({ mode: 'plain', updatedAt: 1 }) : Response.json({}, { status: 404 }),
    });
    const panel = (accountMissing?: React.ComponentProps<typeof SessionCrewTree>['accountMissing']) => <SessionCrewTree accountMissing={accountMissing}
        inner={tree.roots} groups={tree.groups} title="Ship 3.0" sessionId="lead" serverId={connection.serverId} presented reportsRead
        roles={snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows } })}
        onPressWaiting={() => {}} onOpenItem={() => {}} readRun={() => null} renderArchivedAction={() => null} />;
    const shown = vi.spyOn(Modal, 'show').mockReturnValue('connect');
    const screen = await renderScreen(panel());
    try {
        expect(screen.findHostByTestId('session-crew-pending-row:writer')).toBeNull();
        await screen.update(panel({ rowId: 'writer', purpose: { consumer: claude.identity!, purpose }, onSettled: () => {} }));
        expect(screen.getTextContent()).toContain(t('crews.ownAccountMissing'));
        await screen.pressByTestIdAsync('session-crew-pending-row:writer.account.action');
        expect(shown.mock.lastCall![0].props).toMatchObject({ request: { service, intent: 'link' } });
    } finally {
        shown.mockRestore();
        await screen.unmount();
        await connection.dispose();
    }
});

it('claims nobody has not started once another lead took over, unless helpers stayed here', async () => {
    const initial = storage.getState();
    const rows: SessionCrewRowV1[] = [{ rowId: 'hours', as: 'session', label: 'Hours', job: 'Opening hours' }];
    const chat = (kind: string | null) => {
        storage.setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId: 'home' }) }, sessionMessages: {} });
        storage.getState().applyMessages('lead', kind === null ? [] : [{
            role: 'event', id: 'line', seq: 1, localId: `${SESSION_WORK_EVENT_LOCAL_ID_PREFIX}line`, createdAt: 1, isSidechain: false,
            content: { type: 'message', message: 'Codex leads from now on',
                [SESSION_WORK_EVENT_SIDECAR_KEY]: { v: 1, kind, accountId: 'nora', helpers: [{ name: 'Codex', sessionId: 'new-lead' }] } },
        }]);
    };
    const claims = async (working: readonly WorkItem[]) => {
        const tree = projectSessionCrewTree({ rows, rowIdByItemKey: new Map(), groups: { ...NO_WORK, working } });
        const screen = await renderScreen(<SessionCrewTree inner={tree.roots} groups={tree.groups} title="Ship 3.0" sessionId="lead" serverId="home" presented reportsRead
            roles={snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows } })}
            onPressWaiting={() => {}} onOpenItem={() => {}} readRun={() => null} renderArchivedAction={() => null} />);
        const shown = screen.findAllByType(ExpandableItem).some(item => item.props.testID === 'session-crew-pending');
        await screen.unmount();
        return shown;
    };
    try {
        chat(null);
        expect(await claims([])).toBe(true);
        chat('paused');
        expect(await claims([])).toBe(true);
        chat('lead_changed');
        expect(await claims([])).toBe(false);
        // Only some went over: this Session still leads the others.
        expect(await claims([session('holidays')])).toBe(true);
    } finally {
        storage.setState(initial, true);
    }
});

it('says which Crew the ones who have not started come from', async () => {
    const rows: SessionCrewRowV1[] = [{ rowId: 'writer', as: 'session', label: 'Writer', job: 'Write it' }];
    const tree = projectSessionCrewTree({ rows, rowIdByItemKey: new Map(), groups: NO_WORK });
    const sentence = async (source: SessionCrewRosterV1['source']) => {
        const screen = await renderScreen(<SessionCrewTree inner={tree.roots} groups={tree.groups} title="Ship 3.0" sessionId="lead" serverId="home" presented reportsRead
            roles={snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source, rows } })}
            onPressWaiting={() => {}} onOpenItem={() => {}} readRun={() => null} renderArchivedAction={() => null} />);
        const subtitle = screen.findAllByType(Item).find(row => String(row.props.title).startsWith(t('sessionWork.crewSetup.pending', { names: 'Writer' })))!.props.subtitle;
        await screen.unmount();
        return subtitle;
    };
    const release = { crewId: 'release', crewName: 'Release crew', revision: { headerVersion: 1, bodyVersion: 1 } };
    expect(await sentence({ kind: 'crew', ...release })).toBe('From Release crew');
    expect(await sentence({ kind: 'session_edit', sessionId: 'lead', crew: { kind: 'crew', ...release } })).toBe(joinHappierFacts('From Release crew', 'Edited here'));
    expect(await sentence({ kind: 'account' })).toBeUndefined();
});

const NO_WORK = { needsYou: [], working: [], recent: [], archived: [] };
const crewRows: SessionCrewRowV1[] = [
    { rowId: 'deckhand', as: 'session', label: 'Deckhand', job: 'Do the work' },
    { rowId: 'scribe', as: 'subagent', label: 'Scribe', job: 'Write it down', parentRowId: 'deckhand' },
];

it('opens the Run when a Crew helper has no transcript detail', async () => {
    const helper: SessionAgentActivityRow = {
        entry: { id: 'subagent:helper', kind: 'subagent', detailState: 'unloaded', provenance: 'headline',
            status: 'running', title: 'Find examples', metaDetail: null, startedAtMs: null, endedAtMs: null,
            parentId: 'execution_run:run_parent', runId: 'run_parent', sidechainId: null, subagentId: null, attentionKinds: [] },
        subagent: { id: 'subagent:helper', kind: 'subagent_sidechain', status: 'running', display: { title: 'Find examples' },
            transcript: {}, recipient: null, timestamps: {},
            capabilities: { canOpen: false, canSend: false, canStop: false, canLaunchChild: false, canDelete: false, canOpenAdvancedRun: false } },
    };
    const run: WorkItem = {
        ...session('agent:execution_run:run_parent'), kind: 'background_run',
        open: { kind: 'agent_activity', entryId: 'execution_run:run_parent', subagentId: null, runId: 'run_parent' },
    };
    const child: WorkItem = {
        ...session('agent:subagent:helper'), kind: 'agent', parentKey: run.key,
        open: { kind: 'agent_activity', entryId: helper.entry.id, subagentId: null, runId: 'run_parent' },
    };
    const rows: SessionCrewRowV1[] = [{ rowId: 'scribe', as: 'subagent', label: 'Scribe', job: 'Write it down' }];
    const tree = projectSessionCrewTree({ rows, rowIdByItemKey: new Map([[run.key, 'scribe']]),
        groups: { ...NO_WORK, working: [run, child] } });
    const openRun = vi.fn();
    const openHelper = vi.fn();
    const screen = await renderScreen(<SessionCrewTree inner={tree.roots} groups={tree.groups} title="Ship 3.0"
        sessionId="lead" serverId="home" presented reportsRead
        roles={snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows } })}
        onPressWaiting={() => {}} onOpenItem={openRun} renderArchivedAction={() => null}
        readRun={item => item === child ? { row: helper, onPress: openHelper, onOpenFull: openHelper,
            readParentRunPress: runId => runId === 'run_parent' ? openRun : undefined } : null} />);

    await screen.pressByTestIdAsync('session-subagent-row:subagent:helper');
    expect(openRun).toHaveBeenCalledTimes(1);
    expect(openHelper).not.toHaveBeenCalled();
});

it('calls only the Session that leads the crew its lead', async () => {
    const qualifier = async (branchRowId?: string) => {
        const screen = await renderScreen(<SessionCrewTree inner={[]} groups={NO_WORK} title="Deckhand" sessionId="member" serverId="home" presented reportsRead
            roles={{ ...snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows: crewRows, ...(branchRowId ? { branchRowId } : {}) } }) }}
            onPressWaiting={() => {}} onOpenItem={() => {}} readRun={() => null} renderArchivedAction={() => null} />);
        const found = screen.findAllByType(Item)[0]!.props.titleQualifier;
        await screen.unmount();
        return found;
    };
    expect(await qualifier()).toBe(t('crews.lead'));
    expect(await qualifier('deckhand')).toBeUndefined();
});

it('says what a member started, and claims nobody has not started before its Run list answers', async () => {
    const initial = storage.getState();
    let answer: (runs: readonly ExecutionRunPublicState[]) => void = () => {};
    const listed = new Promise<readonly ExecutionRunPublicState[]>(resolve => { answer = resolve; });
    // The first reader of a Session's Run list supplies the one shared read.
    const release = subscribeRunningExecutionRunRoster({ serverId: 'home', sessionId: 'deckhand-session' }, () => {}, () => listed);
    storage.setState({ sessions: { 'deckhand-session': createSessionFixture({ id: 'deckhand-session', serverId: 'home' }) } });
    const tree = projectSessionCrewTree({ rows: crewRows, rowIdByItemKey: new Map([['deckhand-session', 'deckhand']]),
        groups: { needsYou: [], working: [session('deckhand-session')], recent: [], archived: [] } });
    const screen = await renderScreen(<SessionCrewTree inner={tree.roots} groups={tree.groups} title="Ship 3.0" sessionId="lead" serverId="home" presented reportsRead
        roles={snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows: crewRows } })}
        onPressWaiting={() => {}} onOpenItem={() => {}} readRun={() => null} renderArchivedAction={() => null} />);
    const pending = () => screen.findAllByType(ExpandableItem).filter(item => item.props.testID === 'session-crew-pending');
    const row = (id: string) => screen.findAllByType(Item).find(item => String(item.props.testID).startsWith(id));
    try {
        await act(async () => { screen.findAllByType(ExpandableItem).find(item => item.props.testID === 'session-crew-branch:deckhand-session')!.props.onExpandedChange(true); });
        expect(pending()).toHaveLength(0);
        await act(async () => {
            answer([ExecutionRunPublicStateSchema.parse({
                runId: 'run_scribe', callId: 'call', sidechainId: 'side', intent: 'delegate', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only', retentionPolicy: 'ephemeral',
                runClass: 'bounded', ioMode: 'request_response',
                launchOrigin: { kind: 'session', sessionId: 'deckhand-session', crewRowId: 'scribe' },
            })]);
            await listed;
        });
        expect(row('session-crew-activity:')?.props).toMatchObject({ title: 'Scribe', treeGuide: { continues: [false], last: true } });
        expect(pending()).toHaveLength(0);
    } finally {
        await screen.unmount();
        release();
        storage.setState(initial, true);
    }
});
