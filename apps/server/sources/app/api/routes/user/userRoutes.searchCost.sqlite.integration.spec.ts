import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { userRoutes } from './userRoutes';

function createTestApp(authenticatedUserId: string) {
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    typed.decorate('authenticate', async (request: any) => {
        request.userId = authenticatedUserId;
    });
    return typed;
}

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('GET /v1/user/search SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-user-search-cost-',
            initAuth: true,
            env: {
                HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            },
        });
    }, 120_000);

    afterEach(async () => {
        await db.userRelationship.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches UserRelationship lookups into 1 query instead of N per-user findFirst queries', async () => {
        const viewer = await db.account.create({
            data: { publicKey: `viewer-${randomUUID()}`, username: 'viewer_search_cost', encryptionMode: 'plain' },
        });
        const targets = [];
        for (let i = 0; i < 10; i++) {
            const idx = String(i).padStart(2, '0');
            const target = await db.account.create({
                data: {
                    publicKey: `target-${i}-${randomUUID()}`,
                    username: `alice_cost_${idx}`,
                    name: `Alice ${idx}`,
                    encryptionMode: 'plain',
                },
            });
            targets.push(target);
        }
        await db.userRelationship.createMany({
            data: [
                { fromUserId: viewer.id, toUserId: targets[0]!.id, status: 'friend' },
                { fromUserId: viewer.id, toUserId: targets[3]!.id, status: 'pending' },
                { fromUserId: viewer.id, toUserId: targets[7]!.id, status: 'requested' },
            ],
        });

        const app = createTestApp(viewer.id);
        await userRoutes(app);
        await app.ready();
        try {
            const { result: res, summary } = await captureSqlTelemetry(() =>
                app.inject({ method: 'GET', url: '/v1/user/search?query=alice_cost_' }),
            );
            expect(res.statusCode, res.body).toBe(200);
            const body = res.json();
            expect(body.users).toHaveLength(10);
            expect(body.users[0].status).toBe('friend');
            expect(body.users[1].status).toBe('none');
            expect(body.users[3].status).toBe('pending');
            expect(body.users[7].status).toBe('requested');

            const relationshipSelects = countTableVerb(summary!, 'SELECT', 'UserRelationship');
            const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} tx=${summary!.txCount} relSel=${relationshipSelects} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
            expect(relationshipSelects, diag).toBe(1);
            expect(summary!.ormCount, diag).toBeLessThanOrEqual(5);

            // Empty search result skips UserRelationship entirely.
            const { result: emptyRes, summary: emptySummary } = await captureSqlTelemetry(() =>
                app.inject({ method: 'GET', url: '/v1/user/search?query=zzz_no_match_' }),
            );
            expect(emptyRes.statusCode, emptyRes.body).toBe(200);
            expect(emptyRes.json().users).toEqual([]);
            const emptyRelSelects = countTableVerb(emptySummary!, 'SELECT', 'UserRelationship');
            expect(emptyRelSelects).toBe(0);
        } finally {
            await app.close();
        }
    });
});
