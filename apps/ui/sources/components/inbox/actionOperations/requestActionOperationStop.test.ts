import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { markRpcRequestDisposition } from '@happier-dev/sync-client';
import { installOwnMachineApprovalReplayBoundary } from '@/dev/testkit/harness/approvalInbox';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import * as React from 'react';
import { invokeTestInstanceHandler, renderScreen } from '@/dev/testkit/render/renderScreen';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import { OverlayPortalProvider, OverlayPortalHost } from '@/components/ui/popover/OverlayPortal';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance as waitForHomeGovernanceRequests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { reportPopoverContentLayout } from '@/dev/testkit/harness/popoverHarness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { readActionFailureDetails } from '@/dev/testkit/fixtures/actionFailureDetails';
import { t } from '@/text';

const rpc = vi.hoisted(() => ({ machine: vi.fn(), session: vi.fn() }));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// Authenticated remote daemon and recipient-envelope HTTP are genuine boundaries.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc.machine }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({ sessionRpcWithServerScope: rpc.session }));
vi.mock('@/sync/api/session/sessionDataKeyEnvelopesApi', () => {
    const unused = () => { throw new Error('Stop unexpectedly reached recipient-envelope HTTP'); };
    return { createSessionDataKeyEnvelopeClient: unused, readSessionDataKeyEnvelopeCollectionPage: unused,
        prepareSessionDataKeyEnvelopesForScope: unused, prepareSessionDataKeyEnvelopesDetached: unused };
});
const harness = createHomeGovernanceHarness();
installDisconnectedServerSocketBoundary();
installHomeGovernanceBoundaries(harness);
const browser = await installBrowserRuntimeForTests({ url: 'https://origin.test' });
afterAll(() => browser.restore());
await loadSyncSingletonForTests();
const { ModalProvider } = await import('@/modal');
// Resolve the real review renderer before per-interaction deadlines.
await import('@/components/approvals/ActionConfirmationReview');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
let modalHost: Awaited<ReturnType<typeof renderScreen>>;
let portalBoundary: ReturnType<typeof installReactDomPortalBoundaryForTests>;
const { requestActionOperationStop, requestAcceptedActionOperationStop } = await import('./requestActionOperationStop');
const { useActionOperationStopControl } = await import('./useActionOperationStopControl');
const { submitActionOperationTaskAnswer } = await import('./useActionOperationTaskQuestion');
const { ActionOperationLedgerView } = await import('./ActionOperationLedger');
const { ActionOperationDetailControls } = await import('./ActionOperationDetailControls');
const { projectActionOperationDetail } = await import('./actionOperationDetailPresentation');
const { WorkItemRow } = await import('@/components/sessions/work/WorkItemRow');
const { projectWork, resolveWorkItemContextActions } = await import('@/components/sessions/work/workProjection');

function WorkRowPortal(props: React.PropsWithChildren) {
    return React.createElement(OverlayPortalProvider, null, props.children, React.createElement(OverlayPortalHost));
}

// Host layout measurement is an OS/renderer boundary; the real Popover and menu run beneath it.
function createMeasuredWorkHost() {
    const host = document.createElement('div');
    Object.defineProperties(host, { offsetTop: { value: 0 }, offsetHeight: { value: 44 } });
    return Object.assign(host, {
        measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(20, 20, 600, 44),
        getBoundingClientRect: () => ({ left: 20, top: 20, width: 600, height: 44 }),
    });
}

// Home request polling inherits the runner deadline; mounted state also needs the canonical act flush.
function waitForHomeGovernance(assertion: () => void) {
    return waitForHomeGovernanceRequests(async () => {
        await flushHookEffects();
        assertion();
    });
}

