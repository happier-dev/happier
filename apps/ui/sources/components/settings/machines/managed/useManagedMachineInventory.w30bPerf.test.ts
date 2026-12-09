import { afterEach, describe, expect, it, vi } from 'vitest';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import * as managedMachineResource from './managedMachineResource';
import {
    useAdmittedManagedMachineAbsentEnrolledIds,
    useManagedMachineInventory,
} from './useManagedMachineInventory';

installApprovalCommonModuleMocks();

afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
    vi.restoreAllMocks();
});

describe('W30-B Managed Machine inventory Pass 3 cost contract', () => {
    it('computes absentEnrolledIdsKey once per inventory update across M mounted consumers instead of O(M * N) scans', async () => {
        const homeId = 'srv_w30b_absent_cache';
        const machineCount = 40;
        const machines = Array.from({ length: machineCount }, (_, idx) => ManagedMachineV1Schema.parse({
            id: `managed-${idx}`,
            homeId,
            custodianAccountId: 'owner',
            enrolledMachineId: `enrolled-${idx}`,
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: `Box ${idx}`, choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: `vm-${idx}` } },
            allocation: idx % 10 === 0 ? 'confirmed-absent' : 'bound',
            creationState: 'active',
            desired: 'start',
            desiredWhen: 'now',
            intentRevision: 1,
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false,
        }));

        const homes = await serveAccountHomes({
            homes: [{ key: 'a', serverUrl: 'https://w30b-absent-cache.test', serverIdentityId: homeId, accountId: 'owner' }],
            route: request => {
                if (request.path === '/v1/machines/managed/actions/list') return Response.json({ machines });
                return undefined;
            },
        });
        const serverId = homes.homes.a!.id;
        const absentSpy = vi.spyOn(managedMachineResource, 'isManagedMachineResourceAbsent');

        const fleet = await renderHook(() => useManagedMachineInventory([serverId], undefined, undefined, true));
        const consumers: Array<Awaited<ReturnType<typeof renderHook<ReadonlySet<string>>>>> = [];
        try {
            await waitForHomeGovernance(() => expect(fleet.getCurrent().entries[serverId]?.status).toBe('ready'));
            absentSpy.mockClear();

            // Mount 10 concurrent consumers reading absent enrolled IDs from the already-admitted inventory.
            for (let i = 0; i < 10; i += 1) {
                consumers.push(await renderHook(() => {
                    const { binding } = useServerCredentialAccountScopeBinding(serverId);
                    return useAdmittedManagedMachineAbsentEnrolledIds(serverId, binding);
                }));
            }

            expect([...consumers[0]!.getCurrent()].sort()).toEqual(['enrolled-0', 'enrolled-10', 'enrolled-20', 'enrolled-30']);
            // Cached on the reader per machines array identity: 10 consumers reading 40 machines must scan <= 40 rows (1 pass), not >= 400 rows (10+ passes).
            expect(absentSpy.mock.calls.length).toBeLessThanOrEqual(machineCount);
        } finally {
            for (const c of consumers) await c.unmount();
            await fleet.unmount();
            await homes.dispose();
        }
    });
});
