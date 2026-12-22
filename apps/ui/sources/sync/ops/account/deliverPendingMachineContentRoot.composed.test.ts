// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, changesResponse, jsonResponse, restoreTestAccount, syncRuntime, type SyncAccountChangeCatchUpHarness } from '../../accountChangeCatchUpTestFixture';
import { expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildMachineContentRootUpgradePathV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPendingMachineContentRootState } from '@/dev/testkit/fixtures/pendingMachineContentRoot';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

it('answers a waiting Machine from the Account change the Home publishes', async () => {
    const homeId = 'srv_root_delivery_change';
    const machineId = 'waiting-machine';
    const recoverySecret = new Uint8Array(32).fill(251);
    const path = buildMachineContentRootUpgradePathV1(machineId);
    const state = await createPendingMachineContentRootState({ homeId, accountId: ACCOUNT_ID, machineId, recoverySecret });
    const calls: { method: string; op?: unknown }[] = [];
    await restoreTestAccount({
        // The claims an issued sign-in carries: `sid` beside `sub`, never nested.
        credentials: { token: createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'sign-in-change' }),
            secret: encodeBase64(recoverySecret, 'base64url') },
        accountMode: 'e2ee', serverIdentityId: homeId,
        runtimeRequest: (requested, init) => requested === '/v1/machines/read-batch'
            ? createMachineReadBatchResponseFixture(init?.body, () => null) : undefined,
        physicalRequest: (url, init) => {
            if (new URL(url).pathname !== path) return undefined;
            const method = init?.method ?? 'GET';
            calls.push({ method, ...(method === 'POST' ? { op: (JSON.parse(String(init?.body)) as { op?: unknown }).op } : {}) });
            return Promise.resolve(jsonResponse(method === 'POST' ? { phase: 'delivered' } : state));
        },
    });
    changesResponse.mockResolvedValueOnce({ changes: [{ cursor: 1, changedAt: 1, kind: 'machine', entityId: machineId,
        hint: { contentRootUpgradePhase: 'pending' } }], nextCursor: 1 });

    await (syncRuntime as unknown as SyncAccountChangeCatchUpHarness).resumeViaChanges({ accountId: ACCOUNT_ID });

    await waitForHomeGovernance(() => expect(calls).toEqual([{ method: 'GET' }, { method: 'POST', op: 'deliver' }]));
});
