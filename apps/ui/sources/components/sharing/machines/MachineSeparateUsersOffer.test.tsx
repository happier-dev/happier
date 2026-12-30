import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionOperationSnapshotV1, MachineAgentIsolationPreviewResultV1 } from '@happier-dev/protocol';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createDeferred, createMachineFixture, renderScreen } from '@/dev/testkit';
import { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/methodsV1';
import { ACTION_OPERATION_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { installOwnMachineApprovalReplayBoundary } from '@/dev/testkit/harness/approvalInbox';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { useMachineGuestExecution } from '@/hooks/machine/useMachineGuestExecution';
import { t } from '@/text';
import { MachineSeparateUsersOffer, SeparateUsersChangeStep, useSeparateUsersChange } from './MachineSeparateUsersOffer';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';

function createReviewedActionExecutor(
    deps: Parameters<typeof createUiActionExecutorBoundary>[0],
    settings?: Parameters<typeof createUiActionExecutorBoundary>[2],
) {
    return createUiActionExecutorBoundary(deps, 'owner', settings);
}

const baseline = storage.getState();
afterEach(() => {
    actionOperationStore.reset();
    storage.setState(baseline, true);
});

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router }).module;
});
const { machineRpc } = vi.hoisted(() => ({ machineRpc: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const { Modal } = await import('@/modal');
installDisconnectedServerSocketBoundary();
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

describe('separate users reviewed setup', () => {
    it('names the unavailable workspace and forgets only its reference through confirmed Action admission', async () => {
        const path = '/tmp/Q94-BROWSER-NAV-r95';
        const forgotten: unknown[] = [];
        let confirmed = false;
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({
            presentUserActionConfirmation: async () => confirmed,
            machineAgentIsolationAction: async () => ({ kind: 'unavailable',
                status: { kind: 'unavailable', code: 'provisioning_unavailable', prerequisite: {
                    reason: 'required_fact_unavailable', requiredFact: 'workspace_paths',
                    remedy: 'Restore this folder or forget the workspace, then review isolation again.' } },
                workspaceFailure: { workspaceId: 'missing-workspace', path, code: 'ENOENT' } }),
            projectsWorkspaceForget: async input => { forgotten.push(input); return { ok: true, workspaceId: input.workspaceId }; },
        }));
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'member' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            expect(screen.getTextContent()).toContain(path);
            expect(screen.findAllByTestId('machine-security-separate-users-confirm')).toHaveLength(0);
            expect(forgotten).toEqual([]);
            await screen.pressByTestIdAsync('machine-security-separate-users-result-secondary-action');
            expect(forgotten).toEqual([]);
            expect(screen.getTextContent()).toContain(path);
            confirmed = true;
            await screen.pressByTestIdAsync('machine-security-separate-users-result-secondary-action');
            expect(forgotten).toEqual([{ serverId: 'home', workspaceId: 'missing-workspace' }]);
            expect(change.phase).toMatchObject({ kind: 'offer' });
        } finally { await screen.unmount(); }
    });
    const missing = { outcome: 'not_applied', reasonCode: 'native_effect_failed', failure: { kind: 'native_effect_failed',
        reason: 'required_fact_unavailable', requiredFact: 'commandExecutable', missingPrograms: ['getfacl', 'setfacl', 'git'],
        remedy: 'Install the acl package on this Machine, then try again.' } } as const;
    const unready = { status: { kind: 'unavailable', code: 'workspace_not_ready' }, workspacePath: '/home/ana/shop' } as const;
    const reviewed = { kind: 'ready', policy: { enabled: true }, metadataVersion: 1, status: { kind: 'disabled' },
        plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: true, planDigest: 'reviewed' } } as const;
    it.each([
        { problem: 'missing programs', stage: 'preview', says: 'acl, git', result: { kind: 'unavailable', status: { kind: 'unavailable', code: 'provisioning_unavailable' }, setup: missing } },
        { problem: 'missing programs', stage: 'apply', says: 'acl, git', result: { kind: 'failed', operationId: 'setup', code: 'unavailable', setup: missing } },
        { problem: 'a folder that is not ready', stage: 'preview', says: '/home/ana/shop', result: { ...reviewed, ...unready, plan: { ...reviewed.plan, requiresAdmin: false } } },
        { problem: 'a folder that is not ready', stage: 'apply', says: '/home/ana/shop', result: { kind: 'accepted', operationId: 'setup', metadataVersion: 2, ...unready } },
    ])('names $problem after $stage and checks again on request', async ({ stage, says, result }) => {
        const asked: string[] = [];
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async ({ actionId }) => {
                asked.push(actionId);
                return stage === 'apply' && actionId === 'machines.agentIsolation.preview' ? reviewed : result;
            } }));
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'member' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            if (stage === 'apply') await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            expect(screen.getTextContent()).toContain(says);
            asked.length = 0;
            await screen.pressByTestIdAsync('machine-security-separate-users-result-action');
            expect(asked).toEqual(['machines.agentIsolation.preview']);
        } finally { await screen.unmount(); }
    });
    it('names the unready folder over a review that still has changes to apply', async () => {
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async () => ({ ...reviewed, ...unready }) }));
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'member' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            expect(screen.getTextContent()).toContain('/home/ana/shop');
            expect(screen.findAllByTestId('machine-security-separate-users-confirm').length).toBeGreaterThan(0);
        } finally { await screen.unmount(); }
    });
    it.each(['preview', 'apply'] as const)('preserves a Machine admission refusal through the mounted $0', async (stage) => {
        const preview = { kind: 'ready', policy: { enabled: false }, metadataVersion: 1, status: { kind: 'disabled' },
            plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: true, planDigest: 'reviewed' } } as const;
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async ({ actionId }) => {
            if (stage === 'apply' && actionId === 'machines.agentIsolation.preview') return preview;
            throw new RpcError('Private Machine admission detail', RPC_ERROR_CODES.FORBIDDEN);
        } }));
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'member' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            if (stage === 'apply') await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            expect(screen.getTextContent()).toContain(t('errors.permissionDenied'));
            expect(screen.getTextContent()).not.toContain('Private Machine admission detail');
            expect(screen.findAllByTestId('machine-security-separate-users-confirm')).toHaveLength(0);
        } finally { await screen.unmount(); }
    });
    const groupRefreshDetail = 'Group membership changed. Start the daemon from a fresh login session for alice.';
    const groupRefreshStatus = { kind: 'unavailable', code: 'provisioning_unavailable', prerequisite: {
        reason: 'native_effect_pending', requiredFact: 'daemon_group_refresh', detail: groupRefreshDetail,
        remedy: 'machines.agentIsolation.preview',
    } } as const;
    it.each([
        { kind: 'unchanged' as const, status: { kind: 'unavailable', code: 'agent_user_missing' } as const,
            message: (): string => t('machines.sharing.fallback.prerequisites.agent_user_missing') },
        { kind: 'accepted' as const, status: groupRefreshStatus, message: (): string => groupRefreshDetail },
    ])('shows the typed prerequisite after an otherwise $kind Repair', async ({ kind, status, message }) => {
        const preview = { kind: 'ready', policy: { enabled: true, memberProvisioning: 'linuxUsersV1' },
            metadataVersion: 1, status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' },
            plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: false, planDigest: 'reviewed' } } as const satisfies MachineAgentIsolationPreviewResultV1;
        // The daemon RPC is the boundary: the UI consumes its typed native cause.
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async ({ actionId }) => actionId === 'machines.agentIsolation.preview' ? preview
                : { kind, metadataVersion: 1, ...(kind === 'accepted' ? { operationId: 'repair' } : {}),
                    status } }));
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'member' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            expect(change.phase).toMatchObject({ kind: 'settled', tone: 'unavailable' });
            expect(screen.getTextContent()).toContain(message());
            expect(screen.getTextContent()).not.toContain(t('machines.sharing.fallback.alreadyOn'));
        } finally { await screen.unmount(); }
    });
    it('rechecks an unconfirmed Apply without replaying it', async () => {
        const preview: MachineAgentIsolationPreviewResultV1 = { kind: 'ready', policy: { enabled: false },
            metadataVersion: 1, status: { kind: 'disabled' }, plan: { roots: [], ancestorAcls: [],
                sessionsToReplace: 0, requiresAdmin: true, planDigest: 'reviewed' } };
        let reads = 0, writes = 0;
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async ({ actionId }) => {
                if (actionId === 'machines.agentIsolation.preview') { reads++; return preview; }
                writes++;
                return { kind: 'failed', code: 'outcome_unknown', operationId: 'unconfirmed-isolation' };
            } }));
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'member' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            expect(screen.getTextContent()).toContain(t('machines.sharing.fallback.unknown', { machine: 'Devbox' }));
            expect(screen.getTextContent()).toContain(t('common.close'));
            expect(screen.findAllByTestId('machine-security-separate-users-confirm')).toHaveLength(0);
            await screen.pressByTestIdAsync('machine-security-separate-users-result-action');
            expect(reads).toBe(2);
            expect(writes).toBe(1);
            expect(change.phase.kind).toBe('review');
        } finally { await screen.unmount(); }
    });
    it.each([
        { setup: { outcome: 'not_applied', reasonCode: 'native_effect_failed', failure: {
            kind: 'native_effect_failed', reason: 'required_fact_unavailable', requiredFact: 'commandExecutable',
            remedy: 'Install the acl package on this Machine, then try again.' } },
            message: (): string => 'Install the acl package on this Machine, then try again.' },
        { setup: { outcome: 'not_applied', reasonCode: 'mode_none' },
            message: (): string => t('machines.sharing.fallback.adminDisabled') },
        { setup: { outcome: 'not_applied', reasonCode: 'not_preauthorized' },
            message: (): string => t('machineDetailPage.security.reasons.restorePasswordlessSudo') },
        { setup: { outcome: 'not_applied', reasonCode: 'managed_cli_unavailable' },
            message: (): string => t('machines.sharing.fallback.managedCliRequired') },
    ] as const)('explains the setup prerequisite when the reviewed Apply is refused: $setup.reasonCode', async ({ setup, message }) => {
        const preview = { kind: 'ready', policy: { enabled: false }, metadataVersion: 1, status: { kind: 'disabled' },
            plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: true, planDigest: 'reviewed' } } as const;
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async ({ actionId }) => actionId === 'machines.agentIsolation.preview' ? preview
                : { kind: 'failed', code: 'denied', operationId: 'missing-prerequisite', setup },
        }));
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'member' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(message()));
        } finally { await screen.unmount(); }
    });
    it.each([
        { status: { kind: 'unavailable', code: 'local_admin_api_accessible', prerequisite: { reason: 'native_effect_pending',
            requiredFact: 'tailscale_local_admin_api', remedy: 'machines.agentIsolation.preview' } },
            message: (): string => t('machines.sharing.fallback.tailscaleSocketReachable') },
        { status: { kind: 'unavailable', code: 'local_admin_api_accessible' },
            message: (): string => t('machines.sharing.fallback.prerequisites.local_admin_api_accessible') },
        { status: { kind: 'unavailable', code: 'local_admin_api_containment_unavailable' },
            message: (): string => t('machines.sharing.fallback.prerequisites.local_admin_api_containment_unavailable') },
    ] as const)('words the Tailscale socket refusal only when readiness names it: $status.code $status.prerequisite.requiredFact', async ({ status, message }) => {
        const preview = { kind: 'ready', policy: { enabled: false }, metadataVersion: 1, status: { kind: 'disabled' },
            plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: true, planDigest: 'reviewed' } } as const;
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async ({ actionId }) => actionId === 'machines.agentIsolation.preview' ? preview
                : { kind: 'failed', code: 'unavailable', operationId: 'refused', status },
        }));
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'member' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(message()));
        } finally { await screen.unmount(); }
    });
    it('asks for the administrator password in the review while the confirmed change waits for it', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const preview = { kind: 'ready', policy: { enabled: false }, metadataVersion: 1, status: { kind: 'disabled' },
            plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: true, planDigest: 'reviewed' } } as const;
        const scope = { serverId, accountId: 'owner' };
        const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        let release!: () => void;
        const answered = new Promise<void>(resolve => { release = resolve; });
        // The Machine transport is the boundary: it retains the operation that asks, under the App's own request.
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async ({ actionId, context }) => {
                if (actionId === 'machines.agentIsolation.preview') return preview;
                actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ version: 1, operationId: 'attended-isolation', revision: 1,
                    actionId, state: 'running', scope: { accountId: 'owner', machineId: 'machine' }, title: 'Change Agent isolation',
                    createdAt: 100, startedAt: 100, cancellation: 'unsupported',
                    ...(context?.actionRequestId ? { requestId: context.actionRequestId } : {}),
                    domainRef: { kind: 'machineSetup', serverId, machineId: 'machine', setupTask: { id: 'task',
                        taskKind: 'machine.setup.apply.v1', prompt: { kind: 'sudo.password', adminUsername: 'operator' } } } }] });
                await answered;
                return { kind: 'accepted', operationId: 'attended-isolation', metadataVersion: 2,
                    status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } };
            } }));
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope, lifetime, canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'sharedAgent' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            expect(screen.findAllByTestId('action-operation-sudo-password')).toHaveLength(0);
            await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            await vi.waitFor(() => expect(screen.findAllByTestId('action-operation-sudo-password').length).toBeGreaterThan(0));
            expect(screen.getTextContent()).toContain(t('inbox.actionOperations.sudo.passwordFor', { username: 'operator', machine: 'Devbox' }));
            // The password is that computer's user's, so the question names the computer too.
            expect(screen.findHostByTestId('action-operation-sudo-password')?.props.accessibilityLabel).toContain('Devbox');
            // It waits for the person: the question stands first, and nothing spins as if it worked.
            const words = screen.getTextContent();
            expect(words.indexOf(t('inbox.actionOperations.sudo.passwordFor', { username: 'operator', machine: 'Devbox' })))
                .toBeLessThan(words.indexOf(t('inbox.actionOperations.isolationReview.descriptionOn')));
            expect(screen.findByTestId('machine-security-separate-users-confirm')).toBeNull();
            await act(async () => { release(); });
            await vi.waitFor(() => expect(screen.findAllByTestId('action-operation-sudo-password')).toHaveLength(0));
        } finally { release(); await screen.unmount(); }
    });
    it.each(['Cancel', 'leaving the review'])('takes the confirmed change back with %s while it waits for the administrator password', async (way) => {
        const home = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(home);
        await loadSyncSingletonForTests();
        const serverId = await home.addHome({ name: 'Setup Home', serverUrl: 'https://setup.test', accountId: 'owner',
            currentAccount: true, serverIdentityId: 'srv_setup_test' });
        await installOwnMachineApprovalReplayBoundary({ harness: home, serverId, accountId: 'owner', machineId: 'machine' });
        await home.requireUiApproval(serverId, ACTION_OPERATION_CANCEL_ACTION_ID_V1);
        vi.mocked(Modal.confirm).mockReset().mockResolvedValue(way === 'Cancel');
        const preview = { kind: 'ready', policy: { enabled: false }, metadataVersion: 1, status: { kind: 'disabled' },
            plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: true, planDigest: 'reviewed' } } as const;
        const lifetime = { scope: { serverId, accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const stopped = createDeferred<void>();
        let passwordPending = false;
        const operation = { version: 1, operationId: 'asking-isolation', revision: 1, actionId: 'machines.agentIsolation.set', state: 'running',
            scope: { accountId: 'owner', machineId: 'machine' }, title: 'Change Agent isolation', createdAt: 100, startedAt: 100,
            cancellation: 'supported' } as const;
        // The Machine transport is the boundary: the cancelled operation settles as the Machine reports it.
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async ({ actionId, context, signal }) => {
                if (actionId === 'machines.agentIsolation.preview') return preview;
                actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ ...operation,
                    ...(context?.actionRequestId ? { requestId: context.actionRequestId } : {}),
                    domainRef: { kind: 'machineSetup', serverId, machineId: 'machine', setupTask: { id: 'task',
                        taskKind: 'machine.setup.apply.v1', prompt: { kind: 'sudo.password', adminUsername: 'operator' } } } }] });
                passwordPending = true;
                signal?.addEventListener('abort', () => stopped.resolve(), { once: true });
                await stopped.promise;
                passwordPending = false;
                actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ ...operation, state: 'cancelled',
                    revision: 2, settledAt: 101, ...(context?.actionRequestId ? { requestId: context.actionRequestId } : {}) }] });
                return { kind: 'failed', code: 'cancelled', operationId: operation.operationId };
            } }));
        machineRpc.mockReset().mockImplementation(async ({ method, payload }) => {
            if (method === ACTION_OPERATION_RPC_METHODS_V2.list) return { operations: [] };
            if (method !== ACTION_OPERATION_RPC_METHODS_V1.cancel) throw new Error(`Unexpected Machine request: ${method}`);
            expect(payload).toEqual({ operationId: operation.operationId });
            stopped.resolve();
            return { kind: 'requested' };
        });
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: lifetime.scope, lifetime, canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'sharedAgent' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            await vi.waitFor(() => expect(screen.findAllByTestId('action-operation-sudo-password').length).toBeGreaterThan(0));
            if (way === 'Cancel') {
                await screen.pressByTestIdAsync('machine-security-separate-users-cancel');
                await vi.waitFor(() => expect(change.phase.kind).toBe('offer'));
            } else await screen.unmount();
            await vi.waitFor(() => expect(passwordPending).toBe(false));
            if (way === 'Cancel') {
                expect(Modal.confirm).toHaveBeenCalledOnce();
                expect(machineRpc).toHaveBeenCalledWith(expect.objectContaining({ method: ACTION_OPERATION_RPC_METHODS_V1.cancel, serverId }));
            } else {
                expect(Modal.confirm).not.toHaveBeenCalled();
                expect(machineRpc).not.toHaveBeenCalledWith(expect.objectContaining({ method: ACTION_OPERATION_RPC_METHODS_V1.cancel }));
            }
        } finally {
            stopped.resolve();
            if (way === 'Cancel') await screen.unmount();
            await home.reset();
        }
    });
    it('finishes confirmed setup when its policy publication retires the offer', async () => {
        let release!: () => void;
        const ready = new Promise<void>(resolve => { release = resolve; });
        let admitted = false, applied = false, cancelled = false;
        const preview: MachineAgentIsolationPreviewResultV1 = { kind: 'ready', policy: { enabled: false },
            metadataVersion: 1, status: { kind: 'disabled' }, plan: { roots: [], ancestorAcls: [],
                sessionsToReplace: 0, requiresAdmin: true, planDigest: 'reviewed' } };
        // The native Machine transport is the boundary; the Action and offer stay real.
        const executor = createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async ({ actionId, signal }) => {
            if (actionId === 'machines.agentIsolation.preview') return preview;
            admitted = true;
            signal?.addEventListener('abort', () => { cancelled = true; }, { once: true });
            await ready;
            applied = !cancelled;
            return { kind: 'accepted', operationId: 'setup', metadataVersion: 2,
                status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } };
        } });
        const execute = createFrontDoorActionExecute(executor);
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'member' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        let change!: ReturnType<typeof useSeparateUsersChange>;
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            await vi.waitFor(() => expect(screen.findAllByTestId('machine-security-separate-users-confirm').length).toBeGreaterThan(0));
            await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            await vi.waitFor(() => expect(admitted).toBe(true));
            await screen.unmount();
            release();
            await vi.waitFor(() => expect(applied).toBe(true));
        } finally { release(); }
    });

    it('confirms the reviewed Separate users plan once and refuses a changed plan', async () => {
        const path = '/work/reviewed';
        const preview: Extract<MachineAgentIsolationPreviewResultV1, { kind: 'ready' }> = {
            kind: 'ready', policy: { enabled: false }, metadataVersion: 4, status: { kind: 'disabled' },
            plan: { roots: [{ rootId: 'reviewed', path, changes: ['group'] }], ancestorAcls: [],
                sessionsToReplace: 1, requiresAdmin: true, planDigest: 'reviewed' },
        };
        const presentUserActionConfirmation = vi.fn(async () => true);
        const requests: { input: unknown; requestId: string | null | undefined }[] = [];
        const settings = ActionsSettingsV1Schema.parse({ v: 1,
            actions: { 'machines.agentIsolation.set': { approvalRequiredSurfaces: ['ui'] } } });
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({
            presentUserActionConfirmation,
            machineAgentIsolationAction: async ({ actionId, input, context }) => {
                if (actionId === 'machines.agentIsolation.preview') return preview;
                requests.push({ input, requestId: context.actionRequestId });
                return { kind: 'plan_changed',
                    current: { ...preview, plan: { ...preview.plan, planDigest: 'changed' } } };
            },
        }, settings));
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'member' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            expect(screen.getTextContent()).toContain(path);
            expect(requests).toHaveLength(0);
            await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machines.sharing.fallback.changed', { machine: 'Devbox' })));
            expect(requests).toEqual([{ input: expect.objectContaining({ expectedPolicy: preview.policy,
                expectedMetadataVersion: preview.metadataVersion, expectedPlanDigest: preview.plan.planDigest }),
                requestId: expect.any(String) }]);
            expect(screen.findByTestId('machine-security-separate-users-result-action')).not.toBeNull();
            expect(presentUserActionConfirmation).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    const unavailable = { kind: 'unavailable', status: { kind: 'unavailable', code: 'provisioning_unavailable' } } as const;
    const refusals = [
        { result: { ...unavailable, setup: { outcome: 'not_applied', reasonCode: 'native_check_unavailable',
            failure: { kind: 'native_check_unavailable', reason: 'required_fact_unavailable', requiredFact: 'commandExecutable',
                remedy: 'Install the acl package on this Machine, then try again.' } } },
            message: (): string => 'Install the acl package on this Machine, then try again.' },
        { result: { ...unavailable, setup: { outcome: 'not_applied', reasonCode: 'native_protocol_invalid' } },
            message: (): string => t('errors.machineNativeProtocolInvalid') },
        { result: { ...unavailable, setup: { outcome: 'not_applied', reasonCode: 'mode_none',
            recovery: { kind: 'configure_admin_access', mode: 'preauthorized' } } },
            message: (): string => t('machines.sharing.fallback.adminDisabled') },
        { result: { ...unavailable, setup: { outcome: 'not_applied', reasonCode: 'not_preauthorized' } },
            message: (): string => t('machineDetailPage.security.reasons.restorePasswordlessSudo') },
        { result: { ...unavailable, setup: { outcome: 'not_applied', reasonCode: 'managed_cli_unavailable',
            recovery: { kind: 'install_managed_cli', executablePath: '/opt/happier/current/happier' } } },
            message: (): string => t('machines.sharing.fallback.managedCliRequired') },
        { result: { kind: 'unavailable', status: { kind: 'unavailable', code: 'payload_not_accessible' } },
            message: (): string => t('machines.sharing.fallback.prerequisites.payload_not_accessible') },
        { result: { ...unavailable, status: { ...unavailable.status, prerequisite: {
            reason: 'required_fact_unavailable', requiredFact: 'daemon_identity',
            remedy: 'Run the daemon as a named non-root OS user with a primary group, then review isolation.',
        } } }, message: (): string => 'Run the daemon as a named non-root OS user with a primary group, then review isolation.' },
        { result: { ...unavailable, setup: { outcome: 'not_applied', reasonCode: 'native_check_unsupported' } },
            message: (): string => t('errors.machineNativeCheckUnsupported'), noRetry: true },
        { result: { kind: 'unavailable', status: { kind: 'unavailable', code: 'unsupported_platform' } },
            message: (): string => t('machines.sharing.fallback.prerequisites.unsupported_platform'), noRetry: true },
        { result: { ...unavailable, setup: { outcome: 'not_applied', reasonCode: 'platform_unsupported' } },
            message: (): string => t('machines.sharing.fallback.prerequisites.unsupported_platform'), noRetry: true },
    ] satisfies Array<{ result: MachineAgentIsolationPreviewResultV1; message: () => string; noRetry?: boolean }>;

    it.each(refusals)('shows the daemon prerequisite and its recovery for $result', async ({ result, message, noRetry }) => {
        // The Machine transport is the boundary. Action dispatch, wire parsing,
        // the guest-execution hook and the mounted offer stay real.
        let reads = 0;
        const executor = createReviewedActionExecutor({ machineAgentIsolationAction: async () => {
            reads++;
            return result;
        } });
        const execute = createFrontDoorActionExecute(executor);
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution, target: 'member' });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        let change!: ReturnType<typeof useSeparateUsersChange>;
        const screen = await renderScreen(<Surface />);
        try {
            expect(reads).toBe(0);
            await act(async () => { await change.review(); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(message()));
            expect(screen.findAllByTestId('machine-security-separate-users-confirm')).toHaveLength(0);
            expect(reads).toBe(1);
            const retry = 'machine-security-separate-users-result-action';
            if (noRetry) {
                expect(screen.findAllByTestId(retry)).toHaveLength(0);
            } else {
                await screen.pressByTestIdAsync(retry);
                await vi.waitFor(() => expect(reads).toBe(2));
            }
        } finally { await screen.unmount(); }
    });
});

