// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, ACCOUNT_TOKEN, changesResponse, jsonResponse, restoreTestAccount, syncRuntime, type SyncAccountChangeCatchUpHarness } from '../../accountChangeCatchUpTestFixture';
import { expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildMachineContentRootUpgradePathV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPendingMachineContentRootState } from '@/dev/testkit/fixtures/pendingMachineContentRoot';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

it.each(['published change', 'change published after a 0.2 sign-in was exchanged', 'request made while the App was closed',
    'change published before a 0.2 sign-in was exchanged', 'closed-App request read before a 0.2 sign-in was exchanged'] as const)('answers a waiting Machine from a %s', async source => {
    const live = source.includes('change published') || source === 'published change';
    const exchangedLater = source.includes('before a 0.2 sign-in');
    const exchanged = exchangedLater || source.includes('after a 0.2 sign-in');
    const homeId = 'srv_root_delivery_change';
    const machineId = 'waiting-machine';
    const recoverySecret = new Uint8Array(32).fill(251);
    const path = buildMachineContentRootUpgradePathV1(machineId);
    const state = await createPendingMachineContentRootState({ homeId, accountId: ACCOUNT_ID, machineId, recoverySecret });
    const calls: { method: string; op?: unknown }[] = [];
    let profileReads = 0;
    // The claims an issued sign-in carries: `sid` beside `sub`, never nested. A released 0.2 bearer has none.
    const issued = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'sign-in-change' });
    const secret = encodeBase64(recoverySecret, 'base64url');
    await restoreTestAccount({
        credentials: { token: exchanged ? ACCOUNT_TOKEN : issued, secret },
        accountMode: 'e2ee', serverIdentityId: homeId,
        runtimeRequest: (requested, init) => requested === '/v1/machines/read-batch'
            ? createMachineReadBatchResponseFixture(init?.body, () => null) : undefined,
        physicalRequest: (url, init) => {
            const { pathname, searchParams } = new URL(url);
            if (!live && pathname === '/v1/account/profile') {
                profileReads += 1;
                return Promise.resolve(jsonResponse({ id: ACCOUNT_ID,
                    ...(searchParams.get('includeRepairCandidates') === '1' ? { pendingMachineContentRootIds: [machineId] } : {}) }));
            }
            if (pathname !== path) return undefined;
            const method = init?.method ?? 'GET';
            calls.push({ method, ...(method === 'POST' ? { op: (JSON.parse(String(init?.body)) as { op?: unknown }).op } : {}) });
            return Promise.resolve(jsonResponse(method === 'POST' ? { phase: 'delivered' } : state));
        },
    });
    const exchangeSignIn = async () => {
        // The App swaps its 0.2 bearer in place during the first run after the upgrade.
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { serverUrl, serverId } = getActiveServerSnapshot();
        expect(await TokenStorage.commitHomeKeyChallengeRenewal(serverUrl, { serverId }, { token: ACCOUNT_TOKEN, secret }, issued)).toBe(true);
    };
    if (exchanged && !exchangedLater) await exchangeSignIn();
    // A fresh profile starts at the current cursor, so an earlier change is never replayed to it.
    if (live) {
        changesResponse.mockResolvedValueOnce({ changes: [{ cursor: 1, changedAt: 1, kind: 'machine', entityId: machineId,
            hint: { contentRootUpgradePhase: 'pending' } }], nextCursor: 1 });
        await (syncRuntime as unknown as SyncAccountChangeCatchUpHarness).resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
    }

    if (exchangedLater) {
        if (!live) await waitForHomeGovernance(() => expect(profileReads).toBeGreaterThan(0));
        // The Home refuses a 0.2 sign-in here, so the App must not spend the request on it.
        expect(calls).toEqual([]);
        await exchangeSignIn();
    }

    await waitForHomeGovernance(() => expect(calls).toEqual([{ method: 'GET' }, { method: 'POST', op: 'deliver' }]));
});
