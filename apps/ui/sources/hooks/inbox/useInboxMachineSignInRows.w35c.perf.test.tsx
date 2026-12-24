import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { buildInboxMachineSignInItems } from '@/components/inbox/inboxItems';
import * as managedMachineInventory from '@/components/settings/machines/managed/useManagedMachineInventory';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import {
    captureActiveServerAccountScopeLifetime,
    retireActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { useInboxMachineSignInRows } from './useInboxModel';

installApprovalCommonModuleMocks();

afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
    vi.restoreAllMocks();
});

function createManagedMachine(homeId: string, id: string, name: string, custodianAccountId = 'owner') {
    return ManagedMachineV1Schema.parse({
        id,
        homeId,
        custodianAccountId,
        ...(custodianAccountId !== 'owner' ? { enrollmentAccountId: 'owner' } : {}),
        launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name, choices: {} },
        resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: `vm-${id}` } },
        allocation: 'bound',
        creationState: 'active',
        desired: 'start',
        desiredWhen: 'now',
        intentRevision: 1,
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false,
    });
}

describe('W35-C useInboxMachineSignInRows subscription & render cost contract', () => {
    it('opens 1 shared inventory subscription (not N) and settles N sign-in names in 1 batched update with memoized key', async () => {
        const homeId = 'srv_w35c_signin_batch';
        const machineCount = 12;
        const machines = Array.from({ length: machineCount }, (_, idx) =>
            createManagedMachine(homeId, `managed-${idx}`, `Build Box ${idx}`),
        );
        const listRequests: number[] = [];
        const getRequests: unknown[] = [];

        const homes = await serveAccountHomes({
            homes: [{ key: 'a', serverUrl: 'https://w35c-signin-batch.test', serverIdentityId: homeId, accountId: 'owner' }],
            route: request => {
                if (request.path === '/v1/machines/managed/actions/list') {
                    listRequests.push(Date.now());
                    return Response.json({ machines });
                }
                if (request.path === '/v1/machines/managed/actions/get') {
                    const body = (request.body ?? {}) as { managedId?: string };
                    getRequests.push(body);
                    const found = machines.find(m => m.id === body.managedId);
                    return found ? Response.json(found) : new Response(null, { status: 404 });
                }
                return undefined;
            },
        });
        const serverId = homes.homes.a!.id;
        const lifetime = captureActiveServerAccountScopeLifetime();
        expect(lifetime).not.toBeNull();

        const items = buildInboxMachineSignInItems(
            { serverId, accountId: 'owner' },
            machines.map((machine, idx) => ({
                homeId,
                managedId: machine.id,
                requesterAccountId: 'owner',
                operationId: `op-${idx}`,
                taskId: `task-${idx}`,
                promptKind: 'auth.approveRemoteProvisioning',
                state: 'pending',
            })),
        );

        const retainSpy = vi.spyOn(managedMachineInventory, 'retainManagedMachineInventory');
        let renderCount = 0;

        const hook = await renderHook(
            ({ tick }: { tick: number }) => {
                void tick;
                renderCount += 1;
                return useInboxMachineSignInRows(items, lifetime);
            },
            { initialProps: { tick: 0 } },
        );

        try {
            await waitForHomeGovernance(() => {
                const rows = hook.getCurrent();
                expect(rows).toHaveLength(machineCount);
                expect(rows.every((row, idx) => row.name === `Build Box ${idx}`)).toBe(true);
            });

            const settleRenders = renderCount;
            const settleRetainCalls = retainSpy.mock.calls.length;
            const settledRowsRef = hook.getCurrent();

            // Unrelated parent re-renders must NOT serialize the sign-ins or re-subscribe or break row identity.
            const stringifySpy = vi.spyOn(JSON, 'stringify');
            await hook.rerender({ tick: 1 });
            await hook.rerender({ tick: 2 });
            await hook.rerender({ tick: 3 });
            const stringifyCallsOnUnrelatedRerenders = stringifySpy.mock.results
                .filter(({ value }) => typeof value === 'string' && value.includes('managed-')).length;

            // eslint-disable-next-line no-console
            console.log('[W35-C inbox sign-in metrics]', JSON.stringify({
                machineCount,
                settleRetainCalls,
                settleRenders,
                listRequests: listRequests.length,
                getRequests: getRequests.length,
                stringifyCallsOnUnrelatedRerenders,
            }));

            expect(hook.getCurrent()).toBe(settledRowsRef);
            expect(settleRetainCalls).toBe(1);
            expect(getRequests).toHaveLength(0);
            expect(settleRenders).toBeLessThanOrEqual(3);
            expect(stringifyCallsOnUnrelatedRerenders).toBe(0);
        } finally {
            await hook.unmount();
            await homes.dispose();
        }
    });

    it('still resolves a guest sign-in machine outside the shared inventory via exact addressed read and cleans up', async () => {
        const homeId = 'srv_w35c_signin_guest';
        const ownMachine = createManagedMachine(homeId, 'own-box', 'Own Box');
        const guestMachine = createManagedMachine(homeId, 'guest-box', 'Guest Box', 'other-account');
        const exactGetIds: string[] = [];

        const homes = await serveAccountHomes({
            homes: [{ key: 'a', serverUrl: 'https://w35c-signin-guest.test', serverIdentityId: homeId, accountId: 'owner' }],
            route: request => {
                if (request.path === '/v1/machines/managed/actions/list') {
                    return Response.json({ machines: [ownMachine] });
                }
                if (request.path === '/v1/machines/managed/actions/get') {
                    const body = (request.body ?? {}) as { managedId?: string };
                    if (body.managedId) exactGetIds.push(body.managedId);
                    return body.managedId === guestMachine.id
                        ? Response.json(guestMachine)
                        : new Response(null, { status: 404 });
                }
                return undefined;
            },
        });
        const serverId = homes.homes.a!.id;
        const lifetime = captureActiveServerAccountScopeLifetime();
        const items = buildInboxMachineSignInItems(
            { serverId, accountId: 'owner' },
            [ownMachine, guestMachine].map((machine, idx) => ({
                homeId,
                managedId: machine.id,
                requesterAccountId: 'owner',
                operationId: `op-${idx}`,
                taskId: `task-${idx}`,
                promptKind: 'auth.approveRemoteProvisioning',
                state: 'pending',
            })),
        );

        const retainSpy = vi.spyOn(managedMachineInventory, 'retainManagedMachineInventory');
        const hook = await renderHook(() => useInboxMachineSignInRows(items, lifetime));

        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().map(row => row.name)).toEqual(['Own Box', 'Guest Box']);
            });
            // Own box came from shared inventory; ONLY guest-box issued an exact get!
            expect(exactGetIds).toEqual(['guest-box']);
            // 1 shared subscription + 1 exact fallback for guest-box = 2 total (NOT 1 per own machine).
            expect(retainSpy).toHaveBeenCalledTimes(2);
        } finally {
            await hook.unmount();
            await homes.dispose();
        }
    });
});
