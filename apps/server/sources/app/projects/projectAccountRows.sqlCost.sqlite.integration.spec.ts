import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerProjectAccountRowRoutes } from '@/app/api/routes/projects/registerProjectAccountRowRoutes';
import { registerPromptLibraryRoutes } from '@/app/account/prompts/registerPromptLibraryRoutes';
import { readAccountDeliveryPresence } from '@/app/activity/readAccountDeliveryPresence';
import { readRemoteHostCatalogRowInTx } from '@/app/account/remoteHosts/remoteHostRows';
import { inReadSnapshot } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { buildProjectAccountRowPhysicalKeyV1, type ProjectAccountRowKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { encodeAccountScopedKvJson } from '@/app/kv/accountScopedKv';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';

const graphKey = { kind: 'relationship-graph' } as const;
const refKey = (id: string) => ({ kind: 'workspace-ref', serverId: 'home-a', id } as const);
const plain = (key: ProjectAccountRowKeyV1, value: unknown) => ({ t: 'plain', v: { key, value } });
const refValue = (id: string, label = 'original') => ({
    id,
    serverId: 'home-a',
    machineId: `machine-${id}`,
    rootPath: `/repo/${id}`,
    label,
    createdAtMs: 1,
});
const mutation = (key: ProjectAccountRowKeyV1, expectedRevision: number | 'absent', value: unknown) => ({
    key,
    expectedRevision,
    content: plain(key, value),
});

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Project & Account reserved KV row SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-project-rows-sql-cost-' });
    }, 120_000);

    afterEach(async () => {
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches Account fence, pre-reads, and KV CAS writes on POST /v1/account/project-rows/mutate', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const refIds = Array.from({ length: 10 }, (_, i) => `ref-${i + 1}-${randomUUID().slice(0, 6)}`);
        const mutatedIds = refIds.slice(0, 6);
        const expectedOnlyIds = refIds.slice(6);

        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async (app) => {
            const headers = { 'x-test-user-id': account.id };
            const seed = await app.inject({
                method: 'POST',
                url: '/v1/account/project-rows/mutate',
                headers,
                payload: {
                    topologyChange: true,
                    expectedRefs: [],
                    mutations: [
                        mutation(graphKey, 'absent', { relationships: [] }),
                        ...refIds.map((id) => mutation(refKey(id), 'absent', refValue(id, 'seed'))),
                    ],
                },
            });
            expect(seed.statusCode, seed.body).toBe(200);
            expect(seed.json()).toMatchObject({ status: 'updated' });

            const { result: response, summary } = await captureSqlTelemetry(() =>
                app.inject({
                    method: 'POST',
                    url: '/v1/account/project-rows/mutate',
                    headers,
                    payload: {
                        topologyChange: false,
                        expectedRefs: expectedOnlyIds.map((id) => ({ key: refKey(id), expectedRevision: 0 })),
                        mutations: mutatedIds.map((id) => mutation(refKey(id), 0, refValue(id, 'renamed'))),
                    },
                }),
            );

            expect(response.statusCode, response.body).toBe(200);
            const body = response.json();
            expect(body).toMatchObject({ status: 'updated' });
            expect(body.rows).toHaveLength(6);
            expect(body.rows.every((row: { revision: number }) => row.revision === 1)).toBe(true);
            expect(body.cursor).toBeGreaterThan(0);

            expect(summary).toBeDefined();
            const accountSelects = countTableVerb(summary!, 'SELECT', 'Account');
            const kvSelects = countTableVerb(summary!, 'SELECT', 'UserKVStore');
            const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} tx=${summary!.txCount} accountSel=${accountSelects} kvSel=${kvSelects} fp=${JSON.stringify(summary!.sqlFingerprints)}`;

            // 1 fence read of Account (not 1 + 6 + 4 + 6 = 17), and O(1) batched UserKVStore reads (not 16 individual findUniques).
            expect(accountSelects, diag).toBeLessThanOrEqual(2);
            expect(kvSelects, diag).toBeLessThanOrEqual(3);
            expect(summary!.txCount, diag).toBe(1);
        });
    });

    it('reads each exact Project row with one SELECT and no explicit transaction', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const key = graphKey;
        await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async (app) => {
            const headers = { 'x-test-user-id': account.id };
            const read = () => captureSqlTelemetry(() => app.inject({
                method: 'POST', url: '/v1/account/project-rows/read', headers, payload: { key },
            }));
            const missing = await read();
            expect(missing.result.statusCode).toBe(200);
            expect(missing.result.json()).toEqual({ status: 'absent' });

            const graph = { relationships: [] };
            const content = plain(key, graph);
            const seed = await app.inject({
                method: 'POST', url: '/v1/account/project-rows/mutate', headers,
                payload: { topologyChange: true, expectedRefs: [], mutations: [mutation(key, 'absent', graph)] },
            });
            expect(seed.json()).toMatchObject({ status: 'updated' });
            const present = await read();
            expect(present.result.statusCode).toBe(200);
            expect(present.result.json()).toEqual({ status: 'present', row: { key, revision: 0, content } });

            const encoded = encodeAccountScopedKvJson({ t: 'encrypted', c: 'opaque' });
            if (encoded === null) throw new Error('fixture encoding failed');
            await db.userKVStore.update({
                where: { accountId_key: { accountId: account.id, key: buildProjectAccountRowPhysicalKeyV1(key) } },
                data: { value: decodeBase64(encoded) },
            });
            const mismatch = await read();
            expect(mismatch.result.statusCode).toBe(200);
            expect(mismatch.result.json()).toEqual({ status: 'account-mode-mismatch' });

            for (const { summary } of [missing, present, mismatch]) {
                expect(countTableVerb(summary!, 'SELECT', 'Account')).toBe(1);
                expect(summary!.txCount).toBe(0);
            }
        });
    });

    it('reads Account once on prompt-library singleton GET, remote-host read, and delivery-presence read', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });

        await withAuthenticatedTestApp(registerPromptLibraryRoutes, async (app) => {
            const headers = { 'x-test-user-id': account.id };
            const { result: promptRes, summary: promptSummary } = await captureSqlTelemetry(() =>
                app.inject({ method: 'GET', url: `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/folders`, headers }),
            );
            expect(promptRes.statusCode, promptRes.body).toBe(200);
            expect(promptRes.json()).toEqual({ status: 'absent' });
            const promptDiag = `prompt sql=${promptSummary!.sqlCount} orm=${promptSummary!.ormCount} fp=${JSON.stringify(promptSummary!.sqlFingerprints)}`;
            expect(promptSummary!.ormCount, promptDiag).toBe(1);
        });

        const { result: remoteHostRes, summary: remoteHostSummary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => readRemoteHostCatalogRowInTx(tx, { accountId: account.id })),
        );
        expect(remoteHostRes).toEqual({ status: 'absent' });
        const remoteDiag = `remoteHost sql=${remoteHostSummary!.sqlCount} orm=${remoteHostSummary!.ormCount} fp=${JSON.stringify(remoteHostSummary!.sqlFingerprints)}`;
        expect(remoteHostSummary!.ormCount, remoteDiag).toBe(1);

        const { result: presence, summary: presenceSummary } = await captureSqlTelemetry(() =>
            readAccountDeliveryPresence(account.id),
        );
        expect(presence).toMatchObject({ workflowReceivers: false, personalSources: false, pushTokens: false });
        const presenceAccountSelects = countTableVerb(presenceSummary!, 'SELECT', 'Account');
        const presenceDiag = `presence sql=${presenceSummary!.sqlCount} orm=${presenceSummary!.ormCount} accountSel=${presenceAccountSelects} fp=${JSON.stringify(presenceSummary!.sqlFingerprints)}`;
        expect(presenceAccountSelects, presenceDiag).toBe(1);
    });
});
