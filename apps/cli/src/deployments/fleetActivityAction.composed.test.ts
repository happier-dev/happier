import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1, DeploymentReceiptReadBatchInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';

afterEach(() => vi.restoreAllMocks());

it('finds older Fleet Activity receipts through the invoking Account batch read', async () => {
    const serverId = 'fleet-home';
    const serverHttpBaseUrl = 'https://fleet-action.test';
    const accountId = 'requester';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const environment = createDeploymentEnvironmentHeaderV1({ serverId });
    const older = createDeploymentReceiptHeaderV1({ id: 'old', environmentId: environment.id,
        requestedAtMs: 10, requestedByAccountId: 'earlier-requester', contentArtifactId: null });
    const newer = createDeploymentReceiptHeaderV1({ id: 'new', environmentId: environment.id,
        requestedAtMs: 30, requestedByAccountId: accountId, contentArtifactId: null });
    const batchRequests = vi.fn();
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        expect(request.headers?.Authorization).toBe(`Bearer ${token}`);
        const path = new URL(String(request.url)).pathname;
        if (path === '/v1/deployments/environments') {
            return { status: 200, data: { ok: true, items: [environment], currentDeployments: [newer], nextCursor: null } };
        }
        if (path === `/v1/deployments/environments/${environment.id}/deployments`) {
            return { status: 200, data: { ok: true, items: [newer, older], nextCursor: null } };
        }
        if (path === DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1) {
            const body = DeploymentReceiptReadBatchInputV1Schema.parse(request.data);
            batchRequests(body.environmentIds);
            const items = [newer, older].filter(receipt =>
                (body.actorAccountId === undefined || body.actorAccountId === receipt.requestedByAccountId)
                && (body.requestedAtToMs === undefined || receipt.requestedAtMs < body.requestedAtToMs));
            const limit = body.limitPerEnvironment ?? items.length;
            return { status: 200, data: { ok: true, results: [{ environmentId: environment.id,
                items: items.slice(0, limit), nextCursor: items.length > limit ? 'older' : null }] } };
        }
        throw new Error(`Unexpected Fleet Activity request: ${path}`);
    });
    const { executor } = createCliActionExecutorHarness({ token, credentials, serverId, serverHttpBaseUrl,
        sessionId: '', mode: 'plain', ctx: null, isCredentialCurrent: async () => true });
    const execute = (query: Partial<import('@happier-dev/protocol/deployments/deploymentActivityPageV1').DeploymentActivityQueryV1> = {}) =>
        executor.execute('machines.activity.list', { serverId, kind: 'receipt', limit: 1, ...query }, {
            surface: 'cli', authority: 'present_user', serverId, runtimeAccountId: accountId,
        });
    const filtered = await execute({ actorAccountId: older.requestedByAccountId });
    const first = await execute();
    const second = await execute({ cursor: { requestedAtMs: newer.requestedAtMs, id: `receipt:${newer.id}` } });
    expect.soft(filtered).toMatchObject({ ok: true, result: { items: [{ receipt: { id: older.id } }],
        nextCursor: null, coverage: 'complete', unavailableSources: [] } });
    expect.soft(first).toMatchObject({ ok: true, result: { items: [{ receipt: { id: newer.id } }],
        nextCursor: { id: `receipt:${newer.id}` } } });
    expect.soft(second).toMatchObject({ ok: true, result: { items: [{ receipt: { id: older.id } }],
        nextCursor: null, coverage: 'complete', unavailableSources: [] } });
    expect(batchRequests.mock.calls).toEqual([[[environment.id]], [[environment.id]], [[environment.id]]]);
});
