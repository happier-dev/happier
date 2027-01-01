import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { createSessionFixture, createSessionListRenderableSessionFixture, renderHook } from '@/dev/testkit';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { storage } from '@/sync/domains/state/storageStore';
import { getSessionName, getSessionStatus, shouldShowAbortButtonForSessionState, useSessionStatus } from '@/utils/sessions/sessionUtils';
import { removeServerProfile, setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { buildSessionTurnsProjectionV1, SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import {
    buildSessionViewShellSessionSignature,
    selectSessionViewShellSessionForRouteState,
    useSessionViewShellSession,
    useSessionViewShellSessionSeq,
} from './sessionViewStableSession';
import { useSessionRuntimeStatusSource } from './useSessionRuntimeStatusSource';
import { resolveSessionBlockedSurfaceState } from './sessionBlockedSurfaceState';

const stableContextSnapshot = {
    v: 1 as const,
    modelId: 'gpt-5.6-sol',
    usedTokens: 8,
    windowTokens: 258_400,
    totalProcessedTokens: 3,
    baselineTokens: null,
    isAutoCompactEnabled: null,
    categories: null,
    observedAtMs: 1,
    source: 'provider_turn' as const,
};

function createSession(overrides: Partial<Session> = {}): Session {
    return {
        id: 's1',
        encryptionMode: 'plain',
        seq: 25,
        createdAt: 1,
        updatedAt: 100,
        active: true,
        activeAt: 100,
        thinking: true,
        thinkingAt: 100,
        presence: 'online',
        accessLevel: 'edit',
        canApprovePermissions: true,
        pendingVersion: 1,
        metadataVersion: 1,
        agentStateVersion: 1,
        latestUsage: {
            inputTokens: 1,
            outputTokens: 2,
        },
        metadata: {
            name: 'Session',
            path: '/repo',
            homeDir: '/Users/leeroy',
            host: 'mac',
            machineId: 'machine-1',
            flavor: 'codex',
            version: '0.0.0',
        },
        agentState: {},
        ...overrides,
    } as Session;
}

describe('buildSessionViewShellSessionSignature', () => {
    it('opens an unopened exact-Home list projection without fetching each report', () => {
        const row = createSessionListRenderableSessionFixture({ id: 'unopened', metadata: { name: 'Report title', path: '/repo', host: 'machine' } });
        const state = { sessions: {}, sessionListIndexByServerId: {}, sessionListRowsByServerId: { 'home-a': { unopened: row } } };
        const selected = selectSessionViewShellSessionForRouteState(state, 'unopened', 'home-a');
        expect(selected).not.toBeNull();
        expect(getSessionName(selected!)).toBe('Report title');
        expect(selectSessionViewShellSessionForRouteState(state, 'unopened', 'home-b')).toBeNull();
    });
    it('stays stable for timestamp-only session heartbeats', () => {
        const base = createSession({
            latestUsage: {
                inputTokens: 1,
                outputTokens: 2,
                cacheCreation: 0,
                cacheRead: 0,
                contextSize: 8,
                contextSnapshot: stableContextSnapshot,
                contextSnapshotStale: false,
                timestamp: 100,
            },
        });
        const heartbeat = createSession({
            updatedAt: 200,
            activeAt: 200,
            thinkingAt: 200,
            latestTurnStatusObservedAt: 200,
            latestUsage: {
                inputTokens: 1,
                outputTokens: 2,
                cacheCreation: 0,
                cacheRead: 0,
                contextSize: 8,
                contextSnapshot: stableContextSnapshot,
                contextSnapshotStale: false,
                timestamp: 200,
            },
        });

        expect(buildSessionViewShellSessionSignature(heartbeat)).toBe(buildSessionViewShellSessionSignature(base));
    });

    it('stays stable for transcript seq-only streaming updates after transcript history exists', () => {
        const base = createSession({ seq: 25 });
        const nextToken = createSession({ seq: 26 });

        expect(buildSessionViewShellSessionSignature(nextToken)).toBe(buildSessionViewShellSessionSignature(base));
    });

    it('changes when the session first gains transcript history', () => {
        const empty = createSession({ seq: 0 });
        const firstRecord = createSession({ seq: 1 });

        expect(buildSessionViewShellSessionSignature(firstRecord)).not.toBe(
            buildSessionViewShellSessionSignature(empty),
        );
    });

    it('stays stable for value-equivalent rollback eligibility arrays', () => {
        const base = createSession({ rollbackEligibleTurnStarts: [3, 1] });
        const refreshed = createSession({ rollbackEligibleTurnStarts: [1, 3, 3] });

        expect(buildSessionViewShellSessionSignature(refreshed)).toBe(
            buildSessionViewShellSessionSignature(base),
        );
    });

    it('changes when rollback eligibility changes', () => {
        const base = createSession({ rollbackEligibleTurnStarts: [1] });
        const changedEligibility = createSession({ rollbackEligibleTurnStarts: [1, 3] });

        const baseSignature = buildSessionViewShellSessionSignature(base);
        expect(buildSessionViewShellSessionSignature(changedEligibility)).not.toBe(baseSignature);
    });

    it('changes when pending request details hydrate at the same agent state version', () => {
        const projectedOnly = createSession({
            agentState: null,
            agentStateVersion: 6,
            pendingPermissionRequestCount: 1,
        });
        const hydrated = createSession({
            agentStateVersion: 6,
            pendingPermissionRequestCount: 1,
            agentState: {
                requests: {
                    req_1: {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: { command: 'pwd' },
                        createdAt: 10,
                    },
                },
            },
        });

        expect(buildSessionViewShellSessionSignature(hydrated)).not.toBe(
            buildSessionViewShellSessionSignature(projectedOnly),
        );
    });

    it('changes when only the pending approval description hydrates', () => {
        const request = { tool: 'Bash', kind: 'permission', arguments: { command: 'pwd' }, createdAt: 10 };
        const base = createSession({ agentStateVersion: 6, agentState: { requests: { request } } });
        const hydrated = createSession({ agentStateVersion: 6, agentState: {
            requests: { request: { ...request, promptDescription: 'Check the directory' } },
        } });

        expect(buildSessionViewShellSessionSignature(hydrated)).not.toBe(buildSessionViewShellSessionSignature(base));
    });

    it('stays stable for pending request notification-only updates', () => {
        const base = createSession({
            agentStateVersion: 6,
            pendingPermissionRequestCount: 1,
            agentState: {
                requests: {
                    req_1: {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: { command: 'pwd' },
                        createdAt: 10,
                    },
                },
            },
        });
        const notified = createSession({
            agentStateVersion: 6,
            pendingPermissionRequestCount: 1,
            agentState: {
                requests: {
                    req_1: {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: { command: 'pwd' },
                        createdAt: 10,
                        pushNotifiedAt: 20,
                    },
                },
            },
        });

        expect(buildSessionViewShellSessionSignature(notified)).toBe(
            buildSessionViewShellSessionSignature(base),
        );
    });

    it('changes when pending request freshness timestamp changes', () => {
        const base = createSession({
            pendingUserActionRequestCount: 1,
            pendingRequestObservedAt: 1_000,
        });
        const refreshed = createSession({
            pendingUserActionRequestCount: 1,
            pendingRequestObservedAt: 5_000,
        });

        expect(buildSessionViewShellSessionSignature(refreshed)).not.toBe(
            buildSessionViewShellSessionSignature(base),
        );
    });

    it('stays stable for read-cursor-only updates while viewing the session', () => {
        const base = createSession({
            lastViewedSessionSeq: 25,
            metadata: {
                name: 'Session',
                path: '/repo',
                homeDir: '/Users/leeroy',
                host: 'mac',
                machineId: 'machine-1',
                flavor: 'codex',
                version: '0.0.0',
                readStateV1: {
                    v: 1,
                    sessionSeq: 25,
                    pendingActivityAt: 0,
                    updatedAt: 100,
                },
            },
        });
        const readCursorHeartbeat = createSession({
            lastViewedSessionSeq: 26,
            metadataVersion: 2,
            metadata: {
                name: 'Session',
                path: '/repo',
                homeDir: '/Users/leeroy',
                host: 'mac',
                machineId: 'machine-1',
                flavor: 'codex',
                version: '0.0.0',
                readStateV1: {
                    v: 1,
                    sessionSeq: 26,
                    pendingActivityAt: 0,
                    updatedAt: 200,
                },
            },
        });

        expect(buildSessionViewShellSessionSignature(readCursorHeartbeat)).toBe(
            buildSessionViewShellSessionSignature(base),
        );
    });

    it('stays stable for metadata freshness-only updates', () => {
        const createFreshMetadata = (updatedAt: number): NonNullable<Session['metadata']> => ({
            name: 'Session',
            path: '/repo',
            homeDir: '/Users/leeroy',
            host: 'mac',
            machineId: 'machine-1',
            flavor: 'codex',
            version: '0.0.0',
            summary: { text: 'Summary', updatedAt },
            sessionModesV1: {
                v: 1,
                agentId: 'codex',
                updatedAt,
                currentModeId: 'default',
                availableModes: [{ id: 'default', name: 'Default' }],
            },
            sessionModelsV1: {
                v: 1,
                agentId: 'codex',
                updatedAt,
                currentModelId: 'model-a',
                availableModels: [{ id: 'model-a', name: 'Model A' }],
            },
            sessionConfigOptionsV1: {
                v: 1,
                agentId: 'codex',
                updatedAt,
                configOptions: [{ id: 'effort', name: 'Effort', type: 'string', currentValue: 'low' }],
            },
            acpConfiguredBackendV1: {
                v: 1,
                updatedAt,
                backendId: 'appServer',
                title: 'App Server',
            },
        });
        const base = createSession({ metadata: createFreshMetadata(100) });
        const refreshed = createSession({ metadataVersion: 2, metadata: createFreshMetadata(200) });

        expect(buildSessionViewShellSessionSignature(refreshed)).toBe(
            buildSessionViewShellSessionSignature(base),
        );
    });

    it('changes when permission mode timestamp changes', () => {
        const base = createSession({
            metadata: {
                name: 'Session',
                path: '/repo',
                homeDir: '/Users/leeroy',
                host: 'mac',
                machineId: 'machine-1',
                flavor: 'codex',
                permissionMode: 'yolo',
                permissionModeUpdatedAt: 100,
            },
        });
        const refreshedPermissionMode = createSession({
            metadataVersion: 2,
            metadata: {
                name: 'Session',
                path: '/repo',
                homeDir: '/Users/leeroy',
                host: 'mac',
                machineId: 'machine-1',
                flavor: 'codex',
                permissionMode: 'yolo',
                permissionModeUpdatedAt: 200,
            },
        });

        expect(buildSessionViewShellSessionSignature(refreshedPermissionMode)).not.toBe(
            buildSessionViewShellSessionSignature(base),
        );
    });

    it('changes when shell-visible metadata values change', () => {
        const base = createSession({
            metadata: {
                name: 'Session',
                path: '/repo',
                homeDir: '/Users/leeroy',
                host: 'mac',
                machineId: 'machine-1',
                flavor: 'codex',
                sessionModesV1: {
                    v: 1,
                    agentId: 'codex',
                    updatedAt: 100,
                    currentModeId: 'default',
                    availableModes: [{ id: 'default', name: 'Default' }],
                },
            },
        });
        const changedMode = createSession({
            metadata: {
                name: 'Session',
                path: '/repo',
                homeDir: '/Users/leeroy',
                host: 'mac',
                machineId: 'machine-1',
                flavor: 'codex',
                sessionModesV1: {
                    v: 1,
                    agentId: 'codex',
                    updatedAt: 200,
                    currentModeId: 'plan',
                    availableModes: [
                        { id: 'default', name: 'Default' },
                        { id: 'plan', name: 'Plan' },
                    ],
                },
            },
        });

        expect(buildSessionViewShellSessionSignature(changedMode)).not.toBe(
            buildSessionViewShellSessionSignature(base),
        );
    });

    it('changes when shell-visible session data changes', () => {
        const base = createSession();
        const renamed = createSession({
            metadata: {
                ...base.metadata,
                path: base.metadata?.path ?? '/repo',
                host: base.metadata?.host ?? 'mac',
                name: 'Renamed',
            },
        });

        expect(buildSessionViewShellSessionSignature(renamed)).not.toBe(buildSessionViewShellSessionSignature(base));
    });

    it('changes when layout-v1 owner metadata changes while shared metadata stays stable', () => {
        const sharedMetadata = {
            v: 1,
            summary: {
                text: 'Shared title',
                updatedAt: 1,
            },
        } as never;
        const base = createSession({
            metadataLayoutVersion: 1,
            metadata: sharedMetadata,
            ownerMetadataView: {
                path: '/private/one',
                host: 'private-host',
                machineId: 'private-machine',
            },
        });
        const changedOwnerView = createSession({
            metadataLayoutVersion: 1,
            metadata: sharedMetadata,
            ownerMetadataView: {
                path: '/private/two',
                host: 'private-host',
                machineId: 'private-machine',
            },
        });

        expect(buildSessionViewShellSessionSignature(changedOwnerView)).not.toBe(
            buildSessionViewShellSessionSignature(base),
        );
    });

    it('changes when layout-v1 participant shared metadata changes without an owner view', () => {
        const base = createSession({
            metadataLayoutVersion: 1,
            accessLevel: 'view',
            metadata: {
                v: 1,
                summary: {
                    text: 'Shared title one',
                    updatedAt: 1,
                },
            } as never,
            ownerMetadataView: null,
        });
        const changedSharedMetadata = createSession({
            metadataLayoutVersion: 1,
            accessLevel: 'view',
            metadata: {
                v: 1,
                summary: {
                    text: 'Shared title two',
                    updatedAt: 2,
                },
            } as never,
            ownerMetadataView: null,
        });

        expect(buildSessionViewShellSessionSignature(changedSharedMetadata)).not.toBe(
            buildSessionViewShellSessionSignature(base),
        );
    });

    it.each([
        ['currentStorageState', 'snapshot_complete'],
        ['acceptedThroughServerSeq', 12],
        ['publishedThroughServerSeq', 12],
        ['materializedThroughSourceAt', 1_000],
        ['transcriptShareable', true],
    ] as const)('changes when transcript authority fact %s changes', (field, value) => {
        const base = createSession({
            currentStorageState: 'machine_only',
            acceptedThroughServerSeq: null,
            publishedThroughServerSeq: null,
            materializedThroughSourceAt: null,
            transcriptShareable: false,
        });
        const changed = createSession({
            currentStorageState: 'machine_only',
            acceptedThroughServerSeq: null,
            publishedThroughServerSeq: null,
            materializedThroughSourceAt: null,
            transcriptShareable: false,
            [field]: value,
        });

        expect(buildSessionViewShellSessionSignature(changed)).not.toBe(
            buildSessionViewShellSessionSignature(base),
        );
    });
});

describe('useSessionViewShellSession', () => {
    it('updates the mounted shell when a plain Session hydrates its Home placement', async () => {
        const previousState = storage.getState();
        const base = createSessionFixture({ id: 'plain-home-cloud', encryptionMode: 'plain' });
        storage.getState().applySessions([base]);
        const hook = await renderHook(() => useSessionViewShellSession(base.id));
        try {
            expect(hook.getCurrent()?.runtimePlacement).toBeUndefined();
            await act(async () => storage.getState().applySessions([{ ...base, runtimePlacement: { kind: 'home' } }]));
            expect(hook.getCurrent()?.runtimePlacement).toEqual({ kind: 'home' });
        } finally {
            await hook.unmount();
            storage.setState(previousState);
        }
    });
    it('publishes a failed activation cause that arrives after its failed authorization', async () => {
        const previousState = storage.getState();
        const base = createSessionFixture({ id: 'pool-failure', active: false, activeAt: 100,
            pendingActivationAuthorization: { requestId: 'p1', requestedAt: 200, status: 'failed', failureCode: 'runtime_start_failed' } });
        const failureDetails = { reason: 'spawn-rejected' as const, spawnErrorCode: 'SPAWN_VALIDATION_FAILED' as const,
            runtimeReason: 'no_eligible_member' as const };
        let unmount: (() => Promise<void>) | null = null;
        try {
            storage.getState().applySessions([base]);
            const hook = await renderHook(() => useSessionViewShellSession(base.id));
            unmount = hook.unmount;
            await act(async () => storage.getState().applySessions([{ ...base, pendingActivationFailureDetails: failureDetails }]));
            expect(hook.getCurrent()?.pendingActivationFailureDetails).toEqual(failureDetails);
        } finally {
            await unmount?.();
            storage.setState(previousState);
        }
    });
    it('publishes later turn facts through the real store to a mounted Session consumer', async () => {
        const previousState = storage.getState();
        const base = createSessionFixture({ id: 'live-turn-session', serverId: 'live-turn-home', seq: 33, meaningfulActivityAt: 1 });
        const initialTurns = SessionTurnsProjectionV1Schema.parse(buildSessionTurnsProjectionV1({
            sessionId: base.id, latestTurnId: 'turn-1', updatedAt: 10,
            turns: [{ turnId: 'turn-1', status: 'completed', startedAt: 1, updatedAt: 10 }],
        }));
        let unmount: (() => Promise<void>) | null = null;
        try {
            storage.getState().applySessions([{ ...base, sessionTurns: initialTurns }]);
            const render = vi.fn(() => useSessionViewShellSession(base.id, base.serverId));
            const hook = await renderHook(render);
            unmount = hook.unmount;
            expect(hook.getCurrent()?.sessionTurns?.turns).toHaveLength(1);
            const laterTurns = SessionTurnsProjectionV1Schema.parse(buildSessionTurnsProjectionV1({
                sessionId: base.id, latestTurnId: 'turn-2', updatedAt: 20,
                turns: [...initialTurns.turns, {
                    turnId: 'turn-2', agentId: 'external-agent', initiator: 'workflow',
                    status: 'completed', startedAt: 11, updatedAt: 20,
                    workflowInvocation: { runId: 'run-later', invocationRecordId: 'invocation-later' },
                    transcriptAnchors: { startSeqInclusive: 30, endSeqInclusive: 32 },
                }],
            }));
            render.mockClear();
            await act(async () => storage.getState().applySessions([{
                ...storage.getState().sessions[base.id], sessionTurns: laterTurns,
            }]));
            expect(storage.getState().sessions[base.id].sessionTurns).toEqual(laterTurns);
            expect(render).toHaveBeenCalled();
            expect(hook.getCurrent()?.sessionTurns).toEqual(laterTurns);
            expect(hook.getCurrent()?.sessionTurns?.turns[1].workflowInvocation?.runId).toBe('run-later');

            // Facts may hydrate without advancing the timestamp or changing the turn count.
            const hydratedTurns = SessionTurnsProjectionV1Schema.parse({ ...laterTurns,
                turns: laterTurns.turns.map((turn) => turn.turnId === 'turn-2'
                    ? { ...turn, transcriptAnchors: { ...turn.transcriptAnchors, endSeqInclusive: 33 } }
                    : turn),
            });
            await act(async () => storage.getState().applySessions([{
                ...storage.getState().sessions[base.id], sessionTurns: hydratedTurns,
            }]));
            expect(hook.getCurrent()?.sessionTurns?.turns[1].transcriptAnchors?.endSeqInclusive).toBe(33);
        } finally {
            await unmount?.();
            storage.setState(previousState);
        }
    });

    it('keeps the shell Session through arriving messages while the runtime source carries their activity', async () => {
        const previousState = storage.getState();
        const base = createSessionFixture({ id: 'arrivals-session', serverId: 'arrivals-home', seq: 40, updatedAt: 100, meaningfulActivityAt: 100 });
        let unmount: (() => Promise<void>) | null = null;
        try {
            storage.getState().applySessions([base]);
            const hook = await renderHook(() => {
                const shell = useSessionViewShellSession(base.id, base.serverId);
                return { shell, runtime: useSessionRuntimeStatusSource(shell) };
            });
            unmount = hook.unmount;
            const published = new Set([hook.getCurrent().shell]);
            // Each arriving agent message advances seq, updatedAt and meaningfulActivityAt.
            for (let index = 1; index <= 3; index += 1) {
                await act(async () => storage.getState().applySessions([{ ...storage.getState().sessions[base.id],
                    seq: 40 + index, updatedAt: 100 + index, meaningfulActivityAt: 100 + index }]));
                published.add(hook.getCurrent().shell);
            }
            expect(published.size).toBe(1);
            // The runtime source carries the composer fact the activity time feeds, never the raw time.
            expect(hook.getCurrent().runtime).not.toHaveProperty('meaningfulActivityAt');
            expect(hook.getCurrent().runtime?.hasActivityAfterRuntimeIssue).toBe(false);
        } finally {
            await unmount?.();
            storage.setState(previousState);
        }
    });

    it('retains unchanged turn references and ignores unrelated Session and transcript updates', async () => {
        const previousState = storage.getState();
        const base = createSessionFixture({ id: 'stable-turn-session', serverId: 'stable-turn-home', seq: 33, meaningfulActivityAt: 1 });
        const sessionTurns = buildSessionTurnsProjectionV1({ sessionId: base.id, updatedAt: 10,
            turns: [{ turnId: 'turn-1', status: 'completed', startedAt: 1, updatedAt: 10 }],
        });
        let unmount: (() => Promise<void>) | null = null;
        try {
            storage.getState().applySessions([{ ...base, sessionTurns }]);
            const render = vi.fn(() => useSessionViewShellSession(base.id, base.serverId));
            const hook = await renderHook(render);
            unmount = hook.unmount;
            const first = hook.getCurrent();
            const firstTurns = first?.sessionTurns;
            render.mockClear();
            // Root store notifications alone are not selected Session changes.
            // Keep background publication distinct from the input leaf's text updates.
            for (let index = 0; index < 26; index += 1) {
                await act(async () => storage.setState({ settingsVersion: (previousState.settingsVersion ?? 0) + index + 1 }));
                expect(hook.getCurrent()).toBe(first);
            }
            expect(render).not.toHaveBeenCalled();
            await act(async () => storage.getState().applySessions([
                { ...storage.getState().sessions[base.id], seq: 34, sessionTurns: structuredClone(sessionTurns) },
                createSessionFixture({ id: 'unrelated-turn-session', serverId: base.serverId }),
            ]));
            expect(render).not.toHaveBeenCalled();
            expect(hook.getCurrent()).toBe(first);
            await act(async () => storage.getState().applySessions([{
                ...storage.getState().sessions[base.id], active: true, sessionTurns: structuredClone(sessionTurns),
            }]));
            expect(hook.getCurrent()?.active).toBe(true);
            expect(hook.getCurrent()?.sessionTurns).toBe(firstTurns);
            expect(hook.getCurrent()?.sessionTurns?.turns).toBe(firstTurns?.turns);
        } finally {
            await unmount?.();
            storage.setState(previousState);
        }
    });

    it('publishes a hydrated title while ignoring other-Home titles and later transcript-only changes', async () => {
        const previousState = storage.getState();
        const home = 'title-home';
        const base = createSessionFixture({ id: 'title-session', serverId: home,
            metadata: { path: '/tmp', host: 'devbox', version: '1' } });
        const row = createSessionListRenderableSessionFixture({ id: base.id,
            metadata: { path: '/tmp', host: 'devbox', summaryText: null } });
        const render = vi.fn(() => {
            const session = useSessionViewShellSession(base.id, home);
            return session ? getSessionName(session, home) : null;
        });
        let unmount: (() => Promise<void>) | null = null;
        try {
            storage.setState({ sessions: { [base.id]: base }, sessionListRowsByServerId: { [home]: { [base.id]: row } } });
            const hook = await renderHook(render);
            unmount = hook.unmount;
            expect(hook.getCurrent()).toBe('tmp');
            render.mockClear();
            await act(async () => storage.setState({ sessionListRowsByServerId: {
                ...storage.getState().sessionListRowsByServerId,
                'other-title-home': { [base.id]: { ...row, metadata: { ...row.metadata!, summaryText: 'Foreign title' } } },
            } }));
            expect(render).not.toHaveBeenCalled();
            await act(async () => storage.setState({ sessionListRowsByServerId: {
                ...storage.getState().sessionListRowsByServerId,
                [home]: { [base.id]: { ...row, metadata: { ...row.metadata!, summaryText: 'Plan the release' } } },
            } }));
            expect(hook.getCurrent()).toBe('Plan the release');
            render.mockClear();
            await act(async () => storage.setState({ sessionListRowsByServerId: {
                ...storage.getState().sessionListRowsByServerId,
                [home]: { [base.id]: { ...storage.getState().sessionListRowsByServerId[home][base.id], seq: 26 } },
            } }));
            expect(render).not.toHaveBeenCalled();
        } finally {
            await unmount?.();
            storage.setState(previousState);
        }
    });

    it.each([
        ['ready', 'encrypted_content_unavailable', 'content_blocked'],
        ['encrypted_content_unavailable', 'ready', null],
        [null, 'encrypted_content_unavailable', 'content_blocked'],
    ] as const)('updates the mounted detail gate when content availability changes from %s to %s', async (from, to, expectedKind) => {
        const previousState = storage.getState();
        const sessionId = 'session-content-availability';
        let unmountHook: (() => Promise<void>) | null = null;
        try {
            await act(async () => storage.getState().applySessions([createSessionFixture({
                id: sessionId,
                serverId: 'home-content-availability',
                encryptionMode: 'e2ee',
                encryptedContentAvailability: from,
            })]));
            const initialSession = storage.getState().sessions[sessionId];
            const hook = await renderHook(() => {
                const session = useSessionViewShellSession(sessionId, 'home-content-availability');
                return resolveSessionBlockedSurfaceState({
                    authSurfaceState: null,
                    sessionPresent: session !== null,
                    contentAvailability: session ? readSessionContentAvailability(session) : null,
                });
            });
            unmountHook = hook.unmount;

            await act(async () => {
                storage.getState().applySessions([{ ...initialSession, encryptedContentAvailability: to }]);
            });

            expect(storage.getState().sessions[sessionId].encryptedContentAvailability).toBe(to);
            expect(hook.getCurrent()?.kind ?? null).toBe(expectedKind);
        } finally {
            await act(async () => {
                await unmountHook?.();
                storage.setState(previousState);
            });
        }
    });

    it('suppresses transcript-only notifications while publishing shell-visible changes', async () => {
        const previousState = storage.getState();
        const base = createSession({ id: 'session-1', seq: 25 });
        const render = vi.fn(() => useSessionViewShellSession('session-1'));
        try {
            storage.setState({ sessions: { 'session-1': base } });
            const hook = await renderHook(render);
            render.mockClear();

            await act(async () => {
                storage.setState({ sessions: { 'session-1': {
                    ...base,
                    seq: 26,
                    pendingVersion: 2,
                    pendingCount: 1,
                } } });
            });
            expect(render).not.toHaveBeenCalled();
            expect(hook.getCurrent()).toBe(base);

            await act(async () => {
                storage.setState({ sessions: { 'session-1': {
                    ...base,
                    metadata: {
                        ...base.metadata!,
                        summary: { text: 'Updated title', updatedAt: 200 },
                    },
                } } });
            });
            expect(render).toHaveBeenCalled();
            expect(hook.getCurrent()?.metadata?.summary?.text).toBe('Updated title');
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('does not reuse Account A detail after the same Home is cleared and Account B publishes the same session id', () => {
        const accountA = {
            ...createSession({
                id: 'same-session',
                responsibleAccountId: 'account-a',
                responsibleAccount: {
                    kind: 'account',
                    accountId: 'account-a',
                    name: 'Alice Private',
                    firstName: 'Alice',
                    lastName: 'Private',
                    username: 'alice-private',
                    avatarUrl: null,
                },
            }),
            serverId: 'same-home',
        };
        const accountB = {
            ...createSession({
                id: 'same-session',
                responsibleAccountId: 'account-b',
                responsibleAccount: {
                    kind: 'account',
                    accountId: 'account-b',
                    name: 'Bob Current',
                    firstName: 'Bob',
                    lastName: 'Current',
                    username: 'bob-current',
                    avatarUrl: null,
                },
            }),
            serverId: 'same-home',
        };
        const routeState = {
            sessionListIndexByServerId: {},
            sessionListRowsByServerId: {},
        };

        expect(selectSessionViewShellSessionForRouteState({
            ...routeState,
            sessions: { [accountA.id]: accountA },
        }, accountA.id, 'same-home')).toBe(accountA);
        expect(selectSessionViewShellSessionForRouteState({
            ...routeState,
            sessions: {},
        }, accountA.id, 'same-home')).toBeNull();

        const selectedForB = selectSessionViewShellSessionForRouteState({
            ...routeState,
            sessions: { [accountB.id]: accountB },
        }, accountB.id, 'same-home');
        expect(selectedForB).toBe(accountB);
        expect(selectedForB?.responsibleAccountId).toBe('account-b');
        expect(selectedForB?.responsibleAccount?.username).toBe('bob-current');
    });

    it('returns the current store entity while the hook owns render-level stability', () => {
        const base = createSession({ id: 'session-rollback', rollbackEligibleTurnStarts: [3, 1] });
        const equivalentRefresh = createSession({
            id: 'session-rollback',
            rollbackEligibleTurnStarts: [1, 3, 3],
        });
        const changed = createSession({
            id: 'session-rollback',
            rollbackEligibleTurnStarts: [1, 3, 5],
        });
        const routeState = {
            sessionListIndexByServerId: {},
            sessionListRowsByServerId: {},
        };

        const first = selectSessionViewShellSessionForRouteState({
            ...routeState,
            sessions: { [base.id]: base },
        }, base.id);
        const equivalent = selectSessionViewShellSessionForRouteState({
            ...routeState,
            sessions: { [equivalentRefresh.id]: equivalentRefresh },
        }, equivalentRefresh.id);
        const replacement = selectSessionViewShellSessionForRouteState({
            ...routeState,
            sessions: { [changed.id]: changed },
        }, changed.id);

        expect(first).toBe(base);
        expect(equivalent).toBe(equivalentRefresh);
        expect(equivalent).not.toBe(first);
        expect(replacement).toBe(changed);
        expect(replacement).not.toBe(first);
    });

    it('replaces the cached shell session when transcript authority becomes a published snapshot', () => {
        const machineOnly = createSession({
            id: 'session-authority',
            currentStorageState: 'machine_only',
            acceptedThroughServerSeq: null,
            publishedThroughServerSeq: null,
            materializedThroughSourceAt: null,
        });
        const publishedSnapshot = createSession({
            ...machineOnly,
            currentStorageState: 'snapshot_complete',
            acceptedThroughServerSeq: 12,
            publishedThroughServerSeq: 12,
            materializedThroughSourceAt: 1_000,
        });
        const routeState = {
            sessionListIndexByServerId: {},
            sessionListRowsByServerId: {},
        };

        const first = selectSessionViewShellSessionForRouteState({
            ...routeState,
            sessions: { [machineOnly.id]: machineOnly },
        }, machineOnly.id);
        const second = selectSessionViewShellSessionForRouteState({
            ...routeState,
            sessions: { [publishedSnapshot.id]: publishedSnapshot },
        }, publishedSnapshot.id);

        expect(first).toBe(machineOnly);
        expect(second).toBe(publishedSnapshot);
        expect(second).not.toBe(first);
    });

    it('does not reuse a stable shell session across different resolved server scopes', () => {
        const serverASession = {
            ...createSession({ id: 'session-1' }),
            serverId: 'server-a',
        };
        const serverBSession = {
            ...createSession({ id: 'session-1' }),
            serverId: 'server-b',
        };

        const first = selectSessionViewShellSessionForRouteState({
            sessions: { 'session-1': serverASession },
            sessionListIndexByServerId: {},
            sessionListRowsByServerId: {},
        }, 'session-1', 'server-a');
        const second = selectSessionViewShellSessionForRouteState({
            sessions: { 'session-1': serverBSession },
            sessionListIndexByServerId: {},
            sessionListRowsByServerId: {},
        }, 'session-1', 'server-b');

        expect(first?.serverId).toBe('server-a');
        expect(second?.serverId).toBe('server-b');
        expect(second).toBe(serverBSession);
        expect(second).not.toBe(first);
    });

    it('keeps delimiter-colliding addresses distinct without a module-global entity cache', () => {
        const firstAddressSession = { ...createSession({ id: 'b\u0000c' }), serverId: 'a' };
        const collidingAddressSession = { ...createSession({ id: 'c' }), serverId: 'a\u0000b' };
        const equivalentFirstAddressSession = { ...createSession({ id: 'b\u0000c' }), serverId: 'a' };
        const routeState = { sessionListRowsByServerId: {} };

        const first = selectSessionViewShellSessionForRouteState({
            ...routeState,
            sessions: { [firstAddressSession.id]: firstAddressSession },
            sessionListIndexByServerId: {
                a: [{ type: 'session' as const, sessionId: firstAddressSession.id, serverId: 'a' }],
            },
        }, firstAddressSession.id, 'a');
        selectSessionViewShellSessionForRouteState({
            ...routeState,
            sessions: { [collidingAddressSession.id]: collidingAddressSession },
            sessionListIndexByServerId: {
                ['a\u0000b']: [{
                    type: 'session' as const,
                    sessionId: collidingAddressSession.id,
                    serverId: 'a\u0000b',
                }],
            },
        }, collidingAddressSession.id, 'a\u0000b');
        const equivalent = selectSessionViewShellSessionForRouteState({
            ...routeState,
            sessions: { [equivalentFirstAddressSession.id]: equivalentFirstAddressSession },
            sessionListIndexByServerId: {
                a: [{ type: 'session' as const, sessionId: equivalentFirstAddressSession.id, serverId: 'a' }],
            },
        }, equivalentFirstAddressSession.id, 'a');

        expect(first).toBe(firstAddressSession);
        expect(equivalent).toBe(equivalentFirstAddressSession);
        expect(equivalent).not.toBe(first);
    });

    it('does not infer an unqualified hydrated entity from one Home when canonical rows contain two Homes', () => {
        const session = createSession({ id: 'same-id' });
        const state = {
            sessions: { 'same-id': session },
            sessionListIndexByServerId: {
                'server-a': [{ type: 'session' as const, sessionId: 'same-id', serverId: 'server-a' }],
            },
            sessionListRowsByServerId: {
                'server-b': { 'same-id': session },
            },
        };

        expect(selectSessionViewShellSessionForRouteState(state, 'same-id', 'server-a')).toBeNull();
    });

    it('keeps a qualified hydrated entity when another Home contains the same session id', () => {
        const session = { ...createSession({ id: 'same-id' }), serverId: 'server-a' };
        const state = {
            sessions: { 'same-id': session },
            sessionListIndexByServerId: {},
            sessionListRowsByServerId: {
                'server-b': { 'same-id': createSession({ id: 'same-id' }) },
            },
        };

        expect(selectSessionViewShellSessionForRouteState(state, 'same-id', 'server-a')).toBe(session);
        expect(selectSessionViewShellSessionForRouteState(state, 'same-id', 'server-b')).toBeNull();
    });

    it('accepts explicit server routes that alias the resolved local session scope', async () => {
        const profile = await upsertServerProfile({ serverUrl: 'https://session-shell-alias.example.test' });
        try {
            await setServerProfileIdentityForUrl(profile.serverUrl, 'srv_session_shell_alias');
            const scopedSession = {
                ...createSession({ id: 'session-1' }),
                serverId: profile.id,
            };

            const selected = selectSessionViewShellSessionForRouteState({
                sessions: { 'session-1': scopedSession },
                sessionListIndexByServerId: {},
                sessionListRowsByServerId: {},
            }, 'session-1', 'srv_session_shell_alias');

            expect(selected?.serverId).toBe(profile.id);
        } finally {
            await removeServerProfile(profile.id);
        }
    });

    it('fails closed for explicit server routes when local session scope is unknown', async () => {
        const previousState = storage.getState();
        try {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    'session-1': createSession({ id: 'session-1' }),
                },
                sessionListIndexByServerId: {},
                sessionListRowsByServerId: {},
            }));

            const hook = await renderHook(() => ({
                unscoped: useSessionViewShellSession('session-1'),
                scoped: useSessionViewShellSession('session-1', 'server-a'),
            }));

            expect(hook.getCurrent().unscoped?.id).toBe('session-1');
            expect(hook.getCurrent().scoped).toBeNull();
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('returns null when the route expects a different server-scoped session', async () => {
        const previousState = storage.getState();
        const scopedSession = {
            ...createSession({ id: 'session-1' }),
            serverId: 'server-b',
        };
        try {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    'session-1': scopedSession,
                },
            }));

            const hook = await renderHook(() => ({
                matching: useSessionViewShellSession('session-1', 'server-b'),
                mismatched: useSessionViewShellSession('session-1', 'server-a'),
            }));

            expect(hook.getCurrent().matching?.id).toBe('session-1');
            expect(hook.getCurrent().mismatched).toBeNull();
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('keeps Stop available for a projected active turn while the shell session reference stays stable', async () => {
        const previousState = storage.getState();
        const base = createSession({
            id: 'session-1',
            seq: 25,
            active: true,
            activeAt: 999_900,
            thinking: true,
            thinkingAt: 999_900,
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 999_900,
            presence: 'online',
        });
        try {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    'session-1': base,
                },
            }));

            const hook = await renderHook(() => {
                const shellSession = useSessionViewShellSession('session-1');
                const seq = useSessionViewShellSessionSeq('session-1');
                const runtimeStatusSource = useSessionRuntimeStatusSource(shellSession);
                return { runtimeStatusSource, seq, shellSession };
            });
            const firstShellSession = hook.getCurrent().shellSession;
            expect(getSessionStatus(hook.getCurrent().runtimeStatusSource!, 1_000_000, 0).state).toBe('thinking');
            expect(shouldShowAbortButtonForSessionState(
                getSessionStatus(hook.getCurrent().runtimeStatusSource!, 1_000_000, 0).state,
            )).toBe(true);

            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    sessions: {
                        ...state.sessions,
                        'session-1': {
                            ...base,
                            seq: 26,
                            updatedAt: 1_000_000,
                            activeAt: 1_000_000,
                            thinkingAt: 1_000_000,
                            latestTurnStatusObservedAt: 1_000_000,
                        },
                    },
                }));
            });

            const nextStatus = getSessionStatus(hook.getCurrent().runtimeStatusSource!, 1_000_000, 0);
            expect(hook.getCurrent().shellSession).toBe(firstShellSession);
            expect(hook.getCurrent().seq).toBe(26);
            expect(nextStatus.state).toBe('thinking');
            expect(shouldShowAbortButtonForSessionState(nextStatus.state)).toBe(true);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it.each([false, true])('settles the mounted composer from transcript-only approval (projected counts: %s)', async (projectedCounts) => {
        const previousState = storage.getState();
        try {
            const session = createSession({
                id: 'session-composer-permission', activeAt: Date.now(), thinking: false, thinkingAt: 0,
                ...(projectedCounts ? {
                    pendingPermissionRequestCount: 1,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: 100,
                } : {}),
            });
            storage.getState().applySessions([session]);
            const pending: NormalizedMessage = {
                id: 'permission-message', localId: null, createdAt: 200,
                role: 'agent', isSidechain: false,
                content: [{
                    type: 'tool-call', id: 'permission-request', name: 'bash',
                    input: { permissionId: 'permission-request', status: 'pending' },
                    description: null, uuid: 'permission-message', parentUUID: null,
                }],
            };
            storage.getState().applyMessages(session.id, [pending]);
            const stableShellSession = storage.getState().sessions[session.id]!;
            let renders = 0;
            const hook = await renderHook(() => {
                renders += 1;
                return useSessionStatus(useSessionRuntimeStatusSource(stableShellSession), {
                    subscribeToSession: false,
                    subscribeToTranscript: false,
                });
            });
            expect(hook.getCurrent().state).toBe('permission_required');
            const pendingRenders = renders;
            await act(async () => {
                storage.getState().applyMessages(session.id, [{
                    id: 'unrelated-text', localId: null, createdAt: 250,
                    role: 'agent', isSidechain: false,
                    content: [{ type: 'text', text: 'Working', uuid: 'unrelated-text', parentUUID: null }],
                }]);
            });
            expect(renders).toBe(pendingRenders);
            await act(async () => {
                storage.getState().applyMessages(session.id, [{
                    id: 'permission-result', localId: null, createdAt: 300,
                    role: 'agent', isSidechain: false,
                    content: [{
                        type: 'tool-result', tool_use_id: 'permission-request', content: 'done',
                        is_error: false, permissions: { result: 'approved', date: 300 },
                        uuid: 'permission-result', parentUUID: null,
                    }],
                }]);
            });
            expect(storage.getState().sessions[session.id]).toBe(stableShellSession);
            expect(getSessionStatus(stableShellSession).state).toBe('waiting');
            expect(hook.getCurrent().state).toBe('waiting');
            await hook.unmount();
        } finally {
            await act(async () => {
                storage.setState(previousState, true);
            });
        }
    });

    it('uses local outbound pending timestamps for runtime status before the session row records optimistic thinking', async () => {
        const previousState = storage.getState();
        const shellSession = createSession({
            id: 'session-1',
            seq: 0,
            active: true,
            activeAt: 1_000_000,
            thinking: false,
            thinkingAt: 1,
            latestTurnStatus: null,
            latestTurnStatusObservedAt: null,
            optimisticThinkingAt: null,
            presence: 'online',
        });
        try {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    'session-1': shellSession,
                },
                sessionPending: {
                    ...state.sessionPending,
                    'session-1': {
                        isLoaded: true,
                        discarded: [],
                        messages: [{
                            id: 'local-1',
                            localId: 'local-1',
                            createdAt: 1_000_000,
                            updatedAt: 1_000_000,
                            source: 'local_outbound',
                            deliveryStatus: 'accepted',
                            text: 'start',
                            rawRecord: { role: 'user', content: { type: 'text', text: 'start' } },
                        }],
                    },
                },
            }));

            const hook = await renderHook(() => useSessionRuntimeStatusSource(shellSession));
            const status = getSessionStatus(hook.getCurrent()!, 1_000_100, 0);

            expect(status.state).toBe('thinking');
            expect(hook.getCurrent()?.optimisticThinkingAt).toBe(1_000_000);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('updates runtime status from the store when a completed turn projection lands on a stale shell session object', async () => {
        const previousState = storage.getState();
        const shellSession = createSession({
            id: 'session-1',
            seq: 25,
            active: true,
            activeAt: 1_000_000,
            thinking: true,
            thinkingAt: 1_000_000,
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 1_000_000,
            presence: 'online',
        });
        try {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    'session-1': shellSession,
                },
            }));

            const hook = await renderHook(() => useSessionRuntimeStatusSource(shellSession));
            expect(getSessionStatus(hook.getCurrent()!, 1_000_000, 0).state).toBe('thinking');

            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    sessions: {
                        ...state.sessions,
                        'session-1': {
                            ...shellSession,
                            seq: 26,
                            updatedAt: 1_000_100,
                            activeAt: 1_000_100,
                            thinking: false,
                            thinkingAt: 1_000_100,
                            latestTurnStatus: 'completed',
                            latestTurnStatusObservedAt: 1_000_100,
                        },
                    },
                }));
            });

            const nextRuntimeStatusSource = hook.getCurrent()!;
            const nextStatus = getSessionStatus(nextRuntimeStatusSource, 1_000_100, 0);
            expect(shellSession.latestTurnStatus).toBe('in_progress');
            expect(nextRuntimeStatusSource.latestTurnStatus).toBe('completed');
            expect(nextStatus.state).toBe('ready');
            expect(nextStatus.awareness.operational.primary).toBe('ready');
            expect(shouldShowAbortButtonForSessionState(nextStatus.state)).toBe(false);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('includes background Activity in the composer status source without exposing foreground Stop', async () => {
        const previousState = storage.getState();
        const shellSession = createSession({
            id: 'session-1',
            thinking: false,
            // No foreground result competes with the background-runtime status in this case.
            latestTurnStatus: null,
            runtimeActivityState: 'idle',
            runtimeActivityActiveCount: 0,
            runtimeActivityObservedAt: 1_000,
            runtimeActivityRevision: 1,
        });
        try {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    'session-1': shellSession,
                },
            }));

            const hook = await renderHook(() => useSessionRuntimeStatusSource(shellSession));
            const initial = hook.getCurrent();
            expect(getSessionStatus(initial!, 1_000, 0).state).toBe('waiting');

            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    sessions: {
                        ...state.sessions,
                        'session-1': {
                            ...shellSession,
                            runtimeActivityState: 'active',
                            runtimeActivityActiveCount: 1,
                            runtimeActivityObservedAt: 2_000,
                            runtimeActivityRevision: 2,
                        },
                    },
                }));
            });

            const backgroundStatus = getSessionStatus(hook.getCurrent()!, 2_000, 0);
            expect(backgroundStatus.state).toBe('background_active');
            expect(shouldShowAbortButtonForSessionState(backgroundStatus.state)).toBe(false);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('keeps the shell session reference stable for seq-only streaming updates', async () => {
        const previousState = storage.getState();
        const base = createSession({ id: 'session-1', seq: 25 });
        try {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    'session-1': base,
                },
            }));

            const hook = await renderHook(() => ({
                session: useSessionViewShellSession('session-1'),
                seq: useSessionViewShellSessionSeq('session-1'),
            }));
            const firstSession = hook.getCurrent().session;
            expect(hook.getCurrent().seq).toBe(25);

            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    sessions: {
                        ...state.sessions,
                        'session-1': {
                            ...base,
                            seq: 26,
                            updatedAt: 200,
                            activeAt: 200,
                        },
                    },
                }));
            });

            expect(hook.getCurrent().session).toBe(firstSession);
            expect(hook.getCurrent().seq).toBe(26);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });
});

describe('buildSessionViewShellSessionSignature per-arrival cost', () => {
    it('does not re-read turn starts, agent state or metadata that a streamed session update left untouched', () => {
        let reads = 0;
        const countReads = <T extends object>(value: T): T => new Proxy(value, {
            get(target, property, receiver) {
                reads += 1;
                return Reflect.get(target, property, receiver);
            },
            ownKeys(target) {
                reads += 1;
                return Reflect.ownKeys(target);
            },
        });
        const base = createSession({
            rollbackEligibleTurnStarts: countReads([1, 3]),
            agentState: countReads({ requests: { r1: { tool: 'Bash', kind: 'permission', arguments: {}, createdAt: 1 } } }),
            metadata: countReads({ ...createSession().metadata! }),
        } as unknown as Partial<Session>);
        const baseSignature = buildSessionViewShellSessionSignature(base);
        reads = 0;

        // A streamed turn publishes a new session record per message, with the same nested records.
        const signatures = [26, 27, 28].map((seq) => buildSessionViewShellSessionSignature({ ...base, seq }));

        expect(signatures.every((signature) => signature === baseSignature)).toBe(true);
        expect(reads).toBe(0);
    });
});
