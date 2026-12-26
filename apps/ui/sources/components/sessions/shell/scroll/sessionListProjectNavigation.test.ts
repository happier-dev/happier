import { describe, expect, it } from 'vitest';

import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';

import {
    collectSessionListProjectHeaderGroupKeys,
    findSessionListSessionRowByKey,
    resolveSessionListProjectHeaderIndex,
    resolveSessionListRowProjectGroupKey,
} from './sessionListProjectNavigation';

type HeaderItem = Extract<SessionListViewItem, { type: 'header' }>;
type SessionRow = Extract<SessionListViewItem, { type: 'session' }>;

const PROJECT_KEY = 'server:server-a:project:alpha';
const OTHER_PROJECT_KEY = 'server:server-a:project:beta';
const PINNED_GROUP_KEY = 'pinned-v1';

function makeSession(id: string, active: boolean): SessionListRenderableSession {
    return {
        id,
        seq: 0,
        createdAt: 0,
        updatedAt: 0,
        active,
        activeAt: 0,
        archivedAt: null,
        metadata: null,
        metadataVersion: 0,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 0,
        hasUnreadMessages: false,
        keepVisibleWhenInactive: false,
    };
}

function sectionHeader(headerKind: 'active' | 'inactive'): HeaderItem {
    return { type: 'header', title: headerKind, headerKind, serverId: 'server-a' };
}

function projectHeader(groupKey: string, section: HeaderItem['projectSection']): HeaderItem {
    return { type: 'header', title: groupKey, headerKind: 'project', groupKey, projectSection: section, serverId: 'server-a' };
}

function sessionRow(id: string, overrides: Partial<SessionRow> = {}): SessionRow {
    const section = overrides.section ?? 'active';
    return {
        type: 'session',
        session: makeSession(id, section === 'active'),
        section,
        groupKey: PROJECT_KEY,
        groupKind: 'project',
        serverId: 'server-a',
        ...overrides,
    };
}

/** A row a placement lifted out of its project into a global group. */
function liftedRow(id: string, section: 'active' | 'inactive', homeGroupKey: string): SessionRow {
    return sessionRow(id, { section, groupKey: PINNED_GROUP_KEY, groupKind: 'pinned', pinned: true, homeGroupKey });
}

function buildSplitList(): SessionListViewItem[] {
    return [
        sectionHeader('active'), // 0
        projectHeader(PROJECT_KEY, 'active'), // 1
        sessionRow('a1'), // 2
        projectHeader(OTHER_PROJECT_KEY, 'active'), // 3
        sessionRow('a2', { groupKey: OTHER_PROJECT_KEY }), // 4
        sectionHeader('inactive'), // 5
        projectHeader(PROJECT_KEY, 'inactive'), // 6
        sessionRow('i1', { section: 'inactive' }), // 7
    ];
}

describe('resolveSessionListProjectHeaderIndex', () => {
    it('finds the header of the project the row is filed under, in the row\'s own activity section', () => {
        const items = buildSplitList();

        expect(resolveSessionListProjectHeaderIndex(items, sessionRow('a1'))).toBe(1);
        expect(resolveSessionListProjectHeaderIndex(items, sessionRow('i1', { section: 'inactive' }))).toBe(6);
        expect(resolveSessionListProjectHeaderIndex(items, sessionRow('a2', { groupKey: OTHER_PROJECT_KEY }))).toBe(3);
    });

    it('finds the project of a row lifted out of it, by the group it came from and its activity', () => {
        const items = [liftedRow('p-active', 'active', PROJECT_KEY), liftedRow('p-inactive', 'inactive', PROJECT_KEY), ...buildSplitList()];

        expect(resolveSessionListProjectHeaderIndex(items, items[0] as SessionRow)).toBe(3);
        expect(resolveSessionListProjectHeaderIndex(items, items[1] as SessionRow)).toBe(8);
    });

    it('ignores the folder a row is filed under', () => {
        const items = buildSplitList();
        const inFolder = sessionRow('i1', { section: 'inactive', groupKey: `${PROJECT_KEY}:folder:planning`, groupKind: 'folder' });
        const liftedFromFolder = liftedRow('p', 'active', `${PROJECT_KEY}:folder:planning`);

        expect(resolveSessionListProjectHeaderIndex(items, inFolder)).toBe(6);
        expect(resolveSessionListProjectHeaderIndex(items, liftedFromFolder)).toBe(1);
    });

    it('falls back to the project\'s other section when its own section no longer lists the project', () => {
        // Every active session of the project was lifted away, so its Active header is gone.
        const items = buildSplitList().filter((_, index) => index !== 1);

        expect(resolveSessionListProjectHeaderIndex(items, liftedRow('p', 'active', PROJECT_KEY))).toBe(5);
    });

    it('uses the single project header of an undivided list for rows in either activity state', () => {
        const items: SessionListViewItem[] = [
            { type: 'header', title: 'Sessions', headerKind: 'sessions', serverId: 'server-a' },
            projectHeader(PROJECT_KEY, 'sessions'),
            sessionRow('a1'),
            sessionRow('i1', { section: 'inactive' }),
        ];

        expect(resolveSessionListProjectHeaderIndex(items, sessionRow('a1'))).toBe(1);
        expect(resolveSessionListProjectHeaderIndex(items, sessionRow('i1', { section: 'inactive' }))).toBe(1);
        expect(resolveSessionListProjectHeaderIndex(items, liftedRow('p', 'inactive', PROJECT_KEY))).toBe(1);
    });

    it('has no target when the list shows no header for the row\'s project', () => {
        const items = buildSplitList();

        expect(resolveSessionListProjectHeaderIndex(items, liftedRow('p', 'active', 'server:server-a:project:gone'))).toBeNull();
        // Date groups and shared groups are not projects.
        expect(resolveSessionListProjectHeaderIndex(items, sessionRow('d', { groupKey: 'server:server-a:inactive:day:2026-05-04', groupKind: 'date' }))).toBeNull();
        expect(resolveSessionListProjectHeaderIndex(items, sessionRow('n', { groupKey: undefined, groupKind: undefined }))).toBeNull();
        expect(resolveSessionListProjectHeaderIndex([], sessionRow('a1'))).toBeNull();
    });

    it('only treats project headers as targets', () => {
        const items: SessionListViewItem[] = [
            { type: 'header', title: 'Folder', headerKind: 'folder', groupKey: PROJECT_KEY, projectSection: 'active', serverId: 'server-a' },
            sessionRow('a1'),
        ];

        expect(resolveSessionListProjectHeaderIndex(items, sessionRow('a1'))).toBeNull();
    });
});

