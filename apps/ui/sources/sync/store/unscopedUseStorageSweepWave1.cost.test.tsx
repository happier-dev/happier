import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { AccountAvatar } from '@/components/account/AccountAvatar';
import { useUsagePlans } from '@/components/settings/usage/widgets/plans/useUsagePlans';
import { useMachineAgentAuthentication } from '@/agents/machineAgents/useMachineAgentAuthentication';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { profileParse } from '@/sync/domains/profiles/profile';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerSnapshot, removeServerProfile, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import {
    useArtifactRows,
    useAutomation,
    useAutomationRunNextCursor,
    useComposerApprovalArtifactsForSession,
    useDiscussionRequesterApprovals,
    useSessionCatchingUpNewer,
    useSessionListRenderable,
    useSessionListRenderableWithServerScope,
    useSessionListRowSelector,
    useSessionPendingMessages,
    useSessionReadyActivity,
    useSessionReviewCommentsDrafts,
    useSessionScmStatus,
    useSessionTailContiguousBoundary,
    useTranscriptApprovalArtifactsForSession,
    useWorkspaceReviewCommentsDrafts,
} from '@/sync/store/hooks';
import { QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/sync/sync', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/sync')>();
    return {
        ...original,
        retainArtifactBodies: () => () => {},
        sync: {
            ...original.sync,
            observeArtifactInventory: () => () => {},
            hydrateSessionApprovalArtifacts: async () => {},
            ensureAutomationsRead: async () => {},
        },
    };
});

const initialStorageState = storage.getInitialState();
const createdServerIds: string[] = [];
const originalServerId = getActiveServerSnapshot().serverId;

afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    storage.setState(initialStorageState, true);
    for (const id of createdServerIds.splice(0)) {
        try {
            removeServerProfile(id);
        } catch {
            // ignore already-removed server profile
        }
    }
    if (originalServerId) {
        try {
            await setActiveServerId(originalServerId);
        } catch {
            // ignore if original server is no longer present
        }
    }
    vi.restoreAllMocks();
});

function createTrackedMap<T extends Record<string, unknown>>(
    entries: T,
    watchedKey: string,
    onRead: () => void,
): T {
    return new Proxy(entries, {
        get(target, prop, receiver) {
            if (prop === watchedKey) {
                onRead();
            }
            return Reflect.get(target, prop, receiver);
        },
    });
}

