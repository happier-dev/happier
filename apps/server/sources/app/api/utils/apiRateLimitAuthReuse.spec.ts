import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { auth } from '@/app/auth/auth';
import { resolveApiRateLimitPluginOptions, resolveRouteRateLimit } from './apiRateLimitPolicy';
import { enableAuthentication } from './enableAuthentication';

const dbAccountFindUniqueMock = vi.hoisted(() => vi.fn());

vi.mock('@/storage/db', async () => {
    const { createDbTransactionMock, inTxPostgresControlStatementMock } = await import('@/app/api/testkit/dbMocks');
    const { homeConfigSnapshotPostgresQueryMock } = await import('@/app/home/settings/homeConfigSnapshot.testkit');
    const tables = {
        ...inTxPostgresControlStatementMock,
        ...homeConfigSnapshotPostgresQueryMock,
        account: {
            findUnique: dbAccountFindUniqueMock,
        },
        homeSettings: { findUnique: async () => null },
        homeGovernancePolicy: { findUnique: async () => null },
    };
    return { db: createDbTransactionMock(() => tables).wrapDb(tables) };
});

vi.mock('@/storage/prisma', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/storage/prisma')>();
    const { createDbTransactionMock } = await import('@/app/api/testkit/dbMocks');
    const { db } = await import('@/storage/db');
    return { ...actual, withSqliteReadSnapshot: createDbTransactionMock(() => db).readSnapshot };
});

const previousMasterSecret = process.env.HANDY_MASTER_SECRET;

describe('rate-limit + authentication per-request token verification reuse', () => {
    beforeAll(async () => {
        process.env.HANDY_MASTER_SECRET = 'api-rate-limit-auth-reuse-secret';
        dbAccountFindUniqueMock.mockResolvedValue({ tokenEpoch: 0, status: 'active' });
        await auth.init();
    });

    beforeEach(() => {
        dbAccountFindUniqueMock.mockReset().mockResolvedValue({ tokenEpoch: 0, status: 'active' });
    });

    afterAll(() => {
        if (typeof previousMasterSecret === 'string') {
            process.env.HANDY_MASTER_SECRET = previousMasterSecret;
        } else {
            delete process.env.HANDY_MASTER_SECRET;
        }
    });

    it('verifies a bearer token once instead of twice across rate-limit key generation and app.authenticate while preserving limiter keying and revocation', async () => {
        const env = {
            HAPPIER_API_RATE_LIMITS_ENABLED: '1',
            HAPPIER_API_RATE_LIMITS_GLOBAL_MAX: '100',
            HAPPIER_API_RATE_LIMITS_GLOBAL_WINDOW: '1 minute',
            HAPPIER_API_RATE_LIMITS_GLOBAL_KEY_STRATEGY: 'user-or-ip',
        } as const;

        const tokenUserA = await auth.createToken('rate-reuse-user-a', undefined, {
            signIn: { none: 'readiness' },
            kind: 'account',
            authority: 'present_user',
        });
        const tokenUserB = await auth.createToken('rate-reuse-user-b', undefined, {
            signIn: { none: 'readiness' },
            kind: 'account',
            authority: 'present_user',
        });

        const app = Fastify({ logger: false }) as any;
        await app.register(import('@fastify/rate-limit'), resolveApiRateLimitPluginOptions(env));
        enableAuthentication(app);
        app.get(
            '/v1/protected-rate-limited',
            {
                preHandler: app.authenticate,
                config: {
                    rateLimit: resolveRouteRateLimit(env, {
                        maxEnvKey: 'TEST_ROUTE_RATE_LIMIT_MAX',
                        windowEnvKey: 'TEST_ROUTE_RATE_LIMIT_WINDOW',
                        defaultMax: 2,
                        defaultWindow: '1 minute',
                    }),
                },
            },
            async (request: any) => ({ userId: request.userId }),
        );
        await app.ready();

        const verifyDispositionSpy = vi.spyOn(auth, 'verifyTokenDisposition');
        try {
            // Request 1 for User A: must verify token disposition ONCE (2 -> 1), not twice!
            const res1 = await app.inject({
                method: 'GET',
                url: '/v1/protected-rate-limited',
                remoteAddress: '203.0.113.10',
                headers: { authorization: `Bearer ${tokenUserA}` },
            });
            expect(res1.statusCode).toBe(200);
            expect(res1.json()).toEqual({ userId: 'rate-reuse-user-a' });
            expect(verifyDispositionSpy).toHaveBeenCalledTimes(1);

            // Request 2 for User A (different IP, same verified account): hits same uid bucket (2/2 allowed), 1 verify call.
            verifyDispositionSpy.mockClear();
            const res2 = await app.inject({
                method: 'GET',
                url: '/v1/protected-rate-limited',
                remoteAddress: '203.0.113.11',
                headers: { authorization: `Bearer ${tokenUserA}` },
            });
            expect(res2.statusCode).toBe(200);
            expect(verifyDispositionSpy).toHaveBeenCalledTimes(1);

            // Request 3 for User A: rate-limited at 429 by uid bucket (proves identical limiter behavior).
            const res3 = await app.inject({
                method: 'GET',
                url: '/v1/protected-rate-limited',
                remoteAddress: '203.0.113.12',
                headers: { authorization: `Bearer ${tokenUserA}` },
            });
            expect(res3.statusCode).toBe(429);

            // User B from same IP is NOT blocked by User A's uid bucket, and also verifies once.
            verifyDispositionSpy.mockClear();
            const resB = await app.inject({
                method: 'GET',
                url: '/v1/protected-rate-limited',
                remoteAddress: '203.0.113.10',
                headers: { authorization: `Bearer ${tokenUserB}` },
            });
            expect(resB.statusCode).toBe(200);
            expect(resB.json()).toEqual({ userId: 'rate-reuse-user-b' });
            expect(verifyDispositionSpy).toHaveBeenCalledTimes(1);

            // Cross-request revocation must NOT be cached: bumping tokenEpoch on next request rejects immediately with 401.
            verifyDispositionSpy.mockClear();
            dbAccountFindUniqueMock.mockResolvedValue({ tokenEpoch: 99, status: 'active' });
            const resRevoked = await app.inject({
                method: 'GET',
                url: '/v1/protected-rate-limited',
                remoteAddress: '203.0.113.99',
                headers: { authorization: `Bearer ${tokenUserB}` },
            });
            expect(resRevoked.statusCode).toBe(401);
            expect(verifyDispositionSpy).toHaveBeenCalledTimes(1);
        } finally {
            verifyDispositionSpy.mockRestore();
            await app.close();
        }
    });
});
