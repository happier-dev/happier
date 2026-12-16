import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { SessionOrganizationSnapshot } from '@happier-dev/protocol/sessions/organization/snapshot';
import { countStoreNotifications } from '@/dev/testkit';

import { buildSessionOrganizationServerKey, buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization';

import {
    createSessionOrganizationDomain,
    type SessionOrganizationDomain,
} from './sessionOrganization';

type State = SessionOrganizationDomain;

function createHarness() {
    const store = createStore<State>((set, get) => createSessionOrganizationDomain({ set, get }));
    return { get: store.getState, subscribe: store.subscribe };
}

function emptySnapshot(input: Partial<SessionOrganizationSnapshot> = {}): SessionOrganizationSnapshot {
    return {
        schemaVersion: 1,
        version: input.version ?? 1,
        pins: input.pins ?? [],
        folders: input.folders ?? [],
        folderAssignments: input.folderAssignments ?? [],
        tags: input.tags ?? [],
        tagAssignments: input.tagAssignments ?? [],
        orderEntries: input.orderEntries ?? [],
        labels: input.labels ?? [],
        ...(input.attentionStandings === undefined
            ? {}
            : { attentionStandings: input.attentionStandings }),
    };
}

describe('createSessionOrganizationDomain', () => {
    it('applies Account Workflow memberships and leaves the same-id Session on its own section', () => {
        const { get } = createHarness();
        const sessionKey = buildSessionOrganizationSessionKey('home', 'same-id');
        get().applySessionFolderAssignments('home', [{ sessionId: 'same-id', folderId: 'session-section' }]);
        const request = { entityKind: 'workflow' as const, includeAllFolderAssignments: true, includeFolders: false };
        get().applySessionOrganizationSnapshot('home', emptySnapshot(), request);
        expect(get().organizationWorkflowFolderAssignmentsByServerId.home).toBeUndefined();
        get().applySessionOrganizationSnapshot('home', {
            ...emptySnapshot(),
            entityFolderAssignments: [{ entityKind: 'workflow', entityId: 'same-id', folderId: 'workflow-section' }],
        }, request);
        expect(get().organizationWorkflowFolderAssignmentsByServerId.home).toEqual({ 'same-id': 'workflow-section' });
        expect(get().sessionOrganizationFolderAssignmentsBySessionKey[sessionKey]?.folderId).toBe('session-section');
        get().acknowledgeWorkflowFolderAssignment('home', 'same-id', null);
        expect(get().organizationWorkflowFolderAssignmentsByServerId.home).toEqual({});
        get().clearSessionOrganizationForServer('home');
        expect(get().organizationWorkflowFolderAssignmentsByServerId.home).toBeUndefined();
    });

    it('retains per-Home appearances, suppresses equal echoes, and detects support only on requested snapshots', () => {
        const harness = createHarness();
        const appearance = { sessionId: 's1', display: { t: 'plain' as const, v: { color: { kind: 'custom', hex: '#123456' } } }, updatedAt: 1 };
        const snapshot = { ...emptySnapshot(), sessionAppearances: [appearance] };
        harness.get().applySessionOrganizationSnapshot('srv-a', snapshot, { includeSessionAppearances: true });
        const before = harness.get();
        const key = buildSessionOrganizationSessionKey('srv-a', 's1');
        expect(before.sessionOrganizationAppearancesBySessionKey[key]?.displayState).toEqual({ status: 'available', value: appearance.display.v });
        expect(before.sessionOrganizationSessionAppearancesSupportedByServerId['srv-a']).toBe(true);
        const notifications = countStoreNotifications(harness);
        harness.get().applySessionOrganizationSnapshot('srv-a', structuredClone(snapshot), { includeSessionAppearances: true });
        expect(harness.get()).toBe(before);
        expect(notifications.read()).toEqual([]);
        harness.get().applySessionOrganizationSnapshot('srv-b', emptySnapshot());
        expect(harness.get().sessionOrganizationSessionAppearancesSupportedByServerId['srv-b']).toBeUndefined();
        harness.get().applySessionOrganizationSnapshot('srv-b', emptySnapshot(), { includeSessionAppearances: true });
        expect(harness.get().sessionOrganizationSessionAppearancesSupportedByServerId['srv-b']).toBe(false);
        expect(harness.get().sessionOrganizationAppearancesBySessionKey[key]).toBe(before.sessionOrganizationAppearancesBySessionKey[key]);
        harness.get().clearSessionOrganizationForServer('srv-a');
        expect(harness.get().sessionOrganizationAppearancesBySessionKey[key]).toBeUndefined();
        expect(harness.get().sessionOrganizationSessionAppearancesSupportedByServerId['srv-a']).toBeUndefined();
        notifications.stop();
    });

    it('rolls back appearance changes without losing newer confirmed colours or another Session', () => {
        const harness = createHarness();
        const appearance = (sessionId: string, key: string, updatedAt: number) => ({ sessionId,
            display: { t: 'plain' as const, v: { color: { kind: 'accent', key } } },
            displayState: { status: 'available' as const, value: { color: { kind: 'accent', key } } }, updatedAt });
        const first = harness.get().setSessionAppearanceOptimistic('srv-a', 'one', appearance('one', 'blue', 1));
        const second = harness.get().setSessionAppearanceOptimistic('srv-a', 'two', appearance('two', 'red', 2));
        const newer = harness.get().setSessionAppearanceOptimistic('srv-a', 'one', appearance('one', 'green', 3));
        const oneKey = buildSessionOrganizationSessionKey('srv-a', 'one');
        const twoKey = buildSessionOrganizationSessionKey('srv-a', 'two');
        harness.get().confirmSessionOrganizationOptimistic(second, 'sessionOrganizationAppearancesBySessionKey', twoKey, appearance('two', 'red', 4));
        harness.get().confirmSessionOrganizationOptimistic(newer, 'sessionOrganizationAppearancesBySessionKey', oneKey, appearance('one', 'green', 5));
        harness.get().rollbackSessionOrganizationOptimistic(first);
        expect(harness.get().sessionOrganizationAppearancesBySessionKey[oneKey]?.updatedAt).toBe(5);
        expect(harness.get().sessionOrganizationAppearancesBySessionKey[twoKey]?.updatedAt).toBe(4);
        expect(harness.get().sessionOrganizationOptimisticRecords).toEqual({});
        for (const order of [[0, 1], [1, 0]]) {
            const writes = [harness.get().setSessionAppearanceOptimistic('srv-a', 'one', null),
                harness.get().setSessionAppearanceOptimistic('srv-a', 'one', appearance('one', 'orange', 6))];
            for (const index of order) harness.get().rollbackSessionOrganizationOptimistic(writes[index]!);
            expect(harness.get().sessionOrganizationAppearancesBySessionKey[oneKey]?.updatedAt).toBe(5);
        }
    });

    it.each(['set', 'clear'] as const)('retires pending appearance %s writes with their Home while retaining another Home', (operation) => {
        const harness = createHarness();
        const appearance = (key: string) => ({ sessionId: 'one',
            display: { t: 'plain' as const, v: { color: { kind: 'accent', key } } },
            displayState: { status: 'available' as const, value: { color: { kind: 'accent', key } } }, updatedAt: 1 });
        const homeKey = buildSessionOrganizationSessionKey('retired', 'one');
        const otherKey = buildSessionOrganizationSessionKey('other', 'one');
        harness.get().commitSessionOrganizationOptimistic(harness.get().setSessionAppearanceOptimistic('retired', 'one', appearance('blue')));
        const pending = harness.get().setSessionAppearanceOptimistic('retired', 'one', operation === 'clear' ? null : appearance('green'));
        const otherPending = harness.get().setSessionAppearanceOptimistic('other', 'one', appearance('red'));
        harness.get().clearSessionOrganizationForServer('retired');
        expect(harness.get().sessionOrganizationOptimisticRecords[pending]).toBeUndefined();
        harness.get().rollbackSessionOrganizationOptimistic(pending);
        expect(harness.get().sessionOrganizationAppearancesBySessionKey[homeKey]).toBeUndefined();
        expect(harness.get().sessionOrganizationAppearancesBySessionKey[otherKey]?.displayState).toEqual(appearance('red').displayState);
        expect(Object.keys(harness.get().sessionOrganizationOptimisticRecords)).toEqual([otherPending]);
        harness.get().rollbackSessionOrganizationOptimistic(otherPending);
        expect(harness.get().sessionOrganizationAppearancesBySessionKey[otherKey]).toBeUndefined();
    });

    it('proves zero section membership only after a complete assignment snapshot and retains that evidence through scoped updates', () => {
        const harness = createHarness();
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot(), { assignmentSessionIds: ['one'] });
        expect(harness.get().sessionOrganizationFolderAssignmentsCompleteByServerId?.['srv-a']).not.toBe(true);
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({ version: 2 }), { includeAllFolderAssignments: true });
        expect(harness.get().sessionOrganizationFolderAssignmentsCompleteByServerId?.['srv-a']).toBe(true);
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({ version: 3 }), { assignmentSessionIds: ['one'] });
        harness.get().applySessionFolderAssignments('srv-a', [{ sessionId: 'one', folderId: 'section' }]);
        expect(harness.get().sessionOrganizationFolderAssignmentsCompleteByServerId?.['srv-a']).toBe(true);
        harness.get().clearSessionOrganizationForServer('srv-a');
        expect(harness.get().sessionOrganizationFolderAssignmentsCompleteByServerId?.['srv-a']).not.toBe(true);
    });
    it('keeps repeated clear and legacy assignment writes quiet', () => {
        const harness = createHarness();
        const initial = harness.get();
        let notifications = 0;
        const unsubscribe = harness.subscribe(() => notifications++);
        harness.get().clearSessionOrganizationForServer('missing');
        expect(harness.get()).toBe(initial);
        harness.get().setSessionFolderAssignmentOptimistic('srv-a', 's1', 'folder');
        const before = harness.get();
        harness.get().setSessionFolderAssignmentOptimistic('srv-a', 's1', 'folder');
        harness.get().rollbackSessionFolderAssignment('srv-a', 's1', 'folder');
        expect(harness.get()).toBe(before);
        expect(notifications).toBe(1);
        unsubscribe();
    });
    it('reuses deep-equal display and assignment rows across echoes and sibling changes', () => {
        const harness = createHarness();
        const snapshot = emptySnapshot({
            tagAssignments: [{ sessionId: 's1', tagIds: ['tag'] }],
            tags: [{ tagId: 'tag', tagKey: 'tag', sortKey: null, archivedAt: null,
                display: { t: 'plain', v: { name: 'Important' } }, createdAt: 1, updatedAt: 1 }],
        });
        harness.get().applySessionOrganizationSnapshot('srv-a', snapshot);
        const before = harness.get();
        let notifications = 0;
        const unsubscribe = harness.subscribe(() => notifications++);
        harness.get().applySessionOrganizationSnapshot('srv-a', structuredClone(snapshot));
        expect(harness.get()).toBe(before);
        expect(notifications).toBe(0);
        harness.get().applySessionOrganizationSnapshot('srv-a', { ...structuredClone(snapshot), version: 2,
            tagAssignments: [...snapshot.tagAssignments, { sessionId: 's2', tagIds: [] }] });
        const key = buildSessionOrganizationSessionKey('srv-a', 's1');
        expect(harness.get().sessionOrganizationTagAssignmentsBySessionKey[key]).toBe(before.sessionOrganizationTagAssignmentsBySessionKey[key]);
        expect(harness.get().sessionOrganizationTagsByTagKey).toBe(before.sessionOrganizationTagsByTagKey);
        expect(notifications).toBe(1);
        unsubscribe();
    });
    it('rebases a pending replacement on the confirmed reminder clear before rollback', () => {
        const harness = createHarness();
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            attentionStandings: [{ sessionId: 's1', standing: false, remindAt: 1000, updatedAt: 1 }],
        }));
        const clear = harness.get().setSessionAttentionStandingOptimistic('srv-a', 's1', { sessionId: 's1', standing: false, updatedAt: 2 });
        const replacement = harness.get().setSessionAttentionStandingOptimistic('srv-a', 's1', { sessionId: 's1', standing: false, remindAt: 2000, updatedAt: 3 });
        const key = buildSessionOrganizationSessionKey('srv-a', 's1');
        harness.get().confirmSessionOrganizationOptimistic(clear, 'sessionOrganizationAttentionStandingsBySessionKey', key,
            { sessionId: 's1', standing: true, updatedAt: 4 });
        expect(harness.get().sessionOrganizationAttentionStandingsBySessionKey[key]?.remindAt).toBe(2000);
        harness.get().rollbackSessionOrganizationOptimistic(replacement);
        expect(harness.get().sessionOrganizationAttentionStandingsBySessionKey[key])
            .toEqual({ sessionId: 's1', standing: true, updatedAt: 4 });
    });

    it.each([false, true, null])('restores the original standing %s after two same-session reminder writes both fail', (originalStanding) => {
        for (const failureOrder of [[0, 1], [1, 0]]) {
            const harness = createHarness();
            const original = originalStanding === null ? [] : [{ sessionId: 's1', standing: originalStanding, updatedAt: 1 }];
            harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({ attentionStandings: original }));
            const baseline = harness.get().sessionOrganizationAttentionStandingsBySessionKey;
            const records = [2_000, 5_000].map((remindAt) => harness.get().setSessionAttentionStandingOptimistic('srv-a', 's1', {
                sessionId: 's1', standing: true, remindAt, updatedAt: remindAt,
            }));
            for (const index of failureOrder) harness.get().rollbackSessionOrganizationOptimistic(records[index]!);
            expect(harness.get().sessionOrganizationAttentionStandingsBySessionKey).toEqual(baseline);
            expect(harness.get().sessionOrganizationOptimisticRecords).toEqual({});
        }
    });

    it('does not replay an older pending reminder over a newer confirmed reminder when another write fails', () => {
        const harness = createHarness();
        const first = harness.get().setSessionAttentionStandingOptimistic('srv-a', 's1', { sessionId: 's1', standing: true, remindAt: 2_000, updatedAt: 2 });
        const unrelated = harness.get().setSessionPinOptimistic('srv-a', 's2', { sessionId: 's2', pinnedAt: 3, sortKey: null, listPinned: true, railPinned: false });
        const latest = { sessionId: 's1', standing: true, remindAt: 5_000, updatedAt: 5 };
        const last = harness.get().setSessionAttentionStandingOptimistic('srv-a', 's1', latest);
        const key = buildSessionOrganizationSessionKey('srv-a', 's1');
        harness.get().confirmSessionOrganizationOptimistic(last, 'sessionOrganizationAttentionStandingsBySessionKey', key, latest);
        harness.get().rollbackSessionOrganizationOptimistic(unrelated);
        expect(harness.get().sessionOrganizationAttentionStandingsBySessionKey[key]).toEqual(latest);
        harness.get().rollbackSessionOrganizationOptimistic(first);
        expect(harness.get().sessionOrganizationAttentionStandingsBySessionKey[key]).toEqual(latest);
    });

    it('does not publish unchanged assignment or ignored reconciliation state', () => {
        const harness = createHarness();
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({ version: 2 }));
        harness.get().applySessionFolderAssignments('srv-a', [{ sessionId: 's1', folderId: null }]);
        const before = harness.get();
        let notifications = 0;
        const unsubscribe = harness.subscribe(() => { notifications += 1; });
        harness.get().applySessionFolderAssignments('srv-a', [{ sessionId: 's1', folderId: null }]);
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({ version: 1 }));
        harness.get().confirmSessionOrganizationFolderDelete('srv-a', 'already-confirmed', ['missing'], null);
        harness.get().reconcileSessionOrganizationTagDelete('srv-a', 'missing');
        harness.get().rollbackSessionOrganizationOptimistic('missing');
        harness.get().commitSessionOrganizationOptimistic('missing');
        expect(harness.get()).toBe(before);
        expect(notifications).toBe(0);
        unsubscribe();
    });

    it('keeps known sessions known when a full snapshot drops their folder assignment', () => {
        const harness = createHarness();
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            version: 1,
            folderAssignments: [
                { sessionId: 's1', folderId: 'folder-a' },
                { sessionId: 's2', folderId: 'folder-b' },
            ],
        }), { includeAllFolderAssignments: true });
        harness.get().applySessionOrganizationSnapshot('srv-b', emptySnapshot({
            version: 1,
            folderAssignments: [
                { sessionId: 'other', folderId: 'folder-other' },
            ],
        }), { includeAllFolderAssignments: true });

        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            version: 2,
            folderAssignments: [
                { sessionId: 's3', folderId: 'folder-c' },
            ],
        }), { includeAllFolderAssignments: true });

        // s1/s2 lost their folder (assignment cleared) but stay KNOWN, so the
        // missing-filter does not re-arm a per-session refetch for them.
        expect(harness.get().sessionOrganizationFolderAssignmentsBySessionKey).toEqual({
            [buildSessionOrganizationSessionKey('srv-a', 's1')]: { sessionId: 's1', folderId: null },
            [buildSessionOrganizationSessionKey('srv-a', 's2')]: { sessionId: 's2', folderId: null },
            [buildSessionOrganizationSessionKey('srv-a', 's3')]: { sessionId: 's3', folderId: 'folder-c' },
            [buildSessionOrganizationSessionKey('srv-b', 'other')]: { sessionId: 'other', folderId: 'folder-other' },
        });
    });

    it('keeps the folder assignment record referentially stable when a full snapshot changes nothing', () => {
        const harness = createHarness();
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            version: 1,
            folderAssignments: [{ sessionId: 's1', folderId: 'folder-a' }],
        }), { includeAllFolderAssignments: true });
        const afterFirst = harness.get().sessionOrganizationFolderAssignmentsBySessionKey;

        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            version: 2,
            folderAssignments: [{ sessionId: 's1', folderId: 'folder-a' }],
        }), { includeAllFolderAssignments: true });

        expect(harness.get().sessionOrganizationFolderAssignmentsBySessionKey).toBe(afterFirst);
    });

    it('adopts an assignment a later full snapshot reports for a known-unassigned session', () => {
        const harness = createHarness();
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            version: 1,
            folderAssignments: [{ sessionId: 's1', folderId: 'folder-a' }],
        }), { includeAllFolderAssignments: true });
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            version: 2,
            folderAssignments: [],
        }), { includeAllFolderAssignments: true });
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            version: 3,
            folderAssignments: [{ sessionId: 's1', folderId: 'folder-z' }],
        }), { includeAllFolderAssignments: true });

        expect(harness.get().sessionOrganizationFolderAssignmentsBySessionKey).toEqual({
            [buildSessionOrganizationSessionKey('srv-a', 's1')]: { sessionId: 's1', folderId: 'folder-z' },
        });
    });

    it('clears requested folder assignments that are absent from a scoped snapshot', () => {
        const harness = createHarness();
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            version: 1,
            folderAssignments: [
                { sessionId: 's1', folderId: 'folder-old' },
                { sessionId: 's2', folderId: 'folder-old' },
                { sessionId: 's3', folderId: 'folder-untouched' },
            ],
        }), { includeAllFolderAssignments: true });

        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            version: 2,
            folderAssignments: [
                { sessionId: 's1', folderId: 'folder-new' },
            ],
        }), { assignmentSessionIds: ['s1', 's2'] });

        expect(harness.get().sessionOrganizationFolderAssignmentsBySessionKey).toEqual({
            [buildSessionOrganizationSessionKey('srv-a', 's1')]: { sessionId: 's1', folderId: 'folder-new' },
            [buildSessionOrganizationSessionKey('srv-a', 's2')]: { sessionId: 's2', folderId: null },
            [buildSessionOrganizationSessionKey('srv-a', 's3')]: { sessionId: 's3', folderId: 'folder-untouched' },
        });
    });

    it('removes requested tag ids from stale scoped tag assignments', () => {
        const harness = createHarness();
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            version: 1,
            tagAssignments: [
                { sessionId: 's1', tagIds: ['tag-a', 'tag-b'] },
                { sessionId: 's2', tagIds: ['tag-a'] },
            ],
        }), { includeAllTagAssignments: true });

        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            version: 2,
            tagAssignments: [
                { sessionId: 's2', tagIds: ['tag-a'] },
            ],
        }), { tagIds: ['tag-a'] });

        expect(harness.get().sessionOrganizationTagAssignmentsBySessionKey).toEqual({
            [buildSessionOrganizationSessionKey('srv-a', 's1')]: { sessionId: 's1', tagIds: ['tag-b'] },
            [buildSessionOrganizationSessionKey('srv-a', 's2')]: { sessionId: 's2', tagIds: ['tag-a'] },
        });
    });

    it('reconciles deleted folder assignments', () => {
        const harness = createHarness();
        harness.get().applySessionOrganizationSnapshot('srv-a', emptySnapshot({
            folderAssignments: [
                { sessionId: 's1', folderId: 'deleted-folder' },
                { sessionId: 's2', folderId: 'kept-folder' },
            ],
        }), { includeAllFolderAssignments: true });

        const operation = harness.get().deleteSessionOrganizationFolderOptimistic('srv-a', 'deleted-folder');
        harness.get().confirmSessionOrganizationFolderDelete('srv-a', operation, ['deleted-folder'], null);

        expect(harness.get().sessionOrganizationFolderAssignmentsBySessionKey).toEqual({
            [buildSessionOrganizationSessionKey('srv-a', 's1')]: { sessionId: 's1', folderId: null },
            [buildSessionOrganizationSessionKey('srv-a', 's2')]: { sessionId: 's2', folderId: 'kept-folder' },
        });
    });

    it('reparents only direct legacy children on an acknowledged section removal without refetching', () => {
        const harness = createHarness();
        const folder = (folderId: string, parentFolderId: string | null) => ({
            folderId, folderKey: `${folderId}-key`, parentFolderId,
            parentFolderKey: parentFolderId ? `${parentFolderId}-key` : null,
            sortKey: null, archivedAt: null, createdAt: 1, updatedAt: 1,
            display: { t: 'plain' as const, v: { name: folderId } },
        });
        const snapshot = emptySnapshot({
            folders: [folder('parent', null), folder('removed', 'parent'), folder('child', 'removed'), folder('grandchild', 'child')],
            folderAssignments: [{ sessionId: 'own', folderId: 'removed' }, { sessionId: 'child-member', folderId: 'child' }],
        });
        harness.get().applySessionOrganizationSnapshot('srv-a', snapshot, { includeAllFolderAssignments: true });
        harness.get().applySessionOrganizationSnapshot('srv-b', snapshot, { includeAllFolderAssignments: true });
        const before = harness.get();
        const removed = harness.get().deleteSessionOrganizationFolderOptimistic('srv-a', 'removed');
        harness.get().confirmSessionOrganizationFolderDelete('srv-a', removed, ['removed'], 'parent');
        const state = harness.get();
        expect(state.sessionOrganizationFoldersByFolderKey['["srv-a","child"]']).toMatchObject({
            parentFolderId: 'parent', parentFolderKey: 'parent-key',
        });
        expect(state.sessionOrganizationFoldersByFolderKey['["srv-a","grandchild"]'])
            .toBe(before.sessionOrganizationFoldersByFolderKey['["srv-a","grandchild"]']);
        expect(state.sessionOrganizationFoldersByFolderKey['["srv-b","child"]'])
            .toBe(before.sessionOrganizationFoldersByFolderKey['["srv-b","child"]']);
        expect(state.sessionOrganizationFolderAssignmentsBySessionKey[buildSessionOrganizationSessionKey('srv-a', 'own')])
            .toMatchObject({ folderId: 'parent' });
        expect(state.sessionOrganizationFolderAssignmentsBySessionKey[buildSessionOrganizationSessionKey('srv-a', 'child-member')])
            .toBe(before.sessionOrganizationFolderAssignmentsBySessionKey[buildSessionOrganizationSessionKey('srv-a', 'child-member')]);
    });

    it('rebases later optimistic tag-assignment writes when rolling back an earlier write', () => {
        const harness = createHarness();

        const firstRecordId = harness.get().setSessionTagAssignmentsOptimistic('srv-a', 's1', ['tag-a']);
        const secondRecordId = harness.get().setSessionTagAssignmentsOptimistic('srv-a', 's1', ['tag-a', 'tag-b']);

        harness.get().rollbackSessionOrganizationOptimistic(firstRecordId);

        expect(harness.get().sessionOrganizationTagAssignmentsBySessionKey).toEqual({
            [buildSessionOrganizationSessionKey('srv-a', 's1')]: { sessionId: 's1', tagIds: ['tag-a', 'tag-b'] },
        });
        expect(Object.keys(harness.get().sessionOrganizationOptimisticRecords)).toEqual([secondRecordId]);
    });

    it('keeps every Session-owned organization record distinct for delimiter-bearing addresses', () => {
        const harness = createHarness();
        const addresses = [
            { serverId: 'https://home.example/a', sessionId: 'b:c' },
            { serverId: 'https://home.example/a:b', sessionId: 'c' },
        ] as const;
        for (const [index, address] of addresses.entries()) {
            harness.get().applySessionOrganizationSnapshot(address.serverId, emptySnapshot({
                version: 1,
                pins: [{ sessionId: address.sessionId, pinnedAt: index + 1, sortKey: null, listPinned: true, railPinned: false }],
                folderAssignments: [{ sessionId: address.sessionId, folderId: `folder-${index}` }],
                tagAssignments: [{ sessionId: address.sessionId, tagIds: [`tag-${index}`] }],
                attentionStandings: [{ sessionId: address.sessionId, standing: true, updatedAt: index + 1 }],
            }), { includeAllFolderAssignments: true, includeAllTagAssignments: true });
        }

        for (const [index, address] of addresses.entries()) {
            const key = buildSessionOrganizationSessionKey(address.serverId, address.sessionId);
            expect(harness.get().sessionOrganizationPinsBySessionKey[key]?.sessionId).toBe(address.sessionId);
            expect(harness.get().sessionOrganizationFolderAssignmentsBySessionKey[key]?.folderId).toBe(`folder-${index}`);
            expect(harness.get().sessionOrganizationTagAssignmentsBySessionKey[key]?.tagIds).toEqual([`tag-${index}`]);
            expect(harness.get().sessionOrganizationAttentionStandingsBySessionKey[key]?.updatedAt).toBe(index + 1);
        }
        expect(Object.keys(harness.get().sessionOrganizationPinsBySessionKey)).toHaveLength(2);
    });
});
