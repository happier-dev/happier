import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { t } from '@/text';
import { readActionFailureDetails } from '@/dev/testkit/fixtures/actionFailureDetails';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { PendingActivationAuthorizationV1Schema } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { ManagedOpaquePresetReadV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// Boundaries: Action transport (Home and controller), the pending-list network read, and daemon presence.
const execute = vi.hoisted(() => vi.fn());
const reachability = vi.hoisted(() => ({ reachable: true }));
vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({ createDefaultActionExecutor: () => ({ execute }) }));
vi.mock('@/sync/sync', () => ({ sync: { fetchPendingMessages: vi.fn(async () => {}) } }));
vi.mock('@/components/sessions/model/useSessionMachineReachability', () => ({
    useSessionMachineReachability: () => ({ machineReachable: reachability.reachable, machineOnline: reachability.reachable, machineRpcTargetAvailable: true,
        machineReachability: reachability.reachable ? 'reachable' : 'offline', machineLastSeenAt: null }),
}));

const { storage } = await import('@/sync/domains/state/storage');
const { InboxManagedWakeSessionRow, hasInboxSessionRecovery } = await import('./InboxManagedWakeSessionRow');

const scope = { serverId: 'srv_inbox_managed_wake', accountId: 'account-b' };
const controller = { machineId: 'controller', installationId: 'controller-installation' };
const target = { homeId: 'srv_inbox_managed_wake', managedId: 'managed-guest', enrolledMachineId: 'm-target', expectedIntentRevision: 1, controller,
    reason: 'admitted-work', origin: { kind: 'session-input', session: { homeId: 'srv_inbox_managed_wake', sessionId: 's1' },
        pendingRequestId: 'wake-message', requestedAt: 200 } } as const;
const runningGuest = { id: 'managed-guest', homeId: 'srv_inbox_managed_wake', custodianAccountId: 'account-c',
    launch: { provider: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} },
    resource: { contributionRef: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, value: {} },
    controller, enrolledMachineId: 'm-target', creationState: 'active', allocation: 'bound',
    desired: 'start', desiredWhen: 'now', intentRevision: 1, wakeOnAcceptedMessage: false,
    retention: { kind: 'unused', afterMs: 3600000, effect: 'stop' },
    observation: { observedAt: 10, availability: 'present', power: 'running', storage: 'retained' } };
const queued = { id: 'wake-message', localId: 'wake-message', messageRole: 'user', source: 'server_pending',
    pendingDeliveryStatus: 'server_queued', deliveryStatus: 'queued', createdAt: 200, updatedAt: 200,
    text: 'Run the tests', displayText: 'Run the tests' } as unknown as PendingMessage;
const session = createSessionFixture({ id: 's1', serverId: 'srv_inbox_managed_wake', active: false, activeAt: 5,
    access: createSessionAccessFixture('owner'),
    pendingActivationAuthorization: PendingActivationAuthorizationV1Schema.parse({ status: 'failed', requestId: 'wake-message', requestedAt: 200,
        failureCode: 'runtime_start_failed', managedWakeTargetV1: target }) });

let disposeScope: (() => void) | null = null;
afterEach(() => { disposeScope?.(); disposeScope = null; execute.mockReset(); reachability.reachable = true; standardCleanup(); });

