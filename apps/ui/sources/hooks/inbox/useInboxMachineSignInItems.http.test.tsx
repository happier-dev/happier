import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { useInboxMachineSignInRead } = await import('./useInboxMachineSignInItems');

afterEach(async () => {
    standardCleanup();
    await home.reset();
});

describe('Inbox sign-in occurrence HTTP read', () => {
    it('shows the pending sign-in with no load warning when Home adds an occurrence field', async () => {
        const serverId = 'srv_inbox_sign_in_home';
        const serverUrl = 'https://inbox-sign-in.example.test';
        const accountId = 'account-a';
        await home.addHome({ name: 'Inbox Home', serverUrl, serverIdentityId: serverId, accountId });
        const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: serverId, accountId,
            request: async (input, init) => await home.request(input, init) ?? null });
        try {
            home.answer(serverId, MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1, { body: {
                occurrences: [{ homeId: serverId, requesterAccountId: accountId, managedId: 'machine-1',
                    operationId: 'operation-1', taskId: 'sign-in-task', promptKind: 'auth.approveRemoteProvisioning',
                    state: 'pending', newPresentation: true }],
            } });
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
            const binding = captureActiveServerAccountScopeLifetime();
            expect(binding).not.toBeNull();
            const hook = await renderHook(() => useInboxMachineSignInRead(binding));
            try {
                await vi.waitFor(() => {
                    expect(hook.getCurrent()).toMatchObject({
                        phase: 'current',
                        items: [{ type: 'confirm_machine_sign_in', openTarget: { taskId: 'sign-in-task' } }],
                    });
                    expect(hook.getCurrent().retry).toBeUndefined();
                });
            } finally { await hook.unmount(); }
        } finally { await connection.dispose(); }
    });
});
