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
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import { buildHomeLoginApprovalDecisionHttpPathV1, HOME_LOGIN_APPROVALS_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountDirectory';
import {
    ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
    AccountApiTokensCreateActionOutputV1Schema,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { createHomeEnrollmentTokenRecipient } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import type { MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { machinesRoutes } from '../machines/machinesRoutes';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';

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
    let homeServerIdentityId: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-finding12-proof-' });
        await auth.init();
        const identity = await initializeServerIdentityCache();
        if (!identity) throw new Error('Expected the Home server identity');
        homeServerIdentityId = identity;
    }, 60_000);

    afterAll(async () => {
        await closeTrackedApps();
        await harness?.close();
    });

    it('admits interactive Full Machine and unbound sign-ins across Account, Terminal and Home pairing', async () => {
        const app = createTestApp();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const createAppSignIn = () => auth.createToken(account.id, undefined, {
            signIn: 'new', kind: 'account', authority: 'present_user',
        });
        const bind = async (token: string, accessClass: MachineAccessClassV1) => {
            const signInId = (await auth.verifyToken(token))?.signIn?.id;
            if (!signInId) throw new Error('Expected the signed sign-in');
            await db.machine.create({ data: {
                id: randomUUID(), accountId: account.id, signInId, accessClass, metadata: 'test',
            } });
            return token;
        };
        const full = await bind(await createAppSignIn(), 'full');
        const restricted = await bind(await createAppSignIn(), 'restricted');
        const createTerminalSignIn = () => auth.createToken(account.id, undefined, {
            signIn: 'new', kind: 'terminal', authority: 'account_automation',
        });
        const fullTerminal = await bind(await createTerminalSignIn(), 'full');
        const restrictedTerminal = await bind(await createTerminalSignIn(), 'restricted');
        const unboundTerminal = await createTerminalSignIn();
        const device = await createAppSignIn();
        const apiToken = await auth.createApiToken({
            accountId: account.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, 'Approval denial'),
        });
        const missingPairId = randomUUID();
        const terminalPublicKey = randomBytes(32).toString('base64');
        const homeRecipient = await createHomeEnrollmentTokenRecipient(randomBytes);
        const homePublicKey = Buffer.from(homeRecipient.publicKey).toString('base64');
        homeRecipient.secretKey.fill(0);
        const cases = [
            { method: 'POST', url: '/v1/auth/account/response',
                payload: { publicKey: homePublicKey, response: 'unused', pairId: missingPairId, homeServerIdentityId, responseKind: 'tokenOnly' }, appStatus: 404 },
            { method: 'POST', url: '/v1/auth/pairing/start', payload: { direction: 'trusted_home_displays', secretHash: randomBytes(32).toString('base64url') }, appStatus: 200 },
            { method: 'GET', url: `/v1/auth/pairing/status?pairId=${missingPairId}`, appStatus: 404 },
            { method: 'POST', url: '/v1/auth/pairing/consume', payload: { pairId: missingPairId }, appStatus: 404 },
            { method: 'POST', url: '/v1/auth/response',
                payload: { publicKey: terminalPublicKey, response: 'unused', responseKind: 'tokenOnly' }, appStatus: 404 },
            { method: 'GET', url: HOME_LOGIN_APPROVALS_HTTP_PATH_V1, appStatus: 200 },
            { method: 'POST', url: buildHomeLoginApprovalDecisionHttpPathV1(missingPairId), payload: { decision: 'approve' }, appStatus: 404 },
        ] as const;
        for (const { appStatus, ...route } of cases) {
            const apiResponse = await app.inject({ ...route, headers: { authorization: `Bearer ${apiToken.token}` } });
            expect.soft(apiResponse.statusCode, `API token ${route.url}: ${apiResponse.body}`).toBe(403);
            for (const headers of [
                { authorization: `Bearer ${restricted}` },
                { authorization: `Bearer ${restrictedTerminal}` },
                { authorization: `Bearer ${unboundTerminal}` },
                { authorization: `Bearer ${fullTerminal}`, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' },
                { authorization: `Bearer ${full}`, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' },
            ]) {
                const refused = await app.inject({ ...route, headers });
                expect.soft({ url: route.url, status: refused.statusCode, payload: refused.json() }).toMatchObject({
                    url: route.url, status: 403, payload: { error: 'present_user_required' },
                });
            }
            for (const [label, token] of [['Full app', full], ['Full CLI', fullTerminal], ['unbound app', device]] as const) {
                const result = await app.inject({ ...route, headers: { authorization: `Bearer ${token}` } });
                expect.soft(result.statusCode, `${label} ${route.url}: ${result.body}`).toBe(appStatus);
            }
        }
    });

    it('uses the joined Full custody for Home pairing and token creation and keeps revoke scoped to the requester', async () => {
        const app = createTestApp();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installedAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installedToken = await auth.createApiToken({
            accountId: installedAccount.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(installedAccount.id, 'Installed Account token'),
        });
        const terminal = await auth.createToken(account.id, undefined, {
            signIn: 'new', kind: 'terminal', authority: 'account_automation',
        });
        const signInId = (await auth.verifyToken(terminal))?.signIn?.id;
        if (!signInId) throw new Error('Expected the signed terminal sign-in');
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, signInId, accessClass: 'restricted', metadata: 'test',
            driveReach: { kind: 'own_machine' },
        } });
        const headers = { authorization: `Bearer ${terminal}` };
        const pairing = () => app.inject({ method: 'GET', url: HOME_LOGIN_APPROVALS_HTTP_PATH_V1, headers });
        const create = async () => app.inject({
            method: 'POST', url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, headers,
            payload: { tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'CLI token') },
        });
        const revoke = (tokenId: string) => app.inject({
            method: 'POST', url: ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, headers, payload: { tokenId },
        });

        for (const refused of [await pairing(), await create()]) {
            expect(refused.statusCode).toBe(403);
            expect(refused.json()).toEqual({ error: 'present_user_required' });
        }
        expect(await auth.listApiTokens(account.id)).toEqual([]);

        await db.machine.update({ where: { id: machine.id }, data: { accessClass: 'full' } });
        const foreignRevoke = await revoke(installedToken.tokenId);
        expect(foreignRevoke.statusCode).toBe(200);
        expect(foreignRevoke.json()).toEqual({ revoked: false });
        expect(await auth.verifyToken(installedToken.token)).toMatchObject({ userId: installedAccount.id, authTokenKind: 'api_token' });
        let fullCustodyLookups = 0;
        const stop = observeSqliteRequests({ before: query => {
            if (query.model === 'Machine' && query.action === 'findFirst'
                && (query.args as { where?: { id?: unknown } })?.where?.id === machine.id) fullCustodyLookups++;
        } });
        const created = await (async () => {
            try {
                expect((await pairing()).statusCode).toBe(200);
                return await create();
            } finally {
                stop();
            }
        })();
        expect.soft(fullCustodyLookups).toBe(0);
        expect(created.statusCode).toBe(200);
        const { token, apiToken: { tokenId } } = AccountApiTokensCreateActionOutputV1Schema.parse(created.json());
        expect(await auth.verifyToken(token)).toMatchObject({ userId: account.id, authTokenKind: 'api_token' });
        const revoked = await revoke(tokenId);
        expect(revoked.statusCode).toBe(200);
        expect(revoked.json()).toEqual({ revoked: true });
        expect(await auth.verifyToken(token)).toBeNull();
    });

    it('admits token creation from an unbound terminal after its CLI approval but not Home pairing approval', async () => {
        // r976: the CLI's ordinary Action approval decides before this effect, so Home admits
        // the unbound ordinary terminal here. Pairing approval still needs Full custody.
        const app = createTestApp();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const terminal = await auth.createToken(account.id, undefined, {
            signIn: 'new', kind: 'terminal', authority: 'account_automation',
        });
        const headers = { authorization: `Bearer ${terminal}` };
        const pairing = await app.inject({ method: 'GET', url: HOME_LOGIN_APPROVALS_HTTP_PATH_V1, headers });
        expect(pairing.statusCode).toBe(403);
        expect(pairing.json()).toEqual({ error: 'present_user_required' });
        const created = await app.inject({
            method: 'POST', url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, headers,
            payload: { tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Unbound CLI token') },
        });
        expect(created.statusCode, created.body).toBe(200);
        const { token } = AccountApiTokensCreateActionOutputV1Schema.parse(created.json());
        expect(await auth.verifyToken(token)).toMatchObject({ userId: account.id, authTokenKind: 'api_token' });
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