async function waitForStopReview() {
    await waitForHomeGovernance(() => expect(modalHost.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
}

async function answerStopReview(confirmed: boolean) {
    await modalHost.pressByTestIdAsync(confirmed
        ? 'actions.confirmation-review.decision-approve'
        : 'actions.confirmation-review.decision-reject');
}


function operation(serverId: string): ActionOperationProjection {
    return {
        serverId,
        snapshot: {
            version: 1,
            operationId: 'operation-1',
            revision: 1,
            actionId: 'session.fork',
            state: 'running',
            scope: { accountId: 'alice', machineId: 'machine-1', sessionId: 'session-1' },
            title: 'Fork session',
            createdAt: 1,
            startedAt: 2,
            cancellation: 'supported',
        },
        observation: 'available',
        isUnavailableProjection: false,
    };
}

async function addOriginHome(options: Parameters<typeof harness.addHome>[0], mountedAccount = false) {
    const serverId = await harness.addHome({ ...options, currentAccount: true,
        serverIdentityId: options.serverIdentityId ?? 'srv_origin_test' });
    // Mounted approval readers consume the restored Account's Artifact projection.
    // Saving credentials/profile alone does not activate that content scope.
    if (mountedAccount) connection = await restoreServerAccountForTest({ serverUrl: options.serverUrl, accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) }, request: harness.request });
    await installOwnMachineApprovalReplayBoundary({ harness, serverId, accountId: 'alice', machineId: 'machine-1' });
    return serverId;
}

