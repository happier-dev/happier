import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import {
    DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
} from '@happier-dev/protocol/providers/connections/connectionRowsV1';

installSettingsViewCommonModuleMocks({ storage: 'real' });
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { useMachineRemoval } = await import('./useMachineRemoval');
const { t } = await import('@/text');

afterEach(async () => {
    standardCleanup();
    await account.reset();
});

describe('useMachineRemoval', () => {
    it('does not fetch the provider catalog while the machine is active, then fetches reactively once revoked', async () => {
        const activeMachine = createMachineFixture({
            id: 'machine-active-1',
            isShared: false,
            active: true,
            revokedAt: null,
        });
        const scope = await account.restore({
            currentAccount: true,
            catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            machines: [activeMachine],
        });

        let providerCatalogRequests = 0;
        account.home.answer(scope.serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: () => {
                providerCatalogRequests += 1;
                return {
                    body: {
                        status: 'present',
                        revision: 1,
                        content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 },
                    },
                };
            },
        });

        let currentMachine = activeMachine;
        const hook = await renderHook(() =>
            useMachineRemoval({ machine: currentMachine, serverId: scope.serverId }),
        );

        try {
            // Active machine: zero provider-connections fetch demand.
            await hook.rerender();
            expect(providerCatalogRequests).toBe(0);
            expect(hook.getCurrent().disabled).toBe(false);
            expect(hook.getCurrent().consequence).toBe(t('machine.actions.removeMachineConfirmBody'));

            // Transition to revoked: provider catalog observation enables reactively and settles.
            currentMachine = { ...activeMachine, revokedAt: Date.now() };
            await hook.rerender();
            await vi.waitFor(() => {
                expect(providerCatalogRequests).toBe(1);
                expect(hook.getCurrent().disabled).toBe(true);
            });
            expect(hook.getCurrent().consequence).toBe(t('machine.actions.removeMachineAlreadyRemoved'));
        } finally {
            await hook.unmount();
        }
    });

    it('fetches the provider catalog when mounted for an already-revoked machine', async () => {
        const revokedMachine = createMachineFixture({
            id: 'machine-revoked-1',
            isShared: false,
            active: false,
            revokedAt: Date.now() - 10_000,
        });
        const scope = await account.restore({
            currentAccount: true,
            catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            machines: [revokedMachine],
        });

        let providerCatalogRequests = 0;
        account.home.answer(scope.serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: () => {
                providerCatalogRequests += 1;
                return {
                    body: {
                        status: 'present',
                        revision: 1,
                        content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 },
                    },
                };
            },
        });

        const hook = await renderHook(() =>
            useMachineRemoval({ machine: revokedMachine, serverId: scope.serverId }),
        );

        try {
            await vi.waitFor(() => {
                expect(providerCatalogRequests).toBe(1);
                expect(hook.getCurrent().disabled).toBe(true);
            });
            expect(hook.getCurrent().consequence).toBe(t('machine.actions.removeMachineAlreadyRemoved'));
        } finally {
            await hook.unmount();
        }
    });
});
