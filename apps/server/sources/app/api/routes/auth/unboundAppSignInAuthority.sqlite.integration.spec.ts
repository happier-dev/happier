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
import { HOME_LOGIN_APPROVAL_DECISION_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountDirectory';
import { machinesRoutes } from '../machines/machinesRoutes';

const { trackApp, closeTrackedApps } = createAppCloseTracker();

function createTestApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    enableAuthentication(typed);
    authRoutes(typed);
    machinesRoutes(typed);
    return trackApp(typed);
}

describe('unbound app authority for Machine and Account key operations', () => {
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

    it('requires an app sign-in outside Machine custody for Account pairing approval', async () => {
        const app = createTestApp();
        await app.ready();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineApp = await auth.createToken(account.id, undefined, {
            signIn: 'new', kind: 'account', authority: 'present_user',
        });
        const signInId = (await auth.verifyToken(machineApp))?.signIn?.id;
        expect(signInId).toBeTruthy();
        await db.machine.create({ data: { id: randomUUID(), accountId: account.id, signInId, metadata: 'test' } });
        const terminal = await auth.createToken(account.id, undefined, {
            signIn: 'new', kind: 'terminal', authority: 'account_automation',
        });
        const device = await auth.createToken(account.id, undefined, {
            signIn: 'new', kind: 'account', authority: 'present_user',
        });
        const approve = (token: string) => app.inject({
            method: 'POST', url: '/v1/auth/account/response',
            headers: { authorization: `Bearer ${token}` },
            payload: { publicKey: Buffer.from(randomBytes(32)).toString('base64'), response: 'unused' },
        });
        for (const token of [machineApp, terminal]) {
            const result = await approve(token);
            expect(result.statusCode).toBe(403);
            expect(result.json()).toMatchObject({ error: 'present_user_required' });
        }
        const unboundApproval = await approve(device);
        expect(unboundApproval.statusCode).toBe(426);
        expect(unboundApproval.json()).toMatchObject({ error: 'account_provisioning_update_required' });
    });

    it('requires an unbound app sign-in for every authenticated pairing transition and Home approval', async () => {
        const app = createTestApp();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const terminal = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
        const device = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        const missingPairId = randomUUID();
        const cases = [
            { method: 'POST', url: '/v1/auth/pairing/start', payload: { direction: 'trusted_home_displays', secretHash: randomBytes(32).toString('base64url') }, appStatus: 200 },
            { method: 'GET', url: `/v1/auth/pairing/status?pairId=${missingPairId}`, appStatus: 404 },
            { method: 'POST', url: '/v1/auth/pairing/consume', payload: { pairId: missingPairId }, appStatus: 404 },
            { method: 'POST', url: '/v1/auth/response', payload: { publicKey: randomBytes(32).toString('base64'), response: 'unused' }, appStatus: 426 },
            { method: 'POST', url: HOME_LOGIN_APPROVAL_DECISION_HTTP_PATH_V1.replace(':approvalId', missingPairId), payload: { decision: 'approve' }, appStatus: 404 },
        ] as const;
        for (const { appStatus, ...route } of cases) {
            const refused = await app.inject({ ...route, headers: { authorization: `Bearer ${terminal}` } });
            expect.soft({ url: route.url, status: refused.statusCode, payload: refused.json() }).toMatchObject({
                url: route.url, status: 403, payload: { error: 'present_user_required' },
            });
            expect.soft((await app.inject({ ...route, headers: { authorization: `Bearer ${device}` } })).statusCode, route.url).toBe(appStatus);
        }
    });

    it('refuses Machine custody to change grants or revoke a Machine', async () => {
        const app = createTestApp();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineApp = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        const signInId = (await auth.verifyToken(machineApp))?.signIn?.id;
        expect(signInId).toBeTruthy();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, signInId, metadata: 'test' } });
        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        const principal = { kind: 'account', accountId: recipient.id };
        for (const route of [{ method: 'PUT', payload: { principal, level: 'view' } }, { method: 'DELETE', payload: { principal } }] as const) {
            const response = await app.inject({ ...route, url: `/v1/machines/${machine.id}/access`, headers: { authorization: `Bearer ${machineApp}` } });
            expect.soft({ method: route.method, status: response.statusCode, payload: response.json() }).toMatchObject({
                method: route.method, status: 403, payload: { error: 'present_user_required' },
            });
        }
        const revoked = await app.inject({
            method: 'POST', url: `/v1/machines/${machine.id}/revoke`,
            headers: { authorization: `Bearer ${machineApp}` },
        });
        expect.soft(revoked.statusCode, revoked.body).toBe(403);
        expect.soft(revoked.json()).toMatchObject({ error: 'present_user_required' });
        expect(await db.machineGrant.count({ where: { machineId: machine.id } })).toBe(0);
        expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).revokedAt).toBeNull();
    });

});
