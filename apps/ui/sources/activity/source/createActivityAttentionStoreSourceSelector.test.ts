import { projectLegacySessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { describe, expect, it, vi } from 'vitest';
import * as linkedSessionMetadata from '@happier-dev/protocol/sessions/external/linked-metadata';

import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createSessionAccessFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storageStore';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization';
import { settingsParse } from '@/sync/domains/settings/settings';

import { createActivityAttentionStoreSourceSelector, createActivityDetailSourceSelector } from './createActivityAttentionStoreSourceSelector';
import { buildNextSessionListRenderableDelta } from '@/sync/store/domains/sessionListIndexFinalization';
import type { StorageState } from '@/sync/store/types';
import { readActivitySessionRulePolicies } from './readActivitySessionRulePolicies';
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { listPendingSessionRequests } from '@/sync/domains/session/pending/listPendingSessionRequests';

function expectNoObjectKeysOrValuesOnRecords(action: () => void, guardedRecords: readonly object[]): void {
    const originalObjectKeys = Object.keys.bind(Object);
    const originalObjectValues = Object.values.bind(Object);
    const keysSpy = vi.spyOn(Object, 'keys').mockImplementation(((value: object) => {
        if (guardedRecords.includes(value)) {
            throw new Error('selector materialized a guarded store record with Object.keys');
        }
        return originalObjectKeys(value);
    }) as typeof Object.keys);
    const valuesSpy = vi.spyOn(Object, 'values').mockImplementation(((value: object) => {
        if (guardedRecords.includes(value)) {
            throw new Error('selector materialized a guarded store record with Object.values');
        }
        return originalObjectValues(value);
    }) as typeof Object.values);

    try {
        expect(action).not.toThrow();
    } finally {
        keysSpy.mockRestore();
        valuesSpy.mockRestore();
    }
}

describe('createActivityAttentionStoreSourceSelector', () => {
    it('reads only explicitly demanded Session details and releases them when demand closes', () => {
        const base = storage.getState();
        const first = createSessionFixture({ id: 'detail-a', serverId: 'home-a' });
        const other = createSessionFixture({ id: 'detail-b', serverId: 'home-b' });
        const messages = createSessionMessagesFixture({ isLoaded: true, messagesVersion: 1 });
        const state = { ...base, sessions: { [first.id]: first, [other.id]: other },
            sessionMessages: { [first.id]: messages, [other.id]: messages } };
        const closed = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false });
        const selector = createActivityDetailSourceSelector(closed, [{ serverId: 'home-a', sessionId: first.id }]);
        const opened = selector(state);
        expect(Object.keys(opened.sessionMessagesById ?? {})).toEqual([first.id]);
        const unrelated = selector({ ...state, sessionMessages: { ...state.sessionMessages,
            [other.id]: { ...messages, messagesVersion: 2 } } });
        expect(unrelated).toBe(opened);
        const relevant = selector({ ...state, sessionMessages: { ...state.sessionMessages,
            [first.id]: { ...messages, messagesVersion: 2 } } });
        expect(relevant).not.toBe(opened);
        expect(relevant.sessionMessagesById?.[first.id]?.messagesVersion).toBe(2);
        expect(closed(state).sessionMessagesById).toBeUndefined();
        // Another Session's details can be asked for without reading either Session again.
        const ownerMetadataView = vi.fn(() => first.ownerMetadataView);
        const observed = { ...state, sessions: { ...state.sessions,
            [first.id]: Object.defineProperty({ ...first }, 'ownerMetadataView', { get: ownerMetadataView, enumerable: true }) } };
        closed(observed);
        ownerMetadataView.mockClear();
        const moved = createActivityDetailSourceSelector(closed, [{ serverId: 'home-b', sessionId: other.id }])(observed);
        expect(Object.keys(moved.sessionMessagesById ?? {})).toEqual([other.id]);
        expect(ownerMetadataView).not.toHaveBeenCalled();
    });

    it.each(['hydrated', 'list'] as const)('refreshes a %s rule-only read boundary and preserves unchanged source identity', kind => {
        const base = storage.getState();
        const viewer = createSessionViewerFixture({ ruleReadStates: [{ ruleId: 'personal', ruleVersion: 1,
            readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: 10 } }] });
        const session = createSessionFixture({ id: 'foreign', serverId: 'home-a', ownerAccountId: 'bob', seq: 2, viewer });
        const stateFor = (next: typeof session): typeof base => ({ ...base,
            sessions: kind === 'hydrated' ? { [session.id]: next } : {},
            sessionListRowsByServerId: kind === 'list' ? { 'home-a': { [session.id]: buildSessionListRenderableFromSession(next) } } : {},
            ordinarySessionListMembershipByServerId: {}, sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {},
        });
        const selector = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false, includeFollowRuleFacts: true,
            ruleMembershipByServerId: { 'home-a': [session.id] } });
        const first = selector(stateFor(session));
        const read = { ...session, viewer: { ...viewer, ruleReadStates: [{ ruleId: 'personal', ruleVersion: 1,
            readState: { state: 'tracking' as const, lastViewedSessionSeq: 2, unreadSince: null } }] } };
        const changed = selector(stateFor(read));
        expect(changed).not.toBe(first);
        expect(selector(stateFor({ ...read }))).toBe(changed);
    });

    it('refreshes a changed row held only by the authorized rule query corpus', () => {
        const base = storage.getState();
        const session = createSessionFixture({ id: 'rule-query-source', serverId: 'home-a', ownerAccountId: 'alice' });
        const row = buildSessionListRenderableFromSession(session);
        const state = { ...base, sessions: {}, sessionListRowsByServerId: { 'home-a': { [session.id]: row } },
            ordinarySessionListMembershipByServerId: {}, sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {} };
        const selector = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false, includeFollowRuleFacts: true,
            ruleMembershipByServerId: { 'home-a': [session.id] } });
        const first = selector(state);
        const changed = selector({ ...state, sessionListRowsByServerId: { 'home-a': { [session.id]: { ...row,
            hasPendingUserActionRequests: true } } } });
        expect(changed).not.toBe(first);
        expect(changed.sessionListRowsByServerId['home-a']?.[session.id]?.hasPendingUserActionRequests).toBe(true);
        expect(selector({ ...state, lastSyncAt: 99, sessionListRowsByServerId: changed.sessionListRowsByServerId })).toBe(changed);
    });

    it.each(['hydrated', 'list'] as const)('refreshes a %s Session after manager-only reassignment or detachment', kind => {
        const session = createSessionFixture({ id: 'report-worker', serverId: 'home-a', manager: { sessionId: 'first-lead' } });
        const base = storage.getState();
        const sourceState = (next: typeof session): typeof base => ({ ...base,
            sessions: kind === 'hydrated' ? { [session.id]: next } : {},
            sessionListRowsByServerId: kind === 'list'
                ? { 'home-a': { [session.id]: buildSessionListRenderableFromSession(next) } } : {},
            ordinarySessionListMembershipByServerId: { 'home-a': [session.id] },
            sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {},
        });
        const selector = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false });
        const first = selector(sourceState(session));
        const reassigned = selector(sourceState({ ...session, manager: { sessionId: 'next-lead' } }));
        expect(reassigned).not.toBe(first);
        const carried = kind === 'hydrated' ? reassigned.sessionsById[session.id]
            : reassigned.sessionListRowsByServerId['home-a']?.[session.id];
        expect(readSessionManagerSessionIdV1(carried)).toBe('next-lead');
        const detached = selector(sourceState({ ...session, manager: null }));
        expect(detached).not.toBe(reassigned);
        const detachedSession = kind === 'hydrated' ? detached.sessionsById[session.id]
            : detached.sessionListRowsByServerId['home-a']?.[session.id];
        expect(readSessionManagerSessionIdV1(detachedSession)).toBeNull();
    });

    it('uses held Section assignments for rule preview and invalidates only affected membership', () => {
        const base = storage.getState();
        const session = createSessionFixture({ id: 'section-source', serverId: 'home-a', ownerAccountId: 'alice',
            origin: { kind: 'none' }, viewer: createSessionViewerFixture() });
        const key = buildSessionOrganizationSessionKey('home-a', session.id);
        const state = { ...base, sessions: { [session.id]: session }, sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: { 'home-a': [session.id] } };
        const selector = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false, includeFollowRuleFacts: true });
        const first = selector(state);
        const assignment = { sessionId: session.id, folderId: 'section-a' };
        const changed = selector({ ...state, sessionOrganizationFolderAssignmentsBySessionKey: { [key]: assignment } });
        expect(changed).not.toBe(first);
        expect(selector({ ...state, sessionOrganizationFolderAssignmentsBySessionKey: { [key]: assignment,
            [buildSessionOrganizationSessionKey('home-a', 'unloaded')]: { sessionId: 'unloaded', folderId: 'other' } } })).toBe(changed);
        const source = { ...changed, personalFollowRulesByServerId: { 'home-a': { status: 'ready' as const, accountId: 'alice', rules: [{
            ruleId: 'section', receiver: { kind: 'account' as const }, version: 0,
            definition: { v: 1 as const, enabled: true, policy: { preset: 'important' as const }, filter: normalizeSessionListFilterV1({
                scope: 'all_accessible', homeServerIds: ['home-a'], startedBy: ['you', 'other_account', 'triggers', 'agents'],
                sections: { include: [{ serverId: 'home-a', sectionId: 'section-a' }], exclude: [] },
            }) },
        }] } } };
        const address = { serverId: 'home-a', sessionId: session.id };
        expect(readActivitySessionRulePolicies(source, address, session, 1_000)).toEqual([{ preset: 'important' }]);
        expect(readActivitySessionRulePolicies({ ...source, followRuleFolderAssignmentsBySessionKey: {} }, address, session, 1_000)).toEqual([]);
        const cleared = selector({ ...state, sessionOrganizationFolderAssignmentsBySessionKey: {
            [key]: { sessionId: session.id, folderId: null },
        } });
        expect(cleared).not.toBe(changed);
        const exclusion = { ...source, ...cleared, personalFollowRulesByServerId: { 'home-a': {
            ...source.personalFollowRulesByServerId['home-a'], rules: source.personalFollowRulesByServerId['home-a'].rules.map(rule => ({
                ...rule, definition: { ...rule.definition, filter: normalizeSessionListFilterV1({
                    ...rule.definition.filter, sections: { include: [], exclude: [{ serverId: 'home-a', sectionId: 'section-a' }] },
                }) },
            })),
        } } };
        expect(readActivitySessionRulePolicies(exclusion, address, session, 1_000)).toEqual([{ preset: 'important' }]);
        expect(readActivitySessionRulePolicies({ ...exclusion, followRuleFolderAssignmentsBySessionKey: {} }, address, session, 1_000)).toEqual([]);
    });
    it('invalidates demanded rule facts after a tag-only assignment change', () => {
        const base = storage.getState();
        const session = createSessionFixture({ id: 'tagged', serverId: 'home-a', viewer: createSessionViewerFixture() });
        const state = { ...base, sessions: { [session.id]: session }, sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: { 'home-a': [session.id] } };
        const selector = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false, includeFollowRuleFacts: true });
        const first = selector(state);
        const key = buildSessionOrganizationSessionKey('home-a', session.id);
        const changed = selector({ ...state, sessionOrganizationTagAssignmentsBySessionKey: {
            [key]: { sessionId: session.id, tagIds: ['urgent'] },
        } });
        expect(changed).not.toBe(first);
        expect(selector({ ...state, sessionOrganizationTagAssignmentsBySessionKey: {
            [key]: { sessionId: session.id, tagIds: ['urgent'] },
            [buildSessionOrganizationSessionKey('home-a', 'unloaded')]: { sessionId: 'unloaded', tagIds: ['unrelated'] },
        } })).toBe(changed);
        const source = { ...changed, personalFollowRulesByServerId: { 'home-a': { status: 'ready' as const, accountId: 'alice', rules: [{
            ruleId: 'tagged', receiver: { kind: 'account' as const }, version: 0,
            definition: { v: 1 as const, enabled: true, policy: { preset: 'important' as const }, filter: normalizeSessionListFilterV1({
                scope: 'all_accessible', homeServerIds: ['home-a'], startedBy: ['you', 'other_account', 'triggers', 'agents'],
                tagIds: { include: [{ serverId: 'home-a', tagId: 'urgent' }], exclude: [] },
            }) },
        }] } } };
        const address = { serverId: 'home-a', sessionId: session.id };
        expect(readActivitySessionRulePolicies(source, address, session, 1_000)).toEqual([{ preset: 'important' }]);
        expect(readActivitySessionRulePolicies({ ...source, followRuleTagAssignmentsBySessionKey: {} }, address, session, 1_000)).toEqual([]);
    });
    it('keeps unknown Project censuses unavailable to rule exclusions and invalidates when complete facts arrive', () => {
        const base = storage.getState();
        const scope = { serverId: 'home-a', accountId: 'alice' };
        const workspaceRefs = [{ id: 'checkout', serverId: scope.serverId, machineId: 'machine', rootPath: '/repo',
            projectKey: 'payments', createdAtMs: 1, lastOpenedAtMs: null }];
        const rows = { scope, status: 'ready' as const, coverage: 'partial' as const,
            workspaceRefs, relationships: [], organizations: [], revisionsByPhysicalKey: {} };
        const selector = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false, includeFollowRuleFacts: true });
        const state = { ...base, profileScope: scope, projectAccountRows: rows };
        const partial = selector(state);
        expect(partial.followRuleWorkspaceRefsV1).toBeUndefined();
        expect(partial.workspaceRefsV1).toEqual(workspaceRefs);
        const complete = selector({ ...state, projectAccountRows: { ...rows, coverage: 'complete' } });
        expect(complete).not.toBe(partial);
        expect(complete.followRuleWorkspaceRefsV1).toEqual(workspaceRefs);
        expect(selector({ ...state, profileScope: { ...scope, accountId: 'bob' },
            projectAccountRows: { ...rows, coverage: 'complete' } }).followRuleWorkspaceRefsV1).toBeUndefined();
    });
    it('invalidates rule matching when an opened Project changes without an attention change', () => {
        const base = storage.getState();
        const session = createSessionFixture({ id: 'rule-source', serverId: 'home-a', metadata: { ...createSessionFixture().metadata, path: '/Users/tester/project', host: 'tester.local', projectId: 'payments' } });
        const state = { ...base, sessions: { [session.id]: session }, sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: { 'home-a': [session.id] } };
        const selector = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false, includeFollowRuleFacts: true });
        const first = selector(state);
        expect(selector({ ...state, lastSyncAt: 99 })).toBe(first);
        const moved = { ...session, metadata: { ...session.metadata, path: '/Users/tester/project', host: 'tester.local', projectId: 'design' } };
        expect(selector({ ...state, sessions: { [session.id]: moved } })).not.toBe(first);
    });
    it('parses shared linked metadata once across real store readers and refreshes replacement metadata', () => {
        const previous = storage.getState();
        const metadata = { path: '/repo', host: 'localhost', externalSessionV1: {
            v: 1 as const, agentId: 'codex', machineId: 'machine-a', remoteSessionId: 'remote-a',
            source: { kind: 'codexHome' as const, home: 'user' as const },
        } };
        const parse = vi.spyOn(linkedSessionMetadata, 'readNonAuthoritativeLinkedExternalSessionV1FromMetadata');
        const session = createSessionFixture({ id: 'linked', serverId: 'home-a', metadata });
        const row = buildSessionListRenderableFromSession(session);
        const selector = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false });
        const stop = storage.subscribe(state => selector(state));
        try {
            storage.setState({ sessions: { linked: session }, sessionListRowsByServerId: { 'home-a': { linked: row } },
                ordinarySessionListMembershipByServerId: { 'home-a': ['linked'] } });
            const first = selector(storage.getState());
            for (let index = 0; index < 10; index++) {
                storage.setState({ lastSyncAt: index });
                // A second mounted Activity surface uses its own semantic selector,
                // but the immutable linked input has not changed.
                createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false })(storage.getState());
            }
            expect(selector(storage.getState())).toBe(first);
            expect(parse.mock.calls.filter(([input]) => input === metadata)).toHaveLength(1);
            const updated = { ...metadata, externalSessionV1: { ...metadata.externalSessionV1, remoteSessionId: 'remote-b' } };
            storage.setState({ sessions: { linked: { ...session, metadata: updated } },
                sessionListRowsByServerId: { 'home-a': { linked: { ...row, metadata: updated } } } });
            const next = selector(storage.getState());
            expect(next).not.toBe(first);
            expect(next.sessionsById.linked.metadata?.externalSessionV1).toMatchObject({ remoteSessionId: 'remote-b' });
            expect(parse.mock.calls.filter(([input]) => input === updated)).toHaveLength(1);
        } finally { stop(); parse.mockRestore(); storage.setState(previous); }
    });
    it('reuses admitted linked metadata for optional Activity Agent predicates without reparsing', () => {
        const session = createSessionFixture({ id: 'agent-demand', serverId: 'home-a', ownerAccountId: 'alice', origin: { kind: 'none' },
            viewer: createSessionViewerFixture(), metadata: { path: '/repo', host: 'localhost', externalSessionV1: {
                v: 1, agentId: 'codex', machineId: 'machine-a', remoteSessionId: 'remote-a',
                source: { kind: 'codexHome', home: 'user' },
            } } });
        const source = { ...createActivityAttentionStoreSourceSelector()({ ...storage.getState(), sessions: { [session.id]: session } }),
            personalFollowRulesByServerId: { 'home-a': { status: 'ready' as const, accountId: 'alice', rules: [{
                ruleId: 'all', receiver: { kind: 'account' as const }, version: 0,
                definition: { v: 1 as const, enabled: true, policy: { preset: 'important' as const },
                    filter: normalizeSessionListFilterV1({ scope: 'all_accessible', homeServerIds: ['home-a'],
                        startedBy: ['you', 'other_account', 'triggers', 'agents'] }) },
            }] } },
        };
        const parse = vi.spyOn(linkedSessionMetadata, 'readNonAuthoritativeLinkedExternalSessionV1FromMetadata');
        try {
            expect(readActivitySessionRulePolicies(source, { serverId: 'home-a', sessionId: session.id }, session, 1_000))
                .toEqual([{ preset: 'important' }]);
            // The store source already admitted this immutable metadata, including an absent link.
            expect(parse.mock.calls.filter(([metadata]) => metadata === session.metadata)).toHaveLength(0);
            const selected = { ...source, personalFollowRulesByServerId: { 'home-a': {
                ...source.personalFollowRulesByServerId['home-a'], rules: source.personalFollowRulesByServerId['home-a'].rules.map(rule => ({
                    ...rule, definition: { ...rule.definition, filter: normalizeSessionListFilterV1({
                        ...rule.definition.filter, agents: { include: ['agent:happier.agent.codex/codex'], exclude: [] },
                    }) },
                })),
            } } };
            expect(readActivitySessionRulePolicies(selected, { serverId: 'home-a', sessionId: session.id }, session, 1_000))
                .toEqual([{ preset: 'important' }]);
            expect(parse.mock.calls.filter(([metadata]) => metadata === session.metadata)).toHaveLength(0);
        } finally { parse.mockRestore(); }
    });
    it.each(['hydrated', 'list'] as const)('updates pending-navigation eligibility when %s content availability changes', async (kind) => {
        const { buildPendingNavigationFromSource } = await import('./buildPendingNavigationFromSource');
        const session = createSessionFixture({ id: 'waiting', serverId: 'home-a', active: true,
            encryptionMode: 'e2ee', encryptedContentAvailability: 'ready', viewer: {
                latestFailureSeq: null,
                readState: { state: 'not_started' }, relevance: { relevant: true, reasons: ['owned_by_me'] },
                follow: { follows: false, notificationLevel: null }, notification: { level: 'important', source: 'owner' },
                attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' },
            },
        });
        const state = storage.getState();
        const selector = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false });
        const sourceFor = (availability: typeof session.encryptedContentAvailability) => {
            const next = { ...session, encryptedContentAvailability: availability };
            return { ...selector({ ...state, isDataReady: true, sessions: kind === 'hydrated' ? { waiting: next } : {},
                sessionListRowsByServerId: kind === 'list' ? { 'home-a': { waiting: buildSessionListRenderableFromSession(next) } } : {},
                ordinarySessionListMembershipByServerId: { 'home-a': ['waiting'] },
                sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {},
            }), activeServerId: 'home-a', personalSessionListMembershipByServerId: { 'home-a': ['waiting'] } };
        };
        const ready = sourceFor('ready');
        expect(buildPendingNavigationFromSource({ source: ready, nowMs: 20 })).toHaveLength(1);
        const unavailable = sourceFor('encrypted_content_unavailable');
        expect(buildPendingNavigationFromSource({ source: unavailable, nowMs: 20 })).toEqual([]);
        const recovered = sourceFor('ready');
        expect(buildPendingNavigationFromSource({ source: recovered, nowMs: 20 })).toHaveLength(1);
    });
    it('does no collection work on unrelated store ticks and refreshes a changed attention row', () => {
        let visits = 0;
        const watch = <T extends object>(value: T): T => new Proxy(value, {
            ownKeys(target) { visits += 1; return Reflect.ownKeys(target); },
            get(target, property, receiver) { visits += 1; return Reflect.get(target, property, receiver); },
        });
        const base = storage.getState();
        const row = buildSessionListRenderableFromSession(createSessionFixture({ id: 'waiting', serverId: 'home-a' }));
        const rows = watch({ waiting: row });
        const state = { ...base, sessions: watch({}), sessionListRowsByServerId: watch({ 'home-a': rows }),
            ordinarySessionListMembershipByServerId: watch({ 'home-a': ['waiting'] }),
            sessionMessages: watch({}), sessionListIndexByServerId: watch({}), concurrentSessionListCacheByServerId: watch({}) };
        const selector = createActivityAttentionStoreSourceSelector();
        const first = selector(state);
        visits = 0;
        expect(selector({ ...state, lastSyncAt: 123 })).toBe(first);
        expect(visits).toBe(0);
        expect(selector({ ...state, sessionMessages: {} })).toBe(first);
        expect(visits).toBe(0);

        const changed = { ...row, thinking: true, thinkingAt: 124 };
        const next = selector({ ...state, sessionListRowsByServerId: { 'home-a': { waiting: changed } } });
        expect(next).not.toBe(first);
        expect(next.sessionListRowsByServerId['home-a']?.waiting).toBe(changed);
    });

    it('computes each scoped address key once when sorting a large attention membership', () => {
        const base = storage.getState();
        const ids = Array.from({ length: 2_000 }, (_, index) => `session-${(index * 997) % 2_000}"`);
        // A quoted id takes the key encoder's JSON path (fa41d882d28), where its builds can be counted.
        const stringify = vi.spyOn(JSON, 'stringify'); // Call-through instrumentation of key allocation, not substituted domain logic.
        try {
            createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: false })({
                ...base, sessions: {}, ordinarySessionListMembershipByServerId: { 'home-a': ids }, sessionListRowsByServerId: {},
            });
            const keyAllocations = stringify.mock.calls.filter(([value]) => (
                Array.isArray(value) && value[0] === 'home-a' && typeof value[1] === 'string' && value[1].startsWith('session-')
            )).length;
            expect(keyAllocations).toBe(ids.length);
        } finally {
            stringify.mockRestore();
        }
    });

    it.runIf(process.env.HAPPIER_MEASURE_UI_HOT_LOOPS === '1')('measures 2,000 attention rows and unrelated ticks', () => {
        const base = storage.getState();
        const rows = Object.fromEntries(Array.from({ length: 2_000 }, (_, index) => {
            const id = `session-${(index * 997) % 2_000}`;
            return [id, buildSessionListRenderableFromSession(createSessionFixture({ id, serverId: 'home-a' }))];
        }));
        const state = { ...base, sessions: {}, sessionListRowsByServerId: { 'home-a': rows },
            ordinarySessionListMembershipByServerId: { 'home-a': Object.keys(rows) }, sessionMessages: {} };
        const selector = createActivityAttentionStoreSourceSelector();
        const start = performance.now();
        const first = selector(state);
        const coldMs = performance.now() - start;
        const tickStart = performance.now();
        for (let index = 0; index < 200; index++) expect(selector({ ...state, lastSyncAt: index })).toBe(first);
        console.log(JSON.stringify({ measurement: 'activity-attention', sessions: 2_000, unrelatedTicks: 200,
            coldMs, ticksMs: performance.now() - tickStart }));
    });

    it('does not project Session-list observations as an Activity-wide Home freshness fact', () => {
        const selector = createActivityAttentionStoreSourceSelector({ 'server-a': ['same-session'] });
        const base = storage.getState();
        const source = selector({
            ...base,
            concurrentSessionListCacheByServerId: {
                'server-b': {
                    serverName: 'Home B',
                    listObservation: { phase: 'ready', lastSuccessAt: 2_000 },
                },
            },
        });
        const observationOnlyChange = selector({
            ...base,
            concurrentSessionListCacheByServerId: {
                'server-b': {
                    serverName: 'Home B',
                    listObservation: { phase: 'offline', lastSuccessAt: 2_000 },
                },
            },
        });

        expect(source).not.toHaveProperty('sessionListHomeObservationByServerId');
        // The context line consumes Home currentness from the canonical cache,
        // not a second Activity-wide freshness projection.
        expect(observationOnlyChange).not.toBe(source);
        expect(observationOnlyChange.concurrentSessionListCacheByServerId['server-b']?.listObservation?.phase).toBe('offline');
    });

    it('projects canonical workspace names and ignores the retired path-display setting', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const base = storage.getState();
        const workspaceRef = {
            id: 'workspace-a',
            serverId: 'server-a',
            machineId: 'machine-a',
            rootPath: '/repo',
            label: 'Repo',
            createdAtMs: 1,
            lastOpenedAtMs: null,
        };
        const scope = { serverId: 'server-a', accountId: 'account-a' };
        const projectRows = (refs: readonly typeof workspaceRef[]) => ({ scope, status: 'ready' as const, coverage: 'complete' as const,
            workspaceRefs: refs, relationships: [], organizations: [], revisionsByPhysicalKey: {} });
        const first = selector({
            ...base,
            profileScope: scope,
            projectAccountRows: projectRows([workspaceRef]),
            settings: settingsParse({
                ...base.settings,
                workspacePathDisplayModeV1: 'name',
            }),
        });
        const same = selector({
            ...base,
            profileScope: scope,
            projectAccountRows: projectRows([{ ...workspaceRef }]),
            settings: settingsParse({
                ...base.settings,
                workspacePathDisplayModeV1: 'name',
            }),
        });
        const renamed = selector({
            ...base,
            profileScope: scope,
            projectAccountRows: projectRows([{ ...workspaceRef, label: 'Happier Core' }]),
            settings: settingsParse({
                ...base.settings,
                workspacePathDisplayModeV1: 'name',
            }),
        });
        const pathMode = selector({
            ...base,
            profileScope: scope,
            projectAccountRows: projectRows([{ ...workspaceRef, label: 'Happier Core' }]),
            settings: settingsParse({
                ...base.settings,
                workspacePathDisplayModeV1: 'path',
            }),
        });

        expect(first.workspaceRefsV1).toEqual([workspaceRef]);
        expect(first.workspacePathDisplayModeV1).toBe('name');
        expect(same).toBe(first);
        expect(renamed).not.toBe(first);
        expect(renamed.workspaceRefsV1?.[0]?.label).toBe('Happier Core');
        expect(pathMode).toBe(renamed);
        expect(pathMode.workspacePathDisplayModeV1).toBe('name');
    });

    it('does not swallow a changed safe audience when the Session sequence is unchanged', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const base = storage.getState();
        const session = createSessionFixture({ access: {
            role: 'recipient', level: 'view', capabilities: projectLegacySessionAccessCapabilitiesV1({ level: 'view' }),
            audienceContext: { kind: 'team', teamId: 'team-a' },
        } });
        const first = selector({ ...base, sessions: { [session.id]: session } });
        const changed = { ...session, access: { ...session.access!, audienceContext: null } };
        const next = selector({ ...base, sessions: { [session.id]: changed } });
        expect(next).not.toBe(first);
        expect(next.sessionsById[session.id].access?.audienceContext).toBeNull();
    });

    it.each(['sessions', 'sessionListRowsByServerId'] as const)('refreshes answerability after grants change in %s without a sequence change', (sourceKind) => {
        const selector = createActivityAttentionStoreSourceSelector();
        const base = storage.getState();
        const session = createSessionFixture({ id: 'waiting', serverId: 'home-a' });
        const revoked = { ...session, access: { ...session.access!, capabilities: {
            ...session.access!.capabilities, submitAgentInput: false, approveRuntimePermissions: false,
        } } };
        const stateFor = (value: typeof session): typeof base => sourceKind === 'sessions'
            ? { ...base, sessions: { waiting: value } }
            : { ...base, sessions: {}, sessionListRowsByServerId: { 'home-a': {
                waiting: buildSessionListRenderableFromSession(value),
            } }, ordinarySessionListMembershipByServerId: { 'home-a': ['waiting'] } };

        const first = selector(stateFor(session));
        const next = selector(stateFor(revoked));
        expect(next).not.toBe(first);
        const updated = sourceKind === 'sessions' ? next.sessionsById.waiting : next.sessionListRowsByServerId['home-a']?.waiting;
        expect(updated?.access?.capabilities.submitAgentInput).toBe(false);
        expect(updated?.access?.capabilities.approveRuntimePermissions).toBe(false);
    });

    it('notices that the turn of a Session shared with the person finished', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const base = storage.getState();
        const working = createSessionFixture({ access: createSessionAccessFixture('edit'), metadataLayoutVersion: 1,
            metadata: { path: '', host: '', name: 'Shop hours' }, ownerMetadataView: null, latestTurnStatus: 'in_progress' });
        const first = selector({ ...base, sessions: { [working.id]: working } });
        const finished = { ...working, latestTurnStatus: 'completed' as const };
        const second = selector({ ...base, sessions: { [working.id]: finished } });
        expect(second.sessionsById[working.id]).toBe(finished);
        expect(second).not.toBe(first);
    });

    it('invalidates a viewer-only tracking change without a session sequence change', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const base = storage.getState();
        const session = Object.assign(createSessionFixture({ access: createSessionAccessFixture('edit') }), { viewer: {
            latestFailureSeq: null,
            readState: { state: 'not_started' },
            relevance: { relevant: true, reasons: ['followed_by_me'] },
            follow: { follows: false, notificationLevel: null },
            notification: { level: 'none', source: 'none' },
            attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
        } } as const);
        const first = selector({ ...base, sessions: { [session.id]: session } });
        const followed = { ...session, viewer: { ...session.viewer,
            readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
            follow: { follows: true, notificationLevel: 'none' },
        } } as const;
        const second = selector({ ...base, sessions: { [session.id]: followed } });
        expect(second).not.toBe(first);
        expect(second.sessionsById[session.id]).toBe(followed);
    });

    it('invalidates when the canonical external-session agent identity changes', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const firstSession = createSessionFixture({
            id: 'external-agent-change',
            metadata: {
                path: '/Users/tester/project',
                host: 'tester.local',
                externalSessionV1: {
                    v: 1,
                    agentId: 'codex',
                    machineId: 'machine-1',
                    remoteSessionId: 'remote-1',
                    source: { kind: 'codexHome', home: 'user' },
                },
            },
        });
        const secondSession = createSessionFixture({
            ...firstSession,
            metadata: {
                path: '/Users/tester/project',
                host: 'tester.local',
                externalSessionV1: {
                    v: 1,
                    agentId: 'claude',
                    machineId: 'machine-1',
                    remoteSessionId: 'remote-1',
                    source: { kind: 'codexHome', home: 'user' },
                },
            },
        });

        const first = selector({
            ...baseState,
            sessions: { [firstSession.id]: firstSession },
        });
        const second = selector({
            ...baseState,
            sessions: { [secondSession.id]: secondSession },
        });

        expect(second).not.toBe(first);
        expect(second.sessionsById[secondSession.id]?.metadata?.externalSessionV1).toMatchObject({
            agentId: 'claude',
        });

        const thirdSession = createSessionFixture({
            ...secondSession,
            metadata: {
                path: '/Users/tester/project',
                host: 'tester.local',
                externalSessionV1: {
                    v: 1,
                    agentId: 'claude',
                    machineId: 'machine-1',
                    remoteSessionId: 'remote-1',
                    source: { kind: 'codexHome', home: 'user', homePath: '/tmp/codex' },
                },
            },
        });
        const third = selector({
            ...baseState,
            sessions: { [thirdSession.id]: thirdSession },
        });

        expect(third).not.toBe(second);
    });

    it('invalidates when plugin-owned external-session runtime evidence changes', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const firstSession = createSessionFixture({
            id: 'external-runtime-evidence-change',
            metadata: {
                path: '/Users/tester/project',
                host: 'tester.local',
                externalSessionV1: {
                    v: 1,
                    agentId: 'codex',
                    machineId: 'machine-1',
                    remoteSessionId: 'remote-1',
                    source: { kind: 'codexHome', home: 'user' },
                    runtimeDescriptorV1: {
                        v: 1,
                        agentId: 'codex',
                        agent: { backendMode: 'appServer' },
                    },
                    linkData: { checkpoint: 'before' },
                },
            },
        });
        const secondSession = createSessionFixture({
            ...firstSession,
            metadata: {
                path: '/Users/tester/project',
                host: 'tester.local',
                externalSessionV1: {
                    v: 1,
                    agentId: 'codex',
                    machineId: 'machine-1',
                    remoteSessionId: 'remote-1',
                    source: { kind: 'codexHome', home: 'user' },
                    runtimeDescriptorV1: {
                        v: 1,
                        agentId: 'codex',
                        agent: { backendMode: 'acp' },
                    },
                    linkData: { checkpoint: 'after' },
                },
            },
        });

        const first = selector({
            ...baseState,
            sessions: { [firstSession.id]: firstSession },
        });
        const second = selector({
            ...baseState,
            sessions: { [secondSession.id]: secondSession },
        });

        expect(second).not.toBe(first);
    });

    it('invalidates layout-v1 activity only when the owner metadata view changes', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const sharedMetadata = {
            v: 1,
            summary: { text: 'Shared title', updatedAt: 1 },
        } as const;
        const firstSession = createSessionFixture({
            id: 'layout-v1-owner-change',
            metadataLayoutVersion: 1,
            metadata: sharedMetadata as any,
            ownerMetadataView: {
                path: '/Users/tester/project',
                host: 'tester.local',
                externalSessionV1: {
                    v: 1,
                    agentId: 'codex',
                    machineId: 'machine-1',
                    remoteSessionId: 'remote-1',
                    source: { kind: 'codexHome', home: 'user' },
                },
            },
        });
        const secondSession = createSessionFixture({
            ...firstSession,
            ownerMetadataView: {
                path: '/Users/tester/project',
                host: 'tester.local',
                externalSessionV1: {
                    v: 1,
                    agentId: 'claude',
                    machineId: 'machine-1',
                    remoteSessionId: 'remote-1',
                    source: { kind: 'claudeConfig', configDir: '/Users/tester/.claude' },
                },
            },
        });

        const first = selector({
            ...baseState,
            sessions: { [firstSession.id]: firstSession },
        });
        const second = selector({
            ...baseState,
            sessions: { [secondSession.id]: secondSession },
        });

        expect(second).not.toBe(first);
    });

    it('tracks dynamic third-party external-session sources without a built-in catalog entry', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const firstSession = createSessionFixture({
            id: 'dynamic-external-source',
            metadata: {
                path: '/Users/tester/project',
                host: 'tester.local',
                externalSessionV1: {
                    v: 1,
                    agentId: 'external-only-agent',
                    machineId: 'machine-1',
                    remoteSessionId: 'remote-1',
                    source: { kind: 'sharedLocalKind', scope: 'team:one' },
                },
            },
        });
        const secondSession = createSessionFixture({
            ...firstSession,
            metadata: {
                path: '/Users/tester/project',
                host: 'tester.local',
                externalSessionV1: {
                    v: 1,
                    agentId: 'external-only-agent',
                    machineId: 'machine-1',
                    remoteSessionId: 'remote-1',
                    source: { kind: 'sharedLocalKind', scope: 'team:two' },
                },
            },
        });

        const first = selector({
            ...baseState,
            sessions: { [firstSession.id]: firstSession },
        });
        const second = selector({
            ...baseState,
            sessions: { [secondSession.id]: secondSession },
        });

        expect(second).not.toBe(first);
        expect(second.sessionsById[secondSession.id]?.metadata?.externalSessionV1).toMatchObject({
            source: { kind: 'sharedLocalKind', scope: 'team:two' },
        });
    });

    it('invalidates when activity presentation metadata changes without a session sequence change', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const baseMetadata = {
            path: '/Users/tester/project',
            host: 'tester.local',
            homeDir: '/Users/tester',
        } as const;
        const firstSession = createSessionFixture({
            id: 'presentation-change',
            metadata: {
                ...baseMetadata,
                summary: { text: 'Before', updatedAt: 1 },
            },
        });
        const secondSession = createSessionFixture({
            ...firstSession,
            metadata: {
                ...baseMetadata,
                summary: { text: 'After', updatedAt: 2 },
            },
        });

        const first = selector({
            ...baseState,
            sessions: {
                [firstSession.id]: firstSession,
            },
        });
        const second = selector({
            ...baseState,
            sessions: {
                [secondSession.id]: secondSession,
            },
        });

        expect(second).not.toBe(first);
        expect(second.sessionsById[secondSession.id]?.metadata?.summary?.text).toBe('After');
    });

    it('refreshes pending attention when only a historical question Turn settles', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const base = storage.getState();
        const waiting = createSessionFixture({ id: 'historical-question', active: false, archivedAt: null,
            agentState: { requests: { question: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {},
                createdAt: 100, turnId: 'older-turn' } } },
            latestTurnId: 'newer-turn', latestTurnStatus: 'completed',
            sessionTurns: buildSessionTurnsProjectionV1({ sessionId: 'historical-question', updatedAt: 200,
                turns: [{ turnId: 'older-turn', status: 'waiting', startedAt: 1, updatedAt: 200 }] }) });
        const first = selector({ ...base, sessions: { [waiting.id]: waiting } });
        expect(listPendingSessionRequests(first.sessionsById[waiting.id]!, [])).toHaveLength(1);
        const settled = { ...waiting, sessionTurns: buildSessionTurnsProjectionV1({ sessionId: waiting.id, updatedAt: 300,
            turns: [{ turnId: 'older-turn', status: 'cancelled', startedAt: 1, updatedAt: 300 }] }) };
        const second = selector({ ...base, sessions: { [settled.id]: settled } });
        expect(listPendingSessionRequests(second.sessionsById[settled.id]!, [])).toEqual([]);
    });

    it('does not collapse distinct pending request fields that contain signature separators', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const baseSession = createSessionFixture({
            id: 'separator-session',
            pendingPermissionRequestCount: 1,
            agentState: {
                requests: {
                    'request:a': {
                        tool: 'b',
                        kind: 'permission',
                        arguments: {},
                        createdAt: 950,
                    },
                },
            },
        });

        const first = selector({
            ...baseState,
            sessions: {
                [baseSession.id]: baseSession,
            },
        });
        const nextSession = {
            ...baseSession,
            agentState: {
                requests: {
                    request: {
                        tool: 'a:b',
                        kind: 'permission',
                        arguments: {},
                        createdAt: 950,
                    },
                },
            },
        };
        const second = selector({
            ...baseState,
            sessions: {
                [nextSession.id]: nextSession,
            },
        });

        expect(second).not.toBe(first);
        expect(Object.keys(second.sessionsById[nextSession.id]?.agentState?.requests ?? {})).toEqual(['request']);
    });

    it('invalidates when same-id request coverage changes through arguments only', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const firstSession = createSessionFixture({
            id: 'permission-retry',
            active: true,
            presence: 'online',
            agentState: {
                controlledByUser: null,
                requests: {
                    approve: {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: { command: 'git status' },
                        createdAt: 950,
                    },
                },
                completedRequests: {
                    approve: {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: { command: 'git status' },
                        completedAt: 960,
                        status: 'approved',
                    },
                },
            },
        });
        const secondSession = createSessionFixture({
            ...firstSession,
            agentState: {
                controlledByUser: null,
                requests: {
                    approve: {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: { command: 'git diff' },
                        createdAt: 950,
                    },
                },
                completedRequests: firstSession.agentState?.completedRequests,
            },
        });

        const first = selector({
            ...baseState,
            sessions: {
                [firstSession.id]: firstSession,
            },
        });
        const second = selector({
            ...baseState,
            sessions: {
                [secondSession.id]: secondSession,
            },
        });

        expect(second).not.toBe(first);
        expect(second.sessionsById[secondSession.id]?.agentState?.requests?.approve?.arguments).toEqual({ command: 'git diff' });
    });

    it('invalidates when optimistic thinking starts without another session field changing', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const firstSession = createSessionFixture({
            id: 'optimistic-thinking',
            optimisticThinkingAt: null,
        });
        const secondSession = {
            ...firstSession,
            optimisticThinkingAt: 1_000,
        };

        const first = selector({
            ...baseState,
            sessions: {
                [firstSession.id]: firstSession,
            },
        });
        const second = selector({
            ...baseState,
            sessions: {
                [secondSession.id]: secondSession,
            },
        });

        expect(second).not.toBe(first);
        expect(second.sessionsById[secondSession.id]?.optimisticThinkingAt).toBe(1_000);
    });

    it('invalidates when a retired Voice session receives a pending permission', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const retiredSession = createSessionFixture({
            id: 'retired-voice-permission',
            active: true,
            presence: 'online',
            pendingPermissionRequestCount: 0,
            metadata: {
                path: '/tmp/retired-voice-permission',
                host: 'test-host',
                systemSessionV1: { v: 1, key: 'voice_conversation_retired', hidden: true },
            },
        });
        const pendingSession = createSessionFixture({
            ...retiredSession,
            pendingPermissionRequestCount: 1,
            pendingRequestObservedAt: 975,
            agentState: {
                requests: {
                    approve: {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: { command: 'git status' },
                        createdAt: 975,
                    },
                },
            },
        });

        const first = selector({
            ...baseState,
            sessions: {
                [retiredSession.id]: retiredSession,
            },
        });
        const second = selector({
            ...baseState,
            sessions: {
                [pendingSession.id]: pendingSession,
            },
        });

        expect(second).not.toBe(first);
        expect(second.sessionsById[pendingSession.id]?.pendingPermissionRequestCount).toBe(1);
    });

    it('invalidates attention when the provider runtime activity projection changes', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const firstSession = createSessionFixture({
            id: 'runtime-activity',
            runtimeActivityState: 'idle',
            runtimeActivityActiveCount: 0,
            runtimeActivityObservedAt: 900,
            runtimeActivityRevision: 1_000,
        });
        const secondSession = {
            ...firstSession,
            runtimeActivityState: 'active' as const,
            runtimeActivityActiveCount: 1,
            runtimeActivityObservedAt: 1_100,
            runtimeActivityRevision: 61_100,
        };

        const first = selector({
            ...baseState,
            sessions: {
                [firstSession.id]: firstSession,
            },
        });
        const second = selector({
            ...baseState,
            sessions: {
                [secondSession.id]: secondSession,
            },
        });

        expect(second).not.toBe(first);
        expect(second.sessionsById[secondSession.id]).toMatchObject({
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 1,
        });
    });

    it('invalidates a cached renderable when provider runtime activity changes', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const firstRow = buildSessionListRenderableFromSession(createSessionFixture({
            id: 'runtime-activity-renderable',
            serverId: 'server-a',
            runtimeActivityState: 'idle',
            runtimeActivityActiveCount: 0,
        }));
        const secondRow = {
            ...firstRow,
            runtimeActivityState: 'active' as const,
            runtimeActivityActiveCount: 1,
        };
        const first = selector({
            ...baseState,
            sessions: {},
            ordinarySessionListMembershipByServerId: { 'server-a': [firstRow.id] },
            sessionListRowsByServerId: { 'server-a': { [firstRow.id]: firstRow } },
        });
        const second = selector({
            ...baseState,
            sessions: {},
            ordinarySessionListMembershipByServerId: { 'server-a': [secondRow.id] },
            sessionListRowsByServerId: { 'server-a': { [secondRow.id]: secondRow } },
        });

        expect(second).not.toBe(first);
        expect(second.sessionListRowsByServerId['server-a']?.[secondRow.id]).toMatchObject({
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 1,
        });
    });

    it('invalidates for a changed personal-query row without scanning unrelated cached rows', () => {
        const selector = createActivityAttentionStoreSourceSelector({
            'server-a': ['collective-personal'],
        });
        const baseState = storage.getState();
        const firstRow = buildSessionListRenderableFromSession(createSessionFixture({
            id: 'collective-personal',
            serverId: 'server-a',
            seq: 1,
            updatedAt: 1,
        }));
        const secondRow = { ...firstRow, seq: 2, updatedAt: 2 };
        const unrelated = buildSessionListRenderableFromSession(createSessionFixture({
            id: 'unrelated-query-cache',
            serverId: 'server-a',
            seq: 10,
            updatedAt: 10,
        }));

        const first = selector({
            ...baseState,
            sessions: {},
            ordinarySessionListMembershipByServerId: { 'server-a': [] },
            sessionListRowsByServerId: {
                'server-a': {
                    [firstRow.id]: firstRow,
                    [unrelated.id]: unrelated,
                },
            },
        });
        const unrelatedOnly = selector({
            ...baseState,
            sessions: {},
            ordinarySessionListMembershipByServerId: { 'server-a': [] },
            sessionListRowsByServerId: {
                'server-a': {
                    [firstRow.id]: firstRow,
                    [unrelated.id]: { ...unrelated, seq: 11, updatedAt: 11 },
                },
            },
        });
        const changedPersonal = selector({
            ...baseState,
            sessions: {},
            ordinarySessionListMembershipByServerId: { 'server-a': [] },
            sessionListRowsByServerId: {
                'server-a': {
                    [secondRow.id]: secondRow,
                    [unrelated.id]: unrelated,
                },
            },
        });

        expect(unrelatedOnly).toBe(first);
        expect(changedPersonal).not.toBe(first);
        expect(changedPersonal.sessionListRowsByServerId['server-a']?.[secondRow.id]?.seq).toBe(2);
    });

    it('signs only the Sessions a message publication names, whatever the loaded list size', () => {
        const readsPerPublication = (loaded: number) => {
            const counter = { reads: 0 };
            const watch = <T extends object>(value: T): T => new Proxy(value, {
                get(target, key, receiver) { if (typeof key === 'string' && key in target) counter.reads += 1; return Reflect.get(target, key, receiver); },
                getOwnPropertyDescriptor(target, key) { counter.reads += 1; return Reflect.getOwnPropertyDescriptor(target, key); },
            });
            const sessions: Record<string, ReturnType<typeof createSessionFixture>> = {};
            const rows: Record<string, ReturnType<typeof buildSessionListRenderableFromSession>> = {};
            for (let index = 0; index < loaded; index += 1) {
                const session = createSessionFixture({ id: `s-${index}`, serverId: 'home-a', seq: 1 });
                sessions[session.id] = session;
                rows[session.id] = buildSessionListRenderableFromSession(session);
            }
            const membership = Object.keys(rows);
            const messages = createSessionMessagesFixture({ isLoaded: true, messagesVersion: 1 });
            const base = storage.getState();
            const first: StorageState = { ...base, sessions, sessionListRowsByServerId: { 'home-a': rows },
                ordinarySessionListMembershipByServerId: { 'home-a': membership }, sessionListIndexByServerId: {},
                sessionMessages: { 's-0': messages },
                sessionListRenderableDelta: buildNextSessionListRenderableDelta({ previous: undefined, changedSessionIds: [],
                    removedSessionIds: [], rebuiltSessionListIndex: false, ordinaryMembershipChanges: [] }) };
            const selector = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: true });
            const before = selector(first);
            // One streamed message: the transcript, the Session and its row move; the writer names the Session.
            const arrived = { ...sessions['s-0']!, seq: 2 };
            const second: StorageState = { ...first,
                sessions: watch({ ...sessions, 's-0': arrived }),
                sessionListRowsByServerId: { 'home-a': watch({ ...rows, 's-0': buildSessionListRenderableFromSession(arrived) }) },
                ordinarySessionListMembershipByServerId: { 'home-a': watch(membership) },
                sessionMessages: { 's-0': { ...messages, messagesVersion: 2 } },
                sessionListRenderableDelta: buildNextSessionListRenderableDelta({ previous: first.sessionListRenderableDelta,
                    changedSessionIds: ['s-0'], removedSessionIds: [], rebuiltSessionListIndex: false, ordinaryMembershipChanges: [] }) };
            const after = selector(second);
            expect(after).not.toBe(before);
            expect(after.sessionMessagesById?.['s-0']?.messagesVersion).toBe(2);
            return counter.reads;
        };
        const small = readsPerPublication(100);
        const large = readsPerPublication(2_000);
        expect({ small, large }).toEqual({ small, large: small });
        expect(small).toBeLessThan(20);
    });

    it('builds the source signature without Object.keys or Object.values over hot state records', () => {
        const selector = createActivityAttentionStoreSourceSelector();
        const baseState = storage.getState();
        const session = createSessionFixture({
            id: 'hot-session',
            pendingPermissionRequestCount: 1,
        });
        const state = {
            ...baseState,
            sessions: {
                [session.id]: session,
            },
            sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {},
        };
        let source: ReturnType<ReturnType<typeof createActivityAttentionStoreSourceSelector>> | undefined;

        expectNoObjectKeysOrValuesOnRecords(() => {
            source = selector(state);
        }, [state.sessions, state.sessionListRowsByServerId]);

        expect(source?.sessionsById[session.id]).toBe(session);
    });
});
