import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { ManagedOpaquePresetReadV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// Boundaries: Action transport (Home and controller), the pending-list network read, and daemon presence.
const execute = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({ createDefaultActionExecutor: () => ({ execute }) }));
vi.mock('@/sync/sync', () => ({ sync: { fetchPendingMessages: vi.fn(async () => {}) } }));
vi.mock('@/components/sessions/model/useSessionMachineReachability', () => ({
    useSessionMachineReachability: () => ({ machineReachable: true, machineOnline: true, machineRpcTargetAvailable: true,
        machineReachability: 'reachable', machineLastSeenAt: null }),
}));

const { storage } = await import('@/sync/domains/state/storage');
const { InboxManagedWakeSessionRow, hasInboxSessionRecovery } = await import('./InboxManagedWakeSessionRow');

const scope = { serverId: 'home-a', accountId: 'account-b' };
const controller = { machineId: 'controller', installationId: 'controller-installation' };
const target = { homeId: 'home-a', managedId: 'managed-guest', enrolledMachineId: 'm-target', expectedIntentRevision: 1, controller,
    reason: 'admitted-work', origin: { kind: 'session-input', session: { homeId: 'home-a', sessionId: 's1' },
        pendingRequestId: 'wake-message', requestedAt: 200 } } as const;
const runningGuest = { id: 'managed-guest', homeId: 'home-a', custodianAccountId: 'account-c',
    launch: { provider: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} },
    resource: { contributionRef: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, value: {} },
    controller, enrolledMachineId: 'm-target', creationState: 'active', allocation: 'bound',
    desired: 'start', desiredWhen: 'now', intentRevision: 1, wakeOnAcceptedMessage: false,
    retention: { kind: 'unused', afterMs: 3600000, effect: 'stop' },
    observation: { observedAt: 10, availability: 'present', power: 'running', storage: 'retained' } };
const queued = { id: 'wake-message', localId: 'wake-message', messageRole: 'user', source: 'server_pending',
    pendingDeliveryStatus: 'server_queued', deliveryStatus: 'queued', createdAt: 200, updatedAt: 200,
    text: 'Run the tests', displayText: 'Run the tests' } as unknown as PendingMessage;
const session = createSessionFixture({ id: 's1', serverId: 'home-a', active: false, activeAt: 5,
    access: { level: 'edit', capabilities: { submitAgentInput: true } } as never,
    pendingActivationAuthorization: { status: 'failed', requestId: 'wake-message', requestedAt: 200,
        failureCode: 'runtime_start_failed', managedWakeTargetV1: target } as never });

let disposeScope: (() => void) | null = null;
afterEach(() => { disposeScope?.(); disposeScope = null; execute.mockReset(); standardCleanup(); });

async function renderRow(resumingAt: number | null, continuationRefused = false, targetUnavailable = false, managedRead: unknown = runningGuest) {
    disposeScope = (await activateStorageAccountScope(scope)).dispose;
    storage.setState(state => ({
        sessions: { ...state.sessions, s1: { ...session, resumingAt, ...(continuationRefused ? {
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
        machineListStatusByServerId: { ...state.machineListStatusByServerId, 'home-a': 'idle' },
    }) as never);
    execute.mockImplementation(async (actionId: string) => actionId === 'machines.managed.get'
        ? { ok: true, result: managedRead } : { ok: true, result: { status: 'opened' } });
    const render = vi.fn((wake: Readonly<{ sentence: string | null; retry: React.ReactNode }>) =>
        <>{wake.sentence}{wake.retry}</>);
    const screen = await renderScreen(<InboxManagedWakeSessionRow session={storage.getState().sessions.s1!} serverId="home-a" render={render} />);
    if (!continuationRefused && !targetUnavailable) await vi.waitFor(() => expect(execute).toHaveBeenCalledWith('machines.managed.get', expect.anything(), expect.anything()));
    return screen;
}

describe('Inbox row for a failed managed wake', () => {
    it('does not open a pending queue to present a blocked Inbox row', async () => {
        disposeScope = (await activateStorageAccountScope(scope)).dispose;
        const blocked = createSessionFixture({ id: 'cold-blocked', serverId: 'home-a', pendingBlockedCount: 1 });
        const { sync } = await import('@/sync/sync');
        vi.mocked(sync.fetchPendingMessages).mockClear();
        const screen = await renderScreen(<InboxManagedWakeSessionRow session={blocked} serverId="home-a"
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
    it('shows a cold blocked input cause and retries that exact retained input through the existing send confirmation', async () => {
        const screen = await renderRow(null, false, true);
        expect(hasInboxSessionRecovery(storage.getState().sessions.s1!)).toBe(true);
        expect(screen.getTextContent()).toContain('The selected agent conversation is no longer available. Nothing was sent.');
        const button = screen.tree.root.findAll(node => node.props.testID === 'inbox.session.s1.wake_retry'
            && typeof node.props.action === 'function')[0]!;
        expect(button).toBeTruthy();
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        await act(async () => { await button.props.action(); });
        expect(execute.mock.calls.filter(([actionId]) => actionId === 'session.pending.sendNow')).toHaveLength(0);
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await act(async () => { await button.props.action(); });
        const sends = execute.mock.calls.filter(([actionId]) => actionId === 'session.pending.sendNow');
        expect(sends).toHaveLength(1);
        expect(sends[0]![1]).toEqual({ sessionId: 's1', serverId: 'home-a', localId: 'wake-message', deliveryIntent: 'interrupt_and_send' });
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
        expect(opens[0]![1]).toEqual({ sessionId: 's1', serverId: 'home-a' });
        expect(execute.mock.calls.filter(([actionId]) => actionId === 'machines.managed.get')).toHaveLength(0);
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

    it('offers no Retry while the Session is already resuming', async () => {
        const screen = await renderRow(1234);
        // Settled on the same running guest as above: the row states the resume instead of offering Retry.
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Loading'));
        expect(screen.getTextContent().length).toBeGreaterThan(0);
        expect(screen.findHostByTestId('inbox.session.s1.wake_retry')).toBeFalsy();
        expect(execute.mock.calls.some(([actionId]) => actionId === 'session.open')).toBe(false);
    });
});