describe('requestActionOperationStop', () => {
    beforeEach(async () => {
        browser.activate();
        portalBoundary = installReactDomPortalBoundaryForTests();
        await harness.reset(); actionOperationStore.reset(); rpc.machine.mockReset(); rpc.session.mockReset();
        modalHost = await renderScreen(React.createElement(ModalProvider));
    });
    afterEach(async () => {
        standardCleanup();
        await connection?.dispose(); connection = null;
        portalBoundary.restore();
        installHomeGovernanceBoundaries(harness);
    });

    it('answers only the current operation task through its original Home and never replays a cleared question', async () => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test', accountId: 'alice' });
        const snapshot = { ...operation(serverId).snapshot, actionId: 'machines.setup.adminAccess.set', state: 'running' as const,
            domainRef: { kind: 'machineSetup' as const, serverId, machineId: 'machine-1', setupTask: {
                id: 'actual-task', taskKind: 'machine.setup.apply.v1' as const,
                prompt: { kind: 'sudo.password' as const, adminUsername: 'ops.admin' },
            } } };
        const held = { serverId, snapshot };
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [snapshot] });
        await harness.addHome({ name: 'Ambient', serverUrl: 'https://ambient.test', accountId: 'alice' });
        let current: ActionOperationSnapshotV1 = snapshot;
        rpc.machine.mockImplementation(async ({ method }) => method === 'actionOperation.get.v2'
            ? { kind: 'found', operation: current } : { ok: true, result: { ok: true } });
        const responses = () => rpc.machine.mock.calls.map(([request]) => request).filter(request => request.method === 'capabilities.invoke');
        await expect(submitActionOperationTaskAnswer(held, { password: 'one-use-password' })).resolves.toEqual({ ok: true });
        expect(responses()).toHaveLength(1);
        expect(responses()[0]).toMatchObject({ serverId, machineId: 'machine-1',
            payload: { id: 'tool.systemTasks', method: 'respond', params: {
                taskId: 'actual-task', expectedPromptKind: 'sudo.password', answer: { password: 'one-use-password' },
            } } });
        expect(responses()[0].payload.params).not.toHaveProperty('responseAuthorization');
        current = { ...snapshot, scope: { ...snapshot.scope, accountId: 'another-account' } };
        await expect(submitActionOperationTaskAnswer(held, { password: 'another-password' })).resolves.toEqual({ ok: false, errorCode: 'action_operation_unavailable' });
        expect(responses()).toHaveLength(1);
        const cleared = { ...snapshot, revision: snapshot.revision + 1,
            domainRef: { ...snapshot.domainRef, setupTask: { id: 'actual-task', taskKind: 'machine.setup.apply.v1' as const } } };
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [cleared] });
        current = cleared;
        await expect(submitActionOperationTaskAnswer(held, { password: 'another-password' })).resolves.toEqual({ ok: false, errorCode: 'action_operation_unavailable' });
        expect(responses()).toHaveLength(1);
    });

    it('routes through the operation transport Home rather than ambient focus', async () => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test', accountId: 'alice' });
        harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'action.operations.cancel': ['ui'] } },
        } }, version: 1 } });
        await harness.addHome({ name: 'Ambient', serverUrl: 'https://ambient.test', accountId: 'alice' });
        rpc.machine.mockResolvedValue({ kind: 'requested' });
        await expect(requestActionOperationStop(operation(serverId))).resolves.toEqual({ kind: 'requested' });

        expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            method: 'actionOperation.cancel.v1', payload: { operationId: 'operation-1' }, serverId,
        }));
    });

    it('confirms Stop natively without creating an approval Artifact', async () => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test',
            accountId: 'alice', serverIdentityId: 'origin-identity' });
        await harness.requireUiApproval(serverId, 'action.operations.cancel');
        rpc.machine.mockResolvedValue({ kind: 'requested' });
        const result = requestActionOperationStop(operation(serverId));
        await waitForStopReview();
        expect(rpc.machine).not.toHaveBeenCalled();
        await answerStopReview(true);
        await expect(result).resolves.toEqual({ kind: 'requested' });
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
    });

    it('does not ask again for a Stop the person already confirmed', async () => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test',
            accountId: 'alice', serverIdentityId: 'origin-identity' });
        await harness.requireUiApproval(serverId, 'action.operations.cancel');
        rpc.machine.mockResolvedValue({ kind: 'requested' });
        await expect(requestActionOperationStop(operation(serverId), { confirmed: true })).resolves.toEqual({ kind: 'requested' });
        expect(modalHost.findByTestId('actions.confirmation-review.decision-approve')).toBeNull();
        expect(rpc.machine).toHaveBeenCalledTimes(1);
    });

    it.each(['detail', 'row'] as const)('reveals the original Stop failure through %s Technical details', async surface => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test', accountId: 'alice' });
        harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'action.operations.cancel': ['ui'] } },
        } }, version: 1 } });
        const failure = { ok: false, errorCode: 'machine_rpc_failed', error: 'private transport text',
            requestId: 'stop-request-id', effectAttempted: false,
            details: { reasonCode: 'daemon_unavailable', path: '/private/operation', token: 'private-secret' },
            failureCause: { phase: 'action.operations.cancel', errorClass: 'HttpStatusError',
                errorCode: 'machine_socket_unavailable', httpStatus: 503 } } as const;
        rpc.machine.mockResolvedValue(failure);
        const target = operation(serverId);
        const screen = await renderScreen(surface === 'detail'
            ? React.createElement(ActionOperationDetailControls, { operation: target, terminal: false, canCancel: true, onClose: () => {} })
            : React.createElement(ActionOperationLedgerView, { operations: [target], onOpenOperation: () => {},
                onCancelOperation: requestAcceptedActionOperationStop }));
        try {
            await screen.pressByTestIdAsync(surface === 'detail' ? 'action-operation-cancel' : 'action-operation-stop.operation-1');
            await waitForHomeGovernance(() => expect(modalHost.getTextContent()).toContain(t('approvals.technicalDetails')));
            expect(modalHost.getTextContent()).not.toContain(failure.requestId);
            expect(modalHost.getTextContent()).not.toContain('private');
            await modalHost.pressByTestIdAsync('web-modal-button-0');
            const detailsText = modalHost.tree.root.findAll(node => typeof node.type === 'string' && typeof node.props.children === 'string')
                .map(node => node.props.children).join('\n');
            const details = readActionFailureDetails(detailsText);
            expect(details).toMatchObject({ code: failure.errorCode, requestId: expect.any(String),
                effectAttempted: 'false', reasonCode: 'daemon_unavailable', causePhase: failure.failureCause.phase,
                errorClass: 'HttpStatusError', causeCode: 'machine_socket_unavailable', httpStatus: '503' });
            expect(JSON.stringify(details)).not.toContain('private');
            expect(target.snapshot.state).toBe('running');
            expect(harness.artifacts(serverId).list()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it.each(['unsupported', 'not_found'] as const)('keeps native %s feedback after native Stop confirmation', async kind => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test', accountId: 'alice' }, true);
        await harness.requireUiApproval(serverId, 'action.operations.cancel');
        const target = operation(serverId);
        const hook = await renderHook(() => useActionOperationStopControl(target));
        try {
            rpc.machine.mockResolvedValue({ kind });
            act(() => hook.getCurrent().requestStop());
            await waitForStopReview();
            expect(rpc.machine).not.toHaveBeenCalled();
            await answerStopReview(true);
            await waitForHomeGovernance(() => expect(hook.getCurrent().feedback).toBe(kind));
            expect(hook.getCurrent().pending).toBe(false);
            expect(hook.getCurrent().pendingApproval).toBeNull();
            expect(hook.getCurrent().feedback).toBe(kind);
            expect(hook.getCurrent().stopRequested).toBe(false);
            expect(target.snapshot.state).toBe('running');
            expect(harness.artifacts(serverId).list()).toHaveLength(0);
        } finally { await hook.unmount(); }
    });


    it('holds the real row Stop through native confirmation without opening detail', async () => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test', accountId: 'alice' });
        await harness.requireUiApproval(serverId, 'action.operations.cancel');
        let opened = false;
        const screen = await renderScreen(React.createElement(ActionOperationLedgerView, {
            operations: [operation(serverId)], onOpenOperation: () => { opened = true; },
            onCancelOperation: requestAcceptedActionOperationStop,
        }));
        await screen.pressByTestIdAsync('action-operation-stop.operation-1');
        await waitForStopReview();
        expect(opened).toBe(false);
        expect(rpc.machine).not.toHaveBeenCalled();
        rpc.machine.mockResolvedValue({ kind: 'requested' });
        await answerStopReview(true);
        await waitForHomeGovernance(() => expect(rpc.machine).toHaveBeenCalledOnce());
        expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId, machineId: 'machine-1', method: 'actionOperation.cancel.v1' }));
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
    });

    it('releases rejected or retired native confirmation and retries without settling the operation', async () => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test', accountId: 'alice' }, true);
        await harness.requireUiApproval(serverId, 'action.operations.cancel');
        let target = operation(serverId);
        const hook = await renderHook(() => useActionOperationStopControl(target));
        act(() => hook.getCurrent().requestStop());
        await waitForStopReview();
        expect(hook.getCurrent().pending).toBe(true);
        expect(hook.getCurrent().pendingApproval).toBeNull();
        expect(hook.getCurrent().stopRequested).toBe(false);
        expect(rpc.machine).not.toHaveBeenCalled();
        await answerStopReview(false);
        await waitForHomeGovernance(() => expect(hook.getCurrent().pending).toBe(false));
        expect(hook.getCurrent().feedback).toBe('failed');
        expect(hook.getCurrent().failureCode).toBe('approval_canceled');
        expect(rpc.machine).not.toHaveBeenCalled();
        rpc.machine.mockResolvedValue({ kind: 'requested' });
        act(() => hook.getCurrent().requestStop());
        await waitForStopReview();
        await answerStopReview(true);
        await waitForHomeGovernance(() => expect(hook.getCurrent().feedback).toBe('requested'));
        expect(hook.getCurrent().pending).toBe(false);
        expect(rpc.machine).toHaveBeenCalledTimes(1);
        expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId, machineId: 'machine-1', method: 'actionOperation.cancel.v1' }));
        rpc.machine.mockClear();
        const activeTarget = target;
        target = { ...target, snapshot: { ...target.snapshot, state: 'cancelled', revision: 2, settledAt: 3 } };
        await hook.rerender();
        expect(hook.getCurrent().stopRequested).toBe(false);
        target = { ...activeTarget, snapshot: { ...activeTarget.snapshot, revision: 3,
            observation: { kind: 'stop_unconfirmed', code: 'terminal_stop_failed' } } };
        await hook.rerender();
        act(() => hook.getCurrent().requestStop());
        await waitForStopReview();
        const lateApprove: () => void = modalHost.findByTestId('actions.confirmation-review.decision-approve')!.props.onPress;
        await act(async () => { await harness.switchAccount(serverId, 'bob'); lateApprove(); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().pending).toBe(false));
        expect(hook.getCurrent().failureCode).toBeNull();
        expect(rpc.machine).not.toHaveBeenCalled();
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
    });

    it('reports an interrupted Stop reply until the operation owner settles', async () => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test', accountId: 'alice' });
        harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'action.operations.cancel': ['ui'] } },
        } }, version: 1 } });
        rpc.machine.mockRejectedValue(markRpcRequestDisposition(new Error('Connection interrupted'), 'outcomeUnknown'));
        let target = operation(serverId);
        const hook = await renderHook(() => useActionOperationStopControl(target));
        try {
            act(() => hook.getCurrent().requestStop());
            await waitForHomeGovernance(() => expect(rpc.machine).toHaveBeenCalledOnce());
            await waitForHomeGovernance(() => expect(hook.getCurrent().pending).toBe(false));
            expect(hook.getCurrent()).toMatchObject({ feedback: 'outcome_unknown', failureCode: 'outcome_unknown', stopRequested: false });
            target = { ...target, snapshot: { ...target.snapshot, state: 'cancelled', revision: 2, settledAt: 3 } };
            await hook.rerender();
            expect(hook.getCurrent()).toMatchObject({ feedback: null, failureCode: null, failureReason: null, pending: false });
            expect(rpc.machine).toHaveBeenCalledOnce();
        } finally { await hook.unmount(); }
    });

    it('fails closed without exact Home evidence', async () => {

        await expect(requestActionOperationStop({
            ...operation('home-a'),
            serverId: '',
        })).resolves.toEqual({ kind: 'not_found' });
        expect(rpc.machine).not.toHaveBeenCalled();
    });

    it('never adopts the replacement Account when retirement occurs during native confirmation', async () => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test', accountId: 'alice' });
        await harness.requireUiApproval(serverId, 'action.operations.cancel');
        const hook = await renderHook(() => useActionOperationStopControl(operation(serverId)));
        act(() => hook.getCurrent().requestStop());
        await waitForStopReview();
        const lateApprove: () => void = modalHost.findByTestId('actions.confirmation-review.decision-approve')!.props.onPress;
        await act(async () => { await harness.switchAccount(serverId, 'bob'); lateApprove(); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().pending).toBe(false));
        expect(hook.getCurrent().pendingApproval).toBeNull();
        expect(rpc.machine).not.toHaveBeenCalled();
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
    });

    it('refuses a retained prior-Account target before any new approval or cancellation effect', async () => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test', accountId: 'alice' });
        const retained = operation(serverId);
        await harness.switchAccount(serverId, 'bob');
        await expect(requestActionOperationStop(retained)).rejects.toMatchObject({ code: 'action_account_scope_changed' });
        const hook = await renderHook(() => useActionOperationStopControl(retained));
        act(() => hook.getCurrent().requestStop());
        await waitForHomeGovernance(() => expect(hook.getCurrent().pending).toBe(false));
        expect(hook.getCurrent().failureCode).toBe('action_account_scope_changed');
        expect(hook.getCurrent().pendingApproval).toBeNull();
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
        expect(rpc.machine).not.toHaveBeenCalled();
    });

    it('re-enables explicit Stop only after the owner reports stop unconfirmed, without settling the operation', async () => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test', accountId: 'alice' });
        harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'action.operations.cancel': ['ui'] } },
        } }, version: 1 } });
        rpc.machine.mockResolvedValue({ kind: 'requested' });
        const accepted: ActionOperationProjection = {
            ...operation(serverId),
            snapshot: { ...operation(serverId).snapshot, state: 'accepted',
                scope: { accountId: 'alice', machineId: 'machine-1', sessionId: 'session-1' } },
        };
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [accepted.snapshot] });
        actionOperationStore.setMachineObservation({ serverId, machineId: 'machine-1' }, 'available');
        function ObservedControls() {
            const target = useActionOperation({ serverId, operationId: 'operation-1' });
            return target ? React.createElement(ActionOperationDetailControls, {
                operation: target, terminal: false,
                canCancel: projectActionOperationDetail(target.snapshot, target.observation).canCancel,
                onClose: () => {},
            }) : null;
        }
        const screen = await renderScreen(React.createElement(ObservedControls));
        await screen.pressByTestIdAsync('action-operation-cancel');
        await waitForHomeGovernance(() => expect(rpc.machine).toHaveBeenCalledOnce());
        expect(screen.findByTestId('action-operation-cancel')?.props.disabled).toBe(true);
        const unconfirmed: ActionOperationProjection = {
            ...accepted, observation: 'unavailable',
            snapshot: { ...accepted.snapshot, revision: 2, observation: { kind: 'stop_unconfirmed', code: 'terminal_stop_failed' } },
        };
        await act(async () => { actionOperationStore.mergeSnapshots({ serverId, snapshots: [unconfirmed.snapshot] }); });
        expect(screen.findByTestId('action-operation-cancel')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('action-operation-cancel');
        await waitForHomeGovernance(() => expect(rpc.machine).toHaveBeenCalledTimes(2));
        for (const [request] of rpc.machine.mock.calls) {
            expect(request).toMatchObject({ serverId, machineId: 'machine-1',
                method: 'actionOperation.cancel.v1', payload: { operationId: 'operation-1' } });
        }
        expect([...actionOperationStore.getSnapshot().operationsByKey.values()][0]?.snapshot).toMatchObject({
            state: 'accepted', revision: 2, observation: { kind: 'stop_unconfirmed' },
        });
    });

    it('requests contextual Work Stop before output exists and confirms without opening or settling the row', async () => {
        const serverId = await addOriginHome({ name: 'Origin', serverUrl: 'https://origin.test', accountId: 'alice' });
        await harness.requireUiApproval(serverId, 'action.operations.cancel');
        const accepted: ActionOperationProjection = {
            ...operation(serverId),
            snapshot: {
                ...operation(serverId).snapshot, actionId: 'projects.script.run', state: 'accepted',
                scope: { accountId: 'alice', machineId: 'machine-1', sessionId: 'session-1' },
                domainRef: { kind: 'projectCommand', purpose: 'script', serverId, machineId: 'machine-1',
                    workspaceRefId: 'workspace', cwd: '/repo' },
            },
        };
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [accepted.snapshot] });
        const project = (target: ActionOperationProjection) => projectWork({ sessionId: 'session-1', serverId, accountId: 'alice',
            actionOperations: [target], reportSessions: [], agentEntries: [], workflowHeadlineRuns: [],
            managedRuns: [], ownTriggerRunIds: new Set(), describeAgentStatus: () => '', describeProgress: () => '' });
        const projected = project(accepted);
        const item = projected.projectCommands[0];
        if (!item) throw new Error('Expected the admitted command Work row');
        let opened = false;
        let openedTarget: React.ComponentProps<typeof WorkItemRow>['item']['open'] | null = null;
        let transcript: ReturnType<typeof resolveWorkItemContextActions>['transcript'] = null;
        const onOpen: React.ComponentProps<typeof WorkItemRow>['onOpen'] = target => {
            opened = true;
            openedTarget = target.open;
        };
        const onShowInTranscript: React.ComponentProps<typeof WorkItemRow>['onShowInTranscript'] = target => {
            transcript = resolveWorkItemContextActions(target).transcript;
        };
        const row = (target: React.ComponentProps<typeof WorkItemRow>['item']) => React.createElement(WorkItemRow, { item: target, onOpen, onShowInTranscript });
        const screen = await renderScreen(row(item), { wrapper: WorkRowPortal, createNodeMock: createMeasuredWorkHost });
        try {
            const openMenu = async () => {
                await act(async () => invokeTestInstanceHandler(screen.findByTestId(`session-work-row:${item.key}`), 'onLongPress'));
                act(() => reportPopoverContentLayout(screen.tree, { width: 280, height: 200 }));
                await flushHookEffects();
            };
            await openMenu();
            await screen.pressByTestIdAsync(`session-work-stop:${item.key}`);
            await waitForStopReview();
            expect(opened).toBe(false);
            expect(rpc.machine).not.toHaveBeenCalled();
            rpc.machine.mockResolvedValue({ kind: 'requested' });
            await answerStopReview(true);
            await waitForHomeGovernance(() => expect(rpc.machine).toHaveBeenCalledOnce());
            expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId, machineId: 'machine-1',
                method: 'actionOperation.cancel.v1', payload: { operationId: 'operation-1' } }));
            expect(opened).toBe(false);
            expect(harness.artifacts(serverId).list()).toHaveLength(0);
            expect([...actionOperationStore.getSnapshot().operationsByKey.values()][0]?.snapshot.state).toBe('accepted');
            await openMenu();
            await screen.pressByTestIdAsync(`session-work-open:${item.key}`);
            await waitForHomeGovernance(() => expect(opened).toBe(true));
            expect(openedTarget).toEqual({ kind: 'action_operation', serverId, operationId: 'operation-1' });
            await openMenu();
            await screen.pressByTestIdAsync(`session-work-transcript:${item.key}`);
            await waitForHomeGovernance(() => expect(transcript).toEqual({ serverId, sessionId: 'session-1' }));
            const terminalItem = project({ ...accepted, snapshot: { ...accepted.snapshot, revision: 2, state: 'cancelled', settledAt: 3 } }).projectCommands[0];
            if (!terminalItem) throw new Error('Expected the retained terminal Work row');
            await screen.update(row(terminalItem));
            await openMenu();
            expect(screen.findAllHostsByTestId(`session-work-stop:${item.key}`)).toHaveLength(0);
            expect(screen.findByTestId(`session-work-open:${item.key}`)).not.toBeNull();
            expect(screen.findByTestId(`session-work-transcript:${item.key}`)).not.toBeNull();
        } finally { await screen.unmount(); }
    });
});
