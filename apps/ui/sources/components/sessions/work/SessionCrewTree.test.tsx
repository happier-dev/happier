import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { snapshotSessionRolesAtSpawnV1, type SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { renderScreen, standardCleanup } from '@/dev/testkit';

import { t } from '@/text';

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
    const screen = await renderScreen(<SessionCrewTree onEditRow={onEditRow} inner={tree.roots} title="Ship 3.0" sessionId="lead" serverId="home" presented
        roles={snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows } })}
        onOpenItem={() => {}} renderRun={() => null} renderArchivedAction={() => null}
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

const crewRows: SessionCrewRowV1[] = [
    { rowId: 'deckhand', as: 'session', label: 'Deckhand', job: 'Do the work' },
    { rowId: 'scribe', as: 'subagent', label: 'Scribe', job: 'Write it down', parentRowId: 'deckhand' },
];

it('calls only the Session that leads the crew its lead', async () => {
    const qualifier = async (branchRowId?: string) => {
        const screen = await renderScreen(<SessionCrewTree inner={[]} title="Deckhand" sessionId="member" serverId="home" presented
            roles={{ ...snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows: crewRows, ...(branchRowId ? { branchRowId } : {}) } }) }}
            onOpenItem={() => {}} renderRun={() => null} renderArchivedAction={() => null} />);
        const found = screen.findAllByType(Item)[0]!.props.titleQualifier;
        await screen.unmount();
        return found;
    };
    expect(await qualifier()).toBe(t('crews.lead'));
    expect(await qualifier('deckhand')).toBeUndefined();
});
