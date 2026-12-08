import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { randomBytes, randomUUID } from 'node:crypto';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { authRoutes } from './authRoutes';
import { enableAuthentication } from '../../utils/enableAuthentication';
import { createAppCloseTracker } from '../../testkit/appLifecycle';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';

const { trackApp, closeTrackedApps } = createAppCloseTracker();

function createTestApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    enableAuthentication(typed);
    authRoutes(typed);
    return trackApp(typed);
}

describe('Finding #12 security-boundary proof: app.authenticate rejects revoked/stale tokens before pairing/approval routes', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-finding12-proof-' });
        await auth.init();
        await initializeServerIdentityCache();
    }, 60_000);

    afterAll(async () => {
        await closeTrackedApps();
        await harness?.close();
    });

    it('rejects a revoked/rotated token with 401 at app.authenticate on /v1/auth/pairing/start, /v1/auth/account/response, and /v1/auth/response', async () => {
        const app = createTestApp();
        await app.ready();

        const account = await db.account.create({
            data: { publicKey: `pk-pair-proof-${randomUUID()}`, encryptionMode: 'plain' },
        });
        const token = await auth.createToken(account.id, undefined, {
            signIn: { none: 'readiness' },
            kind: 'account',
            authority: 'present_user',
        });

        // 1. Valid current token is accepted by /v1/auth/pairing/start.
        const validStart = await app.inject({
            method: 'POST',
            url: '/v1/auth/pairing/start',
            headers: { authorization: `Bearer ${token}` },
            payload: {
                direction: 'trusted_home_displays',
                secretHash: Buffer.from(randomBytes(32)).toString('base64url'),
            },
        });
        expect(validStart.statusCode).toBe(200);

        // 2. Revoke the sign-in (and bump tokenEpoch) -> app.authenticate rejects with 401 on all 3 routes.
        await db.accountSignIn.deleteMany({
            where: { accountId: account.id },
        });
        await db.account.update({
            where: { id: account.id },
            data: { tokenEpoch: { increment: 1 } },
        });

        const revokedStart = await app.inject({
            method: 'POST',
            url: '/v1/auth/pairing/start',
            headers: { authorization: `Bearer ${token}` },
            payload: {
                direction: 'trusted_home_displays',
                secretHash: Buffer.from(randomBytes(32)).toString('base64url'),
            },
        });
        expect(revokedStart.statusCode).toBe(401);

        const revokedAccountApprove = await app.inject({
            method: 'POST',
            url: '/v1/auth/account/response',
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: Buffer.from(randomBytes(32)).toString('base64'),
                response: Buffer.from(randomBytes(32)).toString('base64'),
            },
        });
        expect(revokedAccountApprove.statusCode).toBe(401);

        const revokedTerminalApprove = await app.inject({
            method: 'POST',
            url: '/v1/auth/response',
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: Buffer.from(randomBytes(32)).toString('base64'),
                response: Buffer.from(randomBytes(32)).toString('base64'),
            },
        });
        expect(revokedTerminalApprove.statusCode).toBe(401);
    });
});
