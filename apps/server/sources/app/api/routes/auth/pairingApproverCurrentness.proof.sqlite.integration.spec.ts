import { createTerminalPairingClaim } from "@/testkit/terminalPairingHome.testkit";
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createHomeEnrollmentTokenRecipient } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { authRoutes } from './authRoutes';
import { enableAuthentication } from '../../utils/enableAuthentication';
import { createAppCloseTracker } from '../../testkit/appLifecycle';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { initializeServerIdentityCache, readCachedServerIdentityIdForHotPath } from '@/app/serverIdentity/serverIdentity';

const { trackApp, closeTrackedApps } = createAppCloseTracker();

function createTestApp(onAfterAuthenticate?: (request: any) => Promise<void> | void) {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    enableAuthentication(typed);
    if (onAfterAuthenticate) {
        const realAuthenticate = typed.authenticate;
        typed.authenticate = async function (request: any, reply: any) {
            await realAuthenticate.call(this, request, reply);
            if (!reply.sent) await onAfterAuthenticate(request);
        };
    }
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
            signIn: 'new',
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

    it('refuses in-flight /v1/auth/account/response and /v1/auth/response with 401 and creates 0 sign-ins when approver is revoked/rotated after app.authenticate', async () => {
        const homeServerIdentityId = readCachedServerIdentityIdForHotPath(process.env);
        expect(homeServerIdentityId).toBeTruthy();

        let revokeApproverOnAuth = false;
        let targetAccountId = '';
        const app = createTestApp(async (request) => {
            if (!revokeApproverOnAuth || request.userId !== targetAccountId) return;
            revokeApproverOnAuth = false;
            await db.accountSignIn.deleteMany({ where: { accountId: targetAccountId } });
            await db.account.update({
                where: { id: targetAccountId },
                data: { tokenEpoch: { increment: 1 } },
            });
        });
        await app.ready();

        // 1. /v1/auth/account/response in-flight race
        {
            const account = await db.account.create({
                data: { publicKey: `pk-pair-race-acct-${randomUUID()}`, encryptionMode: 'plain' },
            });
            targetAccountId = account.id;
            const approverToken = await auth.createToken(account.id, undefined, {
                signIn: 'new',
                kind: 'account',
                authority: 'present_user',
            });
            const { publicKey } = await createHomeEnrollmentTokenRecipient(randomBytes);
            const reqKeyB64 = Buffer.from(publicKey).toString('base64');
            const reqKeyHex = createHash('sha256').update(publicKey).digest('hex');
            const pairing = await db.authPairingSession.create({
                data: {
                    accountId: account.id,
                    secretHash: randomBytes(32).toString('base64url'),
                    requestedPublicKey: reqKeyB64,
                    flow: 'direct_qr',
                    expiresAt: new Date(Date.now() + 60_000),
                },
                select: { id: true },
            });
            const requested = await app.inject({
                method: 'POST',
                url: '/v2/auth/account/request',
                payload: { publicKey: reqKeyB64, pairId: pairing.id, homeServerIdentityId },
            });
            expect(requested.statusCode).toBe(200);
            expect(requested.json()).toEqual({ state: 'requested' });

            revokeApproverOnAuth = true;
            const response = await app.inject({
                method: 'POST',
                url: '/v1/auth/account/response',
                headers: { authorization: `Bearer ${approverToken}` },
                payload: {
                    publicKey: reqKeyB64,
                    response: Buffer.from(randomBytes(32)).toString('base64'),
                    pairId: pairing.id,
                    homeServerIdentityId: homeServerIdentityId!,
                    responseKind: 'tokenOnly',
                },
            });
            expect(response.statusCode).toBe(401);
            expect(response.json()).toEqual({ error: 'invalid_token' });
            expect(await db.accountSignIn.count({ where: { accountId: account.id } })).toBe(0);
            const persisted = await db.accountAuthRequest.findUnique({ where: { publicKey: reqKeyHex } });
            expect(persisted?.response).toBeNull();
            expect(persisted?.tokenEncrypted).toBeNull();
        }

        // 2. /v1/auth/response in-flight race
        {
            const account = await db.account.create({
                data: { publicKey: `pk-pair-race-term-${randomUUID()}`, encryptionMode: 'plain' },
            });
            targetAccountId = account.id;
            const approverToken = await auth.createToken(account.id, undefined, {
                signIn: 'new',
                kind: 'account',
                authority: 'present_user',
            });
            const reqKey = randomBytes(32);
            const reqKeyB64 = reqKey.toString('base64');
            const reqKeyHex = reqKey.toString('hex');
            await db.terminalAuthRequest.create({ data: { publicKey: reqKeyHex, supportsV2: true, claimSecretHash: createTerminalPairingClaim().claimSecretHash } });

            revokeApproverOnAuth = true;
            const response = await app.inject({
                method: 'POST',
                url: '/v1/auth/response',
                headers: { authorization: `Bearer ${approverToken}` },
                payload: {
                    publicKey: reqKeyB64,
                    response: Buffer.from(randomBytes(32)).toString('base64'),
                    responseKind: 'tokenOnly',
                },
            });
            expect(response.statusCode).toBe(401);
            expect(response.json()).toEqual({ error: 'invalid_token' });
            expect(await db.accountSignIn.count({ where: { accountId: account.id } })).toBe(0);
            const persisted = await db.terminalAuthRequest.findUnique({ where: { publicKey: reqKeyHex } });
            expect(persisted?.response).toBeNull();
            expect(persisted?.responseAccountId).toBeNull();
        }
    });
});