describe('Unscoped useStorage sweep Wave 1 cost contracts', () => {
    it('keeps narrowed sync/store/hooks.ts per-session and per-entity selectors at 0 evaluations and 0 renders across 20 unrelated store writes while preserving real owned-slice updates', async () => {
        const homeA = await upsertAndActivateServer({ serverUrl: 'https://wave1-home-a.test' });
        const homeB = await upsertAndActivateServer({ serverUrl: 'https://wave1-home-b.test' });
        createdServerIds.push(homeA.id, homeB.id);
        await setActiveServerId(homeA.id);
        const serverA = homeA.id;
        const serverB = homeB.id;

        const TARGET_SESSION = 'sess-target';
        const OTHER_SESSION = 'sess-other';
        const TARGET_LINKED_SESSION = 'sess-linked';
        const TARGET_ARTIFACT = 'art-target';
        const OTHER_ARTIFACT = 'art-other';
        const TARGET_AUTOMATION = 'auto-target';
        const OTHER_AUTOMATION = 'auto-other';
        const TARGET_DISCUSSION = 'disc-target';
        const OTHER_DISCUSSION = 'disc-other';
        const workspaceTarget = { serverId: serverA, machineId: 'm-1', rootPath: '/repo/target' } as const;
        const workspaceOther = { serverId: serverA, machineId: 'm-1', rootPath: '/repo/other' } as const;
        const TARGET_WS_KEY = buildWorkspaceCacheKey(workspaceTarget);
        const OTHER_WS_KEY = buildWorkspaceCacheKey(workspaceOther);

        const reads = {
            catchUp: 0,
            tailBoundary: 0,
            sessionReadySeq: 0,
            sessionServerId: 0,
            readyMessages: 0,
            pending: 0,
            reviewDraftsSession: 0,
            reviewDraftsWorkspace: 0,
            scmStatus: 0,
            approvalSessionArtifacts: 0,
            approvalDiscussionArtifacts: 0,
            automation: 0,
            automationCursor: 0,
            artifactRows: 0,
            sessionListHomeARow: 0,
            listRowSelectorCalls: 0,
            archiveOpsHomeA: 0,
        };

        const targetSessionBase = createSessionFixture({
            id: TARGET_SESSION,
            serverId: serverA,
            active: true,
            latestReadyEventSeq: 1,
            latestReadyEventAt: 100,
        });
        const targetSession = new Proxy(targetSessionBase, {
            get(target, prop, receiver) {
                if (prop === 'latestReadyEventSeq') reads.sessionReadySeq += 1;
                if (prop === 'serverId') reads.sessionServerId += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        const otherSession = createSessionFixture({
            id: OTHER_SESSION,
            serverId: serverB,
            active: true,
            latestReadyEventSeq: 1,
            latestReadyEventAt: 100,
        });
        const targetLinkedSession = createSessionFixture({
            id: TARGET_LINKED_SESSION,
            serverId: serverA,
            active: true,
        });
        const targetListRowMetadata = { path: '/repo/target', host: 'devbox', name: 'Target Row' };
        const targetListRow = createSessionListRenderableSessionFixture({
            id: TARGET_SESSION,
            active: true,
            activeAt: 100,
            metadata: targetListRowMetadata,
        });
        const otherHomeRow = createSessionListRenderableSessionFixture({
            id: OTHER_SESSION,
            active: true,
            activeAt: 100,
            metadata: { path: '/repo/other', host: 'devbox', name: 'Other Home Row' },
        });
        const trackedHomeARows = createTrackedMap(
            { [TARGET_SESSION]: targetListRow },
            TARGET_SESSION,
            () => { reads.sessionListHomeARow += 1; },
        );

        const baseSessions = {
            [TARGET_SESSION]: targetSession,
            [TARGET_LINKED_SESSION]: targetLinkedSession,
            [OTHER_SESSION]: otherSession,
        };
        const baseMessages = {
            [TARGET_SESSION]: { messages: [], messagesById: {}, messagesMap: {}, isLoaded: true, latestReadyEventAt: 200 } as any,
            [OTHER_SESSION]: { messages: [], messagesById: {}, messagesMap: {}, isLoaded: true, latestReadyEventSeq: 1, latestReadyEventAt: 100 } as any,
        };
        const basePending = {
            [TARGET_SESSION]: { messages: [], discarded: [], isLoaded: true },
            [OTHER_SESSION]: { messages: [], discarded: [], isLoaded: true },
        };
        const baseScm = {
            [TARGET_SESSION]: { branch: 'main', isDirty: false } as any,
            [OTHER_SESSION]: { branch: 'other', isDirty: false } as any,
        };
        const baseCatchUp = { [TARGET_SESSION]: 0, [OTHER_SESSION]: 0 };
        const baseTail = { [TARGET_SESSION]: { kind: 'seq', seq: 10 } as any, [OTHER_SESSION]: { kind: 'seq', seq: 1 } as any };
        const baseSessionDrafts = { [TARGET_SESSION]: [] as any[], [OTHER_SESSION]: [] as any[] };
        const baseWsDrafts = { [TARGET_WS_KEY]: [] as any[], [OTHER_WS_KEY]: [] as any[] };
        const baseSessionApprovals = { [TARGET_SESSION]: {}, [TARGET_LINKED_SESSION]: {}, [OTHER_SESSION]: {} };
        const baseDiscussionApprovals = { [TARGET_DISCUSSION]: {}, [OTHER_DISCUSSION]: {} };
        const baseAutomations = {
            [TARGET_AUTOMATION]: { id: TARGET_AUTOMATION, name: 'Target Auto', enabled: true } as any,
            [OTHER_AUTOMATION]: { id: OTHER_AUTOMATION, name: 'Other Auto', enabled: true } as any,
        };
        const baseCursors = { [TARGET_AUTOMATION]: 'cursor-1', [OTHER_AUTOMATION]: 'cursor-other-0' };
        const baseArtifacts = {
            [TARGET_ARTIFACT]: { id: TARGET_ARTIFACT, title: 'Target Art' } as any,
            [OTHER_ARTIFACT]: { id: OTHER_ARTIFACT, title: 'Other Art' } as any,
        };
        const baseRowsByServer = {
            [serverA]: trackedHomeARows,
            [serverB]: { [OTHER_SESSION]: otherHomeRow },
        };
        const baseArchiveOps = {
            [serverA]: {},
            [serverB]: {},
        };

        const seedStore = () => {
            storage.setState(initialStorageState, true);
            storage.setState({
                isDataReady: true,
                sessions: baseSessions,
                sessionMessages: createTrackedMap(baseMessages, TARGET_SESSION, () => { reads.readyMessages += 1; }),
                sessionPending: createTrackedMap(basePending, TARGET_SESSION, () => { reads.pending += 1; }),
                sessionScmStatus: createTrackedMap(baseScm, TARGET_SESSION, () => { reads.scmStatus += 1; }),
                sessionCatchUpNewerInFlight: createTrackedMap(baseCatchUp, TARGET_SESSION, () => { reads.catchUp += 1; }),
                sessionTailContiguousBoundary: createTrackedMap(baseTail, TARGET_SESSION, () => { reads.tailBoundary += 1; }),
                reviewCommentsDraftsBySessionId: createTrackedMap(baseSessionDrafts, TARGET_SESSION, () => { reads.reviewDraftsSession += 1; }),
                reviewCommentsDraftsByWorkspaceCacheKey: createTrackedMap(baseWsDrafts, TARGET_WS_KEY, () => { reads.reviewDraftsWorkspace += 1; }),
                artifactApprovalArtifactsBySessionId: createTrackedMap(baseSessionApprovals, TARGET_SESSION, () => { reads.approvalSessionArtifacts += 1; }),
                artifactApprovalArtifactsByDiscussionId: createTrackedMap(baseDiscussionApprovals, TARGET_DISCUSSION, () => { reads.approvalDiscussionArtifacts += 1; }),
                automations: createTrackedMap(baseAutomations, TARGET_AUTOMATION, () => { reads.automation += 1; }),
                automationRunNextCursorByAutomationId: createTrackedMap(baseCursors, TARGET_AUTOMATION, () => { reads.automationCursor += 1; }),
                artifacts: createTrackedMap(baseArtifacts, TARGET_ARTIFACT, () => { reads.artifactRows += 1; }),
                sessionListRowsByServerId: baseRowsByServer,
                sessionArchiveOperations: createTrackedMap(baseArchiveOps, serverA, () => { reads.archiveOpsHomeA += 1; }),
            });
        };
        seedStore();

        const artifactIds = [TARGET_ARTIFACT];
        const targetAddress = { serverId: serverA, sessionId: TARGET_SESSION };
        const discussionTarget = { serverId: serverA, discussionId: TARGET_DISCUSSION };
        const linkedSessions = [{ serverId: serverA, sessionId: TARGET_LINKED_SESSION }];
        const settledPresentations: readonly any[] = [];
        const selectRowName = (row: { metadata?: { name?: string | null } | null } | null) => {
            reads.listRowSelectorCalls += 1;
            return row?.metadata?.name ?? null;
        };

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return {
                catchingUp: useSessionCatchingUpNewer(TARGET_SESSION, true),
                tailBoundary: useSessionTailContiguousBoundary(TARGET_SESSION),
                readyActivity: useSessionReadyActivity(TARGET_SESSION),
                pending: useSessionPendingMessages(TARGET_SESSION),
                sessionDrafts: useSessionReviewCommentsDrafts(TARGET_SESSION),
                workspaceDrafts: useWorkspaceReviewCommentsDrafts(workspaceTarget),
                scmStatus: useSessionScmStatus(TARGET_SESSION),
                composerApprovals: useComposerApprovalArtifactsForSession(targetAddress, settledPresentations),
                transcriptApprovals: useTranscriptApprovalArtifactsForSession(targetAddress, settledPresentations),
                discussionApprovals: useDiscussionRequesterApprovals(discussionTarget, linkedSessions),
                automation: useAutomation(TARGET_AUTOMATION),
                automationCursor: useAutomationRunNextCursor(TARGET_AUTOMATION),
                artifactRows: useArtifactRows(artifactIds),
                listRenderable: useSessionListRenderable(TARGET_SESSION),
                listRenderableWithScope: useSessionListRenderableWithServerScope(serverA, TARGET_SESSION),
                listRowName: useSessionListRowSelector(serverA, TARGET_SESSION, selectRowName),
            };
        });

        expect(hook.getCurrent().catchingUp).toBe(false);
        expect(hook.getCurrent().readyActivity.latestReadyEventSeq).toBe(1);
        expect(hook.getCurrent().scmStatus?.branch).toBe('main');
        expect(hook.getCurrent().automation?.name).toBe('Target Auto');
        expect(hook.getCurrent().automationCursor).toBe('cursor-1');
        expect(hook.getCurrent().artifactRows[0]?.title).toBe('Target Art');
        expect(hook.getCurrent().listRenderableWithScope?.metadata?.name).toBe('Target Row');
        expect(hook.getCurrent().listRowName).toBe('Target Row');

        // Plain unwrapped backing maps so test-side `{ ...plainMap, [OTHER]: ... }` never triggers the Proxy get trap.
        let plainMessages: Record<string, any> = { ...baseMessages };
        let plainPending: Record<string, any> = { ...basePending };
        let plainScm: Record<string, any> = { ...baseScm };
        let plainCatchUp: Record<string, any> = { ...baseCatchUp };
        let plainTail: Record<string, any> = { ...baseTail };
        let plainSessionDrafts: Record<string, any> = { ...baseSessionDrafts };
        let plainWsDrafts: Record<string, any> = { ...baseWsDrafts };
        let plainSessionApprovals: Record<string, any> = { ...baseSessionApprovals };
        let plainDiscussionApprovals: Record<string, any> = { ...baseDiscussionApprovals };
        let plainAutomations: Record<string, any> = { ...baseAutomations };
        let plainCursors: Record<string, any> = { ...baseCursors };
        let plainArtifacts: Record<string, any> = { ...baseArtifacts };
        let plainArchiveOps: Record<string, any> = { ...baseArchiveOps };

        const runPhase1UnrelatedWrites = async () => {
            for (let tick = 1; tick <= 20; tick += 1) {
                await act(async () => {
                    // 1) Cross-Home session list update on serverB only (serverA rows stay untouched).
                    const prevRowsByServer = storage.getState().sessionListRowsByServerId;
                    storage.setState({
                        sessionListRowsByServerId: markChangedStorageKeys(
                            { ...prevRowsByServer, [serverB]: { [OTHER_SESSION]: { ...otherHomeRow, activeAt: tick * 100 } } },
                            prevRowsByServer,
                            [serverB],
                        ),
                    });

                    // 2) All remaining keyed slices mutated ONLY on unrelated keys (plain backing maps avoid Proxy-spread reads).
                    const prev = storage.getState();
                    plainMessages = { ...plainMessages, [OTHER_SESSION]: { ...baseMessages[OTHER_SESSION], latestReadyEventSeq: tick } };
                    plainPending = { ...plainPending, [OTHER_SESSION]: { messages: [], discarded: [], isLoaded: tick % 2 === 0 } };
                    plainScm = { ...plainScm, [OTHER_SESSION]: { branch: `other-${tick}`, isDirty: true } as any };
                    plainCatchUp = { ...plainCatchUp, [OTHER_SESSION]: tick };
                    plainTail = { ...plainTail, [OTHER_SESSION]: { kind: 'seq', seq: tick } as any };
                    plainSessionDrafts = { ...plainSessionDrafts, [OTHER_SESSION]: [{ id: `d-${tick}` } as any] };
                    plainWsDrafts = { ...plainWsDrafts, [OTHER_WS_KEY]: [{ id: `wd-${tick}` } as any] };
                    plainSessionApprovals = { ...plainSessionApprovals, [OTHER_SESSION]: { [`a-${tick}`]: { id: `a-${tick}` } as any } };
                    plainDiscussionApprovals = { ...plainDiscussionApprovals, [OTHER_DISCUSSION]: { [`da-${tick}`]: { id: `da-${tick}` } as any } };
                    plainAutomations = { ...plainAutomations, [OTHER_AUTOMATION]: { id: OTHER_AUTOMATION, name: `Other ${tick}`, enabled: true } as any };
                    plainCursors = { ...plainCursors, [OTHER_AUTOMATION]: `cursor-other-${tick}` };
                    plainArtifacts = { ...plainArtifacts, [OTHER_ARTIFACT]: { id: OTHER_ARTIFACT, title: `Other Art ${tick}` } as any };
                    plainArchiveOps = { ...plainArchiveOps, [serverB]: { [OTHER_SESSION]: { startedAt: tick } as any } };

                    storage.setState({
                        sessionMessages: markChangedStorageKeys(
                            createTrackedMap(plainMessages, TARGET_SESSION, () => { reads.readyMessages += 1; }),
                            prev.sessionMessages,
                            [OTHER_SESSION],
                        ),
                        sessionPending: markChangedStorageKeys(
                            createTrackedMap(plainPending, TARGET_SESSION, () => { reads.pending += 1; }),
                            prev.sessionPending,
                            [OTHER_SESSION],
                        ),
                        sessionScmStatus: markChangedStorageKeys(
                            createTrackedMap(plainScm, TARGET_SESSION, () => { reads.scmStatus += 1; }),
                            prev.sessionScmStatus,
                            [OTHER_SESSION],
                        ),
                        sessionCatchUpNewerInFlight: markChangedStorageKeys(
                            createTrackedMap(plainCatchUp, TARGET_SESSION, () => { reads.catchUp += 1; }),
                            prev.sessionCatchUpNewerInFlight,
                            [OTHER_SESSION],
                        ),
                        sessionTailContiguousBoundary: markChangedStorageKeys(
                            createTrackedMap(plainTail, TARGET_SESSION, () => { reads.tailBoundary += 1; }),
                            prev.sessionTailContiguousBoundary,
                            [OTHER_SESSION],
                        ),
                        reviewCommentsDraftsBySessionId: markChangedStorageKeys(
                            createTrackedMap(plainSessionDrafts, TARGET_SESSION, () => { reads.reviewDraftsSession += 1; }),
                            prev.reviewCommentsDraftsBySessionId,
                            [OTHER_SESSION],
                        ),
                        reviewCommentsDraftsByWorkspaceCacheKey: markChangedStorageKeys(
                            createTrackedMap(plainWsDrafts, TARGET_WS_KEY, () => { reads.reviewDraftsWorkspace += 1; }),
                            prev.reviewCommentsDraftsByWorkspaceCacheKey,
                            [OTHER_WS_KEY],
                        ),
                        artifactApprovalArtifactsBySessionId: markChangedStorageKeys(
                            createTrackedMap(plainSessionApprovals, TARGET_SESSION, () => { reads.approvalSessionArtifacts += 1; }),
                            prev.artifactApprovalArtifactsBySessionId,
                            [OTHER_SESSION],
                        ),
                        artifactApprovalArtifactsByDiscussionId: markChangedStorageKeys(
                            createTrackedMap(plainDiscussionApprovals, TARGET_DISCUSSION, () => { reads.approvalDiscussionArtifacts += 1; }),
                            prev.artifactApprovalArtifactsByDiscussionId,
                            [OTHER_DISCUSSION],
                        ),
                        automations: markChangedStorageKeys(
                            createTrackedMap(plainAutomations, TARGET_AUTOMATION, () => { reads.automation += 1; }),
                            prev.automations,
                            [OTHER_AUTOMATION],
                        ),
                        automationRunNextCursorByAutomationId: markChangedStorageKeys(
                            createTrackedMap(plainCursors, TARGET_AUTOMATION, () => { reads.automationCursor += 1; }),
                            prev.automationRunNextCursorByAutomationId,
                            [OTHER_AUTOMATION],
                        ),
                        artifacts: markChangedStorageKeys(
                            createTrackedMap(plainArtifacts, TARGET_ARTIFACT, () => { reads.artifactRows += 1; }),
                            prev.artifacts,
                            [OTHER_ARTIFACT],
                        ),
                        sessionArchiveOperations: markChangedStorageKeys(
                            createTrackedMap(plainArchiveOps, serverA, () => { reads.archiveOpsHomeA += 1; }),
                            prev.sessionArchiveOperations,
                            [serverB],
                        ),
                    });
                });
            }
        };

        // Phase 1: 20 unrelated cross-Home session list writes + all 13 keyed-slice writes on unrelated keys.
        for (const key of Object.keys(reads) as (keyof typeof reads)[]) reads[key] = 0;
        const rendersBeforeUnrelated = renders;
        await runPhase1UnrelatedWrites();
        const mountedPhase1Reads = { ...reads };
        const phase1Renders = renders - rendersBeforeUnrelated;

        // Subtract any reads performed by the unmounted store write path itself (e.g. sessionRelations reconciliation)
        // so this cost contract isolates mounted hook selector evaluations cleanly.
        await hook.unmount();
        seedStore();
        plainMessages = { ...baseMessages };
        plainPending = { ...basePending };
        plainScm = { ...baseScm };
        plainCatchUp = { ...baseCatchUp };
        plainTail = { ...baseTail };
        plainSessionDrafts = { ...baseSessionDrafts };
        plainWsDrafts = { ...baseWsDrafts };
        plainSessionApprovals = { ...baseSessionApprovals };
        plainDiscussionApprovals = { ...baseDiscussionApprovals };
        plainAutomations = { ...baseAutomations };
        plainCursors = { ...baseCursors };
        plainArtifacts = { ...baseArtifacts };
        plainArchiveOps = { ...baseArchiveOps };
        for (const key of Object.keys(reads) as (keyof typeof reads)[]) reads[key] = 0;
        await runPhase1UnrelatedWrites();
        const unmountedBaselineReads = { ...reads };
        const hookSelectorReads = Object.fromEntries(
            (Object.keys(reads) as (keyof typeof reads)[]).map((key) => [key, mountedPhase1Reads[key] - unmountedBaselineReads[key]]),
        ) as typeof reads;

        console.info(`WAVE1_HOOKS_UNRELATED_READS ${JSON.stringify({ reads: hookSelectorReads, mountedPhase1Reads, unmountedBaselineReads, renders: phase1Renders })}`);
        expect(phase1Renders).toBe(0);
        expect(hookSelectorReads).toEqual({
            catchUp: 0,
            tailBoundary: 0,
            sessionReadySeq: 0,
            sessionServerId: 0,
            readyMessages: 0,
            pending: 0,
            reviewDraftsSession: 0,
            reviewDraftsWorkspace: 0,
            scmStatus: 0,
            approvalSessionArtifacts: 0,
            approvalDiscussionArtifacts: 0,
            automation: 0,
            automationCursor: 0,
            artifactRows: 0,
            sessionListHomeARow: 0,
            listRowSelectorCalls: 0,
            archiveOpsHomeA: 0,
        });

        // Re-seed and re-mount cleanly for Phase 2 + owned-slice update verification.
        seedStore();
        plainMessages = { ...baseMessages };
        plainPending = { ...basePending };
        plainScm = { ...baseScm };
        plainCatchUp = { ...baseCatchUp };
        plainTail = { ...baseTail };
        plainSessionDrafts = { ...baseSessionDrafts };
        plainWsDrafts = { ...baseWsDrafts };
        plainSessionApprovals = { ...baseSessionApprovals };
        plainDiscussionApprovals = { ...baseDiscussionApprovals };
        plainAutomations = { ...baseAutomations };
        plainCursors = { ...baseCursors };
        plainArtifacts = { ...baseArtifacts };
        plainArchiveOps = { ...baseArchiveOps };
        const phase2Hook = await renderHook(() => {
            renders += 1;
            return {
                catchingUp: useSessionCatchingUpNewer(TARGET_SESSION, true),
                tailBoundary: useSessionTailContiguousBoundary(TARGET_SESSION),
                readyActivity: useSessionReadyActivity(TARGET_SESSION),
                pending: useSessionPendingMessages(TARGET_SESSION),
                sessionDrafts: useSessionReviewCommentsDrafts(TARGET_SESSION),
                workspaceDrafts: useWorkspaceReviewCommentsDrafts(workspaceTarget),
                scmStatus: useSessionScmStatus(TARGET_SESSION),
                composerApprovals: useComposerApprovalArtifactsForSession(targetAddress, settledPresentations),
                transcriptApprovals: useTranscriptApprovalArtifactsForSession(targetAddress, settledPresentations),
                discussionApprovals: useDiscussionRequesterApprovals(discussionTarget, linkedSessions),
                automation: useAutomation(TARGET_AUTOMATION),
                automationCursor: useAutomationRunNextCursor(TARGET_AUTOMATION),
                artifactRows: useArtifactRows(artifactIds),
                listRenderable: useSessionListRenderable(TARGET_SESSION),
                listRenderableWithScope: useSessionListRenderableWithServerScope(serverA, TARGET_SESSION),
                listRowName: useSessionListRowSelector(serverA, TARGET_SESSION, selectRowName),
            };
        });

        // Phase 2: 20 real applySessions ingress deltas for OTHER_SESSION must keep all selector reads & renders at 0.
        for (const key of Object.keys(reads) as (keyof typeof reads)[]) reads[key] = 0;
        const rendersBeforeApplySessions = renders;
        for (let tick = 1; tick <= 20; tick += 1) {
            await act(async () => {
                storage.getState().applySessions([
                    { ...otherSession, seq: tick + 1, updatedAt: tick * 100, activeAt: tick * 100 },
                ]);
            });
        }
        expect(renders - rendersBeforeApplySessions).toBe(0);
        expect({
            catchUp: reads.catchUp,
            tailBoundary: reads.tailBoundary,
            sessionReadySeq: reads.sessionReadySeq,
            readyMessages: reads.readyMessages,
            pending: reads.pending,
            reviewDraftsSession: reads.reviewDraftsSession,
            reviewDraftsWorkspace: reads.reviewDraftsWorkspace,
            scmStatus: reads.scmStatus,
            approvalSessionArtifacts: reads.approvalSessionArtifacts,
            approvalDiscussionArtifacts: reads.approvalDiscussionArtifacts,
            automation: reads.automation,
            automationCursor: reads.automationCursor,
            artifactRows: reads.artifactRows,
            listRowSelectorCalls: reads.listRowSelectorCalls,
            archiveOpsHomeA: reads.archiveOpsHomeA,
        }).toEqual({
            catchUp: 0,
            tailBoundary: 0,
            sessionReadySeq: 0,
            readyMessages: 0,
            pending: 0,
            reviewDraftsSession: 0,
            reviewDraftsWorkspace: 0,
            scmStatus: 0,
            approvalSessionArtifacts: 0,
            approvalDiscussionArtifacts: 0,
            automation: 0,
            automationCursor: 0,
            artifactRows: 0,
            listRowSelectorCalls: 0,
            archiveOpsHomeA: 0,
        });

        // Prove real owned-slice updates still propagate immediately (1 render per batched update).
        const rendersBeforeOwn = renders;
        await act(async () => {
            const prev = storage.getState();
            storage.setState({
                sessionCatchUpNewerInFlight: markChangedStorageKeys(
                    { ...plainCatchUp, [TARGET_SESSION]: 1 },
                    prev.sessionCatchUpNewerInFlight,
                    [TARGET_SESSION],
                ),
                sessionTailContiguousBoundary: markChangedStorageKeys(
                    { ...plainTail, [TARGET_SESSION]: { kind: 'seq', seq: 99 } as any },
                    prev.sessionTailContiguousBoundary,
                    [TARGET_SESSION],
                ),
                sessionMessages: markChangedStorageKeys(
                    { ...plainMessages, [TARGET_SESSION]: { ...baseMessages[TARGET_SESSION], latestReadyEventSeq: 42 } },
                    prev.sessionMessages,
                    [TARGET_SESSION],
                ),
                sessionPending: markChangedStorageKeys(
                    { ...plainPending, [TARGET_SESSION]: { messages: [], discarded: [], isLoaded: false } },
                    prev.sessionPending,
                    [TARGET_SESSION],
                ),
                sessionScmStatus: markChangedStorageKeys(
                    { ...plainScm, [TARGET_SESSION]: { branch: 'feat/scoped', isDirty: true } as any },
                    prev.sessionScmStatus,
                    [TARGET_SESSION],
                ),
                automations: markChangedStorageKeys(
                    { ...plainAutomations, [TARGET_AUTOMATION]: { id: TARGET_AUTOMATION, name: 'Target Auto Renamed', enabled: true } as any },
                    prev.automations,
                    [TARGET_AUTOMATION],
                ),
                automationRunNextCursorByAutomationId: markChangedStorageKeys(
                    { ...plainCursors, [TARGET_AUTOMATION]: 'cursor-2' },
                    prev.automationRunNextCursorByAutomationId,
                    [TARGET_AUTOMATION],
                ),
                artifacts: markChangedStorageKeys(
                    { ...plainArtifacts, [TARGET_ARTIFACT]: { id: TARGET_ARTIFACT, title: 'Target Art Updated' } as any },
                    prev.artifacts,
                    [TARGET_ARTIFACT],
                ),
                sessionListRowsByServerId: markChangedStorageKeys(
                    {
                        ...prev.sessionListRowsByServerId,
                        [serverA]: {
                            [TARGET_SESSION]: {
                                ...targetListRow,
                                metadata: { ...targetListRowMetadata, name: 'Target Row Renamed' },
                            },
                        },
                    },
                    prev.sessionListRowsByServerId,
                    [serverA],
                ),
            });
        });

        expect(renders - rendersBeforeOwn).toBe(1);
        expect(phase2Hook.getCurrent().catchingUp).toBe(true);
        expect(phase2Hook.getCurrent().tailBoundary).toEqual({ kind: 'seq', seq: 99 });
        expect(phase2Hook.getCurrent().readyActivity.latestReadyEventSeq).toBe(42);
        expect(phase2Hook.getCurrent().pending.isLoaded).toBe(false);
        expect(phase2Hook.getCurrent().scmStatus?.branch).toBe('feat/scoped');
        expect(phase2Hook.getCurrent().automation?.name).toBe('Target Auto Renamed');
        expect(phase2Hook.getCurrent().automationCursor).toBe('cursor-2');
        expect(phase2Hook.getCurrent().artifactRows[0]?.title).toBe('Target Art Updated');
        expect(phase2Hook.getCurrent().listRenderableWithScope?.metadata?.name).toBe('Target Row Renamed');
        expect(phase2Hook.getCurrent().listRowName).toBe('Target Row Renamed');
        await phase2Hook.unmount();
    });

    it('keeps useUsagePlans (A-H5), AccountAvatar, and useMachineAgentAuthentication selectors at 0 evaluations and 0 renders across 20 unrelated profile and session writes while updating on real owned-field changes', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://wave1-profile-scope.test' });
        createdServerIds.push(home.id);
        publishAppliedActiveServerSnapshot({ serverId: home.id, serverUrl: home.serverUrl, generation: 0 });
        const scope = { serverId: home.id, accountId: 'acct-wave1' } as const;
        const features = createRootLayoutFeaturesResponse({ features: { supporter: { enabled: true } } });
        primeServerFeaturesSnapshot({ serverId: home.id, snapshot: { status: 'ready', features } });

        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const pool = { service, groupId: 'studio' };
        const baseProfile = profileParse({ id: scope.accountId, firstName: 'Initial', supporterRingVisible: false });
        const stableGroups = baseProfile.connectedAccountGroupsV4;
        const stableServices = baseProfile.connectedServicesV2;

        let groupsReads = 0;
        let supporterRingReads = 0;
        let machineAuthServicesReads = 0;

        const makeTrackedProfile = (firstName: string) => {
            const next = { ...baseProfile, firstName };
            Object.defineProperty(next, 'connectedAccountGroupsV4', {
                enumerable: true,
                configurable: true,
                get() {
                    groupsReads += 1;
                    return stableGroups;
                },
            });
            Object.defineProperty(next, 'supporterRingVisible', {
                enumerable: true,
                configurable: true,
                get() {
                    supporterRingReads += 1;
                    return false;
                },
            });
            Object.defineProperty(next, 'connectedServicesV2', {
                enumerable: true,
                configurable: true,
                get() {
                    machineAuthServicesReads += 1;
                    return stableServices;
                },
            });
            return next;
        };

        storage.setState({
            profileScope: scope,
            settingsScope: scope,
            profile: makeTrackedProfile('Initial'),
        });

        const credentials = {
            token: `e30.${Buffer.from(JSON.stringify({ sub: scope.accountId })).toString('base64url')}.sig`,
            secret: 'test-secret',
        };
        const query = normalizeUsageQuery({});
        const slice = resolveUsagePageAggregation(
            {
                queries: [query],
                sources: [],
                pools: [{
                    query,
                    value: [{ group: pool, memberAccountIds: [], activeAccountId: null, selection: { status: 'pending' } }],
                }],
            },
            bundledUsageModelPriceCatalog,
        ).results[0]!;
        const refresh = async () => {};
        const lifetime: ServerAccountScopeLifetime = {
            scope,
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        };

        let usagePlansRenders = 0;
        let avatarRenders = 0;
        let machineAuthRenders = 0;

        function AvatarProbe() {
            avatarRenders += 1;
            return <AccountAvatar id={scope.accountId} size={32} />;
        }

        const usageHook = await renderHook(() => {
            usagePlansRenders += 1;
            return useUsagePlans(slice, refresh, false);
        }, {
            wrapper: ({ children }) => React.createElement(InjectedAuthProvider, { credentials, children }),
        });

        const machineAuthHook = await renderHook(() => {
            machineAuthRenders += 1;
            return useMachineAgentAuthentication({ lifetime, serverId: home.id, enabled: false });
        });

        const avatarScreen = await renderScreen(<AvatarProbe />);

        expect(usageHook.getCurrent().projection.pools).toMatchObject([{ groupId: pool.groupId }]);
        expect(usageHook.getCurrent().projection.pools[0]?.name).not.toBe('Studio');
        expect(avatarScreen.findByTestId('account-avatar-supporter-ring')).toBeNull();

        groupsReads = 0;
        supporterRingReads = 0;
        machineAuthServicesReads = 0;
        const usageBefore = usagePlansRenders;
        const avatarBefore = avatarRenders;
        const machineAuthBefore = machineAuthRenders;

        // 20 unrelated profile field updates (firstName) + 20 unrelated session streaming updates.
        for (let tick = 1; tick <= 20; tick += 1) {
            await act(async () => {
                const prev = storage.getState();
                const nextProfile = markChangedStorageKeys(
                    makeTrackedProfile(`Tick ${tick}`),
                    prev.profile,
                    ['firstName'],
                );
                const nextSessions = markChangedStorageKeys(
                    {
                        ...prev.sessions,
                        'sess-stream': createSessionFixture({ id: 'sess-stream', serverId: home.id, seq: tick }),
                    },
                    prev.sessions,
                    ['sess-stream'],
                );
                storage.setState({ profile: nextProfile, sessions: nextSessions });
            });
        }

        console.info(`WAVE1_PROFILE_UNRELATED_READS ${JSON.stringify({
            groupsReads,
            supporterRingReads,
            machineAuthServicesReads,
            usagePlansRenders: usagePlansRenders - usageBefore,
            avatarRenders: avatarRenders - avatarBefore,
            machineAuthRenders: machineAuthRenders - machineAuthBefore,
        })}`);

        expect(groupsReads).toBe(0);
        expect(supporterRingReads).toBe(0);
        expect(machineAuthServicesReads).toBe(0);
        expect(usagePlansRenders - usageBefore).toBe(0);
        expect(avatarRenders - avatarBefore).toBe(0);
        expect(machineAuthRenders - machineAuthBefore).toBe(0);

        // Now verify real owned-field mutations update each consumer cleanly.
        const group = QualifiedConnectedAccountGroupV4Schema.parse({
            v: 1,
            ref: pool,
            displayName: 'Studio',
            incarnation: 'studio:1',
            policy: { strategy: 'priority' },
            generation: 1,
            runtimeStateRevision: 1,
            state: {},
            members: [],
            activeConnectedAccountId: null,
            createdAt: 1,
            updatedAt: 1,
        });
        const usageBeforeGroup = usagePlansRenders;
        const machineAuthBeforeGroup = machineAuthRenders;
        await act(async () => {
            storage.getState().applyProfile(profileParse({
                ...baseProfile,
                connectedAccountGroupsV4: [group],
                supporterRingVisible: true,
            }));
        });
        expect(usageHook.getCurrent().projection.pools).toMatchObject([{ groupId: pool.groupId, name: 'Studio' }]);
        expect(usagePlansRenders - usageBeforeGroup).toBeGreaterThanOrEqual(1);
        expect(machineAuthRenders - machineAuthBeforeGroup).toBeGreaterThanOrEqual(1);
        expect(avatarScreen.findByTestId('account-avatar-supporter-ring')).not.toBeNull();

        const usageBeforeSupporterOff = usagePlansRenders;
        const machineAuthBeforeSupporterOff = machineAuthRenders;
        await act(async () => {
            storage.getState().applyProfile(profileParse({
                ...baseProfile,
                connectedAccountGroupsV4: [group],
                supporterRingVisible: false,
            }));
        });
        expect(avatarScreen.findByTestId('account-avatar-supporter-ring')).toBeNull();
        expect(usagePlansRenders - usageBeforeSupporterOff).toBe(0);
        expect(machineAuthRenders - machineAuthBeforeSupporterOff).toBe(0);

        await usageHook.unmount();
        await machineAuthHook.unmount();
    });
});