async function renderRow(resumingAt: number | null, continuationRefused = false, targetUnavailable = false, managedRead: unknown = runningGuest, ordinary: 'retry' | 'resume' | null = null) {
    const { serverUrl } = await upsertServerProfile({ serverUrl: 'https://storage-fixture.test' });
    await setServerProfileIdentityForUrl(serverUrl, scope.serverId);
    disposeScope = (await activateStorageAccountScope(scope)).dispose;
    storage.setState(state => ({
        sessions: { ...state.sessions, s1: { ...session, resumingAt, ...(ordinary ? {
            pendingActivationAuthorization: ordinary === 'retry'
                ? PendingActivationAuthorizationV1Schema.parse({ status: 'failed', requestId: queued.localId,
                    requestedAt: queued.createdAt, failureCode: 'runtime_start_failed' })
                : null,
        } : {}), ...(continuationRefused ? {
            activeAt: 300, pendingActivationAuthorization: null, pendingBlockedCount: 1,
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                code: 'codex_continuation_unreachable', occurredAt: 400,
                failureCause: { phase: 'thread_open', failureReason: 'unclassified_provider_error', retryable: false } },
        } : {}), ...(targetUnavailable ? { pendingActivationAuthorization: null, pendingBlockedCount: 1 } : {}) } },
        sessionPending: { ...state.sessionPending, s1: { messages: [continuationRefused ? { ...queued,
            pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance' } : targetUnavailable ? {
            ...queued, pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'session_input_target_unavailable',
        } : queued], discarded: [], isLoaded: true } },
        // The Machine inventory has been read for this Home.
        machineListStatusByServerId: { ...state.machineListStatusByServerId, 'srv_inbox_managed_wake': 'idle' },
    }) as never);
    execute.mockImplementation(async (actionId: string) => actionId === 'machines.managed.get'
        ? { ok: true, result: managedRead } : { ok: true, result: { status: 'opened' } });
    const render = vi.fn((wake: Readonly<{ sentence: string | null; retry: React.ReactNode }>) =>
        <>{wake.sentence}{wake.retry}</>);
    const screen = await renderScreen(<InboxManagedWakeSessionRow session={storage.getState().sessions.s1!} serverId="srv_inbox_managed_wake" render={render} />);
    if (!continuationRefused && !targetUnavailable && !ordinary) await vi.waitFor(() => expect(execute).toHaveBeenCalledWith('machines.managed.get', expect.anything(), expect.anything()));
    return screen;
}

