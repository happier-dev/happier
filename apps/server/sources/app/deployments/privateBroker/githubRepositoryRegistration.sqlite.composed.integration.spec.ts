import { randomBytes, randomUUID } from 'node:crypto';

import { BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, BROKER_PROVIDER_REGISTRATIONS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createHostedRepositoryWebhookSealContextV1 } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { expect, it } from 'vitest';

import { createAccountTokenForTests } from '../../../../../ui/sources/dev/testkit/fixtures/accountToken';
import {
    prepareInstalledBrokerEntry, prepareInstalledBrokerPress, sealInstalledBrokerOperand,
} from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

it('registers a GitHub PAT webhook from the App-signed setup and removes its exact hook by opaque reference', async () => {
    const database = await createBrokerTestDatabase();
    const homeId = 'repository-home';
    const accountId = 'repository-account';
    const brokerId = 'repository-broker';
    const keyId = 'repository-key';
    const token = randomBytes(32).toString('base64url');
    const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
    const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
    const proofLifetimeMs = 55_000;
    const pluginId = 'happier.scm.forge.github';
    const actionId = formatQualifiedPluginActionId({ pluginId, localId: 'repository/register-push-webhook' });
    const repositoryId = '7301';
    const publicUrl = 'https://home.example.test/webhooks/public-route';
    const secret = randomBytes(32).toString('base64url');
    const pat = 'github_pat_repository_hook_writer';
    const requests: string[] = [];
    const broker = await createPrivateDeploymentBroker({
        databaseUrl: database.url, brokerId, key: { keyId, publicKey, privateKey }, proofLifetimeMs,
        submissionTokens: [{ homeId, token }], hostedContributions: [],
        resolveProviderAddresses: async () => ['1.1.1.1'],
        async fetchProvider(url, init) {
            const target = new URL(String(url));
            expect(target.origin).toBe('https://api.github.com');
            expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + pat);
            const request = `${init?.method} ${target.pathname}`;
            requests.push(request);
            if (request === 'GET /repositories/7301') {
                return Response.json({ id: 7301, owner: { login: 'Acme' }, name: 'app', full_name: 'Acme/app' });
            }
            if (request === 'POST /repos/Acme/app/hooks') {
                expect(JSON.parse(await new Response(init?.body).text())).toEqual({
                    name: 'web', active: true, events: ['push'],
                    config: { url: publicUrl, content_type: 'json', secret, insecure_ssl: '0' },
                });
                return Response.json({ id: 901 }, { status: 201 });
            }
            if (request === 'DELETE /repos/Acme/app/hooks/901') return new Response(null, { status: 204 });
            throw new Error('Unexpected GitHub request ' + request);
        },
    });
    try {
        const send = (url: string, payload: object) =>
            broker.app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload });
        const authority = {
            homeId, accountId, isCurrent: () => true,
            credentials: {
                token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: encodeBase64(randomBytes(32), 'base64url'),
            },
        };
        const entry = await prepareInstalledBrokerEntry(authority, {
            brokerId, wrappingKey,
            entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'fine-grained-pat', destination: null, settings: {},
                ref: { service: { pluginId, localId: 'github-account' }, accountId: 'github-person' } },
            secret: { credentialValues: { token: pat }, configurationValues: {} },
        });
        if (!entry) throw new Error('Expected the App to enroll its GitHub credential');
        expect((await send(BROKER_ENTRIES_PATH_V1, entry.enrollment)).statusCode).toBe(201);
        const coordinates = { actionId, repositoryId, publicUrl };
        const context = createHostedRepositoryWebhookSealContextV1({ ...coordinates, keyId });
        const signingSecret = await sealInstalledBrokerOperand(wrappingKey, context, secret);
        if (!signingSecret) throw new Error('Expected the App to seal the webhook secret');
        const signed = await prepareInstalledBrokerPress(authority, {
            brokerId, proofLifetimeMs, entries: [entry], actionId, input: { repositoryId, publicUrl, signingSecret },
        });
        if (!signed) throw new Error('Expected the App to sign the registration');
        const registration = await send(BROKER_JOBS_PATH_V1, signed);
        expect(registration.statusCode, registration.body).toBe(200);
        const registrationRef = signed.press.request.operationId;
        expect(registration.json()).toEqual({ ok: true, result: { registrationRef } });
        const off = await send(BROKER_PROVIDER_REGISTRATIONS_PATH_V1, { operation: 'remove', registrationRef });
        expect(off.json()).toEqual({ ok: true, outcome: 'removed' });
        expect(requests).toEqual([
            'GET /repositories/7301', 'POST /repos/Acme/app/hooks',
            'GET /repositories/7301', 'DELETE /repos/Acme/app/hooks/901',
        ]);
    } finally {
        await broker.close();
        await database.close();
    }
});
