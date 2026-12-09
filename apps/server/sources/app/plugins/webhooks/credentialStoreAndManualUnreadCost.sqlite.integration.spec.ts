import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { findLatestUnreadAffectingMainTranscriptMessageSeq } from '@/app/session/readCursor/manualUnreadBoundary';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { retireExpiredPluginWebhookCredentialsV1 } from './credentialStore';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Plugin webhook credential retirement & manual unread boundary SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-webhook-unread-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.pluginWebhookEndpoint.deleteMany();
        await db.pluginWebhookRoute.updateMany({ data: { currentCredentialId: null, previousCredentialId: null } });
        await db.pluginWebhookCredential.deleteMany();
        await db.pluginWebhookRoute.deleteMany();
        await db.sessionMessage.deleteMany();
        await db.session.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('retires 16 expired webhook credentials in one batched transaction instead of 16 per-row transactions', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const now = new Date('2026-12-08T12:00:00.000Z');
        const expiredAt = new Date(now.getTime() - 60_000);
        const futureAt = new Date(now.getTime() + 60_000);

        const N = 16;
        for (let i = 0; i < N; i += 1) {
            const route = await db.pluginWebhookRoute.create({
                data: {
                    opaqueRouteId: `opaque-${randomUUID()}`,
                    verifierKind: 'github_hmac_sha256_v1',
                    routingKind: 'accountEndpoint',
                    enabled: true,
                },
                select: { id: true },
            });
            const currentCred = await db.pluginWebhookCredential.create({
                data: {
                    routeId: route.id,
                    credentialVersionId: `cur-${randomUUID()}`,
                    verifierKind: 'github_hmac_sha256_v1',
                    encryptedSecret: Buffer.from([1, 2, 3]),
                    state: 'current',
                },
                select: { id: true },
            });
            const prevCred = await db.pluginWebhookCredential.create({
                data: {
                    routeId: route.id,
                    credentialVersionId: `prev-${randomUUID()}`,
                    verifierKind: 'github_hmac_sha256_v1',
                    encryptedSecret: Buffer.from([4, 5, 6]),
                    state: 'previous',
                    acceptUntil: expiredAt,
                },
                select: { id: true },
            });
            await db.pluginWebhookRoute.update({
                where: { id: route.id },
                data: { currentCredentialId: currentCred.id, previousCredentialId: prevCred.id },
            });
            await db.pluginWebhookEndpoint.create({
                data: {
                    id: `ep-${randomUUID()}`,
                    routeId: route.id,
                    accountId: account.id,
                    routingKind: 'accountEndpoint',
                    pluginId: `example.hook.${i % 2}`,
                    webhookContributionId: `contrib-${i}`,
                    handlerActionId: 'handle',
                    sourceInstanceId: `src-${i}`,
                    setupKind: 'manual',
                },
            });
        }
        // Also seed 1 non-expired previous credential to confirm it is left intact
        const liveRoute = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId: `opaque-live-${randomUUID()}`,
                verifierKind: 'github_hmac_sha256_v1',
                routingKind: 'accountEndpoint',
                enabled: true,
            },
            select: { id: true },
        });
        const livePrev = await db.pluginWebhookCredential.create({
            data: {
                routeId: liveRoute.id,
                credentialVersionId: `live-prev-${randomUUID()}`,
                verifierKind: 'github_hmac_sha256_v1',
                encryptedSecret: Buffer.from([7, 8, 9]),
                state: 'previous',
                acceptUntil: futureAt,
            },
            select: { id: true },
        });
        await db.pluginWebhookRoute.update({
            where: { id: liveRoute.id },
            data: { previousCredentialId: livePrev.id },
        });

        const { result, summary } = await captureSqlTelemetry(() =>
            retireExpiredPluginWebhookCredentialsV1({ now, batchSize: 100 }),
        );
        expect(result).toEqual({ retired: N });

        const routeUpdates = countTableVerb(summary!, 'UPDATE', 'PluginWebhookRoute');
        const credDeletes = countTableVerb(summary!, 'DELETE', 'PluginWebhookCredential');
        const endpointSelects = countTableVerb(summary!, 'SELECT', 'PluginWebhookEndpoint');
        const diag = `retire N=${N} routeUpd=${routeUpdates} credDel=${credDeletes} epSel=${endpointSelects} totalSql=${summary!.sqlCount}`;
        expect(routeUpdates, diag).toBeLessThanOrEqual(2);
        expect(credDeletes, diag).toBeLessThanOrEqual(2);
        expect(endpointSelects, diag).toBeLessThanOrEqual(2);

        // Verify all 16 expired credentials are deleted, live non-expired remains, and account changes published
        expect(await db.pluginWebhookCredential.count({ where: { state: 'previous' } })).toBe(1);
        expect(await db.pluginWebhookRoute.count({ where: { previousCredentialId: { not: null } } })).toBe(1);
        const changes = await db.accountChange.findMany({
            where: { accountId: account.id, kind: 'pluginDomain' },
        });
        expect(changes).toHaveLength(2);
    });

    it('reads only O(1) SessionMessage content rows instead of 50 when the newest message affects unread', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: `unread-cost-${randomUUID()}`,
                encryptionMode: 'plain',
                metadata: JSON.stringify({}),
                currentStorageState: 'hosted',
                seq: 50,
            },
            select: { id: true },
        });
        await db.sessionMessage.createMany({
            data: Array.from({ length: 50 }, (_, i) => ({
                sessionId: session.id,
                seq: i + 1,
                content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: `msg-${i + 1}` } } },
            })),
        });

        // Spy on db.sessionMessage.findMany to verify how many content rows are actually fetched
        let contentRowsFetched = 0;
        const origFindMany = db.sessionMessage.findMany.bind(db.sessionMessage);
        const spy = vi.spyOn(db.sessionMessage, 'findMany').mockImplementation(((args: Parameters<typeof origFindMany>[0]) => {
            const promise = origFindMany(args);
            const select = args?.select as Record<string, unknown> | undefined;
            if (select?.contentBytes || select?.content) {
                return promise.then((rows) => {
                    contentRowsFetched += rows.length;
                    return rows;
                });
            }
            return promise;
        }) as typeof db.sessionMessage.findMany);
        try {
            const latestSeq = await findLatestUnreadAffectingMainTranscriptMessageSeq(session.id, {
                currentStorageState: 'hosted',
                publishedThroughServerSeq: null,
            });
            expect(latestSeq).toBe(50);
            expect(contentRowsFetched, `contentRowsFetched=${contentRowsFetched}`).toBeLessThanOrEqual(2);
        } finally {
            spy.mockRestore();
        }
    });
});
