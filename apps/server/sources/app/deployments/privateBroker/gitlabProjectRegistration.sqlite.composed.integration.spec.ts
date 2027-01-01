import { randomBytes, randomUUID } from 'node:crypto';

import { APPROVAL_REQUEST_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { BROKER_PERMISSIONS_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BrokerApiKeyHostedJobV1Schema, deriveBrokerApiKeySigningPublicKeyV1, signBrokerApiKeyPressV1, type BrokerApiKeyPressV1, BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, BROKER_PROVIDER_REGISTRATIONS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { VERCEL_DEPLOYMENT_PLUGIN_ID_V1, VERCEL_DEPLOYMENT_TARGET_KEY_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createHostedRepositoryWebhookSealContextV1 } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { expect, it } from 'vitest';

import { createAccountTokenForTests } from '../../../../../ui/sources/dev/testkit/fixtures/accountToken';
import {
    prepareInstalledBrokerEntry, prepareInstalledBrokerPress, sealInstalledBrokerOperand,
} from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { prepareInstalledBrokerPermission, prepareInstalledSealedResultBrokerPress } from '../../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

it.each(['signed', 'unsupported', 'home-token'] as const)('registers GitLab push hooks in %s mode', async mode => {
    const homeToken = mode === 'home-token';
    const verification = homeToken ? { homeToken: true as const } : {};
    const database = await createBrokerTestDatabase();
    const homeId = 'repository-home';
    const accountId = 'repository-account';
    const brokerId = 'repository-broker';
    const keyId = 'repository-key';
    const token = randomBytes(32).toString('base64url');
    const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
    const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
    const proofLifetimeMs = 55_000;
    const pluginId = 'happier.scm.forge.gitlab';
    const actionId = formatQualifiedPluginActionId({ pluginId, localId: 'repository/register-push-webhook' });
    const repositoryId = '7301';
    const publicUrl = 'https://home.example.test/webhooks/public-route';
    const secret = homeToken ? randomBytes(32).toString('base64url') : 'whsec_' + randomBytes(32).toString('base64');
    const pat = 'glpat_repository_hook_writer';
    const requests: string[] = [];
    const broker = await createPrivateDeploymentBroker({
        databaseUrl: database.url, brokerId, key: { keyId, publicKey, privateKey }, proofLifetimeMs,
        submissionTokens: [{ homeId, token }], hostedContributions: [],
        resolveProviderAddresses: async () => ['1.1.1.1'],
        async fetchProvider(url, init) {
            const target = new URL(String(url));
            expect(target.origin).toBe('https://gitlab.com');
            expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + pat);
            const request = `${init?.method} ${target.pathname}`;
            requests.push(request);
            if (request === 'GET /api/v4/version') return Response.json({ version: '19.0.0' });
            if (request === 'POST /api/v4/projects/7301/hooks') {
                expect(JSON.parse(await new Response(init?.body).text())).toEqual({
                    url: publicUrl, push_events: true, enable_ssl_verification: true, ...(homeToken ? { token: secret } : { signing_token: secret }),
                });
                return Response.json({ id: 901 }, { status: 201 });
            }
            if (request === 'GET /api/v4/projects/7301/hooks/901') {
                return Response.json({ id: 901, ...(mode === 'signed' ? { signing_token_present: true } : {}) });
            }
            if (request === 'DELETE /api/v4/projects/7301/hooks/901') return new Response(null, { status: 204 });
            throw new Error('Unexpected GitLab request ' + request);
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
            entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'personal-access-token', destination: mode === 'signed' ? null : 'https://gitlab.com', settings: {},
                ref: { service: { pluginId, localId: 'gitlab-account' }, accountId: 'gitlab-person' } },
            secret: { credentialValues: { token: pat }, configurationValues: { baseUrl: 'https://gitlab.com' } },
        });
        if (!entry) throw new Error('Expected the App to enroll its GitLab credential');
        expect((await send(BROKER_ENTRIES_PATH_V1, entry.enrollment)).statusCode).toBe(201);
        const coordinates = { actionId, repositoryId, publicUrl };
        const context = createHostedRepositoryWebhookSealContextV1({ ...coordinates, keyId, ...verification });
        const signingSecret = await sealInstalledBrokerOperand(wrappingKey, context, secret);
        if (!signingSecret) throw new Error('Expected the App to seal the webhook secret');
        const signed = await prepareInstalledBrokerPress(authority, {
            brokerId, proofLifetimeMs, entries: [entry], actionId, input: { repositoryId, publicUrl, signingSecret, ...verification },
        });
        if (!signed) throw new Error('Expected the App to sign the registration');
        if (mode === 'signed') {
            const sealedRegistration = await prepareInstalledSealedResultBrokerPress(authority, {
                brokerId, wrappingKey, proofLifetimeMs, entries: [entry], actionId, input: signed.input, operationId: randomUUID(),
            });
            if (!sealedRegistration) throw new Error('Expected the App to sign the sealed registration');
            try {
                const refusal = await send(BROKER_JOBS_PATH_V1, sealedRegistration.job);
                expect(refusal.statusCode, refusal.body).toBe(403);
                expect(requests).toEqual([]);
            } finally {
                sealedRegistration.close();
            }
            const tokenId = randomUUID();
            const wrappingSecret = randomBytes(32);
            try {
                const permission = await prepareInstalledBrokerPermission(authority, {
                    brokerId, wrappingKey, entries: [entry],
                    subject: { kind: 'apiKey', accountId, tokenId,
                        signingPublicKey: await deriveBrokerApiKeySigningPublicKeyV1(wrappingSecret) },
                });
                if (!permission) throw new Error('Expected the App to enroll the API key');
                const enrolled = await send(BROKER_PERMISSIONS_PATH_V1, permission.enrollment);
                expect(enrolled.statusCode, enrolled.body).toBe(201);
                const readSigningActionId = formatQualifiedPluginActionId({ pluginId, localId: 'repository/read-push-webhook-signing' });
                const attempts = [
                    { actionId, input: signed.input },
                    { actionId: readSigningActionId, input: 'https://gitlab.com' },
                ];
                for (const { actionId: attemptedActionId, input } of attempts) {
                    const press: BrokerApiKeyPressV1 = { tokenId, request: {
                        v: 1, homeId, brokerId, issuedAt: signed.press.request.issuedAt, expiresAt: signed.press.request.expiresAt,
                        requester: { accountId, sessionId: null }, entries: [{ entryDigest: entry.entryDigest }],
                        actionId: attemptedActionId, operationId: randomUUID(),
                        inputDigest: computeActionInputApprovalDigestV1(attemptedActionId, input),
                    } };
                    const signature = await signBrokerApiKeyPressV1(press, wrappingSecret, randomBytes);
                    const job = BrokerApiKeyHostedJobV1Schema.parse({ apiKeyPress: { ...press, signature }, input });
                    const refusal = await send(BROKER_JOBS_PATH_V1, job);
                    expect(refusal.statusCode, refusal.body).toBe(403);
                    expect(refusal.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                }
                expect(requests).toEqual([]);
                const readSigning = await prepareInstalledBrokerPress(authority, {
                    brokerId, proofLifetimeMs, entries: [entry], actionId: readSigningActionId, input: 'https://gitlab.com',
                });
                if (!readSigning) throw new Error('Expected the App to sign the capability check');
                const result = await send(BROKER_JOBS_PATH_V1, readSigning);
                expect(result.json()).toEqual({ ok: true, result: { supportsSigning: true } });
                expect(requests.splice(0)).toEqual(['GET /api/v4/version']);
            } finally {
                wrappingSecret.fill(0);
            }
        }
        const registration = await send(BROKER_JOBS_PATH_V1, signed);
        if (mode !== 'unsupported') {
            expect(registration.statusCode, registration.body).toBe(200);
            const registrationRef = signed.press.request.operationId;
            expect(registration.json()).toEqual({ ok: true, result: { registrationRef } });
            if (homeToken) {
                const routeId = randomUUID();
                const endpointId = formatPluginWebhookEndpointIdV1(randomBytes(16));
                const verifier = await prepareInstalledBrokerEntry(authority, {
                    brokerId, wrappingKey, secret: { homeToken: true },
                    entry: {
                        entryId: randomUUID(), entryVersion: 1, authenticationModeId: BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1,
                        ref: { service: { pluginId, localId: 'gitlab-events' }, accountId: endpointId }, destination: null,
                        settings: { webhookVerifier: { routeId, endpointId, endpointRevision: 1, kind: 'gitlab_token_v1',
                            homeToken: true, repositoryOrigin: 'https://gitlab.com' } },
                    },
                });
                if (!verifier) throw new Error('Expected the App to sign the token-only verifier');
                const installed = await send(BROKER_ENTRIES_PATH_V1, verifier.enrollment);
                expect(installed.statusCode, installed.body).toBe(201);

                const trigger = { automationId: 'gitlab-push-workflow', triggerId: 'gitlab-push-trigger', triggerRevision: 1 };
                const input = {
                    brokerId, wrappingKey, entries: [entry, verifier],
                    event: { endpoint: { routeId, endpointId, endpointRevision: 1 }, verifierEntryDigest: verifier.entryDigest,
                        trigger, events: ['push'], filter: { ref: 'refs/heads/main' } },
                    target: {
                        target: VERCEL_DEPLOYMENT_TARGET_KEY_V1, environmentId: 'production', environmentRevision: 1,
                        targetLinkId: 'gitlab-push-target', targetLinkRevision: 1, source: { id: 'gitlab-source', revision: 1 }, repositoryId,
                        claim: {
                            credentialPrincipal: { kind: 'account', accountId,
                                purpose: { consumer: { pluginId: VERCEL_DEPLOYMENT_PLUGIN_ID_V1, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                                target: { kind: 'hosted', hostedCredential: { resourceId: 'broker:vercel', resourceRevision: 1 } } },
                            providerIdentity: { providerAccountId: 'vercel-team', providerResourceId: 'gitlab-project', providerEnvironment: 'production' },
                            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                            sourceMethod: 'gitIntegration', repositoryAccess: { status: 'ready',
                                repository: { kind: 'gitlab', deployment: 'https://gitlab.com', repository: 'example/project' } },
                        },
                    },
                };
                const ask = await prepareInstalledBrokerPermission(authority, { ...input, actionId: APPROVAL_REQUEST_CREATE_ACTION_ID_V1 });
                if (!ask) throw new Error('Expected the App to sign the Ask permission');
                const saved = await send(BROKER_PERMISSIONS_PATH_V1, ask.enrollment);
                expect(saved.statusCode, saved.body).toBe(201);

                const automatic = await prepareInstalledBrokerPermission(authority, {
                    ...input, actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, replaces: ask.ref,
                    event: { ...input.event, trigger: { ...trigger, triggerRevision: 2 } },
                });
                if (!automatic) throw new Error('Expected the App to sign the Automatic permission');
                const refusal = await send(BROKER_PERMISSIONS_PATH_V1, automatic.enrollment);
                expect(refusal.statusCode, refusal.body).toBe(403);
                expect(refusal.json()).toMatchObject({ ok: false, errorCode: 'gitlab_webhook_signing_unavailable' });
            }
            const off = await send(BROKER_PROVIDER_REGISTRATIONS_PATH_V1, { operation: 'remove', registrationRef });
            expect(off.json()).toEqual({ ok: true, outcome: 'removed' });
        } else {
            expect(registration.json()).toMatchObject({ ok: false, errorCode: 'gitlab_webhook_signing_unavailable' });
        }
        expect(requests).toEqual([
            'POST /api/v4/projects/7301/hooks', ...(homeToken ? [] : ['GET /api/v4/projects/7301/hooks/901']),
            'DELETE /api/v4/projects/7301/hooks/901',
        ]);
    } finally {
        await broker.close();
        await database.close();
    }
});
