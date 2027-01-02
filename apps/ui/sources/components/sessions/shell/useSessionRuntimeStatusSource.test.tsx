import { afterEach, expect, it } from 'vitest';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { buildUpdatedSessionFromSocketUpdate } from '@/sync/engine/sessions/syncSessions';
import { useSessionStatus } from '@/utils/sessions/sessionUtils';
import { useSessionViewShellSession } from './sessionViewStableSession';
import { useSessionRuntimeStatusSource } from './useSessionRuntimeStatusSource';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { derivePendingRequestFlagsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { t } from '@/text';

import { resolvePendingActivationBanner } from '@/components/sessions/pending/resolvePendingActivationBanner';
import { pendingActivationLineCopy } from '@/components/sessions/pending/pendingActivationLineCopy';
import { getPendingMessageVisualState } from '@/components/sessions/pending/pendingMessageVisualState';
import { INPUT_STOPPED_BEFORE_READ } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';

afterEach(() => standardCleanup());

it.each([
    { lastTurn: 'completed', hostStartKnown: true },
    { lastTurn: 'failed', hostStartKnown: true },
    { lastTurn: 'in_progress', hostStartKnown: true },
    { lastTurn: 'completed', hostStartKnown: false },
    { lastTurn: null, hostStartKnown: false },
] as const)('presents a delivery after $lastTurn with known host start $hostStartKnown', async ({ lastTurn, hostStartKnown }) => {
    const previous = storage.getState();
    const now = Date.now();
    const session = createSessionFixture({ id: 'ordinary-send', serverId: 'home', encryptionMode: 'plain',
        active: true, activeAt: now - 60_000, presence: 'online', updatedAt: now,
        ...(hostStartKnown ? { metadataLayoutVersion: 1, ownerMetadataView: {
            path: '/workspace', host: 'qa', lifecycleState: 'running', lifecycleStateSince: now - 60_000,
        } } : {}),
        ...(lastTurn ? { latestTurnId: 'earlier', latestTurnStatus: lastTurn, latestTurnStatusObservedAt: now - 30_000 } : {}),
        pendingCount: 1, pendingVersion: 1 });
    const row = { id: 'delivery', localId: 'delivery', source: 'server_pending', messageRole: 'user',
        text: 'Follow up', rawRecord: null, createdAt: now, updatedAt: now + 5,
        pendingRequestedAction: { v: 1, kind: 'enqueue' }, pendingDeliveryStatus: 'server_delivering' } as const;
    storage.getState().applySessions([session]);
    storage.getState().applyPendingMessages(session.id, [row]);
    const hook = await renderHook(() => {
        const live = useSessionRuntimeStatusSource(useSessionViewShellSession(session.id, 'home'));
        if (!live) throw new Error('Missing live Session shell');
        const status = useSessionStatus(live, { subscribeToSession: false, subscribeToTranscript: false });
        const banner = resolvePendingActivationBanner({
            authorization: live.pendingActivationAuthorization, activeAt: live.activeAt, active: live.active,
            machineReachable: true, canWrite: true, pendingMessages: [row],
            startingInput: status.awareness.startingInput,
        });
        return { status, line: banner ? pendingActivationLineCopy(banner.kind, 'Computer').text : status.statusText };
    });
    try {
        expect(hook.getCurrent().status.state).toBe('thinking');
        const line = lastTurn ? t('status.working') : t('session.pendingActivation.waiting.title');
        expect(hook.getCurrent().line).toBe(line);
        // Presence can advance for an existing host, including when it reconnects to Home.
        await act(async () => { storage.getState().applySessions([{ ...session, activeAt: now + 6, updatedAt: now + 6 }]); });
        expect(hook.getCurrent().line).toBe(line);
    } finally {
        await hook.unmount();
        storage.setState(previous, true);
    }
});

it('keeps a next-turn Follow note out of the working and waiting status', async () => {
    const previous = storage.getState();
    const now = Date.now();
    const session = createSessionFixture({ id: 'follow-status', serverId: 'home', encryptionMode: 'plain',
        active: true, activeAt: now - 60_000, presence: 'online', updatedAt: now,
        latestTurnId: 'earlier', latestTurnStatus: 'completed', latestTurnStatusObservedAt: now - 30_000,
        pendingCount: 1, pendingVersion: 1 });
    storage.getState().applySessions([session]);
    storage.getState().applyPendingMessages(session.id, [{
        id: 'note', localId: 'note', source: 'server_pending', messageRole: 'user',
        text: 'A follower posted an update', rawRecord: null, createdAt: now, updatedAt: now,
        pendingRequestedAction: { v: 1, kind: 'enqueue' }, pendingDeliveryStatus: 'server_delivering',
        pendingHostFollowInput: { v: 1, delivery: 'next_turn', event: { kind: 'update_posted' },
            original: { sourceSessionId: 'source', sourceMessage: { seq: 1, localId: 'update' } } },
    }]);
    const hook = await renderHook(() => {
        const live = useSessionRuntimeStatusSource(useSessionViewShellSession(session.id, 'home'));
        if (!live) throw new Error('Missing live Session shell');
        return { pendingCount: live.pendingCount, status: useSessionStatus(live, { subscribeToSession: false, subscribeToTranscript: false }) };
    });
    try {
        expect(hook.getCurrent().pendingCount).toBe(0);
        expect(hook.getCurrent().status.state).not.toBe('thinking');
    } finally {
        await hook.unmount();
        storage.setState(previous, true);
    }
});

it('keeps the page Starting from an accepted wake until the primary Agent takes the message', async () => {
    const previous = storage.getState();
    const now = Date.now();
    const stopped = createSessionFixture({ id: 'wake-page', serverId: 'home', encryptionMode: 'plain',
        active: false, activeAt: now - 60_000, presence: now - 60_000, updatedAt: now,
        latestTurnId: 'earlier', latestTurnStatus: 'completed', latestTurnStatusObservedAt: now - 61_000,
        pendingCount: 1, pendingVersion: 1,
        pendingActivationAuthorization: { requestId: 'wake', requestedAt: now, status: 'waiting' } });
    const mainInput = { id: 'wake', localId: 'wake', source: 'server_pending', messageRole: 'user',
        text: 'Start working', rawRecord: null, createdAt: now, updatedAt: now + 5,
        pendingRequestedAction: { v: 1, kind: 'enqueue' } } as const;
    const queued = { ...mainInput, pendingDeliveryStatus: 'server_queued' } as const;
    const delivering = { ...mainInput, pendingDeliveryStatus: 'server_delivering' } as const;
    const helper = { ...delivering, id: 'helper', localId: 'helper',
        recipient: { kind: 'execution_run', runId: 'helper' } } as const;
    const apply = storage.getState().applySessions;
    const applyPending = storage.getState().applyPendingMessages;
    apply([stopped]);
    applyPending(stopped.id, [queued]);
    const hook = await renderHook(() => {
        const session = useSessionRuntimeStatusSource(useSessionViewShellSession(stopped.id, 'home'));
        const status = useSessionStatus(session, { subscribeToSession: false, subscribeToTranscript: false });
        return { session, status };
    });
    try {
        const line = (rows: Parameters<typeof applyPending>[1]) => {
            const { session, status } = hook.getCurrent();
            if (!session) throw new Error('Missing live Session shell');
            const banner = resolvePendingActivationBanner({
                authorization: session.pendingActivationAuthorization,
                activeAt: session.activeAt, active: session.active,
                machineReachable: true, canWrite: true, pendingMessages: rows,
                startingInput: status?.awareness.startingInput,
            });
            return banner ? pendingActivationLineCopy(banner.kind, 'Computer').text : status?.statusText;
        };
        const starting = t('session.pendingActivation.waiting.title');
        expect.soft(line([queued])).toBe(starting);
        const attached = { ...stopped, active: true, presence: 'online' as const, activeAt: now + 4, updatedAt: now + 4,
            metadataLayoutVersion: 1 as const, ownerMetadataView: {
                path: '/workspace', host: 'qa', lifecycleState: 'running' as const, lifecycleStateSince: now + 3,
            } };
        await act(async () => { apply([attached]); });
        expect.soft(line([queued])).toBe(starting);
        const claimed = { ...attached, updatedAt: now + 5, pendingVersion: 2, pendingActivationAuthorization: null };
        await act(async () => { apply([claimed]); applyPending(stopped.id, [delivering]); });
        expect.soft(line([delivering])).toBe(starting);

        await act(async () => { applyPending(stopped.id, [helper]); });
        expect.soft(line([helper])).not.toBe(starting);
        expect.soft(hook.getCurrent().status?.state).not.toBe('thinking');
        for (const [code, reason] of [
            ['cloud_credential_missing', t('session.startFailure.cause.credential_unavailable')],
            [INPUT_STOPPED_BEFORE_READ, t('session.runtimeFailure.inputStopped')],
        ] as const) {
            const blocked = { ...mainInput, pendingDeliveryStatus: 'blocked',
                pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance',
                pendingDeliveryRuntimeIssue: {
                    v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', code, occurredAt: now + 6,
                },
            } as const;
            await act(async () => { applyPending(stopped.id, [delivering]); });
            expect.soft(line([delivering])).toBe(starting);
            await act(async () => { applyPending(stopped.id, [blocked]); });
            expect.soft(line([blocked])).not.toBe(starting);
            expect.soft(getPendingMessageVisualState(blocked).deliveryBlockedPresentation?.message).toBe(reason);
        }
        await act(async () => { applyPending(stopped.id, [delivering]); });
        const open = { ...claimed, updatedAt: now + 25_005, latestTurnId: 'new-turn',
            latestTurnStatus: 'in_progress' as const, latestTurnStatusObservedAt: now + 25_005 };
        await act(async () => { apply([open]); });
        expect.soft(line([delivering])).toBe(t('status.working'));
        await act(async () => {
            apply([{ ...open, updatedAt: now + 25_006, latestTurnStatus: 'completed', latestTurnStatusObservedAt: now + 25_006 }]);
            applyPending(stopped.id, [helper]);
        });
        expect(line([helper])).not.toBe(starting);
        expect(hook.getCurrent().status?.state).not.toBe('thinking');
    } finally {
        await hook.unmount();
        storage.setState(previous, true);
    }
});

it.each(['zero', 'absent', 'retained'] as const)('settles the retained composer after Stop cancels a pending Shell permission (%s counts)', async (counts) => {
    const previous = storage.getState();
    const now = Date.now();
    const session = createSessionFixture({ id: 'stopped-permission-status', serverId: 'home',
        active: true, activeAt: now, presence: 'online', metadataLayoutVersion: 1,
        ownerMetadataView: { path: '/workspace', host: 'qa' },
        agentStateVersion: 4, updatedAt: now, thinking: true, thinkingAt: now,
        viewer: createSessionViewerFixture({ attention: { needsAttention: true,
            presentation: 'full', primary: 'permission_required', reasons: ['permission_required'] } }),
        ...(counts === 'absent' ? {} : { pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0, pendingRequestObservedAt: now }),
        agentState: { requests: { shell: { tool: 'Bash', arguments: { command: 'sleep 92' }, createdAt: now } } } });
    storage.getState().applySessions([session]);
    const pending: NormalizedMessage = { id: 'shell-message', localId: null, createdAt: now,
        role: 'agent', isSidechain: false, content: [{ type: 'tool-call', id: 'shell', name: 'Bash',
            input: { command: 'sleep 92', permissionId: 'shell', status: 'pending' },
            description: null, uuid: 'shell-message', parentUUID: null }] };
    storage.getState().applyMessages(session.id, [pending]);
    // The composer reads its Session through the shell, which follows the request list as it changes.
    const hook = await renderHook(() => useSessionStatus(useSessionRuntimeStatusSource(useSessionViewShellSession(session.id, 'home')), {
        subscribeToSession: false, subscribeToTranscript: false,
    }));
    try {
        expect(hook.getCurrent()?.state).toBe('permission_required');
        await act(async () => {
            const { nextSession } = await buildUpdatedSessionFromSocketUpdate({ session,
                updateSeq: 2, updateCreatedAt: now + 1, sessionEncryption: null,
                updateBody: {
                    thinking: false, latestTurnStatus: 'cancelled', latestTurnStatusObservedAt: now + 1,
                    viewer: createSessionViewerFixture(),
                    ...(counts === 'zero' ? { pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0, pendingRequestObservedAt: null } : {}),
                    agentState: { version: 5, value: JSON.stringify({ requests: {}, completedRequests: { shell: {
                        tool: 'Bash', arguments: { command: 'sleep 92' }, createdAt: now,
                        completedAt: now + 1, status: 'canceled', decision: 'abort',
                    } } }) },
                },
            });
            storage.getState().applySessions([nextSession]);
        });
        expect(derivePendingRequestFlagsFromSession(storage.getState().sessions[session.id]!)).toEqual({
            hasPendingPermissionRequests: false, hasPendingUserActionRequests: false,
        });
        expect(hook.getCurrent()?.state).not.toBe('permission_required');
        expect(hook.getCurrent()?.state).not.toBe('thinking');
    } finally {
        await hook.unmount();
        storage.setState(previous, true);
    }
});

it("says a Session waits for its person while a Run's setup question is open", async () => {
    const previous = storage.getState();
    const now = Date.now();
    const session = createSessionFixture({ id: 'setup-question', serverId: 'home', active: true, presence: 'online', activeAt: now, updatedAt: now,
        agentStateVersion: 1, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
        runtimeActivityState: 'active', runtimeActivityActiveCount: 1, runtimeActivityObservedAt: now });
    storage.getState().applySessions([session]);
    const run = { version: 1 as const, operationId: 'run', actionId: EXECUTION_RUN_START_ACTION_ID_V1, state: 'running' as const,
        scope: { accountId: 'account', machineId: 'machine', sessionId: session.id }, title: 'Start run', createdAt: now, startedAt: now,
        cancellation: 'supported' as const, domainRef: { kind: 'projectCommand' as const,
            purpose: 'setup' as const, serverId: 'home', machineId: 'machine', workspaceRefId: 'workspace', cwd: '/workspace' } };
    const publish = (sessionId: string, revision: number, open: boolean) => actionOperationStore.mergeSnapshots({ serverId: 'home', snapshots: [{ ...run,
        operationId: `run-${sessionId}`, scope: { ...run.scope, sessionId }, revision, ...(open ? { setupReview: { kind: 'pendingApproval' as const,
            code: 'project_setup_consent_required' as const, reviewedEffectDigest: 'reviewed', reviewedEffect: { commands: ['install'] } } } : {}) }] });
    const hook = await renderHook(() => useSessionStatus(useSessionRuntimeStatusSource(session), {
        subscribeToSession: false, subscribeToTranscript: false,
    }));
    try {
        const working = hook.getCurrent().state;
        expect(working).toBe('background_active');
        await act(async () => { publish('another-session', 1, true); });
        expect(hook.getCurrent().state).toBe(working);
        await act(async () => { publish(session.id, 1, true); });
        expect(hook.getCurrent().state).toBe('permission_required');
        expect(hook.getCurrent()).toMatchObject({
            statusText: t('sessionAgentActivity.setupWait.you'), tone: 'attention', isPulsing: false,
        });
        await act(async () => { publish(session.id, 2, false); });
        expect(hook.getCurrent().state).toBe(working);
    } finally {
        await hook.unmount();
        actionOperationStore.reset();
        storage.setState(previous, true);
    }
});

it('updates the retained composer status after archive and unarchive settle', async () => {
    const previous = storage.getState();
    const session = createSessionFixture({ id: 'archive-status', serverId: 'home',
        active: false, presence: 'online', archivedAt: null, activeAt: Date.now() });
    storage.getState().applySessions([session]);
    const hook = await renderHook(() => useSessionStatus(useSessionRuntimeStatusSource(session), {
        subscribeToSession: false, subscribeToTranscript: false,
    }));
    try {
        expect(hook.getCurrent()?.state).not.toBe('archived');
        await act(async () => {
            storage.getState().applySessions([{ ...session, archivedAt: 42, updatedAt: 42 }], 'projection');
        });
        expect(storage.getState().sessions[session.id]?.archivedAt).toBe(42);
        expect(hook.getCurrent()?.state).toBe('archived');
        await act(async () => {
            storage.getState().applySessions([{ ...session, archivedAt: null, updatedAt: 43 }], 'projection');
        });
        expect(hook.getCurrent()?.state).not.toBe('archived');
    } finally {
        await hook.unmount();
        storage.setState(previous, true);
    }
});

it('stays quiet while arriving messages only move the Session activity time, and follows activity after a runtime issue', async () => {
    const previous = storage.getState();
    const now = Date.now();
    const issue = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit', occurredAt: now } as const;
    const session = createSessionFixture({ id: 'arrivals-status', serverId: 'home', active: true, presence: 'online',
        activeAt: now, updatedAt: now, meaningfulActivityAt: now - 60_000, lastRuntimeIssue: issue });
    storage.getState().applySessions([session]);
    let renders = 0;
    const hook = await renderHook(() => {
        renders += 1;
        return useSessionRuntimeStatusSource(session);
    });
    try {
        // Each arriving message moves only the Session's activity time; no composer fact changes.
        renders = 0;
        for (const seq of [2, 3, 4]) {
            await act(async () => {
                storage.getState().applySessions([{ ...session, seq, updatedAt: now - 50_000 + seq, meaningfulActivityAt: now - 50_000 + seq }], 'projection');
            });
        }
        expect(renders).toBe(0);
        expect(hook.getCurrent().hasActivityAfterRuntimeIssue).toBe(false);
        // Activity after the runtime issue is the composer fact the activity time feeds.
        await act(async () => {
            storage.getState().applySessions([{ ...session, seq: 5, updatedAt: now + 120_000, meaningfulActivityAt: now + 120_000 }], 'projection');
        });
        expect(renders).toBe(1);
        expect(hook.getCurrent().hasActivityAfterRuntimeIssue).toBe(true);
    } finally {
        await hook.unmount();
        storage.setState(previous, true);
    }
});