describe('resolveSessionListRowProjectGroupKey', () => {
    it('names the project of a row whether it sits in its project, a folder of it, or was lifted out of either', () => {
        expect(resolveSessionListRowProjectGroupKey(sessionRow('a'))).toBe(PROJECT_KEY);
        expect(resolveSessionListRowProjectGroupKey(sessionRow('a', { groupKey: `${PROJECT_KEY}:folder:f` }))).toBe(PROJECT_KEY);
        expect(resolveSessionListRowProjectGroupKey(liftedRow('a', 'active', PROJECT_KEY))).toBe(PROJECT_KEY);
        expect(resolveSessionListRowProjectGroupKey(liftedRow('a', 'active', `${PROJECT_KEY}:folder:f`))).toBe(PROJECT_KEY);
    });

    it('has no project for a row without a group', () => {
        expect(resolveSessionListRowProjectGroupKey(sessionRow('a', { groupKey: undefined }))).toBeNull();
        expect(resolveSessionListRowProjectGroupKey(sessionRow('a', { groupKey: '  ' }))).toBeNull();
    });
});

describe('collectSessionListProjectHeaderGroupKeys', () => {
    it('lists the project headers the list shows, once per project across its sections', () => {
        const items: SessionListViewItem[] = [
            ...buildSplitList(),
            { type: 'header', title: 'Today', headerKind: 'date', groupKey: 'server:server-a:inactive:day:2026-05-04', serverId: 'server-a' },
            { type: 'header', title: 'Pinned', headerKind: 'pinned', groupKey: PINNED_GROUP_KEY },
        ];

        expect([...collectSessionListProjectHeaderGroupKeys(items)].sort()).toEqual([PROJECT_KEY, OTHER_PROJECT_KEY]);
    });

    it('is empty for a list without project headers', () => {
        expect(collectSessionListProjectHeaderGroupKeys([sessionRow('a1')]).size).toBe(0);
        expect(collectSessionListProjectHeaderGroupKeys([]).size).toBe(0);
    });
});

describe('findSessionListSessionRowByKey', () => {
    it('finds a row by its server-scoped session key', () => {
        const items = buildSplitList();

        expect(findSessionListSessionRowByKey(items, 'server-a:i1')).toBe(items[7]);
        expect(findSessionListSessionRowByKey(items, 'server-a:a2')).toBe(items[4]);
    });

    it('finds a row without a server by its bare session id', () => {
        const row = sessionRow('solo', { serverId: undefined });

        expect(findSessionListSessionRowByKey([row], 'solo')).toBe(row);
    });

    it('returns null for a session the list does not show', () => {
        expect(findSessionListSessionRowByKey(buildSplitList(), 'server-a:missing')).toBeNull();
        expect(findSessionListSessionRowByKey(buildSplitList(), 'server-b:a1')).toBeNull();
    });
});
