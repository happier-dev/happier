import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import * as React from 'react';
import type { MachinePoolPrivateViewV1 } from '@happier-dev/protocol/machines/pools/v1';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createMachineFixture, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { getStorage } from '@/sync/domains/state/storage';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { resetMachinePoolSyncRuntimeForTests } from './machinePoolSyncRuntime';
import { useMachinePoolProjections, type MachinePoolProjectionScope } from './useMachinePoolProjections';

await import('@/sync/ops/actions/defaultActionExecutor');

const initialStorageState = getStorage().getState();

function poolWire(memberMachineIds: readonly string[], revision: number): MachinePoolPrivateViewV1 {
    return {
        pool: {
            id: '00000000-0000-4000-8000-000000000010',
            name: { kind: 'available', label: { content: { t: 'plain', v: 'Builders' }, recipientEnvelope: null } },
            description: null,
            revision,
            createdAt: 1,
            updatedAt: revision,
            members: memberMachineIds.map((machineId) => ({
                machineId,
                priorityTier: 0,
                enabled: true,
                state: 'connected' as const,
            })),
        },
        availability: { state: 'known', connectedCount: memberMachineIds.length, enabledCount: memberMachineIds.length },
    };
}

describe('W3-10 useMachinePoolProjections canonical revision key & pool-member activity gating', () => {
    let serverId = '';
    let listRequests = 0;
    let poolMemberIds: readonly string[];

    beforeEach(async () => {
        resetMachinePoolSyncRuntimeForTests();
        retireActiveServerAccountScopeLifetime();
        resetServerFeaturesClientForTests();
        invalidateAccountEncryptionModeCache();
        getStorage().setState(initialStorageState, true);
        serverId = (await upsertAndActivateServer({ serverUrl: 'https://pool-w3-10.test', name: 'Pool W3-10' })).id;
        listRequests = 0;
        poolMemberIds = ['pool-member-1'];
        getStorage().getState().activateProfileScope({ serverId, accountId: 'account-w3-10' });
        getStorage().setState({ machinePoolListByServerId: {}, machinePoolListStatusByServerId: {} });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: createAccountTokenForTests('account-w3-10') });
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({
            features: { machines: { enabled: true, pools: { enabled: true } } },
            capabilities: {},
        })));
        await getServerFeaturesSnapshot({ serverId, force: true });
        setRuntimeFetch(async (url) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/v1/auth/ping') return Response.json({ ok: true });
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (pathname === '/v1/account/encryption/currentness') {
                return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 0 });
            if (pathname === '/v1/machines/pools/list') {
                listRequests += 1;
                return Response.json({ pools: [poolWire(poolMemberIds, listRequests)] });
            }
            throw new Error(`Unexpected request: ${pathname}`);
        });
    });

    it('does not reclassify unchanged Pool members on local or foreign content pushes', async () => {
        const store = getStorage();
        const local = { sourceServerId: serverId, sourceAccountId: 'account-w3-10' };
        const foreign = { sourceServerId: 'pool-lifecycle-other-home', sourceAccountId: 'other' };
        const machines = Array.from({ length: 128 }, (_, index) =>
            createMachineFixture({ id: `pool-member-${index}`, activeAt: Date.now() }));
        poolMemberIds = machines.map(machine => machine.id);
        store.getState().applyMachines(machines, true, local);
        store.getState().markMachineListSettled(serverId);
        store.getState().applyMachines([machines[0]!], true, foreign);
        store.getState().markMachineListSettled(foreign.sourceServerId);
        const scopes: readonly MachinePoolProjectionScope[] = [{ serverId, machines: [] }];
        function Consumer() {
            useMachinePoolProjections(scopes);
            return null;
        }
        const screen = await renderScreen(React.createElement(Consumer));
        let mounted = true;
        try {
            await vi.waitFor(() => expect(store.getState().machinePoolListByServerId[serverId]?.[0]?.pool.members).toHaveLength(128));
            await flushHookEffects();
            const activity = vi.spyOn(await import('@/sync/domains/machines/machineActivity'), 'readMachineActivity');
            const rename = async (scope: typeof local, displayName: string) => {
                activity.mockClear();
                await act(async () => {
                    const row = store.getState().machineRecordsByServerId[scope.sourceServerId]![machines[0]!.id]!;
                    store.getState().applyMachines([{ ...row, metadataVersion: row.metadataVersion + 1,
                        metadata: { ...row.metadata!, displayName } }], false, scope);
                });
                return activity.mock.calls.filter(([row]) => 'seq' in row).length;
            };
            const localVisits = await rename(local, 'Observed Pool member');
            const foreignVisits = await rename(foreign, 'Observed foreign member');
            const requestsAfterRename = listRequests;
            await screen.unmount();
            mounted = false;
            // Repeat the same store publication without a Pool consumer to account for ingress work.
            const localIngress = await rename(local, 'Unobserved Pool member');
            const foreignIngress = await rename(foreign, 'Unobserved foreign member');
            expect({ local: localVisits - localIngress, foreign: foreignVisits - foreignIngress }).toEqual({ local: 1, foreign: 0 });
            expect(listRequests).toBe(requestsAfterRename);
        } finally { if (mounted) await screen.unmount(); }
    });

    afterEach(() => {
        standardCleanup();
        resetMachinePoolSyncRuntimeForTests();
        retireActiveServerAccountScopeLifetime();
        resetRuntimeFetch();
        resetServerFeaturesClientForTests();
        invalidateAccountEncryptionModeCache();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        getStorage().setState(initialStorageState, true);
    });

    it('does not re-read Pool rows when a Machine outside the hydrated membership is added or removed', async () => {
        const member = createMachineFixture({ id: 'pool-member-1', active: true, activeAt: Date.now() });
        const outsider = createMachineFixture({ id: 'non-pool-1', active: false });
        getStorage().getState().applyMachines([member], true, { sourceServerId: serverId });
        const scopes: readonly MachinePoolProjectionScope[] = [{ serverId, machines: [] }];
        function Consumer() {
            useMachinePoolProjections(scopes);
            return null;
        }
        await renderScreen(React.createElement(Consumer));
        await vi.waitFor(() => {
            expect(listRequests).toBe(1);
            expect(getStorage().getState().machinePoolListStatusByServerId[serverId]).toBe('idle');
        });

        await act(async () => {
            getStorage().getState().applyMachines([member, outsider], true, { sourceServerId: serverId });
            await flushHookEffects();
        });
        expect(listRequests).toBe(1);
        await act(async () => {
            getStorage().getState().applyMachines([member], true, { sourceServerId: serverId });
            await flushHookEffects();
        });
        expect(listRequests).toBe(1);

        await act(async () => {
            getStorage().getState().applyMachines([], true, { sourceServerId: serverId });
            await flushHookEffects();
        });
        await vi.waitFor(() => expect(listRequests).toBe(2));
    });

    it('triggers 0 spurious invalidations when an empty-machines caller mounts alongside a populated caller, and 0 refetches when a non-pool machine flips active', async () => {
        const poolMember = createMachineFixture({ id: 'pool-member-1', active: true, activeAt: Date.now() });
        const unrelated = createMachineFixture({ id: 'non-pool-1', active: true, activeAt: Date.now() });
        getStorage().getState().applyMachines([poolMember, unrelated], true, { sourceServerId: serverId });

        function Consumer(props: Readonly<{ scopes: readonly MachinePoolProjectionScope[] }>) {
            useMachinePoolProjections(props.scopes);
            return null;
        }

        const populatedScopes: readonly MachinePoolProjectionScope[] = [{ serverId, machines: [poolMember, unrelated] }];
        const emptyScopes: readonly MachinePoolProjectionScope[] = [{ serverId, machines: [] }];

        let setShowEmpty!: React.Dispatch<React.SetStateAction<boolean>>;
        function Harness() {
            const [showEmpty, _setShowEmpty] = React.useState(false);
            setShowEmpty = _setShowEmpty;
            return React.createElement(
                React.Fragment,
                null,
                React.createElement(Consumer, { key: 'populated', scopes: populatedScopes }),
                showEmpty ? React.createElement(Consumer, { key: 'empty', scopes: emptyScopes }) : null,
            );
        }

        await renderScreen(React.createElement(Harness));
        await vi.waitFor(() => {
            expect(listRequests).toBe(1);
            expect(getStorage().getState().machinePoolListStatusByServerId[serverId]).toBe('idle');
        });
        await act(async () => {
            await flushHookEffects();
        });
        expect(listRequests).toBe(1);

        // Mount a second caller passing machines: [] for the exact same serverId while the first stays mounted.
        await act(async () => {
            setShowEmpty(true);
            await flushHookEffects();
        });
        expect(listRequests).toBe(1);

        // Flip active on the unrelated non-pool machine -> 0 refetches.
        await act(async () => {
            getStorage().getState().applyMachines([
                { ...unrelated, active: false, activeAt: Date.now() + 1_000 },
            ], false, { sourceServerId: serverId });
            await flushHookEffects();
        });
        expect(listRequests).toBe(1);

        // Real-change control: flip active on the pool member -> 1 refetch.
        await act(async () => {
            getStorage().getState().applyMachines([
                { ...poolMember, active: false, activeAt: Date.now() + 2_000 },
            ], false, { sourceServerId: serverId });
            await flushHookEffects();
        });
        await vi.waitFor(() => expect(listRequests).toBe(2));
    });

    it('does not reissue /v1/machines/pools/list when cold Machine inventory hydrates while list #1 is in flight, but still reissues when an already-present Machine is revoked in flight', async () => {
        const pendingResponses: Array<(response: Response) => void> = [];
        setRuntimeFetch(async (url) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/v1/auth/ping') return Response.json({ ok: true });
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (pathname === '/v1/account/encryption/currentness') {
                return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 0 });
            if (pathname === '/v1/machines/pools/list') {
                listRequests += 1;
                return await new Promise<Response>((resolve) => pendingResponses.push(resolve));
            }
            throw new Error(`Unexpected request: ${pathname}`);
        });

        const scopes: readonly MachinePoolProjectionScope[] = [{ serverId, machines: [] }];
        function Consumer() {
            useMachinePoolProjections(scopes);
            return null;
        }

        // (a) Cold hydration: mount with empty local Machine inventory (0 -> [m1]) while list #1 is in flight.
        const m1 = createMachineFixture({ id: 'pool-member-1', active: true, activeAt: Date.now() });
        const coldScreen = await renderScreen(React.createElement(Consumer));
        try {
            await vi.waitFor(() => expect(pendingResponses).toHaveLength(1), { timeout: 15_000 });
            expect(listRequests).toBe(1);

            await act(async () => {
                getStorage().getState().applyMachines([m1], true, { sourceServerId: serverId });
                await flushHookEffects();
            });

            pendingResponses[0]?.(Response.json({ pools: [poolWire(['pool-member-1'], 1)] }));
            await vi.waitFor(() => {
                expect(getStorage().getState().machinePoolListStatusByServerId[serverId]).toBe('idle');
            });
            await act(async () => {
                await flushHookEffects();
            });
            await new Promise((resolve) => setTimeout(resolve, 25));
            expect(listRequests).toBe(1);
            expect(pendingResponses).toHaveLength(1);
        } finally {
            await coldScreen.unmount();
        }

        // (b) Real-change control: revoking an already-present Machine (m1) while list #1 is in flight STILL issues 2 requests.
        resetMachinePoolSyncRuntimeForTests();
        getStorage().setState({ machinePoolListByServerId: {}, machinePoolListStatusByServerId: {} });
        listRequests = 0;
        pendingResponses.length = 0;

        const revokeScreen = await renderScreen(React.createElement(Consumer));
        try {
            await vi.waitFor(() => expect(pendingResponses).toHaveLength(1), { timeout: 15_000 });
            expect(listRequests).toBe(1);

            await act(async () => {
                getStorage().getState().applyMachines([{ ...m1, revokedAt: Date.now() }], true, { sourceServerId: serverId });
                await flushHookEffects();
            });

            pendingResponses[0]?.(Response.json({ pools: [poolWire(['pool-member-1'], 1)] }));
            await vi.waitFor(() => expect(pendingResponses).toHaveLength(2));
            pendingResponses[1]?.(Response.json({ pools: [poolWire(['pool-member-1'], 2)] }));
            await vi.waitFor(() => {
                expect(getStorage().getState().machinePoolListStatusByServerId[serverId]).toBe('idle');
            });
            expect(listRequests).toBe(2);
        } finally {
            await revokeScreen.unmount();
        }
    });
});
