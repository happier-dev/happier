import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildMachineContentRootUpgradePathV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { createPendingMachineContentRootState } from '@/dev/testkit/fixtures/pendingMachineContentRoot';
import { encodeBase64 } from '@/encryption/base64';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { ServerFetch } from '@/sync/http/client';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { deliverPendingMachineContentRoots } = await import('./deliverPendingMachineContentRoot');

const homeId = 'srv_machine_root_delivery';
const accountId = 'account-root-delivery';
const machineId = 'machine-root-delivery';

beforeEach(async () => { await homes.reset(); });
afterEach(async () => { await homes.reset(); });

it.each(['base64', 'base64url'] as const)('delivers the pending Machine root from a device-held %s recovery secret', async (encoding) => {
    // 0xFB bytes spell '-' and '_' in base64url, the characters a standard decoder drops.
    const recoverySecret = new Uint8Array(32).fill(251);
    const serverId = await homes.addHome({ name: 'Root Home', serverUrl: 'https://root-delivery.test', serverIdentityId: homeId, accountId });
    const state = await createPendingMachineContentRootState({ homeId, accountId, machineId, recoverySecret });
    const path = buildMachineContentRootUpgradePathV1(machineId);
    const deliveries: unknown[] = [];
    // The Home's HTTP route is the system boundary; preparation and sealing stay real.
    const request: ServerFetch = async (requested, init) => {
        if (requested !== path) return new Response(null, { status: 404 });
        if (init?.method === 'POST') {
            deliveries.push(JSON.parse(String(init.body)));
            return new Response(null, { status: 204 });
        }
        return Response.json(state);
    };

    await deliverPendingMachineContentRoots({
        credentials: {
            token: createAccountTokenForTests(accountId, { currentAccount: true, signInId: 'sign-in-root-delivery' }),
            secret: encodeBase64(recoverySecret, encoding),
        },
        serverId, accountId, generation: 1, request, machineIds: [machineId], isCurrent: () => true,
    });

    expect(deliveries).toEqual([expect.objectContaining({ op: 'deliver' })]);
});

it('gives nothing to a computer the Home made, listed and signed for itself', async () => {
    const recoverySecret = new Uint8Array(32).fill(251);
    const serverId = await homes.addHome({ name: 'Root Home', serverUrl: 'https://root-delivery.test', serverIdentityId: homeId, accountId });
    const state = await createPendingMachineContentRootState({ homeId, accountId, machineId, recoverySecret, madeByHome: true });
    const methods: string[] = [];
    await expect(deliverPendingMachineContentRoots({
        credentials: {
            token: createAccountTokenForTests(accountId, { currentAccount: true, signInId: 'sign-in-hostile-home' }),
            secret: encodeBase64(recoverySecret, 'base64url'),
        },
        serverId, accountId, generation: 1, machineIds: [machineId], isCurrent: () => true,
        request: async (_path, init) => { methods.push(init?.method ?? 'GET'); return Response.json(state); },
    })).rejects.toThrow('does not match this recovery key');
    expect(methods).toEqual(['GET']);
});

it('reports a pending request this recovery key cannot answer', async () => {
    const serverId = await homes.addHome({ name: 'Root Home', serverUrl: 'https://root-delivery.test', serverIdentityId: homeId, accountId });
    const state = await createPendingMachineContentRootState({ homeId, accountId, machineId, recoverySecret: new Uint8Array(32).fill(251) });
    await expect(deliverPendingMachineContentRoots({
        credentials: {
            token: createAccountTokenForTests(accountId, { currentAccount: true, signInId: 'sign-in-other-key' }),
            secret: encodeBase64(new Uint8Array(32).fill(19), 'base64url'),
        },
        serverId, accountId, generation: 1, request: async () => Response.json(state), machineIds: [machineId], isCurrent: () => true,
    })).rejects.toThrow('does not match this recovery key');
});
