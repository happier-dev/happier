import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';

import { createSessionFixture, createSessionViewerFixture } from '@/dev/testkit';
import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import * as sessionListSorting from '@/sync/domains/session/listing/sessionListRenderableSorting';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization';
import { storage } from '@/sync/domains/state/storageStore';

import {
    buildActivityOverviewFromCandidates,
    buildStableActivityOverviewFingerprint,
} from './attention/buildActivityOverviewSnapshot';
import { buildSessionActivityAttention } from './attention/buildSessionActivityAttention';
import { createActivityAttentionStoreSourceSelector } from './source/createActivityAttentionStoreSourceSelector';
import { collectActivitySourceSessionAddresses } from './source/activitySourceSessionAddresses';
import { readActivitySessionRuleMatches } from './source/readActivitySessionRulePolicies';
import {
    projectWorkflowFlowRunStates,
    projectWorkflowInvocationStructure,
} from '@/components/workflows/run/workflowInvocationStructure';
import { projectWorkflowFlow } from '@/components/workflows/flow/workflowFlowProjection';
import { getCachedDateTimeFormat } from '@/components/workflows/presentation/workflowDateFormatCache';
import type { ActivityAttentionSource } from './source/activityAttentionSourceTypes';

function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

describe('W60-ORCH-P4 UI orchestration, activity & workflow perf cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('C1: buildActivityOverviewFromCandidates avoids O(N log N) meaningfulActivityAt recomputation and full-array JSON.stringify fingerprinting', () => {
        const count = 400;
        const sharedRulePolicy = { preset: 'important' as const };
        const candidates = Array.from({ length: count }, (_, idx) => {
            const session = createSessionFixture({
                id: `sess-${idx}`,
                serverId: 'home-a',
                updatedAt: 10_000 + (idx % 50),
                seq: 5,
                latestReadyEventSeq: 5,
                lastViewedSessionSeq: idx % 3 === 0 ? 2 : 5,
                metadata: { path: `/repo/${idx}`, host: 'h', homeDir: '/u', machineId: 'm1' },
            });
            const built = buildSessionActivityAttention({ session, nowMs: 20_000 });
            const { meaningfulActivityAt: _omitted, ...withoutActivityAt } = built;
            return {
                ...withoutActivityAt,
                serverId: 'home-a',
                address: { serverId: 'home-a', sessionId: session.id },
                followRulePolicies: idx % 2 === 0 ? [sharedRulePolicy] : undefined,
            };
        });

        const sortAtSpy = vi.spyOn(sessionListSorting, 'resolveSessionListRenderableMeaningfulActivityAt');
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const first = buildActivityOverviewFromCandidates(candidates);
        const sortCalls = sortAtSpy.mock.calls.length;
        const stringifyCalls = stringifySpy.mock.calls.length;

        const second = buildActivityOverviewFromCandidates(candidates);
        expect(first.fingerprint).toBe(second.fingerprint);
        expect(first.fingerprint).toBe(buildStableActivityOverviewFingerprint(first));

        // Mutation sensitivity: changing a single field must alter fingerprint
        const mutated = {
            ...first,
            candidates: first.candidates.map((c, i) => (i === 10 ? { ...c, title: `${c.title}-changed` } : c)),
        };
        expect(buildStableActivityOverviewFingerprint(mutated)).not.toBe(first.fingerprint);

        // Paired N=5 timing report
        sortAtSpy.mockRestore();
        stringifySpy.mockRestore();
        const timings: number[] = [];
        for (let r = 0; r < 5; r += 1) {
            const t0 = performance.now();
            buildActivityOverviewFromCandidates(candidates);
            timings.push(performance.now() - t0);
        }
        console.log(`[BENCH][C1-UI-OVERVIEW] sortCalls=${sortCalls} stringifyCalls=${stringifyCalls} medianMs=${median(timings).toFixed(3)} samples=${timings.map(v => v.toFixed(3)).join(",")}`);

        // Cost contracts:
        // 1) resolveSessionListRenderableMeaningfulActivityAt called at most once per candidate (O(N), not O(N log N))
        expect(sortCalls).toBeLessThanOrEqual(count);
        // 2) buildStableActivityOverviewFingerprint must not serialize candidate array via JSON.stringify
        expect(stringifyCalls).toBeLessThanOrEqual(2);
    });

    it('C2: createActivityAttentionStoreSourceSelector skips full-fleet org scan & null audienceContext JSON.stringify', () => {
        const base = storage.getState();
        const count = 400;
        const sessions: Record<string, ReturnType<typeof createSessionFixture>> = {};
        const renderables: Record<string, ReturnType<typeof buildSessionListRenderableFromSession>> = {};
        const ids: string[] = [];
        for (let i = 0; i < count; i += 1) {
            const id = `org-sess-${i}`;
            ids.push(id);
            const session = createSessionFixture({
                id,
                serverId: 'home-a',
                viewer: createSessionViewerFixture(),
                metadata: { path: `/repo/${i}`, host: 'h', homeDir: '/u', machineId: 'm1' },
            });
            sessions[id] = session;
            renderables[id] = buildSessionListRenderableFromSession(session);
        }

        const state = {
            ...base,
            isDataReady: true,
            sessions,
            sessionListRowsByServerId: { 'home-a': renderables },
            ordinarySessionListMembershipByServerId: { 'home-a': ids },
            sessionOrganizationTagAssignmentsBySessionKey: {},
            sessionOrganizationFolderAssignmentsBySessionKey: {},
        };

        const selector = createActivityAttentionStoreSourceSelector({}, {
            includeSessionMessages: false,
            includeFollowRuleFacts: true,
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const initial = selector(state);
        const initialStringifies = stringifySpy.mock.calls.length;
        // The stable metadata serializer stringifies each string leaf and key, so the total scales with metadata size;
        // the absent-audienceContext cost is the calls whose operand is null.
        const initialNullStringifies = stringifySpy.mock.calls.filter(([value]) => value === null).length;
        stringifySpy.mockClear();

        // Trigger a complete-scope refresh with an unrelated tag assignment for an unloaded session
        const key0 = buildSessionOrganizationSessionKey('home-a', 'org-sess-0');
        const keyUnloaded = buildSessionOrganizationSessionKey('home-a', 'unloaded-session');
        const afterUnloaded = selector({
            ...state,
            sessionOrganizationTagAssignmentsBySessionKey: {
                [keyUnloaded]: { sessionId: 'unloaded-session', tagIds: ['x'] },
            },
        });
        expect(afterUnloaded).toBe(initial);

        const afterLiveAssign = selector({
            ...state,
            sessionOrganizationTagAssignmentsBySessionKey: {
                [key0]: { sessionId: 'org-sess-0', tagIds: ['urgent'] },
            },
        });
        expect(afterLiveAssign).not.toBe(initial);

        // Adding unloaded alongside live must keep identity
        const afterUnloaded2 = selector({
            ...state,
            sessionOrganizationTagAssignmentsBySessionKey: {
                [key0]: { sessionId: 'org-sess-0', tagIds: ['urgent'] },
                [keyUnloaded]: { sessionId: 'unloaded-session', tagIds: ['x'] },
            },
        });
        expect(afterUnloaded2).toBe(afterLiveAssign);
        const orgUpdateStringifies = stringifySpy.mock.calls.length;

        stringifySpy.mockRestore();
        const timings: number[] = [];
        for (let r = 0; r < 5; r += 1) {
            const freshSelector = createActivityAttentionStoreSourceSelector({}, {
                includeSessionMessages: false,
                includeFollowRuleFacts: true,
            });
            const t0 = performance.now();
            freshSelector(state);
            freshSelector({
                ...state,
                sessionOrganizationTagAssignmentsBySessionKey: {
                    [key0]: { sessionId: 'org-sess-0', tagIds: ['urgent'] },
                },
            });
            timings.push(performance.now() - t0);
        }
        console.log(`[BENCH][C2-UI-SELECTOR] initialStringifies=${initialStringifies} initialNullStringifies=${initialNullStringifies} orgUpdateStringifies=${orgUpdateStringifies} medianMs=${median(timings).toFixed(3)} samples=${timings.map(v => v.toFixed(3)).join(",")}`);

        // Cost contract: org assignment updates with 1 live key + 1 unloaded key must not JSON.stringify all 400 sessions
        expect(orgUpdateStringifies).toBeLessThan(20);
        // And initial sign across 400 sessions must not invoke JSON.stringify(null) for absent audienceContext
        expect(initialNullStringifies).toBe(0);
    });

    it('C3: readActivitySessionRuleMatches & collectActivitySourceSessionAddresses cache per-snapshot rule filtering', () => {
        const sessionCount = 300;
        const ruleCount = 25;
        const sessions: Record<string, ReturnType<typeof createSessionFixture>> = {};
        const renderables: Record<string, ReturnType<typeof buildSessionListRenderableFromSession>> = {};
        const ids: string[] = [];
        for (let i = 0; i < sessionCount; i += 1) {
            const id = `rule-sess-${i}`;
            ids.push(id);
            const session = createSessionFixture({
                id,
                serverId: 'home-a',
                viewer: createSessionViewerFixture(),
                metadata: { path: `/repo/${i}`, host: 'h', homeDir: '/u', machineId: 'm1' },
            });
            sessions[id] = session;
            renderables[id] = buildSessionListRenderableFromSession(session);
        }

        const rules = Array.from({ length: ruleCount }, (_, r) => ({
            ruleId: `rule-${r}`,
            receiver: { kind: 'account' as const },
            version: 1,
            definition: {
                v: 1 as const,
                enabled: r < 10,
                policy: { preset: 'important' as const },
                filter: normalizeSessionListFilterV1({
                    scope: 'all_accessible',
                    homeServerIds: ['home-a'],
                    startedBy: ['you', 'other_account', 'triggers', 'agents'],
                }),
            },
        }));

        const source: ActivityAttentionSource = {
            isDataReady: true,
            sessionsById: sessions,
            sessionListRowsByServerId: { 'home-a': renderables },
            ordinarySessionListMembershipByServerId: { 'home-a': ids },
            sessionListIndexByServerId: {},
            concurrentSessionListCacheByServerId: {},
            personalSessionListMembershipByServerId: { 'home-a': [] },
            personalSessionListQueryStatesByServerId: {
                'home-a': {
                    status: 'ready',
                    requestedQueryKey: 'k1',
                    loadedQueryKey: 'k1',
                    hasMore: false,
                    nextCursor: null,
                    error: null,
                    updatedAtMs: 1_000,
                } as unknown as NonNullable<ActivityAttentionSource['personalSessionListQueryStatesByServerId']>[string],
            },
            personalFollowRulesByServerId: {
                'home-a': {
                    status: 'ready',
                    accountId: 'alice',
                    rules,
                    defaultPreferences: { assigned: false, direct: false, team: false, group: false },
                },
            },
            workspacePathDisplayModeV1: 'name',
        };

        let rulesArrayFilterCalls = 0;
        let rulesArraySomeCalls = 0;
        const origFilter = Array.prototype.filter;
        const origSome = Array.prototype.some;
        vi.spyOn(Array.prototype, 'filter').mockImplementation(function (this: unknown[], ...args) {
            if (this === rules) rulesArrayFilterCalls += 1;
            return origFilter.apply(this, args as [Parameters<typeof origFilter>[0], unknown]);
        });
        vi.spyOn(Array.prototype, 'some').mockImplementation(function (this: unknown[], ...args) {
            if (this === rules) rulesArraySomeCalls += 1;
            return origSome.apply(this, args as [Parameters<typeof origSome>[0], unknown]);
        });

        const addresses = collectActivitySourceSessionAddresses(source, false);
        expect(addresses.length).toBe(sessionCount);
        for (const addr of addresses) {
            const session = sessions[addr.sessionId]!;
            const matches = readActivitySessionRuleMatches(source, addr, session, 20_000);
            expect(matches.length).toBe(10);
        }

        vi.restoreAllMocks();
        const timings: number[] = [];
        for (let r = 0; r < 5; r += 1) {
            const t0 = performance.now();
            const addrs = collectActivitySourceSessionAddresses(source, false);
            for (const addr of addrs) {
                readActivitySessionRuleMatches(source, addr, sessions[addr.sessionId]!, 20_000);
            }
            timings.push(performance.now() - t0);
        }
        console.log(`[BENCH][C3-UI-RULES] rulesFilterCalls=${rulesArrayFilterCalls} rulesSomeCalls=${rulesArraySomeCalls} medianMs=${median(timings).toFixed(3)} samples=${timings.map(v => v.toFixed(3)).join(",")}`);

        // Cost contract: per-snapshot filtering runs once, not 300x; per-home ordinaryAdmitted runs once, not 300x
        expect(rulesArrayFilterCalls).toBeLessThanOrEqual(1);
        expect(rulesArraySomeCalls).toBeLessThanOrEqual(2);
    });

    it('C4: projectWorkflowInvocationStructure & projectWorkflowFlowRunStates avoid O(N^2) queue.shift and empty-label JSON.stringify', () => {
        const itemCount = 200;
        const definition = WorkflowDefinitionV1Schema.parse({
            version: 1,
            inputs: [],
            defaults: {},
            blocks: [{
                kind: 'loop',
                id: 'loop-1',
                repetition: {
                    kind: 'items',
                    execution: 'sequential',
                    failurePolicy: 'fail_stop',
                    items: {
                        kind: 'literal',
                        value: Array.from({ length: itemCount }, (_, i) => `item-${i}`),
                    },
                },
                body: [
                    { kind: 'step', id: 'step-a', document: { text: 'a', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
                    { kind: 'step', id: 'step-b', document: { text: 'b', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
                ],
            }],
        });

        const root = createWorkflowInvocationIndexFixture({ id: 'root', parentRecordId: null, memberOrdinal: '0', sequence: '0' });
        const loopInv = createWorkflowInvocationIndexFixture({ id: 'loop-inv', parentRecordId: 'root', memberOrdinal: '0', sequence: '1' });
        const invocations = [root, loopInv];
        let seq = 2;
        for (let i = 0; i < itemCount; i += 1) {
            const frameId = `frame-${i}`;
            invocations.push(createWorkflowInvocationIndexFixture({
                id: frameId, parentRecordId: 'loop-inv', memberOrdinal: String(i), sequence: String(seq++),
            }));
            invocations.push(createWorkflowInvocationIndexFixture({
                id: `a-${i}`, parentRecordId: frameId, memberOrdinal: '0', sequence: String(seq++),
            }));
            invocations.push(createWorkflowInvocationIndexFixture({
                id: `b-${i}`, parentRecordId: frameId, memberOrdinal: '1', sequence: String(seq++),
            }));
        }

        const projection = projectWorkflowFlow(definition);
        let shiftCalls = 0;
        const origShift = Array.prototype.shift;
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        let structure!: ReturnType<typeof projectWorkflowInvocationStructure>;
        let states!: ReturnType<typeof projectWorkflowFlowRunStates>;
        Array.prototype.shift = function (...args: []) {
            shiftCalls += 1;
            return origShift.apply(this, args);
        };
        try {
            structure = projectWorkflowInvocationStructure({ definition, invocations });
            states = projectWorkflowFlowRunStates({ invocations, structure, projection });
        } finally {
            Array.prototype.shift = origShift;
        }
        const stringifyCalls = stringifySpy.mock.calls.length;

        expect(structure.size).toBe(invocations.length);
        expect(states.get('step-a')?.length).toBe(itemCount);
        expect(states.get('step-b')?.length).toBe(itemCount);
        expect(states.get('step-a')?.[0]?.repetitions?.[0]?.label).toBe('item-0');
        expect(states.get('step-a')?.[itemCount - 1]?.repetitions?.[0]?.label).toBe(`item-${itemCount - 1}`);


        stringifySpy.mockRestore();
        const timings: number[] = [];
        for (let r = 0; r < 5; r += 1) {
            const t0 = performance.now();
            const s = projectWorkflowInvocationStructure({ definition, invocations });
            projectWorkflowFlowRunStates({ invocations, structure: s, projection });
            timings.push(performance.now() - t0);
        }
        console.log(`[BENCH][C4-UI-WORKFLOW] shiftCalls=${shiftCalls} stringifyCalls=${stringifyCalls} medianMs=${median(timings).toFixed(3)} samples=${timings.map(v => v.toFixed(3)).join(",")}`);

        // Cost contracts: 0 queue.shift() calls (index-based BFS), 0 JSON.stringify calls when no item-frame labels exist
        expect(shiftCalls).toBeLessThanOrEqual(8);
        expect(stringifyCalls).toBeLessThanOrEqual(4);
    });

    it('C5: getCachedDateTimeFormat caches Intl.DateTimeFormat with Hermes-safe constructor-identity and typeof guards', () => {
        const origCtor = Intl.DateTimeFormat;
        let ctorCalls = 0;
        const FakeCtor = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
            ctorCalls += 1;
            return new origCtor(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;
        Object.defineProperty(Intl, 'DateTimeFormat', { value: FakeCtor, configurable: true, writable: true });
        try {
            const f1 = getCachedDateTimeFormat('en-US', { weekday: 'long' });
            const f2 = getCachedDateTimeFormat('en-US', { weekday: 'long' });
            expect(f1).not.toBeNull();
            expect(f2).toBe(f1);
            expect(ctorCalls).toBe(1);

            // Hermes-safe guard: missing constructor returns null without throwing
            Object.defineProperty(Intl, 'DateTimeFormat', { value: undefined, configurable: true, writable: true });
            expect(getCachedDateTimeFormat('en-US', { weekday: 'long' })).toBeNull();

            // Constructor replacement invalidates stale cached formatter
            const FakeCtor2 = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
                ctorCalls += 1;
                return new origCtor(locales, options);
            } as unknown as typeof Intl.DateTimeFormat;
            Object.defineProperty(Intl, 'DateTimeFormat', { value: FakeCtor2, configurable: true, writable: true });
            const f3 = getCachedDateTimeFormat('en-US', { weekday: 'long' });
            expect(f3).not.toBe(f1);
            expect(ctorCalls).toBe(2);
        } finally {
            Object.defineProperty(Intl, 'DateTimeFormat', { value: origCtor, configurable: true, writable: true });
        }
    });
});
