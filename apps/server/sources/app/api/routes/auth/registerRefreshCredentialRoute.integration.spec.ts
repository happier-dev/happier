import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeJwt } from 'jose';
import { createReleasedTokenGenerator } from '../../../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createRefreshCredential, parseRefreshCredential } from '@/app/auth/refreshCredentials';
import { registerRefreshCredentialRoute } from './registerRefreshCredentialRoute';

describe('refresh credential route', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'refresh-credential-', initAuth: true, initEncrypt: true });
    }, 120_000);
    afterAll(async () => { await harness.close(); });

    it('rotates a paired terminal without gaining present-user authority or losing enrollment context', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const issued = await inTx(tx => auth.createRefreshableTokenInTx(tx, account.id,
            { session: 'pairing-1', pairingContext: 'enrollment-1' },
            { signIn: 'new', signInMethod: 'terminal_pairing', kind: 'terminal', authority: 'account_automation',
                authenticationEvidence: [{ kind: 'home_method', methodId: 'terminal_pairing' }] }));
        const signInId = parseRefreshCredential(issued.refreshCredential)?.signInId;
        expect(signInId).toBeTruthy();
        const originalPrincipal = await auth.verifyToken(issued.token);
        expect(originalPrincipal).not.toBeNull();
        expect(await auth.verifyToken(issued.refreshCredential)).toBeNull();
        expect((decodeJwt(issued.token).exp ?? 0) - (decodeJwt(issued.token).iat ?? 0)).toBe(86_400);

        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerRefreshCredentialRoute(app);
        try {
            const renew = (refreshCredential: string) => app.inject({ method: 'POST', url: ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
                payload: { refreshCredential } });
            const [first, concurrent] = await Promise.all([
                renew(issued.refreshCredential), renew(issued.refreshCredential),
            ]);
            expect(first.statusCode, first.body).toBe(200);
            expect(concurrent.statusCode, concurrent.body).toBe(200);
            const firstPair = first.json<{ token: string; refreshCredential: string }>();
            expect(concurrent.json().refreshCredential).toBe(firstPair.refreshCredential);
            expect(firstPair.refreshCredential).not.toBe(issued.refreshCredential);
            const stableClaims = (token: string) => {
                const { jti: _jti, iat: _iat, nbf: _nbf, exp: _exp, ...claims } = decodeJwt(token);
                return claims;
            };
            expect(stableClaims(firstPair.token)).toEqual(stableClaims(issued.token));
            expect((decodeJwt(firstPair.token).exp ?? 0) - (decodeJwt(firstPair.token).iat ?? 0)).toBe(86_400);
            expect(decodeJwt(firstPair.token).exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
            expect(await auth.verifyToken(firstPair.token)).toMatchObject({
                userId: account.id, authority: originalPrincipal?.authority,
                authTokenMintedAuthority: 'account_automation', authTokenKind: 'terminal',
                extras: { session: 'pairing-1', pairingContext: 'enrollment-1' },
                authenticationEvidence: [{ kind: 'home_method', methodId: 'terminal_pairing' }],
            });
            const retry = await renew(issued.refreshCredential);
            expect(retry.statusCode, retry.body).toBe(200);
            expect(retry.json().refreshCredential).toBe(firstPair.refreshCredential);
            const guessed = await renew(createRefreshCredential(signInId!));
            expect(guessed.statusCode).toBe(401);
            expect(await db.accountSignIn.findUnique({ where: { id: signInId! } })).not.toBeNull();
            const second = await renew(firstPair.refreshCredential);
            expect(second.statusCode, second.body).toBe(200);
            const stolenReplay = await renew(issued.refreshCredential);
            expect(stolenReplay.statusCode).toBe(401);
            expect(await db.accountSignIn.findUnique({ where: { id: signInId! } })).toBeNull();
        } finally {
            await app.close();
        }
    });

    it('refuses a cached access token after its 24-hour expiry', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const issued = await inTx(tx => auth.createRefreshableTokenInTx(tx, account.id, undefined,
            { signIn: 'new', signInMethod: 'email_password', kind: 'account', authority: 'present_user' }));
        expect(await auth.verifyToken(issued.token)).not.toBeNull();
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now + 86_401_000);
        try {
            expect(await auth.verifyToken(issued.token)).toBeNull();
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('renews a keyless Account sign-in without token extras', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const issued = await inTx(tx => auth.createRefreshableTokenInTx(tx, account.id, undefined,
            { signIn: 'new', signInMethod: 'email_password', kind: 'account', authority: 'present_user' }));
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerRefreshCredentialRoute(app);
        try {
            const signInId = parseRefreshCredential(issued.refreshCredential)!.signInId;
            await db.accountSignIn.update({ where: { id: signInId }, data: {
                refreshCredentialSwappedAt: new Date(Date.now() - 61_000),
            } });
            const requests: string[] = [];
            const stop = observeSqliteRequests({ before(request) {
                if (request.model === 'AccountSignIn') requests.push(request.action);
            } });
            const renew = () => app.inject({ method: 'POST', url: ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
                payload: { refreshCredential: issued.refreshCredential } });
            let response: Awaited<ReturnType<typeof renew>>;
            try { response = await renew(); }
            finally { stop(); }
            expect(response.statusCode, response.body).toBe(200);
            expect(requests).toEqual(['findUnique', 'updateMany']);
            expect(await auth.verifyToken(response.json().token)).toMatchObject({ userId: account.id, authTokenKind: 'account' });
        } finally {
            await app.close();
        }
    });

    it('upgrades a current legacy bearer once without granting a second refresh credential', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await inTx(tx => auth.createTokenInTx(tx, account.id, undefined,
            { signIn: 'new', signInMethod: 'email_password', kind: 'account', authority: 'present_user' }));
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerRefreshCredentialRoute(app);
        try {
            const bootstrap = () => app.inject({ method: 'POST', url: '/v1/auth/refresh/bootstrap',
                headers: { authorization: `Bearer ${token}` } });
            const first = await bootstrap();
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json().refreshCredential).toMatch(/^hpr1\./u);
            const retry = await bootstrap();
            expect(retry.statusCode, retry.body).toBe(200);
            expect(retry.json().refreshCredential).toBe(first.json().refreshCredential);

            // Once renewed, the access token no longer obtains the credential. A lost renewal answer
            // is repeated to the credential it was asked with, at the first renewal and at a later one.
            const renew = (refreshCredential: string) => app.inject({ method: 'POST', url: ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
                payload: { refreshCredential } });
            let presented = first.json<{ refreshCredential: string }>().refreshCredential;
            for (let renewal = 1; renewal <= 2; renewal += 1) {
                const renewed = await renew(presented);
                expect(renewed.statusCode, renewed.body).toBe(200);
                const refused = await bootstrap();
                expect(refused.statusCode, refused.body).toBe(401);
                const repeated = await renew(presented);
                expect(repeated.statusCode, repeated.body).toBe(200);
                expect(repeated.json().refreshCredential).toBe(renewed.json().refreshCredential);
                presented = renewed.json<{ refreshCredential: string }>().refreshCredential;
            }
        } finally {
            await app.close();
        }
    });

    it('reissues a current pre-sign-in bearer on first use', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const generator = await createReleasedTokenGenerator({ service: 'handy', seed: process.env.HANDY_MASTER_SECRET! });
        const legacy = await generator.new({ user: account.id });
        expect(decodeJwt(legacy).sid).toBeUndefined();
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerRefreshCredentialRoute(app);
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/auth/refresh/bootstrap',
                headers: { authorization: `Bearer ${legacy}` } });
            expect(response.statusCode, response.body).toBe(200);
            const issued = response.json<{ token: string; refreshCredential: string }>();
            expect(decodeJwt(issued.token).sid).toEqual(expect.any(String));
            expect(await auth.verifyToken(issued.token)).toMatchObject({ userId: account.id, authTokenKind: 'account' });
        } finally {
            await app.close();
        }
    });

    it('does not bootstrap a keyless sign-in idle for more than a year', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await inTx(tx => auth.createTokenInTx(tx, account.id, undefined,
            { signIn: 'new', signInMethod: 'email_password', kind: 'account', authority: 'present_user' }));
        const signInId = decodeJwt(token).sid;
        expect(typeof signInId).toBe('string');
        await db.accountSignIn.update({ where: { id: signInId as string }, data: {
            createdAt: new Date(Date.now() - 366 * 24 * 60 * 60_000), lastSeenAt: null,
        } });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerRefreshCredentialRoute(app);
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/auth/refresh/bootstrap',
                headers: { authorization: `Bearer ${token}` } });
            expect(response.statusCode).toBe(401);
        } finally {
            await app.close();
        }
    });
});