describe('Inbox row for a failed managed wake', () => {
    it('does not open a pending queue to present a blocked Inbox row', async () => {
        disposeScope = (await activateStorageAccountScope(scope)).dispose;
        const blocked = createSessionFixture({ id: 'cold-blocked', serverId: 'srv_inbox_managed_wake', pendingBlockedCount: 1 });
        const { sync } = await import('@/sync/sync');
        vi.mocked(sync.fetchPendingMessages).mockClear();
        const screen = await renderScreen(<InboxManagedWakeSessionRow session={blocked} serverId="srv_inbox_managed_wake"
            render={() => <View testID="blocked-inbox-row" />} />);
        try {
            expect(screen.findHostByTestId('blocked-inbox-row')).toBeTruthy();
            expect(sync.fetchPendingMessages).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    it('keeps recovery available when the protected Get returns an opaque enrolled record', async () => {
        const { launch: _launch, resource: _resource, ...structural } = runningGuest;
        const read = ManagedOpaquePresetReadV1Schema.parse({ machine: { ...structural,
            preset: { id: 'sealed-preset', revision: 1, contentEncryptionMode: 'e2ee' },
        }, presetContent: { content: { t: 'encrypted', c: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==' }, recipientEnvelope: null } });
        const screen = await renderRow(null, false, false, read);
        await vi.waitFor(() => expect(screen.findHostByTestId('inbox.session.s1.wake_retry')).toBeTruthy());
        expect(screen.getTextContent().length).toBeGreaterThan(0);
    });
    it('shows a cold blocked input cause and retries that exact retained input without a question', async () => {
        const screen = await renderRow(null, false, true);
        expect(hasInboxSessionRecovery(storage.getState().sessions.s1!)).toBe(true);
        expect(screen.getTextContent()).toContain('Not sent: the agent conversation isn’t available. If the session has stopped, resume it.');
        const button = screen.tree.root.findAll(node => node.props.testID === 'inbox.session.s1.wake_retry'
            && typeof node.props.action === 'function')[0]!;
        expect(button).toBeTruthy();
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear();
        await act(async () => { await button.props.action(); });
        expect(Modal.confirm).not.toHaveBeenCalled();
        const sends = execute.mock.calls.filter(([actionId]) => actionId === 'session.pending.sendNow');
        expect(sends).toHaveLength(1);
        expect(sends[0]![1]).toEqual({ sessionId: 's1', serverId: 'srv_inbox_managed_wake', localId: 'wake-message', deliveryIntent: 'interrupt_and_send' });
        expect(execute.mock.calls.filter(([actionId]) => actionId === 'machines.managed.get' || actionId === 'session.open')).toHaveLength(0);
    });
    it('admits a successful wake followed by continuation refusal and offers Open without resuming or retrying it', async () => {
        const screen = await renderRow(null, true);
        expect(hasInboxSessionRecovery(storage.getState().sessions.s1!)).toBe(true);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('That conversation cannot be continued.'));
        expect(screen.findHostByTestId('inbox.session.s1.wake_retry')).toBeFalsy();
        const button = screen.tree.root.findAll(node => node.props.testID === 'inbox.session.s1.wake_open'
            && typeof node.props.action === 'function')[0]!;
        await act(async () => { await button.props.action(); });
        const opens = execute.mock.calls.filter(([actionId]) => actionId === 'session.open');
        expect(opens).toHaveLength(1);
        expect(opens[0]![1]).toEqual({ sessionId: 's1', serverId: 'srv_inbox_managed_wake' });
        expect(execute.mock.calls.filter(([actionId]) => actionId === 'machines.managed.get')).toHaveLength(0);
    });
    it.each([
        ['its Provider refused to start', { spawnErrorCode: 'SPAWN_VALIDATION_FAILED', runtimeReason: 'provider_machine_grant_stale' }],
        ['whose conversation is gone', { spawnErrorCode: 'SPAWN_VALIDATION_FAILED', runtimeReason: 'AGENT_RESUME_PROVIDER_STATE_MISSING' }],
        ['whose Agent is not installed', { spawnErrorCode: 'agent_cli_missing' }],
    ] as const)('offers Open instead of Retry for a message %s', async (_case, details) => {
        const { managedWakeTargetV1: _wake, ...authorization } = session.pendingActivationAuthorization as never as Record<string, unknown>;
        disposeScope = (await activateStorageAccountScope(scope)).dispose;
        storage.setState(state => ({
            sessions: { ...state.sessions, s1: { ...session, pendingActivationAuthorization: authorization, pendingBlockedCount: 1,
                pendingActivationFailureDetails: { reason: 'spawn-rejected', ...details } } },
            sessionPending: { ...state.sessionPending, s1: { messages: [{ ...queued, pendingDeliveryStatus: 'blocked',
                pendingDeliveryBlockedReason: 'runtime_config_blocked' }], discarded: [], isLoaded: true } },
        }) as never);
        const screen = await renderScreen(<InboxManagedWakeSessionRow session={storage.getState().sessions.s1!} serverId="srv_inbox_managed_wake"
            render={wake => <>{wake.sentence}{wake.retry}</>} />);
        await vi.waitFor(() => expect(screen.findHostByTestId('inbox.session.s1.wake_open')).toBeTruthy());
        expect(screen.findHostByTestId('inbox.session.s1.wake_retry')).toBeFalsy();
        expect(screen.getTextContent()).not.toBe('');
    });
    it('offers one Retry that resumes the Session once through the shared wake recovery', async () => {
        const screen = await renderRow(null);
        await vi.waitFor(() => expect(screen.findHostByTestId('inbox.session.s1.wake_retry')).toBeTruthy());
        const button = screen.tree.root.findAll(node => node.props.testID === 'inbox.session.s1.wake_retry'
            && typeof node.props.action === 'function')[0]!;
        await act(async () => { await button.props.action(); });
        const opens = execute.mock.calls.filter(([actionId]) => actionId === 'session.open');
        expect(opens).toHaveLength(1);
        expect(opens[0]![1]).toMatchObject({ sessionId: 's1', intent: 'resume' });
    });

    it.each(['retry', 'resume'] as const)('uses the ordinary computer to %s retained input', async (action) => {
        const screen = await renderRow(null, false, false, undefined, action);
        const button = screen.tree.root.findAll(node => node.props.testID === 'inbox.session.s1.wake_retry'
            && typeof node.props.action === 'function')[0]!;
        await act(async () => { await button.props.action(); });
        const opens = execute.mock.calls.filter(([actionId]) => actionId === 'session.open');
        expect(opens).toEqual([['session.open', expect.objectContaining({ sessionId: 's1', serverId: scope.serverId, intent: 'resume' }),
            expect.objectContaining({ serverId: scope.serverId, expectedAccountId: scope.accountId })]]);
        expect(execute.mock.calls.some(([actionId]) => actionId === 'machines.managed.get')).toBe(false);
    });

    it('offers no Retry while the Session is already resuming', async () => {
        const screen = await renderRow(1234);
        // Settled on the same running guest as above: the row states the resume instead of offering Retry.
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Loading'));
        expect(screen.getTextContent().length).toBeGreaterThan(0);
        expect(screen.findHostByTestId('inbox.session.s1.wake_retry')).toBeFalsy();
        expect(execute.mock.calls.some(([actionId]) => actionId === 'session.open')).toBe(false);
    });

    it('presents the Resume refusal and preserves its typed references behind Technical details', async () => {
        const screen = await renderRow(null);
        await vi.waitFor(() => expect(screen.findHostByTestId('inbox.session.s1.wake_retry')).toBeTruthy());
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'permission_denied', error: 'permission_denied',
            requestId: 'resume-request', failureCause: { phase: 'session.open', errorClass: 'RpcError', errorCode: 'permission_denied', httpStatus: null } });
        execute.mockResolvedValueOnce(failure);
        const button = screen.tree.root.findAll(node => node.props.testID === 'inbox.session.s1.wake_retry'
            && typeof node.props.action === 'function')[0]!;
        await act(async () => { await button.props.action(); });
        const { Modal } = await import('@/modal');
        expect(Modal.alert).toHaveBeenLastCalledWith(t('common.error'), t('errors.permissionDenied'), expect.any(Array));
        const buttons = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2];
        buttons?.find(button => button.text === t('approvals.technicalDetails'))?.onPress?.();
        expect(readActionFailureDetails(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1])).toMatchObject({
            code: 'permission_denied', requestId: 'resume-request', phase: 'session.open', causeCode: 'permission_denied',
        });
    });

    it.each(['typed refusal', 'codeless failure'] as const)('presents the Process when online %s', async mode => {
        reachability.reachable = false;
        const screen = await renderRow(null, false, false, { ...runningGuest, desired: 'stop', wakeOnAcceptedMessage: true,
            observation: { ...runningGuest.observation, power: 'stopped' } });
        await vi.waitFor(() => expect(screen.findHostByTestId('inbox.session.s1.wake_retry')).toBeTruthy());
        if (mode === 'typed refusal') execute.mockResolvedValueOnce(ActionExecuteFailureSchema.parse({ ok: false,
            errorCode: 'permission_denied', error: 'permission_denied' }));
        else execute.mockRejectedValueOnce(new Error('Unclassified fixture transport failure'));
        const button = screen.tree.root.findAll(node => node.props.testID === 'inbox.session.s1.wake_retry'
            && typeof node.props.action === 'function')[0]!;
        await act(async () => { await button.props.action(); });
        expect(execute.mock.calls.some(([actionId]) => actionId === 'session.pending.action.set')).toBe(true);
        const { Modal } = await import('@/modal');
        expect(Modal.alert).toHaveBeenLastCalledWith(t('common.error'), t(mode === 'typed refusal'
            ? 'errors.permissionDenied' : 'session.pendingMessages.errors.sendFailed'));
    });

    it('says that the message stays queued when the Home cannot start the Session for it', async () => {
        reachability.reachable = false;
        const screen = await renderRow(null, false, false, { ...runningGuest, desired: 'stop', wakeOnAcceptedMessage: true,
            observation: { ...runningGuest.observation, power: 'stopped' } });
        await vi.waitFor(() => expect(screen.findHostByTestId('inbox.session.s1.wake_retry')).toBeTruthy());
        execute.mockResolvedValueOnce({ ok: true, result: { didUpdate: false, requestedAction: { v: 1, kind: 'enqueue' } } });
        const button = screen.tree.root.findAll(node => node.props.testID === 'inbox.session.s1.wake_retry'
            && typeof node.props.action === 'function')[0]!;
        await act(async () => { await button.props.action(); });
        const { Modal } = await import('@/modal');
        expect(Modal.alert).toHaveBeenLastCalledWith(t('session.pendingActivation.queued.title'), t('session.pendingActivation.queued.body'));
    });

    it('keeps the generic Resume message for an unclassified Action failure', async () => {
        const screen = await renderRow(null);
        await vi.waitFor(() => expect(screen.findHostByTestId('inbox.session.s1.wake_retry')).toBeTruthy());
        execute.mockResolvedValueOnce(ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'action_failed',
            error: 'Unclassified fixture transport failure' }));
        const button = screen.tree.root.findAll(node => node.props.testID === 'inbox.session.s1.wake_retry'
            && typeof node.props.action === 'function')[0]!;
        await act(async () => { await button.props.action(); });
        const { Modal } = await import('@/modal');
        expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toBe(t('session.resumeFailed'));
    });
});
