import { randomBytes, randomUUID } from 'node:crypto';

import { SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { scheduledPosts, SOCIAL_BROKER_PUBLISH_ACTION_ID } from '@happier-dev/plugins-social/scheduled-posts';
import {
    BROKER_ENTRIES_PATH_V1, BrokerEntrySubmissionV1Schema, HOME_BROKER_ENTRIES_PATH_V1,
    HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, readBrokerEntryHeaderV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { expect, it, vi } from 'vitest';

import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { publishFromAccount } from '../../../../../../packages/plugins/social/src/accountPublications';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '../../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

vi.mock('socket.io-client', async original =>
    (await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

it.each(['plain', 'e2ee'] as const)('connects, renews, publishes, repeats and disconnects through the App owners (%s)', mode =>
    exerciseBrokerAccount(mode));

it('refuses a taken entry ID and keeps the foreign identity out of Connect and the account list', () =>
    exerciseBrokerAccount('e2ee', { takeFirstEntry: true }));

it('removes the App account on confirmed Disconnect after losing its signing device', () =>
    exerciseBrokerAccount('plain', { loseSigningDevice: true }));

it('reconnects from the retained Home credential after an activated reconnect loses its write', () =>
    exerciseBrokerAccount('e2ee', { reconnect: true }));

it('returns the confirmed links when a thread response is lost', () =>
    exerciseBrokerAccount('e2ee', { loseThreadResponse: true }));

async function exerciseBrokerAccount(mode: 'plain' | 'e2ee', options?: {
    takeFirstEntry?: boolean; loseSigningDevice?: boolean; reconnect?: boolean; loseThreadResponse?: boolean;
}) {
    const brokerOrigin = 'https://broker.internal.test';
    const submitToken = randomBytes(32).toString('base64url');
    const home = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, tempDirPrefix: 'broker-social-app-', env: {
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
    } });
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const homeApi = createAuthenticatedTestApp({ authentication: 'real' });
    const storage = await createBrokerTestDatabase();
    let broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    try {
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected the Home identity');
        const { id: accountId } = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}) } });
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const credentials = { token, ...(mode === 'e2ee' ? { secret: encodeBase64(randomBytes(32), 'base64url') } : {}) };
        const homeOrigin = 'https://social-home.test';
        const serverId = await homes.addHome({ name: 'Social Home', serverUrl: homeOrigin, serverIdentityId: homeId,
            accountId, credentials, accountEncryptionMode: mode });
        if (mode === 'e2ee') homes.answer(serverId, '/v1/account/encryption/currentness', {
            body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
        });
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const keyId = 'installed-social-key';
        const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
        const pin = { v: 1 as const, homeOrigin, homeId, brokerId: 'social-broker', wrappingKey,
            callbackUrl: `${brokerOrigin}/v1/broker/oauth/callback`,
            appCallbackUrl: 'https://app.test/oauth/connected-account/callback', proofLifetimeMs: 55_000 };
        const providerCalls: string[] = [];
        const publishedThreadParts: string[] = [];
        const foreignDisplayName = 'Foreign Broker Name';
        let authorizingForeignEntry = false;
        broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: pin.brokerId,
            proofLifetimeMs: pin.proofLifetimeMs, key: { keyId, publicKey, privateKey },
            oauthCallbackUrl: pin.callbackUrl, oauthAppCallbackUrl: pin.appCallbackUrl, submissionTokens: [{ homeId, token: submitToken }],
            resolveProviderAddresses: async () => ['1.1.1.1'], async fetchProvider(target, init) {
                const path = new URL(String(target)).pathname;
                if (path.endsWith('/oauth2/token')) {
                    const form = await new Response(init?.body).text();
                    const grant = new URLSearchParams(form).get('grant_type');
                    providerCalls.push(grant ?? path);
                    return Response.json(grant === 'refresh_token'
                        ? { access_token: 'fresh-access', refresh_token: 'fresh-refresh', expires_in: 3600 }
                        : { access_token: 'expired-access', refresh_token: 'pending-refresh', expires_in: 0.000001 });
                }
                providerCalls.push(path);
                if (path.endsWith('/users/me')) return Response.json({ data: { id: 'vendor-user', username: 'broker-user', name: authorizingForeignEntry ? foreignDisplayName : 'Broker User' } });
                expect(path).toBe('/2/tweets');
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fresh-access');
                const body = await new Response(init?.body).json();
                if (options?.loseThreadResponse) {
                    const number = publishedThreadParts.push(body.text);
                    if (number === 3) throw new Error('Provider response lost');
                    return Response.json({ data: { id: `vendor-post-${number}` } }, { status: 201 });
                }
                expect(body).toEqual({ text: 'Compose through the Broker' });
                return Response.json({ data: { id: 'vendor-post' } }, { status: 201 });
            },
        });
        const privateApp = broker.app;
        const originalFetch = globalThis.fetch;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== brokerOrigin) return originalFetch(input, init);
            const answer = await privateApp.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            return new Response(answer.body, { status: answer.statusCode });
        });
        registerHomeBrokerRoutes(homeApi);
        registerQualifiedConnectedAccountCredentialRoutesV4(homeApi);
        const disconnection: string[] = [];
        let replayedPress = false;
        let dropNextCredentialWrite = false;
        const enrolledEntryIds: string[] = [];
        async function takeEntryId(entry: ReturnType<typeof BrokerEntrySubmissionV1Schema.parse>['entry']) {
            const { prepareInstalledBrokerOAuthEntry } = await import('../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming');
            const claimant = await prepareInstalledBrokerOAuthEntry({
                homeId, accountId, credentials: { token, secret: encodeBase64(randomBytes(32), 'base64url') },
                isCurrent: () => true,
            }, {
                brokerId: pin.brokerId, wrappingKey, callbackUrl: pin.callbackUrl, appCallbackUrl: pin.appCallbackUrl,
                authorizeOrigin: 'https://x.com', entry: readBrokerEntryHeaderV1(entry), configurationValues: { clientSecret: 'fixture-secret' },
            });
            if (!claimant) throw new Error('Expected the Home to prepare a separately signed entry');
            const postEntry = (payload: unknown) => privateApp.inject({ method: 'POST', url: BROKER_ENTRIES_PATH_V1,
                headers: { authorization: `Bearer ${submitToken}`, 'content-type': 'application/json' }, payload: JSON.stringify(payload) });
            authorizingForeignEntry = true;
            try {
                const start = await postEntry(claimant.enrollment);
                expect(start.statusCode).toBe(201);
                const authorizationUrl = claimant.openUrl(start.json());
                const state = authorizationUrl && new URL(authorizationUrl).searchParams.get('state');
                if (!state) throw new Error('Expected a state for the separately signed entry');
                const returned = await privateApp.inject({ method: 'GET', url: `/v1/broker/oauth/callback?${new URLSearchParams({ state, code: 'fixture-code' })}` });
                expect(returned.statusCode).toBe(303);
                const activation = claimant.prepareActivation(String(returned.headers.location));
                if (!activation) throw new Error('Expected a return value for the separately signed entry');
                const activated = await postEntry(activation);
                expect(claimant.readCompletion(activated.json())).toMatchObject({ displayName: foreignDisplayName });
                return start.body;
            } finally {
                authorizingForeignEntry = false;
                claimant.close();
            }
        }
        connection = await restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId, credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: async (input, init) => {
                const url = new URL(String(input));
                if (!url.pathname.startsWith('/v1/broker/') && !url.pathname.startsWith('/v4/connect/qualified/credential')
                    && url.pathname !== '/v4/connect/qualified/accounts' && url.pathname !== '/v4/connect/qualified/configuration') {
                    return homes.request(input, init);
                }
                const method = (init?.method ?? 'GET') as 'GET' | 'POST' | 'DELETE';
                const request = { method, url: url.pathname + url.search,
                    headers: Object.fromEntries(new Headers(init?.headers)), ...(init?.body ? { payload: String(init.body) } : {}) };
                if (options?.takeFirstEntry && url.pathname === HOME_BROKER_ENTRIES_PATH_V1 && request.payload) {
                    const enrollment = BrokerEntrySubmissionV1Schema.parse(JSON.parse(request.payload));
                    if (enrollment.sealedSecret) {
                        enrolledEntryIds.push(enrollment.entry.entryId);
                        if (enrolledEntryIds.length === 1) {
                            const foreignAnswer = await takeEntryId(enrollment.entry);
                            expect((await homeApi.inject(request)).statusCode).toBe(403);
                            // The Home can relay the other entry's real sealed answer as if it were the App's.
                            return new Response(foreignAnswer, { status: 201 });
                        }
                    }
                }
                if (dropNextCredentialWrite && method === 'POST' && url.pathname === '/v4/connect/qualified/credential') {
                    dropNextCredentialWrite = false;
                    return new Response(null, { status: 503 });
                }
                const response = await homeApi.inject(request);
                if (url.pathname === HOME_BROKER_JOBS_PATH_V1 && response.statusCode === 200) {
                    const replay = await homeApi.inject(request);
                    expect(replay.statusCode).toBe(200);
                    expect(replay.json()).toEqual(response.json());
                    replayedPress = true;
                }
                if (url.pathname === HOME_BROKER_WITHDRAW_ENTRY_PATH_V1) disconnection.push(`withdrawal:${response.statusCode}`);
                if (method === 'DELETE') disconnection.push(url.searchParams.get('reviewOnly') === 'true' ? 'review' : 'delete');
                return new Response(response.body, { status: response.statusCode });
            } });
        const [accountModule, config, appBroker, persistence, actions, socialSchedule, scope] = await Promise.all([
            import('../../../../../ui/sources/sync/ops/actions/actionAccountContext'),
            import('../../../../../ui/sources/sync/runtime/appConfig'),
            import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountBroker'),
            import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountCredentialPersistence'),
            import('../../../../../ui/sources/sync/ops/actions/connectedServiceActionDeps'),
            import('../../../../../ui/sources/sync/ops/actions/socialScheduleBroker'),
            import('../../../../../ui/sources/sync/domains/scope/activeServerAccountScope'),
        ]);
        // Supply the installed build fact at the App's configuration boundary.
        vi.spyOn(config, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: pin });
        const account = await accountModule.captureLazyActionAccountContext(connection.serverId);
        try {
            const app = appBroker.createUiConnectedAccountBroker(account);
            if (!app) throw new Error('Expected the installed App Broker');
            const ref = { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' }, accountId: 'app-publisher' };
            const begin = (
                expectedCredentialRevision: Parameters<typeof app.begin>[0]['expectedCredentialRevision'] = null,
                expectedConfigurationRevision: Parameters<typeof app.begin>[0]['expectedConfigurationRevision'] = null,
            ) => app.begin({ ref, modeId: 'oauth', authorizeOrigin: 'https://x.com',
                settings: { clientId: 'fixture-client' }, secrets: { clientSecret: 'fixture-secret' },
                expectedCredentialRevision, expectedConfigurationRevision,
                stagedAccountConfigurationContent: { values: { clientId: 'fixture-client' }, secretRefs: {},
                    secretValues: { clientSecret: 'fixture-secret' } } });
            const listAccounts = async () => {
                const query = new URLSearchParams({ service: JSON.stringify(ref.service) });
                const list = await homeApi.inject({
                    method: 'GET', url: `/v4/connect/qualified/accounts?${query}`,
                    headers: { authorization: `Bearer ${token}` },
                });
                expect(list.statusCode).toBe(200);
                expect(list.body).not.toContain(foreignDisplayName);
                return list.json().accounts;
            };
            if (options?.takeFirstEntry) {
                await expect(begin()).rejects.toMatchObject({ code: 'broker_operation_unavailable' });
                expect(await listAccounts()).toEqual([]);
            }
            const finish = async (attempt: Awaited<ReturnType<typeof begin>>) => {
                try {
                    const state = new URL(attempt.authorizationUrl).searchParams.get('state');
                    if (!state) throw new Error('Expected an OAuth state');
                    const returned = await privateApp.inject({ method: 'GET',
                        url: `/v1/broker/oauth/callback?${new URLSearchParams({ state, code: 'fixture-code' })}` });
                    expect(returned.statusCode).toBe(303);
                    return await attempt.complete(String(returned.headers.location));
                } finally { attempt.close(); }
            };
            expect(await finish(await begin())).toEqual(ref);
            const owner = persistence.createUiConnectedAccountCredentialPersistence(account);
            const saved = await owner.readCredential(ref);
            expect(saved).toMatchObject({ metadata: { secretLocation: 'broker' }, content: { t: mode === 'plain' ? 'plain' : 'encrypted' } });
            if (options?.takeFirstEntry) {
                expect(enrolledEntryIds).toHaveLength(2);
                expect(enrolledEntryIds[1]).not.toBe(enrolledEntryIds[0]);
                expect(await owner.readBrokerCredential(ref)).toMatchObject({ completion: { displayName: 'Broker User' } });
                expect(await listAccounts()).toEqual([expect.objectContaining({ ref })]);
                return;
            }
            if (options?.reconnect) {
                const incumbent = await owner.readBrokerCredential(ref);
                if (!saved || !incumbent) throw new Error('Expected a retained Broker credential');
                const reconnect = () => begin(saved.credentialRevision, saved.configurationRevision);
                dropNextCredentialWrite = true;
                await expect(finish(await reconnect())).rejects.toThrow();
                expect(dropNextCredentialWrite).toBe(false);
                expect((await owner.readBrokerCredential(ref))?.entryDigest).toBe(incumbent.entryDigest);
                expect(await finish(await reconnect())).toEqual(ref);
                const replacement = await owner.readBrokerCredential(ref);
                expect(replacement?.signedEntry.entry.replaces).toBe(incumbent.entryDigest);
                expect(replacement?.entryDigest).not.toBe(incumbent.entryDigest);
                return;
            }
            if (options?.loseSigningDevice) {
                const [{ plainInstalledBrokerSignerKey }, { removeDeviceLocalStorageString }] = await Promise.all([
                    import('../../../../../ui/sources/sync/ops/actions/plainInstalledBrokerSigner'),
                    import('../../../../../ui/sources/auth/storage/deviceLocalStorage'),
                ]);
                await removeDeviceLocalStorageString(await plainInstalledBrokerSignerKey(homeId, accountId));
                const actionId = CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1;
                const invoke = actions.createUiConnectedServiceAction(account);
                const input = { account: ref, expectedCredentialRevision: saved?.credentialRevision, cleanupGroupReferences: false };
                const context = { surface: 'ui', authority: 'present_user' } as const;
                await expect(invoke({ actionId, input, context })).rejects.toMatchObject({ code: 'broker_signer_unavailable' });
                expect(await owner.readCredential(ref)).not.toBeNull();
                const disconnect = await invoke({ actionId, input, context: { ...context, presentUserConfirmation: { actionId } } });
                expect(disconnect).toMatchObject({ status: 'revoked', remoteStatus: 'remoteNotAttempted' });
                expect(disconnection).toEqual(['review', 'review', 'delete']);
                expect(providerCalls).toEqual(['authorization_code', '/2/users/me']);
                expect(await owner.readCredential(ref)).toBeNull();
                return;
            }
            const configuration = await owner.readConfiguration(ref);
            if (!configuration) throw new Error('Expected the retained public configuration');
            expect(await owner.content.open('configuration', undefined, configuration.configurationContent)).toEqual({
                values: { clientId: 'fixture-client' }, secretRefs: {},
            });
            if (options?.loseThreadResponse) {
                const entry = await owner.readBrokerCredential(ref);
                if (!entry) throw new Error('Expected the retained connected account');
                const texts = ['First post', 'Second post', 'Third post'];
                const history = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID }).collection;
                const invocationId = randomUUID();
                let historyId: string | undefined;
                const context = {
                    invocationId, invokedAtMs: Date.now(), signal: new AbortController().signal,
                    services: {
                        connectedAccounts: {
                            getBinding: async () => ({ account: ref, secretLocation: 'broker' }),
                            async runBrokerOperation({ operationId, input }: { operationId: string; input: JsonValue }) {
                                historyId = operationId;
                                const result = await app.press(entry, { actionId: SOCIAL_BROKER_PUBLISH_ACTION_ID, operationId, input });
                                return { kind: 'broker', result };
                            },
                        },
                        actions: { cloudSocialSchedule: socialSchedule },
                        storage: { account: { collection: () => history } },
                    },
                } as unknown as Parameters<typeof publishFromAccount>[1];
                const outcome = await publishFromAccount({ parts: texts.map(text => ({ text })) }, context);
                expect(outcome).toMatchObject({
                    status: 'outcome_unknown', failedIndex: 2,
                    posts: [
                        { id: 'vendor-post-1', url: expect.stringContaining('/status/vendor-post-1') },
                        { id: 'vendor-post-2', url: expect.stringContaining('/status/vendor-post-2') },
                    ],
                });
                if (!historyId) throw new Error('Expected the publication history ID');
                await expect(history.get(historyId, { signal: context.signal }))
                    .resolves.toMatchObject({ revision: 1, value: { account: ref, outcome } });
                expect(publishedThreadParts).toEqual(texts);
                expect(replayedPress).toBe(true);
                return;
            }
            const lifetime = scope.captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected an active Account');
            const publish = socialSchedule.createUiCloudSocialScheduleBroker(lifetime.scope, new AbortController().signal);
            const operationId = randomUUID();
            await expect(publish.publish!({
                operationId, targets: [{ account: ref, parts: [{ text: 'Compose through the Broker' }] }],
            })).resolves.toMatchObject({
                operationId, targets: [{ outcome: { status: 'published', posts: [{ id: 'vendor-post' }] } }],
            });
            expect(replayedPress).toBe(true);
            expect(providerCalls).toEqual(['authorization_code', '/2/users/me', 'refresh_token', '/2/tweets']);
            const disconnect = await actions.createUiConnectedServiceAction(account)({ actionId: CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1,
                input: { account: ref, expectedCredentialRevision: saved?.credentialRevision, cleanupGroupReferences: false },
                context: { surface: 'ui', authority: 'present_user' } });
            expect(disconnect).toMatchObject({ status: 'revoked', remoteStatus: 'remoteNotAttempted' });
            expect(disconnection).toEqual(['review', 'withdrawal:200', 'delete']);
            expect(await owner.readCredential(ref)).toBeNull();
        } finally { account.dispose(); }
    } finally {
        await connection?.dispose();
        vi.restoreAllMocks();
        await homes.reset();
        await homeApi.close();
        await broker?.close();
        await storage.close();
        await home.close();
    }
}