describe('Security tab: how agents run, changed through the same review', () => {
    it.each([
        { target: 'sharedAgent' as const, state: 'succeeded' as const },
        { target: 'member' as const, state: 'succeeded' as const },
        { target: 'daemon' as const, state: 'succeeded' as const },
        { target: 'sharedAgent' as const, state: 'failed' as const },
        { target: 'sharedAgent' as const, state: 'cancelled' as const },
    ])('settles the accepted $target review from its pushed operation ($state)', async ({ target, state }) => {
        const serverId = getActiveServerSnapshot().serverId;
        const base = createMachineFixture({ id: 'settling-machine' });
        const machine = { ...base, metadata: { ...base.metadata!, platform: 'linux', agentIsolation: { enabled: true } },
            daemonState: { status: 'running', agentIsolation: { kind: 'applying', phase: 'runtime_replacement' } } };
        storage.getState().applyMachines([machine as typeof base], true, { sourceServerId: serverId });
        const operation: ActionOperationSnapshotV1 = { version: 1, operationId: 'accepted-isolation', revision: 1,
            actionId: 'machines.agentIsolation.set', state: 'running',
            scope: { accountId: 'owner', machineId: machine.id }, title: 'Change Agent isolation',
            createdAt: 100, startedAt: 100, cancellation: 'unsupported' };
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [operation] });
        const preview: MachineAgentIsolationPreviewResultV1 = { kind: 'ready', policy: { enabled: true },
            metadataVersion: 1, status: { kind: 'applying', phase: 'runtime_replacement' },
            plan: { roots: [], ancestorAcls: [], sessionsToReplace: 1, requiresAdmin: true, planDigest: 'reviewed' } };
        let requests = 0, renders = 0;
        // Only the Machine transport is substituted. The Action, stores, hooks and rendered step stay real.
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async ({ actionId }) => {
                requests++;
                return actionId === 'machines.agentIsolation.preview' ? preview
                    : { kind: 'accepted', operationId: operation.operationId, metadataVersion: 2,
                        status: { kind: 'applying', phase: 'runtime_replacement' } };
            } }));
        let change!: ReturnType<typeof useSeparateUsersChange>;
        let guest!: ReturnType<typeof useMachineGuestExecution>;
        function Surface() {
            renders++;
            guest = useMachineGuestExecution({ machineId: machine.id, scope: { serverId, accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'Devbox', guestExecution: guest, target });
            return <SeparateUsersChangeStep change={change} machine="Devbox" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            expect(screen.findAllByTestId('machine-security-separate-users-result').length).toBeGreaterThan(0);
            expect(change.phase).toMatchObject({ tone: 'loading' });
            const waitingRenders = renders;
            await act(async () => {
                actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ ...operation, operationId: 'unrelated',
                    revision: 2, state: 'succeeded', settledAt: 200 }] });
            });
            expect(renders).toBe(waitingRenders);
            expect(change.phase).toMatchObject({ tone: 'loading' });
            await act(async () => {
                if (state === 'succeeded') storage.getState().applyMachines([{ ...machine, metadataVersion: 2, daemonStateVersion: 2,
                    metadata: { ...machine.metadata, agentIsolation: { enabled: target !== 'daemon',
                        ...(target === 'member' ? { memberProvisioning: 'linuxUsersV1' } : {}) } },
                    daemonState: { status: 'running', agentIsolation: target === 'daemon' ? { kind: 'disabled' }
                        : { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } } } as typeof base],
                true, { sourceServerId: serverId });
                actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ ...operation, revision: 2, state, settledAt: 200,
                    ...(state === 'failed' ? { error: { errorCode: 'native_effect_failed', error: 'Native setup is unavailable', details: { kind: 'machineSetup',
                        failure: { kind: 'native_effect_failed', reason: 'required_fact_unavailable', requiredFact: 'commandExecutable',
                            remedy: 'Install the acl package on this Machine, then try again.' } } } } : {}) }] });
            });
            if (state === 'failed') expect(change.phase).toMatchObject({ kind: 'settled', tone: 'error',
                message: 'Install the acl package on this Machine, then try again.' });
            else {
                expect(change.phase.kind).toBe('offer');
                expect(screen.findAllByTestId('machine-security-separate-users-result')).toHaveLength(0);
            }
            if (state === 'succeeded') {
                expect(guest.runAs).toBe(target);
                expect(guest.isolation?.kind).toBe(target === 'daemon' ? 'disabled' : 'effective');
            }
            expect(requests).toBe(2); // One review and one Apply; pushed settlement never reads or retries.
        } finally { await screen.unmount(); }
    });

    it.each([
        { target: 'daemon' as const, input: { enabled: false }, memberProvisioning: undefined, docker: 0 },
        { target: 'sharedAgent' as const, input: { enabled: true }, memberProvisioning: undefined, docker: 1 },
    ])('previews and applies $target, showing restarting Sessions and the after-state before the confirm', async ({ target, input, memberProvisioning, docker }) => {
        const calls: Array<{ actionId: string; input: unknown }> = [];
        const preview: MachineAgentIsolationPreviewResultV1 = { kind: 'ready',
            policy: { enabled: true, memberProvisioning: 'linuxUsersV1' }, metadataVersion: 4,
            status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' },
            plan: { roots: [], ancestorAcls: [], sessionsToReplace: 2, requiresAdmin: true, planDigest: 'change-1',
                ...(target === 'daemon' ? { retirement: [
          { stepId: 'managed', kind: 'file', target: '/etc/sudoers.d/happier-managed', observation: 'present', action: 'remove' },
          { stepId: 'edited', kind: 'file', target: '/etc/sudoers.d/happier-edited', observation: 'unknown', action: 'retain',
            reasonCode: 'native_check_unavailable', remedy: 'Ask an administrator to inspect the edited rule.' },
          { stepId: 'absent', kind: 'file', target: '/etc/sudoers.d/happier-absent', observation: 'absent', action: 'none' },
        ] } as const : {}) } };
        // The native Machine transport is the boundary; the Actions, the hook and the step stay real.
        const executor = createReviewedActionExecutor({ presentUserActionConfirmation: async () => true,
            machineAgentIsolationAction: async ({ actionId, input }) => {
                calls.push({ actionId, input });
                if (actionId === 'machines.agentIsolation.preview') return preview;
                return { kind: 'accepted', operationId: 'change', metadataVersion: 5, status: { kind: 'disabled' } };
            } });
        const execute = createFrontDoorActionExecute(executor);
        let change!: ReturnType<typeof useSeparateUsersChange>;
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            change = useSeparateUsersChange({ machine: 'vps-1', guestExecution, target });
            return <SeparateUsersChangeStep change={change} machine="vps-1" testID="machine-security-separate-users" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await act(async () => { await change.review(); });
            await vi.waitFor(() => expect(screen.findAllByTestId('machine-security-separate-users-confirm').length).toBeGreaterThan(0));
            expect(calls).toEqual([{ actionId: 'machines.agentIsolation.preview', input: expect.objectContaining(input) }]);
            expect((calls[0]!.input as { memberProvisioning?: string }).memberProvisioning).toBe(memberProvisioning);
            expect(screen.findAllByTestId('action-operation-isolation-sessions').length).toBeGreaterThan(0);
            expect(screen.findAllByTestId('action-operation-isolation-after').length).toBeGreaterThan(0);
            expect(screen.findAllByTestId('action-operation-isolation-docker').length > 0).toBe(docker > 0);
            if (target === 'daemon') {
                const text = screen.getTextContent();
                expect(text).toContain('/etc/sudoers.d/happier-managed');
                expect(text).toContain('/etc/sudoers.d/happier-edited');
                expect(text).toContain('Ask an administrator to inspect the edited rule.');
                expect(text).not.toContain('/etc/sudoers.d/happier-absent');
            }
            await screen.pressByTestIdAsync('machine-security-separate-users-confirm');
            await vi.waitFor(() => expect(calls).toHaveLength(2));
            expect(calls[1]).toEqual({ actionId: 'machines.agentIsolation.set',
                input: expect.objectContaining({ ...input, expectedPlanDigest: 'change-1', expectedMetadataVersion: 4 }) });
            expect((calls[1]!.input as { memberProvisioning?: string }).memberProvisioning).toBe(memberProvisioning);
            await vi.waitFor(() => expect(screen.getTextContent())
                .toContain(t('machineDetailPage.security.admin.agentsRunAsChanging', { machine: 'vps-1' })));
        } finally { await screen.unmount(); }
    });
});

describe('Sharing leads to the one review of how agents run', () => {
    it('opens the Machine\u2019s Security tab instead of reviewing in the share sheet', async () => {
        router.push.mockReset();
        const execute = createFrontDoorActionExecute(createReviewedActionExecutor({ machineAgentIsolationAction: async () => {
            throw new Error('Sharing must not preview');
        } }));
        function Surface() {
            const guestExecution = useMachineGuestExecution({ machineId: 'machine-1', scope: { serverId: 'home', accountId: 'owner' },
                canManage: true, execute });
            return <MachineSeparateUsersOffer machine="Devbox" guestExecution={guestExecution} idPrefix="" />;
        }
        const screen = await renderScreen(<Surface />);
        try {
            await screen.pressByTestIdAsync('machine-share-separate-users-turn-on');
            expect(router.push).toHaveBeenCalledTimes(1);
            const href = String(router.push.mock.calls[0]![0]);
            expect(href).toContain('/machine-1');
            expect(href).toContain('tab=security');
            expect(screen.findAllByTestId('machine-share-separate-users-review')).toHaveLength(0);
        } finally { await screen.unmount(); }
    });
});
