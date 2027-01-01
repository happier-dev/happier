import { randomBytes, randomUUID } from 'node:crypto';

import { BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, BROKER_PROVIDER_REGISTRATIONS_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { expect, it } from 'vitest';
import { z } from 'zod/mini';

import { createAccountTokenForTests } from '../../../../../ui/sources/dev/testkit/fixtures/accountToken';
import {
    prepareInstalledBrokerEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal, readInstalledBrokerWithdrawalReceipt,
} from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { defineBrokerHostedOperation } from './privateBrokerJobs';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

it('lets the Home renew and remove only the provider resource created by signed setup, then erases the withdrawn key even if removal fails', async () => {
    const database = await createBrokerTestDatabase();
    const homeId = 'registration-home';
    const foreignHomeId = 'another-home';
    const accountId = 'registration-account';
    const brokerId = 'registration-broker';
    const pluginId = 'test.provider-registration';
    const homeToken = randomBytes(32).toString('base64url');
    const foreignToken = randomBytes(32).toString('base64url');
    const keyId = 'registration-key';
    const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
    const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
    const proofLifetimeMs = 55_000;
    const actionId = formatQualifiedPluginActionId({ pluginId, localId: 'register' });
    const targetSchema = z.strictObject({ targetId: z.string() });
    const requests: string[] = [];
    let refusedFirstRemoval = false;
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const enteredRacingSetup = Promise.withResolvers<void>();
    const resumeRacingSetup = Promise.withResolvers<void>();
    const broker = await createPrivateDeploymentBroker({
        databaseUrl: database.url, brokerId, key: { keyId, publicKey, privateKey }, proofLifetimeMs,
        submissionTokens: [{ homeId, token: homeToken }, { homeId: foreignHomeId, token: foreignToken }],
        resolveProviderAddresses: async () => ['1.1.1.1'],
        async fetchProvider(url, init) {
            const path = new URL(String(url)).pathname;
            expect(new Headers(init?.headers).get('authorization')).toBe('Bearer dedicated-provider-key');
            requests.push(`${init?.method} ${path}`);
            if (init?.method === 'POST' && path.endsWith('first')) {
                entered.resolve();
                await resume.promise;
            }
            if (init?.method === 'POST' && path.endsWith('racing')) {
                enteredRacingSetup.resolve();
                await resumeRacingSetup.promise;
            }
            if (init?.method === 'POST') return Response.json({
                id: path.endsWith('first') ? 'issued-one' : path.endsWith('retry') ? 'issued-retry' : 'issued-two',
            });
            if (init?.method === 'PATCH') return Response.json({ expiresAt: 123456789 });
            if (path.endsWith('issued-retry') && !refusedFirstRemoval) {
                refusedFirstRemoval = true;
                return new Response(null, { status: 403 });
            }
            return new Response(null, { status: path.endsWith('issued-two') ? 403 : 204 });
        },
        hostedContributions: [{
            pluginId,
            readCredentialLifecycle: () => ({
                async materialize({ credentialValues }) {
                    if (typeof credentialValues.token !== 'string') throw new PluginError({ code: 'permission_denied' });
                    return credentialValues.token;
                },
                async refresh() { throw new Error('test token cannot refresh'); },
            }),
            operations: [{
                ...defineBrokerHostedOperation({
                    id: 'register', actionId, inputSchema: targetSchema, effect: 'write', authenticationModeIds: { fixture: ['token'] },
                    async run({ input, credentials: [credential], http, signal }) {
                        const reply = await http.request({
                            method: 'POST', redirect: 'error', url: `https://provider.test/resources/${input.targetId}`,
                            headers: { authorization: `Bearer ${credential.grant}` },
                        }, { signal });
                        const { id } = z.strictObject({ id: z.string() }).parse(JSON.parse(Buffer.from(reply.body).toString()));
                        return { target: input, providerId: id };
                    },
                }),
                registration: {
                    async remove({ target, providerId, credential, http, signal }) {
                        const { targetId } = targetSchema.parse(target);
                        const response = await http.request({
                            method: 'DELETE', redirect: 'error', url: `https://provider.test/resources/${targetId}/${providerId}`,
                            headers: { authorization: `Bearer ${credential.grant}` },
                        }, { signal });
                        if (response.status !== 204) throw new PluginError({ code: 'permission_denied' });
                    },
                    async renew({ target, providerId, credential, http, signal }) {
                        const { targetId } = targetSchema.parse(target);
                        const response = await http.request({
                            method: 'PATCH', redirect: 'error', url: `https://provider.test/resources/${targetId}/${providerId}`,
                            headers: { authorization: `Bearer ${credential.grant}` },
                        }, { signal });
                        return z.strictObject({ expiresAt: z.number() }).parse(JSON.parse(Buffer.from(response.body).toString()));
                    },
                },
            }],
        }],
    });
    try {
        const send = (url: string, payload: object, bearer = homeToken) =>
            broker.app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${bearer}` }, payload });
        const authority = {
            homeId, accountId, isCurrent: () => true,
            credentials: {
                token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: encodeBase64(randomBytes(32), 'base64url'),
            },
        };
        const entry = await prepareInstalledBrokerEntry(authority, {
            brokerId, wrappingKey,
            entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token', destination: null, settings: {},
                ref: { service: { pluginId, localId: 'fixture' }, accountId: 'provider-account' } },
            secret: { credentialValues: { token: 'dedicated-provider-key' }, configurationValues: {} },
        });
        if (!entry) throw new Error('Expected App enrollment');
        expect((await send(BROKER_ENTRIES_PATH_V1, entry.enrollment)).statusCode).toBe(201);
        const register = async (targetId: string) => {
            const signed = await prepareInstalledBrokerPress(authority, {
                brokerId, proofLifetimeMs, entries: [entry], actionId, input: { targetId },
            });
            if (!signed) throw new Error('Expected App signature for the exact registration');
            const saved = await send(BROKER_JOBS_PATH_V1, signed);
            expect(saved.statusCode, saved.body).toBe(200);
            expect(saved.json()).toEqual({ ok: true, result: { registrationRef: signed.press.request.operationId } });
            expect((await send(BROKER_JOBS_PATH_V1, signed)).json()).toEqual(saved.json());
            return signed.press.request.operationId;
        };
        const anotherEntry = await prepareInstalledBrokerEntry(authority, {
            brokerId, wrappingKey,
            entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token', destination: null, settings: {},
                ref: { service: { pluginId, localId: 'fixture' }, accountId: 'another-provider-account' } },
            secret: { credentialValues: { token: 'dedicated-provider-key' }, configurationValues: {} },
        });
        if (!anotherEntry) throw new Error('Expected another App enrollment');
        const pending = register('first');
        try {
            await entered.promise;
            const enrollment = send(BROKER_ENTRIES_PATH_V1, anotherEntry.enrollment).then(reply => reply.statusCode);
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                const completed = await Promise.race([
                    enrollment,
                    new Promise<string>(resolve => { timer = setTimeout(() => resolve('blocked by paused setup'), 2_000); }),
                ]);
                expect(completed).toBe(201);
            } finally {
                clearTimeout(timer);
            }
        } finally {
            resume.resolve();
            await pending;
        }
        const first = await pending;
        const second = await register('second');
        const registrations = BROKER_PROVIDER_REGISTRATIONS_PATH_V1;
        const change = (operation: 'renew' | 'remove', registrationRef: string, bearer?: string) =>
            send(registrations, { operation, registrationRef }, bearer);
        expect((await change('remove', first, foreignToken)).statusCode).toBe(403);
        expect((await change('remove', randomUUID())).statusCode).toBe(403);
        expect((await send(registrations, { operation: 'remove', registrationRef: first, providerId: 'issued-two' })).statusCode).toBe(403);
        expect((await change('renew', first)).json()).toEqual({ ok: true, outcome: 'renewed', expiresAt: 123456789 });
        expect((await change('remove', first)).json()).toEqual({ ok: true, outcome: 'removed' });
        expect((await change('remove', first)).json()).toEqual({ ok: true, outcome: 'removed' });
        const withdrawal = await prepareInstalledBrokerWithdrawal(authority, { brokerId, wrappingKey, proofLifetimeMs, entry });
        if (!withdrawal) throw new Error('Expected App withdrawal signature');
        const withdrew = await send(BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal);
        expect(withdrew.statusCode).toBe(200);
        expect(await readInstalledBrokerWithdrawalReceipt(authority, withdrawal, withdrew.json())).toEqual({
            entryDigest: entry.entryDigest, removalUnconfirmed: [pluginId],
        });
        const replayed = await send(BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal);
        expect(replayed.statusCode).toBe(200);
        expect(await readInstalledBrokerWithdrawalReceipt(authority, withdrawal, replayed.json()))
            .toEqual({ entryDigest: entry.entryDigest, removalUnconfirmed: [pluginId] });
        expect((await change('remove', second)).json()).toEqual({ ok: true, outcome: 'removal_unconfirmed' });
        expect((await change('renew', second)).statusCode).toBe(409);
        expect((await database.database.query(
            'SELECT withdrawn, envelope IS NULL AS erased FROM broker_credential_binding WHERE entry_digest = $1', [entry.entryDigest],
        )).rows).toEqual([{ withdrawn: true, erased: true }]);
        const retryable = await prepareInstalledBrokerPress(authority, {
            brokerId, proofLifetimeMs, entries: [anotherEntry], actionId, input: { targetId: 'retry' },
        });
        if (!retryable) throw new Error('Expected App setup signature for retryable removal');
        expect((await send(BROKER_JOBS_PATH_V1, retryable)).statusCode).toBe(200);
        const retryRef = retryable.press.request.operationId;
        expect((await change('remove', retryRef)).json()).toEqual({ ok: true, outcome: 'removal_unconfirmed' });
        expect((await change('remove', retryRef)).json()).toEqual({ ok: true, outcome: 'removed' });
        expect((await database.database.query(
            'SELECT registration->>\'removal\' AS removal FROM broker_operation WHERE operation_id = $1', [retryRef],
        )).rows).toEqual([{ removal: 'removed' }]);
        const racingSetup = await prepareInstalledBrokerPress(authority, {
            brokerId, proofLifetimeMs, entries: [anotherEntry], actionId, input: { targetId: 'racing' },
        });
        const racingWithdrawal = await prepareInstalledBrokerWithdrawal(authority, {
            brokerId, wrappingKey, proofLifetimeMs, entry: anotherEntry,
        });
        if (!racingSetup || !racingWithdrawal) throw new Error('Expected App setup and withdrawal signatures');
        const pendingSetup = send(BROKER_JOBS_PATH_V1, racingSetup);
        try {
            await enteredRacingSetup.promise;
            const reply = await send(BROKER_WITHDRAW_ENTRY_PATH_V1, racingWithdrawal);
            expect(reply.statusCode).toBe(200);
            expect(await readInstalledBrokerWithdrawalReceipt(authority, racingWithdrawal, reply.json()))
                .toEqual({ entryDigest: anotherEntry.entryDigest });
        } finally {
            resumeRacingSetup.resolve();
        }
        const refused = await pendingSetup;
        expect(refused.json()).toMatchObject({
            ok: false, errorCode: 'broker_credential_withdrawn',
            details: { outcome: 'removal_unconfirmed', pluginId },
        });
        expect((await send(BROKER_JOBS_PATH_V1, racingSetup)).json()).toEqual(refused.json());
        expect((await change('remove', racingSetup.press.request.operationId)).statusCode).toBe(403);
        expect(requests).toEqual([
            'POST /resources/first', 'POST /resources/second', 'PATCH /resources/first/issued-one',
            'DELETE /resources/first/issued-one', 'DELETE /resources/second/issued-two',
            'POST /resources/retry', 'DELETE /resources/retry/issued-retry', 'DELETE /resources/retry/issued-retry',
            'POST /resources/racing',
        ]);
    } finally {
        await broker.close();
        await database.close();
    }
});
