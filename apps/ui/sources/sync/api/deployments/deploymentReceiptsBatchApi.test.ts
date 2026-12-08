import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { readDeploymentReceiptsBatch } = await import('./deploymentReceiptsBatchApi');

let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;
let serverId: string;

beforeEach(async () => {
    installHomeGovernanceBoundaries(homes);
    await homes.reset();
    serverId = await homes.addHome({
        name: 'Deployment receipts batch',
        serverUrl: 'https://deployment-receipts-batch.test',
        serverIdentityId: 'srv_deployment_receipts_batch',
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

describe('readDeploymentReceiptsBatch', () => {
    it('issues 1 POST batch request for multiple Environments and returns results by environmentId', async () => {
        const baseReceipt = createDeploymentReceiptDetailV1().deployment;
        const receiptA = { ...baseReceipt, id: 'dep-a1', environmentId: 'env-a' };
        const receiptB = { ...baseReceipt, id: 'dep-b1', environmentId: 'env-b' };

        const bodies: unknown[] = [];
        homes.answer(serverId, `POST ${DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1}`, {
            select: body => {
                bodies.push(body);
                return {
                    body: {
                        ok: true,
                        results: [
                            { environmentId: 'env-a', items: [receiptA], nextCursor: null },
                            { environmentId: 'env-b', items: [receiptB], nextCursor: 'dep-b1' },
                        ],
                    },
                };
            },
        });

        const result = await readDeploymentReceiptsBatch({
            account: requireAccount(),
            environmentIds: ['env-a', 'env-b'],
            limitPerEnvironment: 5,
        });

        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        expect(result.results).toEqual([
            { environmentId: 'env-a', items: [receiptA], nextCursor: null },
            { environmentId: 'env-b', items: [receiptB], nextCursor: 'dep-b1' },
        ]);
        expect(homes.requestsFor(DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1)).toHaveLength(1);
        expect(bodies).toEqual([{
            serverId: 'srv_deployment_receipts_batch',
            environmentIds: ['env-a', 'env-b'],
            limitPerEnvironment: 5,
        }]);
    });

    it('falls back cleanly to per-Environment GET when an older server returns 404 without a domain error body', async () => {
        const baseReceipt = createDeploymentReceiptDetailV1().deployment;
        const receiptA = { ...baseReceipt, id: 'dep-a1', environmentId: 'env-a' };

        homes.answer(serverId, `POST ${DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1}`, {
            status: 404,
            body: { message: 'Route POST:/v1/deployments/environments/deployments/read-batch not found', error: 'Not Found', statusCode: 404 },
        });
        homes.answer(serverId, 'GET /v1/deployments/environments/env-a/deployments', {
            body: { ok: true, items: [receiptA], nextCursor: null },
        });
        homes.answer(serverId, 'GET /v1/deployments/environments/env-b/deployments', {
            status: 404,
            body: { ok: false, error: 'deployment_unavailable' },
        });

        const result = await readDeploymentReceiptsBatch({
            account: requireAccount(),
            environmentIds: ['env-a', 'env-b'],
            limitPerEnvironment: 5,
        });

        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        expect(result.results).toEqual([
            { environmentId: 'env-a', items: [receiptA], nextCursor: null },
        ]);
        expect(homes.requestsFor(DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1)).toHaveLength(1);
        expect(homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments/env-a/deployments')).toHaveLength(1);
        expect(homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments/env-b/deployments')).toHaveLength(1);
    });

    it('returns empty results without issuing HTTP requests when environmentIds is empty', async () => {
        const result = await readDeploymentReceiptsBatch({
            account: requireAccount(),
            environmentIds: [],
        });

        expect(result).toEqual({ ok: true, results: [] });
        expect(homes.requestsFor(DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1)).toHaveLength(0);
    });
});
