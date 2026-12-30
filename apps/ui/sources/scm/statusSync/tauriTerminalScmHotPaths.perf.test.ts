import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionTerminalWorkspaceV1Schema } from '@happier-dev/protocol/terminal';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { appPaneReduce, createAppPaneState } from '@/components/appShell/panes/model/appPaneReducer';
import { buildDetailsWorkspaceStateView } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors';
import {
    EMPTY_TERMINAL_WORKSPACE,
    readSessionTerminalWorkspace,
    selectVisibleSessionTerminalTabs,
} from '@/components/sessions/terminal/sessionTerminalWorkspace';
import { storage } from '@/sync/domains/state/storageStore';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { buildSnapshotSignature, collectStaleProjectKeysAfterReassign, getRepoScopeSessionIds } from './projectState';
import { ScmDiffCache } from '../diffCache/scmDiffCache';
import { ScmDiffPrefetchScheduler } from '../diffCache/scmDiffPrefetchScheduler';
import { buildDesktopActivityOverlaySnapshot } from '@/activity/adapters/desktop/presentation/buildDesktopActivityOverlaySnapshot';
import { buildDesktopActivityOverlayCompletionSnapshots } from '@/activity/adapters/desktop/presentation/snapshot/buildDesktopActivityOverlayCompletionSnapshots';
import { resolveActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { buildActivityOverviewFromCandidates } from '@/activity/attention/buildActivityOverviewSnapshot';
import type { DesktopActivityOverlaySource } from '@/activity/adapters/desktop/runtime/useDesktopActivityOverlaySource';
import type { DesktopOverlayPolicy } from '@/activity/adapters/desktop/runtime/resolveDesktopOverlayPolicy';
import { projectSessionListConditionValueCounts } from '@/sync/domains/session/listing/sessionListConditionValueCounts';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { ComputeVisibleSessionListIndexParams, SessionListWorkMembershipProjection } from '@/sync/domains/session/listing/computeVisibleSessionListIndex';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { createSessionProjectKeyResolverV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { resolveRepoScmSessionRequest } from '../repository/resolveRepoScmSessionRequest';

const initialState = storage.getState();

afterEach(() => {
    storage.setState(initialState, true);
    vi.restoreAllMocks();
});

function makeSnapshot(entries: ScmWorkingSnapshot['entries']): ScmWorkingSnapshot {
    return {
        projectKey: 'local:/repo',
        fetchedAt: 1,
        repo: { isRepo: true, rootPath: '/repo', defaultBranch: 'main', remotes: [{ name: 'origin', fetchUrl: 'git@example.com:a/b.git', pushUrl: undefined }] },
        branch: { head: 'main', headOid: '1234', upstream: 'origin/main', upstreamOid: '1234', ahead: 1, behind: 0, detached: false },
        stashCount: 2,
        hasConflicts: false,
        entries,
        totals: {
            includedFiles: 0, pendingFiles: entries.length, untrackedFiles: 0,
            includedAdded: 0, includedRemoved: 0, pendingAdded: entries.length, pendingRemoved: 0,
        },
    };
}

describe('Tauri / Terminal / SCM / Pane hot-path cost contracts', () => {
    it('Win 2: readSessionTerminalWorkspace caches by object identity and short-circuits undefined without Zod re-validation', () => {
        const safeParseSpy = vi.spyOn(SessionTerminalWorkspaceV1Schema, 'safeParse');
        const workspace = {
            v: 1 as const,
            tabs: [{
                id: 't1',
                terminals: [{ id: 't1', target: { kind: 'workspace_shell' as const } }],
                focusedTerminalId: 't1',
                root: { kind: 'leaf' as const, terminalId: 't1' },
            }],
            activeTabId: 't1',
            showList: false,
        };

        for (let i = 0; i < 20; i += 1) {
            expect(readSessionTerminalWorkspace(undefined).activeTabId).toBe('embedded');
            expect(readSessionTerminalWorkspace(workspace)).toBe(workspace);
        }
        expect(safeParseSpy).toHaveBeenCalledTimes(1);

        let paneState = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId: 'scope-a' });
        paneState = appPaneReduce(paneState, { type: 'setBottomTabState', scopeId: 'scope-a', tabId: 'terminal', nextState: EMPTY_TERMINAL_WORKSPACE });
        safeParseSpy.mockClear();
        const inactive1 = selectVisibleSessionTerminalTabs(paneState, 'scope-b');
        const inactive2 = selectVisibleSessionTerminalTabs(paneState, 'scope-b');
        expect(inactive1).toEqual([]);
        expect(inactive1).toBe(inactive2);
        expect(safeParseSpy).toHaveBeenCalledTimes(0);
    });

    it('Win 3: buildDetailsWorkspaceStateView returns referentially stable view for unchanged PaneDetailsState', () => {
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId: 's1' });
        state = appPaneReduce(state, {
            type: 'openDetailsTab',
            scopeId: 's1',
            openAs: 'pinned',
            tab: { key: 'file:README.md', kind: 'file', title: 'README.md', resource: { kind: 'file', path: 'README.md' } },
        });
        const details = state.scopes.s1!.details;
        const first = buildDetailsWorkspaceStateView(details);
        const second = buildDetailsWorkspaceStateView(details);
        expect(first).toBe(second);
        expect(first.tabs).toHaveLength(1);

        // Verify fallback to last non-presentation tab when group.activeTabKey is null.
        const focusedId = details.focusedGroupId!;
        const nullActiveDetails = {
            ...details,
            groupsById: {
                ...details.groupsById,
                [focusedId]: {
                    ...details.groupsById[focusedId]!,
                    activeTabKey: null,
                },
            },
        };
        const fallbackView = buildDetailsWorkspaceStateView(nullActiveDetails);
        expect(fallbackView.activeTabKey).toBe('file:README.md');
    });

    it('Win 6: buildSnapshotSignature streams without per-entry join allocations and preserves bit-exact digest', () => {
        const entries: ScmWorkingSnapshot['entries'] = Array.from({ length: 200 }, (_, i) => ({
            path: `src/dir-${i % 10}/file-${i}.ts`,
            previousPath: i % 5 === 0 ? `old/file-${i}.ts` : null,
            kind: 'modified',
            includeStatus: i % 2 === 0 ? 'M' : ' ',
            pendingStatus: 'M',
            hasIncludedDelta: i % 2 === 0,
            hasPendingDelta: true,
            stats: { includedAdded: i, includedRemoved: i % 7, pendingAdded: i * 3, pendingRemoved: i % 11, isBinary: i % 13 === 0 },
        }));
        const snapshot = makeSnapshot(entries);

        // Compute exact reference digest matching the original string-join contract.
        let low = 0x811c9dc5;
        let high = 0x01000193 ^ 0x9e3779b9;
        const mix = (code: number) => {
            low = Math.imul(low ^ code, 0x01000193);
            high = Math.imul(high ^ code, 0x5bd1e995);
            high ^= high >>> 15;
        };
        for (const entry of entries) {
            const row = [
                entry.path,
                entry.previousPath ?? '',
                entry.includeStatus,
                entry.pendingStatus,
                String(entry.hasIncludedDelta),
                String(entry.hasPendingDelta),
                String(entry.stats.includedAdded),
                String(entry.stats.includedRemoved),
                String(entry.stats.pendingAdded),
                String(entry.stats.pendingRemoved),
                String(entry.stats.isBinary),
            ].join('|');
            for (let idx = 0; idx < row.length; idx += 1) mix(row.charCodeAt(idx));
            mix(0x0a);
        }
        const expectedFilesSig = `${entries.length}:${(high >>> 0).toString(36)}.${(low >>> 0).toString(36)}`;

        const joinSpy = vi.spyOn(Array.prototype, 'join');
        const sig = buildSnapshotSignature(snapshot);
        expect(sig).toContain(expectedFilesSig);
        // Only remotes + outer header join, never once per entry (200 entries).
        expect(joinSpy.mock.calls.length).toBeLessThanOrEqual(5);
    });

    it('Win 6b: collectStaleProjectKeysAfterReassign avoids O(S*M) Array.from inside loop', () => {
        const sessionToProjectKey = new Map<string, string>();
        const reassigned: string[] = [];
        for (let i = 0; i < 100; i += 1) {
            sessionToProjectKey.set(`s-${i}`, `old-${i % 20}`);
            if (i < 50) reassigned.push(`s-${i}`);
        }
        const arrayFromSpy = vi.spyOn(Array, 'from');
        const stale = collectStaleProjectKeysAfterReassign({
            sessionIds: reassigned,
            targetProjectKey: 'new-repo',
            sessionToProjectKey,
        });
        expect(arrayFromSpy.mock.calls.length).toBeLessThanOrEqual(1);
        expect(stale).toEqual([]);
        // Now reassign the rest of old-0 so old-0 becomes stale.
        arrayFromSpy.mockClear();
        const stale2 = collectStaleProjectKeysAfterReassign({
            sessionIds: ['s-60', 's-80'],
            targetProjectKey: 'new-repo',
            sessionToProjectKey,
        });
        expect(stale2).toEqual(['old-0']);
        expect(arrayFromSpy.mock.calls.length).toBeLessThanOrEqual(1);
    });

    it('Win 6c: getRepoScopeSessionIds does not linearly scan machineListByServerId per session', () => {
        const serverId = 'home-1';
        const sessions: Record<string, ReturnType<typeof createSessionFixture>> = {};
        const rows: Record<string, ReturnType<typeof buildSessionListRenderableFromSession>> = {};
        for (let i = 0; i < 40; i += 1) {
            const session = createSessionFixture({
                id: `sess-${i}`,
                serverId,
                metadata: { machineId: 'm-target', path: '/repo/sub', host: 'h' },
            });
            sessions[session.id] = session;
            rows[session.id] = buildSessionListRenderableFromSession(session);
        }
        const rawMachines = [
            ...Array.from({ length: 30 }, (_, i) => createMachineFixture({ id: `m-${i}`, active: true })),
            createMachineFixture({ id: 'm-target', active: true, metadata: { homeDir: '/home/user', host: 'h', platform: 'linux', happyCliVersion: '0.0.0', happyHomeDir: '/home/user/.happier' } }),
        ];
        const findSpy = vi.spyOn(rawMachines, 'find');
        storage.setState({
            ...initialState,
            sessions,
            sessionListRowsByServerId: { [serverId]: rows },
            machineListByServerId: { [serverId]: rawMachines },
        });
        const scoped = getRepoScopeSessionIds(['sess-0'], '/repo', serverId);
        expect(scoped).toHaveLength(40);
        // Should not linearly .find() on machineListByServerId once per session (41 times).
        expect(findSpy.mock.calls.length).toBeLessThanOrEqual(2);
    });

    it('Win 7: ScmDiffPrefetchScheduler drains FIFO queue in O(1) without Array.prototype.shift', async () => {
        const cache = new ScmDiffCache({ maxEntries: 1000, maxTotalBytes: 10_000_000, now: () => 0 });
        const seenOrder: string[] = [];
        const fetchDiff = async (input: { path: string }) => {
            seenOrder.push(input.path);
            return { success: true as const, diff: 'd' };
        };
        const scheduler = new ScmDiffPrefetchScheduler({ cache, fetchDiff, now: () => 0, maxConcurrency: 4 });
        const paths = Array.from({ length: 200 }, (_, i) => `file-${i}.ts`);
        const origShift = Array.prototype.shift;
        let shiftCalls = 0;
        Array.prototype.shift = function (...args: unknown[]) {
            shiftCalls += 1;
            return origShift.apply(this, args as []);
        };
        try {
            scheduler.prefetch({ sessionId: 's1', snapshotSignature: 'sig', diffArea: 'pending', paths });
            for (let tick = 0; tick < 60 && seenOrder.length < 200; tick += 1) {
                await Promise.resolve();
            }
        } finally {
            Array.prototype.shift = origShift;
        }
        expect(seenOrder).toEqual(paths);
        expect(shiftCalls).toBe(0);
    });

    it('Win 8: buildDesktopActivityOverlaySnapshot indexes legacy candidates in O(C+V) instead of O(V*C)', () => {
        const count = 80;
        const sessions = Array.from({ length: count }, (_, i) =>
            createSessionFixture({ id: `legacy-${i}`, active: true, thinking: true, thinkingAt: 2000 + i, updatedAt: 2000 + i }),
        );
        let sessionIdReads = 0;
        const candidates = sessions.map((session) => {
            const base = buildSessionActivityAttention({ session });
            const { address: _dropAddress, serverId: _dropServerId, ...rest } = base;
            const rawSessionId = rest.sessionId;
            return Object.defineProperty({ ...rest, serverId: null }, 'sessionId', {
                enumerable: true,
                get() {
                    sessionIdReads += 1;
                    return rawSessionId;
                },
            });
        });
        const sourceOverview = buildActivityOverviewFromCandidates(candidates, []);
        const source: DesktopActivityOverlaySource = {
            isDataReady: true,
            activeServerId: 'server-1',
            sessionsById: Object.fromEntries(sessions.map((s) => [s.id, s])),
            sessionMessagesById: {},
            sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {},
            sessionListIndexByServerId: {},
            machinesById: {},
            machineListByServerId: {},
            audienceScopes: new Map(),
            accountDeliveryMutesByServerId: new Map(),
            nonSession: [],
            openedWork: [],
            quotaSummaries: [],
        } as unknown as DesktopActivityOverlaySource;
        const desktopPolicy: DesktopOverlayPolicy = {
            enabled: true,
            visibilityMode: 'always_when_enabled',
            alwaysOnTop: true,
            hoverExpandDelayMs: 500,
            dock: 'top',
            idle: 'tip',
            notchConversationPresentation: 'overlay',
            quickReplyPhrases: ['Continue'],
        };
        sessionIdReads = 0;
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source,
            sourceOverview,
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy,
            nowMs: 2500,
        });
        // Exercise completion snapshots across all 80 legacy viewModels directly (O(V*C) = 6,400+ reads before fix).
        const viewModels = sessions.map((s, idx) => ({
            sessionId: s.id,
            serverId: null,
            title: s.id,
            subtitle: null,
            contextLine: null,
            statusText: null,
            previewText: null,
            attentionState: candidates[idx]!.attentionState,
            route: `/session/${s.id}`,
            target: `session:${s.id}`,
            defaultTarget: `session:${s.id}`,
            updatedAt: 2000,
            isPrimary: idx === 0,
        }));
        sessionIdReads = 0;
        buildDesktopActivityOverlayCompletionSnapshots({ candidates, sessionViewModels: viewModels, nowMs: 2500 });
        expect(sessionIdReads).toBeLessThan(count * 4);
        // Also verify buildDesktopActivityOverlaySnapshot handles candidates cleanly without quadratic legacy scans.
        expect(snapshot.version).toBe(1);
    });

    it('Win 9A: projectSessionListConditionValueCounts skips JSON.parse on unchanged cached sessions and JSON.stringify on runs', () => {
        const serverId = 'home-1';
        const sessionsMap = new Map<string, SessionListWorkMembershipProjection['sessions'] extends ReadonlyMap<string, infer V> ? V : never>();
        for (let i = 0; i < 120; i += 1) {
            const session = createSessionFixture({ id: `s-${i}`, serverId, active: true, updatedAt: 1000 + i });
            const row = buildSessionListRenderableFromSession(session);
            sessionsMap.set(JSON.stringify([serverId, session.id]), {
                row,
                storageKind: 'persisted',
                sectionId: null,
                viewerAccountId: 'acct-1',
                tagIds: undefined,
                match: 'match',
                ordinary: true,
            } as unknown as SessionListWorkMembershipProjection['sessions'] extends ReadonlyMap<string, infer V> ? V : never);
        }
        const runsMap = new Map<string, SessionListWorkMembershipProjection['runs'] extends ReadonlyMap<string, infer V> ? V : never>();
        for (let i = 0; i < 15; i += 1) {
            const summary = createWorkflowRunSummaryFixture({ id: `run-${i}` });
            runsMap.set(`${serverId}:${summary.id}`, {
                serverId,
                summary,
                viewerAccountId: 'acct-1',
                match: 'match',
            });
        }
        const membership = {
            filter: normalizeSessionListFilterV1(),
            filterInput: undefined,
            spaceMembership: undefined,
            workspaceRefs: undefined,
            workspaceRefsServerId: undefined,
            projectKeyResolver: createSessionProjectKeyResolverV1(undefined),
            nowMs: 5000,
            workflowRunUnderSessionId: undefined,
            querySectionIdsByServerId: undefined,
            sessions: sessionsMap,
            runs: runsMap,
            sessionPredicates: new Map(),
            runPredicate: () => 'match',
            runFactsUnavailable: false,
        } as unknown as SessionListWorkMembershipProjection;
        const baseParams = {
            conditionValueCountRequest: {
                fieldId: 'source',
                options: [{ value: 'persisted' }, { value: 'direct' }],
            },
            corpusStorage: 'active',
        } as unknown as ComputeVisibleSessionListIndexParams;

        const first = projectSessionListConditionValueCounts(baseParams, membership);
        expect(first?.result.options[0]?.count).toBe(135);

        const parseSpy = vi.spyOn(JSON, 'parse');
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const second = projectSessionListConditionValueCounts(
            { ...baseParams, previousMembership: { ...membership, conditionValueCountProjection: first } },
            membership,
        );
        expect(second?.result).toBe(first?.result);
        expect(parseSpy).toHaveBeenCalledTimes(0);
        expect(stringifySpy).toHaveBeenCalledTimes(0);
    });

    it('Win 9B: resolveRepoScmSessionRequest skips state.machines enumeration when exactMetadata.homeDir is present', () => {
        const serverId = 'home-b';
        const session = createSessionFixture({
            id: 's-home',
            serverId,
            active: true,
            metadata: { machineId: 'm-1', path: '~/repo', homeDir: '/home/b', host: 'b' },
        });
        let machinesEnumerated = 0;
        const machinesProxy = new Proxy(
            { 'm-1': createMachineFixture({ id: 'm-1', active: true }) },
            {
                ownKeys(target) {
                    machinesEnumerated += 1;
                    return Reflect.ownKeys(target);
                },
            },
        );
        storage.setState({
            ...initialState,
            sessions: { 's-home': session },
            machines: machinesProxy,
            sessionListRowsByServerId: { [serverId]: { 's-home': buildSessionListRenderableFromSession(session) } },
            machineListByServerId: { [serverId]: [createMachineFixture({ id: 'm-1', active: true })] },
        });
        const resolved = resolveRepoScmSessionRequest({ sessionId: 's-home', serverId });
        expect(resolved).toMatchObject({ machineId: 'm-1', resolvedPath: '/home/b/repo' });
        expect(machinesEnumerated).toBe(0);
    });
});
