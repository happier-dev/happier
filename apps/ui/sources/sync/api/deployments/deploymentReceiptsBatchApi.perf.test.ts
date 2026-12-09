import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { readDeploymentReceiptsBatch } = await import('./deploymentReceiptsBatchApi');

function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;
let serverId: string;

beforeEach(async () => {
    installHomeGovernanceBoundaries(homes);
    await homes.reset();
    serverId = await homes.addHome({
        name: 'Deployment receipts fallback perf',
        serverUrl: 'https://deployment-receipts-perf.test',
        serverIdentityId: 'srv_deployment_receipts_perf',
        accountId: 'owner',
        currentAccount: true,
        active: false,
    });
    account = await captureLazyActionAccountContext(serverId);
});

afterEach(async () => {
    account?.dispose();
    account = null;
    await homes.reset();
});

function requireAccount() {
    if (!account) throw new Error('Expected captured Account');
    return account;
}

describe('readDeploymentReceiptsBatch 404 fallback bounded-concurrency cost contract (W34-K)', () => {
    it('fetches 12 fallback environments with bounded concurrency instead of serial N*RTT and preserves environment order', async () => {
        const baseReceipt = createDeploymentReceiptDetailV1().deployment;
        const environmentIds = Array.from({ length: 12 }, (_, index) => `env-${index}`);

        homes.answer(serverId, `POST ${DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1}`, {
            status: 404,
            body: { message: 'Not Found', error: 'Not Found', statusCode: 404 },
        });

        let inFlight = 0;
        let peakInFlight = 0;
        const gates = Array.from({ length: environmentIds.length }, () => createDeferred<void>());
        let batchReleased = false;

        for (const [index, environmentId] of environmentIds.entries()) {
            const receipt = { ...baseReceipt, id: `dep-${index}`, environmentId };
            homes.answer(serverId, `GET /v1/deployments/environments/${environmentId}/deployments`, {
                select: async () => {
                    inFlight += 1;
                    peakInFlight = Math.max(peakInFlight, inFlight);
                    if (inFlight >= 6 && !batchReleased) {
                        batchReleased = true;
                        for (const gate of gates) gate.resolve();
                    } else {
                        setTimeout(() => gates[index]?.resolve(), 15);
                    }
                    await gates[index]!.promise;
                    inFlight -= 1;
                    return { body: { ok: true, items: [receipt], nextCursor: null } };
                },
            });
        }

        const result = await readDeploymentReceiptsBatch({
            account: requireAccount(),
            environmentIds,
            limitPerEnvironment: 3,
        });

        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        expect(result.results.map((entry) => entry.environmentId)).toEqual(environmentIds);
        // Cost contract: bounded parallel fallback (concurrency 6 vs serial peak 1).
        expect(peakInFlight).toBeGreaterThanOrEqual(4);
        expect(peakInFlight).toBeLessThanOrEqual(6);
    });

    it('preserves deterministic order while omitting 404/deployment_unavailable environments', async () => {
        const baseReceipt = createDeploymentReceiptDetailV1().deployment;
        const environmentIds = ['env-a', 'env-missing', 'env-c'];

        homes.answer(serverId, `POST ${DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1}`, {
            status: 404,
            body: { message: 'Not Found', error: 'Not Found', statusCode: 404 },
        });
        homes.answer(serverId, 'GET /v1/deployments/environments/env-a/deployments', {
            body: { ok: true, items: [{ ...baseReceipt, id: 'dep-a', environmentId: 'env-a' }], nextCursor: null },
        });
        homes.answer(serverId, 'GET /v1/deployments/environments/env-missing/deployments', {
            status: 404,
            body: { ok: false, error: 'deployment_unavailable' },
        });
        homes.answer(serverId, 'GET /v1/deployments/environments/env-c/deployments', {
            body: { ok: true, items: [{ ...baseReceipt, id: 'dep-c', environmentId: 'env-c' }], nextCursor: null },
        });

        const result = await readDeploymentReceiptsBatch({
            account: requireAccount(),
            environmentIds,
        });

        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        expect(result.results.map((entry) => entry.environmentId)).toEqual(['env-a', 'env-c']);
    });
});
