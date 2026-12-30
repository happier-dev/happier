import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { executeTeamCredentialShareAction } from '@happier-dev/protocol/actions/executor/teamCredentialShare';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod/mini';
import { TeamCredentialSourceCandidateListOutputV1Schema, TeamCredentialSourceCandidateV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';

import { SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social';
import type { ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import { createInMemoryAccountCollection, PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import { scheduledPosts, SOCIAL_BROKER_PUBLISH_ACTION_ID } from '@happier-dev/plugins-social/scheduled-posts';
import { SOCIAL_ACTIONS, SOCIAL_PURPOSE } from '@happier-dev/plugins-social/action-ids';
import { homeDomainActionTransportV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import {
    BROKER_ENTRIES_PATH_V1, BrokerEntrySubmissionV1Schema, HOME_BROKER_ENTRIES_PATH_V1,
    HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_SOCIAL_MEDIA_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, computeBrokerEntryDigestV1, readBrokerEntryHeaderV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';

import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { readQualifiedConnectedAccountSourceIdentityInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { prepareCurrentE2eePrivateLabelForAccount } from '@/testkit/privateLabelFixture';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { readScheduledPostHistoryPage } from '../../../../../../packages/plugins/social/src/postRecords';
import { socialAccountActions } from '../../../../../../packages/plugins/social/src/socialAccountActions';
import { publishFromAccount } from '../../../../../../packages/plugins/social/src/accountPublications';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '../../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { BROKER_SOCIAL_MEDIA_PATH } from './privateBrokerSocialMedia';

vi.mock('socket.io-client', async original =>
    (await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

vi.mock('react-native', async original => {
    const module = await original<typeof import('react-native')>();
    return { ...module, Platform: { ...module.Platform, OS: 'ios' } };
});

it.each(['plain', 'e2ee'] as const)('connects, renews, publishes, repeats and disconnects through the App owners (%s)', mode =>
    exerciseBrokerAccount(mode));

it.each(['plain', 'e2ee'] as const)('uses the typed credential reopened from Home and replaces it at the Broker (%s)', mode =>
    exerciseBrokerAccount(mode, { typed: true }));

it('refuses a taken entry ID and keeps the foreign identity out of Connect and the account list', () =>
    exerciseBrokerAccount('e2ee', { takeFirstEntry: true }));

it('removes the App account on confirmed Disconnect after losing its signing device', () =>
    exerciseBrokerAccount('plain', { loseSigningDevice: true }));

it('reconnects from the retained Home credential after an activated reconnect loses its write', () =>
    exerciseBrokerAccount('e2ee', { reconnect: true }));

it('returns the confirmed links when a thread response is lost', () =>
    exerciseBrokerAccount('e2ee', { loseThreadResponse: true }));

it.each(['plain', 'e2ee'] as const)('retains the confirmed History when a group receipt is interrupted (%s)', mode =>
    exerciseBrokerAccount(mode, { interruptGroupReceipt: true }));

it.each([false, true])('reopens a partial publication and publishes only the remaining reply (lost reply: %s)', lostReply =>
    exerciseBrokerAccount('e2ee', { continueImmediateThread: true, loseContinuationReply: lostReply }));

it('reopens a partial publication and uploads the saved picture with the remaining reply', () =>
    exerciseBrokerAccount('e2ee', { continueImmediateThread: true, pictureReply: true }));

it('publishes from the installed member App using the exact Team selection and the sharer’s Broker credential', () =>
    exerciseBrokerAccount('e2ee', { teamShare: true }));

it.each(['refused', 'unknown'] as const)('reopens a single-target Action after the second part is %s', outcome =>
    exerciseBrokerAccount('e2ee', { singleThread: outcome }));

async function exerciseBrokerAccount(mode: 'plain' | 'e2ee', options?: {
    singleThread?: 'refused' | 'unknown';
    takeFirstEntry?: boolean; loseSigningDevice?: boolean; reconnect?: boolean; loseThreadResponse?: boolean; interruptGroupReceipt?: boolean; continueImmediateThread?: boolean; pictureReply?: boolean; loseContinuationReply?: boolean; teamShare?: boolean; typed?: boolean;
}) {
    const brokerOrigin = 'https://broker.internal.test';
    const submitToken = randomBytes(32).toString('base64url');
    const home = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, tempDirPrefix: 'broker-social-app-', env: {
        HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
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
        const secret = randomBytes(32);
        const { id: accountId } = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? { ...(options?.teamShare
                ? createSignedAccountContentBinding(tweetnacl.box.keyPair.fromSecretKey(
                    resolveAccountContentSecretKey({ type: 'legacy', secret }),
                ).publicKey, tweetnacl.sign.keyPair.fromSeed(secret))
                : createSignedAccountContentBinding()),
                ...(options?.teamShare ? {} : {
                    pqSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret))),
                }),
            } : {}) } });
        if (options?.teamShare) await enrollE2eeFixtureAccount(accountId, secret);
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const credentials = { token, ...(mode === 'e2ee' ? { secret: encodeBase64(secret, 'base64url') } : {}) };
        const homeOrigin = 'https://social-home.test';
        const serverId = await homes.addHome({ name: 'Social Home', serverUrl: homeOrigin, serverIdentityId: homeId,
            accountId, credentials, accountEncryptionMode: mode });
        if (mode === 'e2ee' && !options?.teamShare) homes.answer(serverId, '/v1/account/encryption/currentness', {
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
        const attemptedReplies: { text: string; reply: unknown; media?: unknown }[] = [];
        const picture = options?.pictureReply
            ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0AAAAABJRU5ErkJggg==', 'base64')
            : undefined;
        const uploads: Buffer[] = [];
        const foreignDisplayName = 'Foreign Broker Name';
        let authorizingForeignEntry = false;
        broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: pin.brokerId,
            proofLifetimeMs: pin.proofLifetimeMs, key: { keyId, publicKey, privateKey },
            oauthCallbackUrl: pin.callbackUrl, oauthAppCallbackUrl: pin.appCallbackUrl, submissionTokens: [{ homeId, token: submitToken }],
            growthMediaEnv: {
                HAPPIER_GROWTH_MEDIA_MAX_STORED_BYTES: '1048576', HAPPIER_GROWTH_MEDIA_MAX_PLAINTEXT_BYTES: '1048576',
                HAPPIER_GROWTH_MEDIA_CONCURRENT_BODIES: '1', HAPPIER_GROWTH_MEDIA_REQUESTS_PER_GRANT: '1',
            },
            resolveProviderAddresses: async () => ['1.1.1.1'], async fetchProvider(target, init) {
                const path = new URL(String(target)).pathname;
                if (new URL(String(target)).origin === 'https://dev.to') {
                    const suppliedKey = new Headers(init?.headers).get('api-key');
                    expect(['first-key', 'next-key', 'recovered-key']).toContain(suppliedKey);
                    if (path === '/api/users/me') return Response.json({ id: 8, username: 'broker-writer', name: 'Broker Writer' });
                    expect(path).toBe('/api/articles');
                    providerCalls.push(suppliedKey!);
                    return Response.json({ id: 9, url: 'https://dev.to/broker-writer/published' }, { status: 201 });
                }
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
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fresh-access');
                const body = await new Response(init?.body).json();
                if (picture && path === '/2/media/upload') {
                    const upload = uploads.push(Buffer.from(body.media, 'base64'));
                    return Response.json({ data: { id: `media-${upload}` } }, { status: 201 });
                }
                expect(path).toBe('/2/tweets');
                if (options?.singleThread || options?.continueImmediateThread) {
                    const number = attemptedReplies.push(body);
                    if (number === 2) {
                        if (options?.singleThread === 'unknown') throw new Error('Provider response lost');
                        return Response.json({ error: 'rate_limited' }, { status: 429 });
                    }
                    return Response.json({ data: { id: `vendor-post-${number}` } }, { status: 201 });
                }
                if (options?.interruptGroupReceipt || options?.loseThreadResponse) {
                    const number = publishedThreadParts.push(body.text);
                    if (options?.loseThreadResponse && number === 3) throw new Error('Provider response lost');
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
                headers: Object.fromEntries(new Headers(init?.headers)),
                payload: url.pathname === BROKER_SOCIAL_MEDIA_PATH
                    ? Buffer.from(await new Response(init?.body).arrayBuffer())
                    : String(init?.body) });
            return new Response(answer.body, { status: answer.statusCode });
        });
        registerHomeBrokerRoutes(homeApi);
        registerQualifiedConnectedAccountCredentialRoutesV4(homeApi);
        registerTeamCredentialResourceRoutes(homeApi);
        kvRoutes(homeApi);
        if (options?.teamShare) registerAccountEncryptionRoutes(homeApi);
        const listShares = homeDomainActionTransportV1('teams.credentials.list').path;
        const createShare = homeDomainActionTransportV1('teams.credentials.create').path;
        const listEntitled = homeDomainActionTransportV1('teams.credentials.entitled.list').path;
        const disconnection: string[] = [];
        let replayedPress = false;
        let dropNextCredentialWrite = false;
        let oldCredentialRead: unknown;
        const typedMutations: string[] = [];
        let lastTypedEnrollmentDigest: string | undefined;
        let fakeWithdrawal: 'missing' | 'wrong' | 'replacement' | undefined;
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
        let dropNextPublicationReply = false;
        const requestHome: NonNullable<Parameters<typeof restoreServerAccountForTest>[0]['request']> = async (input, init) => {
            const url = new URL(String(input));
            const headers = new Headers(init?.headers);
            const readSharerCurrentness = options?.teamShare && url.pathname === '/v1/account/encryption/currentness'
                && headers.get('authorization') === `Bearer ${token}`;
            if (!readSharerCurrentness && !url.pathname.startsWith('/v1/broker/') && !url.pathname.startsWith('/v4/connect/qualified/credential')
                && url.pathname !== '/v4/connect/qualified/accounts' && url.pathname !== '/v4/connect/qualified/configuration'
                && url.pathname !== createShare && url.pathname !== listShares && url.pathname !== listEntitled
                && !url.pathname.startsWith('/v1/kv') && !url.pathname.startsWith('/v2/teams/')) {
                return homes.request(input, init);
            }
            if (url.pathname === HOME_BROKER_SOCIAL_MEDIA_PATH_V1) {
                const response = await homeApi.inject({ method: 'POST', url: url.pathname,
                    headers: Object.fromEntries(headers), payload: Buffer.from(await new Response(init?.body).arrayBuffer()) });
                return new Response(response.body, { status: response.statusCode });
            }
            const method = (init?.method ?? 'GET') as 'GET' | 'POST' | 'PUT' | 'DELETE';
            const request = { method, url: url.pathname + url.search,
                headers: Object.fromEntries(headers), ...(init?.body ? { payload: String(init.body) } : {}) };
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
            if (options?.typed && request.payload) {
                if (url.pathname === HOME_BROKER_ENTRIES_PATH_V1) {
                    const { entry } = BrokerEntrySubmissionV1Schema.parse(JSON.parse(request.payload));
                    typedMutations.push(entry.replaces ?? 'initial');
                    lastTypedEnrollmentDigest = computeBrokerEntryDigestV1(entry);
                }
                if (url.pathname === HOME_BROKER_WITHDRAW_ENTRY_PATH_V1) {
                    typedMutations.push(JSON.parse(request.payload).request.entryDigest);
                }
            }
            if (oldCredentialRead && method === 'GET' && url.pathname === '/v4/connect/qualified/credential') {
                const snapshot = oldCredentialRead;
                oldCredentialRead = undefined;
                return Response.json(snapshot);
            }
            if (dropNextCredentialWrite && method === 'POST' && url.pathname === '/v4/connect/qualified/credential') {
                dropNextCredentialWrite = false;
                return new Response(null, { status: 503 });
            }
            if (fakeWithdrawal && url.pathname === HOME_BROKER_WITHDRAW_ENTRY_PATH_V1 && request.payload) {
                if (fakeWithdrawal === 'replacement') return Response.json({
                    ok: false, errorCode: 'broker_credential_withdrawn', error: 'broker_credential_withdrawn',
                    details: { sealedAnswer: 'd3Jvbmc' },
                }, { status: 409 });
                const { request: { entryDigest } } = JSON.parse(request.payload);
                return Response.json({ ok: true, entryDigest,
                    ...(fakeWithdrawal === 'wrong' ? { sealedAnswer: 'd3Jvbmc' } : {}),
                });
            }
            const response = await homeApi.inject(request);
            if (url.pathname === HOME_BROKER_JOBS_PATH_V1 && response.statusCode === 200 && dropNextPublicationReply) {
                dropNextPublicationReply = false;
                return new Response(null, { status: 503 });
            }
            if (url.pathname === HOME_BROKER_JOBS_PATH_V1 && response.statusCode === 200) {
                const replay = await homeApi.inject(request);
                expect(replay.statusCode).toBe(200);
                expect(replay.json()).toEqual(response.json());
                replayedPress = true;
            }
            if (url.pathname === HOME_BROKER_WITHDRAW_ENTRY_PATH_V1) disconnection.push(`withdrawal:${response.statusCode}`);
            if (method === 'DELETE') disconnection.push(url.searchParams.get('reviewOnly') === 'true' ? 'review' : 'delete');
            return new Response(response.body, { status: response.statusCode });
        };
        connection = await restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId, credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: requestHome });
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
            if (options?.typed) {
                const ref = { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'devto' }, accountId: 'app-publisher' };
                const owner = persistence.createUiConnectedAccountCredentialPersistence(account);
                type Row = Awaited<ReturnType<typeof owner.readCredential>>;
                const freshApp = () => {
                    const device = appBroker.createUiConnectedAccountBroker(account);
                    if (!device) throw new Error('Expected the App to open a fresh Broker attempt');
                    return device;
                };
                const save = async (token: string, previous: Row, device = freshApp()) =>
                    device.saveTyped({
                        intent: previous ? 'reconnect' : 'connect', service: ref.service, accountId: ref.accountId,
                        authenticationModeId: 'token', expectedCredentialRevision: previous?.credentialRevision ?? null,
                        expectedCredentialConfigurationRevision: previous?.configurationRevision ?? null,
                        expectedConfigurationRevision: 'unconfigured', sourceCustody: { kind: 'host' },
                        stagedCredentials: { token, providerId: '4' }, displayName: 'Broker Writer', scopes: [],
                    });
                const publish = async (
                    broker: NonNullable<ReturnType<typeof appBroker.createUiConnectedAccountBroker>>,
                    kept: NonNullable<Awaited<ReturnType<typeof owner.readBrokerCredential>>>,
                ) => broker.press(kept, {
                    actionId: SOCIAL_BROKER_PUBLISH_ACTION_ID, operationId: randomUUID(),
                    input: { targets: [{ destination: ref, entryDigest: kept.entryDigest,
                        parts: [{ text: 'Compose through the Broker', article: { title: 'Broker article' } }] }] },
                });
                const reopen = async () => {
                    const fresh = await accountModule.captureLazyActionAccountContext(connection!.serverId);
                    try {
                        const stored = persistence.createUiConnectedAccountCredentialPersistence(fresh);
                        const snapshot = await stored.readCredential(ref);
                        expect(snapshot).toMatchObject({
                            content: { t: mode === 'plain' ? 'plain' : 'encrypted' },
                            metadata: { secretLocation: 'broker' },
                        });
                        expect(JSON.stringify(snapshot).includes('first-key') || JSON.stringify(snapshot).includes('next-key')).toBe(false);
                        const kept = await stored.readBrokerCredential(ref);
                        const broker = appBroker.createUiConnectedAccountBroker(fresh);
                        if (!kept || !broker) throw new Error('Expected the reopened typed credential');
                        expect(await publish(broker, kept)).toMatchObject({
                            targets: [{ outcome: { status: 'published', posts: [{ id: '9' }] } }],
                        });
                        return kept;
                    } finally { fresh.dispose(); }
                };
                expect(await save('first-key', null)).toMatchObject({ status: 'connected' });
                const first = await reopen();
                const original = await owner.readCredential(ref);
                if (!original) throw new Error('Expected the first Home credential');
                expect(await save('next-key', original)).toMatchObject({ status: 'connected' });
                const next = await reopen();
                expect(next.signedEntry.entry.replaces).toBe(first.entryDigest);
                await expect(publish(app, first)).rejects.toMatchObject({ code: 'broker_credential_withdrawn' });
                expect(providerCalls).toEqual(['first-key', 'next-key']);

                const { prepareInstalledBrokerEntry } = await import('../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming');
                const { entryId: _, ...foreignHeader } = readBrokerEntryHeaderV1(next.signedEntry.entry);
                const foreign = await prepareInstalledBrokerEntry({
                    homeId, accountId: 'another-account',
                    credentials: { token, secret: encodeBase64(randomBytes(32), 'base64url') }, isCurrent: () => true,
                }, {
                    brokerId: pin.brokerId, wrappingKey, entry: { ...foreignHeader, entryId: randomUUID(), replaces: first.entryDigest },
                    secret: { credentialValues: { token: 'foreign-key', providerId: '4' }, configurationValues: {} },
                });
                if (!foreign) throw new Error('Expected the other Account to sign an entry');
                const refused = await privateApp.inject({ method: 'POST', url: BROKER_ENTRIES_PATH_V1,
                    headers: { authorization: `Bearer ${submitToken}` }, payload: foreign.enrollment });
                expect(refused.statusCode).toBe(403);
                expect(refused.json()).toEqual({ ok: false, error: 'broker_operation_unavailable', errorCode: 'broker_operation_unavailable' });

                // The first Home read raced the other device. The response to the Broker refusal sees the current row.
                typedMutations.length = 0;
                oldCredentialRead = original;
                expect.soft(await save('stale-key', original)).toMatchObject({
                    status: 'conflict', code: 'connected_account_settlement_conflict',
                });
                await expect.soft(freshApp().withdraw(original)).rejects.toMatchObject({ code: 'connect_credential_mutation_superseded' });
                expect(typedMutations).toEqual([first.entryDigest, first.entryDigest]);
                expect((await owner.readBrokerCredential(ref))?.entryDigest).toBe(next.entryDigest);
                await expect(publish(app, next)).resolves.toMatchObject({ targets: [{ outcome: { status: 'published' } }] });

                const current = await owner.readCredential(ref);
                if (!current) throw new Error('Expected the current Home credential');
                typedMutations.length = 0;
                fakeWithdrawal = 'replacement';
                await expect(freshApp().withdraw(current)).rejects.toMatchObject({ code: 'broker_credential_withdrawn' });
                fakeWithdrawal = undefined;
                expect(typedMutations).toEqual([next.entryDigest]);

                dropNextCredentialWrite = true;
                await expect(save('interrupted-key', current)).rejects.toThrow();
                expect(dropNextCredentialWrite).toBe(false);
                expect((await owner.readBrokerCredential(ref))?.entryDigest).toBe(next.entryDigest);
                const interruptedDigest = lastTypedEnrollmentDigest;
                typedMutations.length = 0;
                const recovered = await save('recovered-key', current);
                expect.soft(recovered).toMatchObject({ status: 'connected' });
                if (recovered.status !== 'connected') return;
                const replacement = await reopen();
                expect(interruptedDigest).toBeDefined();
                expect(typedMutations).toEqual([next.entryDigest, interruptedDigest]);
                expect(replacement.signedEntry.entry.replaces).toBe(interruptedDigest);
                expect(providerCalls.at(-1)).toBe('recovered-key');

                const beforeDisconnect = await owner.readCredential(ref);
                if (!beforeDisconnect) throw new Error('Expected the recovered Home credential');
                dropNextCredentialWrite = true;
                await expect(save('pending-key', beforeDisconnect)).rejects.toThrow();
                expect((await owner.readBrokerCredential(ref))?.entryDigest).toBe(replacement.entryDigest);
                const pendingDigest = lastTypedEnrollmentDigest;
                typedMutations.length = 0;
                const disconnect = await actions.createUiConnectedServiceAction(account)({
                    actionId: CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1,
                    input: { account: ref, expectedCredentialRevision: beforeDisconnect.credentialRevision, cleanupGroupReferences: false },
                    context: { surface: 'ui', authority: 'present_user' },
                });
                expect(disconnect).toMatchObject({ status: 'revoked' });
                expect(pendingDigest).toBeDefined();
                expect(typedMutations).toEqual([replacement.entryDigest, pendingDigest]);
                expect(await owner.readCredential(ref)).toBeNull();
                return;
            }
            const ref = { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' }, accountId: 'app-publisher' };
            const begin = (
                expectedCredentialRevision: Parameters<typeof app.begin>[0]['expectedCredentialRevision'] = null,
                expectedConfigurationRevision: Parameters<typeof app.begin>[0]['expectedConfigurationRevision'] = null,
                destination = ref,
            ) => app.begin({ ref: destination, modeId: 'oauth', authorizeOrigin: 'https://x.com',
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
            if (options?.teamShare) {
                const memberSecret = randomBytes(32);
                const member = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(),
                    pqSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(memberSecret))),
                } });
                const memberToken = await createAccountTokenForTests(member.id, { kind: 'account', authority: 'present_user' });
                const identity = await inReadSnapshot(tx => readQualifiedConnectedAccountSourceIdentityInTx(tx, { accountId, ref }));
                if (!identity) throw new Error('Expected the credential retained by the installed sharer');
                const team = await db.team.create({ data: { name: 'Social Team' } });
                await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'owner' } });
                const { openTeamCredentialShareRecord } = await import('../../../../../ui/sources/sync/ops/teams/teamCredentialShareRecord');
                const resource = { id: randomUUID() };
                const sourcesPath = homeDomainActionTransportV1('teams.credentials.sources.list').path;
                const listSources = async (input: { teamId: string; brokerSources?: 'v1' }) => {
                    const reply = await homeApi.inject({ method: 'POST', url: sourcesPath,
                        headers: { authorization: `Bearer ${token}` }, payload: input });
                    expect(reply.statusCode, reply.body).toBe(200);
                    return reply.json();
                };
                const oldList = z.extend(TeamCredentialSourceCandidateListOutputV1Schema, {
                    candidates: z.array(z.omit(TeamCredentialSourceCandidateV1Schema, { secretLocation: true })),
                });
                const oldPage = oldList.parse(await listSources({ teamId: team.id }));
                expect(oldPage.candidates).not.toContainEqual(expect.objectContaining({ source: expect.objectContaining({ target: { kind: 'account', account: ref } }) }));
                expect(TeamCredentialSourceCandidateListOutputV1Schema.parse(await listSources({ teamId: team.id, brokerSources: 'v1' })).candidates)
                    .toContainEqual(expect.objectContaining({ secretLocation: 'broker', source: expect.objectContaining({ target: { kind: 'account', account: ref } }) }));
                const displayName = await prepareCurrentE2eePrivateLabelForAccount(accountId, {
                    entity: 'team_credential_resource', field: 'displayName', id: resource.id,
                }, 'Shared publisher', { teamIds: [team.id] });
                const result = await executeTeamCredentialShareAction({
                    kind: 'create', openRecord: () => openTeamCredentialShareRecord(account),
                    readResource: async () => { throw new Error('Unexpected read on initial Share'); },
                    input: {
                        resourceId: resource.id, teamId: team.id, displayName,
                        source: { v: 1, kind: 'connected_account', target: { kind: 'account', account: ref },
                            credentialIncarnation: identity.incarnation },
                        deliveryPolicy: { preferredAllowedModes: ['brokered'] }, sessionUsePolicy: 'personal_allowed',
                        brokerPlacement: null, requestPolicy: null, allMembersAllowedRoutes: ['brokered'],
                        groupGrants: [], memberGrants: [], usageLimits: [],
                    },
                    callHome: async payload => {
                        const reply = await homeApi.inject({ method: 'POST', url: createShare,
                            headers: { authorization: `Bearer ${token}` }, payload });
                        expect(reply.statusCode, reply.body).toBe(200);
                        return reply.json();
                    },
                });
                expect(result).toMatchObject({ id: resource.id });
                await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
                const catalog = async () => {
                    const answer = await homeApi.inject({ method: 'POST', url: listEntitled, headers: { authorization: `Bearer ${memberToken}` },
                        payload: { teamId: team.id, resourceId: resource.id } });
                    expect(answer.statusCode, answer.body).toBe(200);
                    return answer.json().resources[0];
                };
                expect(await catalog()).toMatchObject({
                    readiness: { kind: 'source_unavailable', reason: 'share_again_required' }, connectedServiceSelections: [],
                });
                const sharerLifetime = scope.captureActiveServerAccountScopeLifetime();
                if (!sharerLifetime) throw new Error('Expected the installed sharer');
                await appBroker.reconcileUiTeamBrokerPermissions(sharerLifetime.scope, new AbortController().signal);
                const { connectedServiceSelections: [selection] } = await catalog();
                expect(selection).toEqual({ source: 'team_resource', resourceId: resource.id, deliveryMode: 'brokered' });
                await connection.dispose();
                const memberCredentials = { token: memberToken, secret: encodeBase64(memberSecret, 'base64url') };
                await homes.addHome({ name: 'Social Home', serverUrl: homeOrigin, serverIdentityId: homeId,
                    accountId: member.id, credentials: memberCredentials, accountEncryptionMode: 'e2ee' });
                homes.answer(serverId, '/v1/account/encryption/currentness', {
                    body: createAccountEncryptionCurrentnessFixtureForCredentials(memberCredentials),
                });
                connection = await restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId: member.id,
                    credentials: memberCredentials, configureSocket: configureConnectedServerSocketBoundary, request: requestHome });
                const [availability, services, social] = await Promise.all([
                    import('../../../../../ui/sources/sync/domains/plugins/availability/projection'),
                    import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountActionServices'),
                    import('../../../../../../packages/plugins/social/src/manifest'),
                ]);
                const accountLifetime = scope.captureActiveServerAccountScopeLifetime();
                if (!accountLifetime) throw new Error('Expected the installed member');
                const manifestResult = ingestPluginManifestV2(social.PLUGIN_MANIFEST);
                if (!manifestResult.ok) throw new Error(JSON.stringify(manifestResult.diagnostics));
                const { manifest } = manifestResult;
                await (await import('../../../../../ui/sources/sync/domains/plugins/availability/bundledPluginUiArtifactsLoader')).loadBundledPluginUiArtifacts();
                availability.replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope, snapshot: {
                    availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId: manifest.id, response: {
                        availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                        intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
                            offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                        release: { ref: { pluginId: manifest.id, version: manifest.version }, normalizedManifest: manifest,
                            archiveDigestSha256: `sha256:${'a'.repeat(64)}`, collectionContracts: [], uiSlots: [],
                            packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
                    } }],
                } });
                const installed = availability.readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(manifest.id);
                if (installed.kind !== 'available') throw new Error(JSON.stringify(installed));
                const service = services.createUiConnectedAccountActionServices({
                    pluginId: manifest.id, actionId: SOCIAL_ACTIONS.publish, actionInput: { account: { teamId: team.id, selection } },
                    occurrenceId: installed.custodyId, accountLifetime, signal: new AbortController().signal,
                    isCurrent: () => true, registerRawForRedaction: () => {},
                });
                const binding = await service.getBinding(SOCIAL_PURPOSE);
                expect(binding).toMatchObject({ account: ref, secretLocation: 'broker' });
                const press = { account: ref, purpose: SOCIAL_PURPOSE, operationId: randomUUID(),
                    input: { parts: [{ text: 'Compose through the Broker' }] } };
                await expect(service.runBrokerOperation({ ...press, account: { ...ref, accountId: 'private-same-service' } }))
                    .rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
                expect(providerCalls).toEqual(['authorization_code', '/2/users/me']);
                await expect(service.runBrokerOperation(press)).resolves.toMatchObject({
                    kind: 'broker', result: { status: 'published', posts: [{ id: 'vendor-post' }] },
                });
                expect(providerCalls).toEqual(['authorization_code', '/2/users/me', 'refresh_token', '/2/tweets']);
                expect(replayedPress).toBe(true);
                return;
            }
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
            if (!saved) throw new Error('Expected the retained Broker credential');
            for (const receipt of ['missing', 'wrong'] as const) {
                fakeWithdrawal = receipt;
                await expect(app.withdraw(saved)).rejects.toMatchObject({ code: 'broker_operation_unavailable' });
                expect(await owner.readCredential(ref)).toEqual(saved);
            }
            fakeWithdrawal = undefined;
            const configuration = await owner.readConfiguration(ref);
            if (!configuration) throw new Error('Expected the retained public configuration');
            expect(await owner.content.open('configuration', undefined, configuration.configurationContent)).toEqual({
                values: { clientId: 'fixture-client' }, secretRefs: {},
            });
            const lifetime = scope.captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected an active Account');
            const publish = socialSchedule.createUiCloudSocialScheduleBroker(lifetime.scope, new AbortController().signal);
            if (options?.loseThreadResponse) {
                const texts = ['First post', 'Second post', 'Third post'];
                const history = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID }).collection;
                const context = {
                    invocationId: randomUUID(), invokedAtMs: Date.now(), signal: new AbortController().signal,
                    services: {
                        connectedAccounts: { getBinding: async () => ({ account: ref, secretLocation: 'broker' }) },
                        actions: { cloudSocialSchedule: publish },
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
                const page = await history.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'asc' }, { signal: context.signal });
                expect(page.rows).toHaveLength(1);
                expect(page.rows[0]).toMatchObject({ revision: 1, value: { account: ref, outcome } });
                expect(publishedThreadParts).toEqual(texts);
                expect(replayedPress).toBe(true);
                return;
            }
            if (options?.singleThread) {
                const history = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID }).collection;
                const signal = new AbortController().signal;
                const context = {
                    surface: 'ui', invocationId: randomUUID(), invokedAtMs: Date.now(), signal,
                    services: {
                        connectedAccounts: { getBinding: async () => ({ account: ref, secretLocation: 'broker' }) },
                        actions: { cloudSocialSchedule: publish, execute: async () => {
                            throw new Error('The Computer cannot open a Broker credential');
                        } },
                        storage: { account: { collection: () => history } },
                    },
                } as unknown as Parameters<typeof publishFromAccount>[1];
                const action = socialAccountActions[SOCIAL_ACTIONS.publish];
                const parts = [{ text: 'Confirmed parent' }, { text: 'Remaining reply' }];
                const result = await action.run(action.inputSchema.parse({ parts }), context);
                const status = options.singleThread === 'unknown' ? 'outcome_unknown' : 'partial';
                expect(result).toMatchObject({ status, failedIndex: 1, posts: [{ id: 'vendor-post-1' }] });
                const appContext = { ...context, surface: 'ui' as const, signal, invocationId: randomUUID(),
                    services: { ...context.services,
                        actions: { ...context.services.actions, cloudSocialSchedule: socialSchedule.createUiCloudSocialScheduleBroker(lifetime.scope, signal) },
                    },
                };
                const reopen = async () => {
                    const page = await readScheduledPostHistoryPage(undefined, appContext as Parameters<typeof readScheduledPostHistoryPage>[1]);
                    if (!('rows' in page)) throw new Error('Expected the Account publication history');
                    return page.rows;
                };
                const [previous] = await reopen();
                expect(previous?.value.outcome).toMatchObject({ status, posts: [{ id: 'vendor-post-1' }] });
                const input = action.inputSchema.parse({ scheduledPostId: previous!.rowId, startIndex: 1, parts: parts.slice(1) });
                if (status === 'outcome_unknown') {
                    await expect(action.run(input, appContext)).rejects.toMatchObject({ code: 'already_settled' });
                    expect(attemptedReplies).toHaveLength(2);
                    return;
                }
                const outsideAccount = { ...appContext, services: { ...appContext.services,
                    connectedAccounts: { ...appContext.services.connectedAccounts,
                        getBinding: async () => ({ account: { ...ref, accountId: 'other-publisher' }, secretLocation: 'broker' }) },
                } } as typeof appContext;
                await expect(action.run(input, outsideAccount)).rejects.toMatchObject({ code: 'connected_account_not_authorized' });
                expect(attemptedReplies).toHaveLength(2);
                const requests = await Promise.allSettled([
                    action.run(input, appContext),
                    action.run(input, { ...appContext, invocationId: randomUUID() }),
                ]);
                expect(requests).toContainEqual({ status: 'fulfilled', value: expect.objectContaining({
                    status: 'published', posts: [expect.objectContaining({ id: 'vendor-post-1' }), expect.objectContaining({ id: 'vendor-post-3' })],
                }) });
                expect(await reopen()).toEqual([expect.objectContaining({ rowId: previous!.rowId, value: expect.objectContaining({
                    outcome: expect.objectContaining({ status: 'published' }),
                }) })]);
                await expect(action.run(input, appContext)).rejects.toMatchObject({ code: 'already_settled' });
                expect(attemptedReplies).toEqual([
                    { text: 'Confirmed parent' },
                    { text: 'Remaining reply', reply: { in_reply_to_tweet_id: 'vendor-post-1' } },
                    { text: 'Remaining reply', reply: { in_reply_to_tweet_id: 'vendor-post-1' } },
                ]);
                return;
            }
            if (options?.continueImmediateThread) {
                const history = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID }).collection;
                const signal = new AbortController().signal;
                const action = socialAccountActions[SOCIAL_ACTIONS.publish];
                const artifactId = randomUUID();
                const revision = { bodyVersion: 1 };
                const context = {
                    invokedAtMs: Date.now(), signal,
                    services: {
                        connectedAccounts: { getBinding: async () => ({ account: ref, secretLocation: 'broker' }) },
                        actions: { cloudSocialSchedule: publish, async execute(id: string, input: unknown, options?: ActionExecutionOptions) {
                            if (id !== 'artifact.get' || !picture) throw new Error(`Unexpected Account Action ${id}`);
                            expect(input).toEqual({ artifactId, revision });
                            options?.artifactBinaryTransfer?.opened?.(artifactId, picture);
                            return { artifact: { revision, body: {
                                sha256: createHash('sha256').update(picture).digest('hex'),
                                mime: 'image/png', sizeBytes: picture.byteLength,
                            } } };
                        } },
                        storage: { account: { collection: () => history } },
                    },
                } as unknown as Parameters<typeof publishFromAccount>[1];
                const reply = { text: 'Remaining reply', ...(picture ? { media: [{ path: 'picture.png', artifactId, artifactRevision: revision }] } : {}) };
                const result = await action.run(action.inputSchema.parse({
                    targets: [{ account: ref, parts: [{ text: 'Confirmed parent' }, reply] }],
                }), context);
                expect(result).toMatchObject({ targets: [{ outcome: { status: 'partial', posts: [{ id: 'vendor-post-1' }], failedIndex: 1 } }] });
                const historyPage = () => history.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'asc' }, { signal });
                const [previous] = (await historyPage()).rows;
                expect(previous?.value.outcome).toMatchObject({ status: 'partial' });
                const continuation = action.inputSchema.parse({
                    account: ref, scheduledPostId: previous!.rowId, startIndex: 1, parts: previous!.value.parts.slice(1),
                });
                const later = { ...context, invokedAtMs: context.invokedAtMs + 1 };
                const olderApp = { ...later, services: { ...later.services, actions: {
                    ...later.services.actions, cloudSocialSchedule: { ...publish!, continuePublication: undefined },
                } } };
                await expect(action.run(continuation, olderApp)).rejects.toMatchObject({ code: 'broker_signer_unavailable' });
                expect(attemptedReplies).toHaveLength(2);
                if (options.loseContinuationReply) {
                    dropNextPublicationReply = true;
                    await expect(action.run(continuation, later)).rejects.toMatchObject({ code: 'broker_operation_unavailable' });
                    expect(attemptedReplies).toHaveLength(3);
                    await expect(action.run(continuation, { ...later, invokedAtMs: later.invokedAtMs + 1 })).rejects.toThrow();
                    expect(attemptedReplies).toHaveLength(3);
                    expect((await historyPage()).rows[0]?.value.outcome).toMatchObject({ status: 'partial' });
                    return;
                }
                await expect(action.run(continuation, later)).resolves.toMatchObject({
                    status: 'published', posts: [{ id: 'vendor-post-1' }, { id: 'vendor-post-3' }],
                });
                expect((await historyPage()).rows).toEqual([
                    expect.objectContaining({ rowId: previous!.rowId, value: expect.objectContaining({
                        outcome: expect.objectContaining({ status: 'published', posts: [
                            expect.objectContaining({ id: 'vendor-post-1' }), expect.objectContaining({ id: 'vendor-post-3' }),
                        ] }),
                    }) }),
                ]);
                await expect(action.run(continuation, later)).rejects.toMatchObject({ code: 'already_settled' });
                expect(attemptedReplies).toEqual([
                    { text: 'Confirmed parent' },
                    { text: 'Remaining reply', reply: { in_reply_to_tweet_id: 'vendor-post-1' }, ...(picture && { media: { media_ids: ['media-1'] } }) },
                    { text: 'Remaining reply', reply: { in_reply_to_tweet_id: 'vendor-post-1' }, ...(picture && { media: { media_ids: ['media-2'] } }) },
                ]);
                if (picture) expect(uploads).toEqual([picture, picture]);
                return;
            }
            if (options?.interruptGroupReceipt) {
                const second = { ...ref, accountId: 'publisher-second' };
                const third = { ...ref, accountId: 'publisher-third' };
                expect(await finish(await begin(null, null, second))).toEqual(second);
                expect(await finish(await begin(null, null, third))).toEqual(third);
                await storage.database.exec(`
                    CREATE FUNCTION refuse_second_group_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
                    BEGIN
                        IF OLD.result #>> '{progress,result,targets,1,outcome,status}' = 'outcome_unknown'
                            AND NEW.result #>> '{progress,result,targets,1,outcome,status}' = 'published' THEN
                            RAISE EXCEPTION 'Injected failure writing the second provider receipt';
                        END IF;
                        RETURN NEW;
                    END $$;
                    CREATE TRIGGER refuse_second_group_receipt BEFORE UPDATE OF result ON broker_operation
                        FOR EACH ROW EXECUTE FUNCTION refuse_second_group_receipt();
                `);
                const history = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID }).collection;
                const signal = new AbortController().signal;
                const context = {
                    invokedAtMs: Date.now(), signal,
                    services: {
                        connectedAccounts: { getBinding: async (_purpose: string, { expectedAccount }: { expectedAccount: typeof ref }) => ({ account: expectedAccount, secretLocation: 'broker' }) },
                        actions: { cloudSocialSchedule: publish },
                        storage: { account: { collection: () => history } },
                    },
                } as unknown as Parameters<typeof publishFromAccount>[1];
                const destinations = [ref, second, third];
                const posts = ['First target complete', 'Second target in flight', 'Third target untouched'];
                const result = await publishFromAccount({ targets: destinations.map((account, index) => ({
                    account, parts: [{ text: posts[index]! }],
                })) }, context);
                expect(publishedThreadParts).toEqual(posts.slice(0, 2));
                expect(result).toMatchObject({ targets: [
                    { account: ref, outcome: { status: 'published', posts: [{ id: 'vendor-post-1' }] } },
                    { account: second, outcome: { status: 'outcome_unknown' } },
                    { account: third, outcome: { status: 'failed', cause: { code: 'verified_unsent' } } },
                ] });
                const saved = await history.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'asc' }, { signal });
                expect(saved.rows.map(item => item.value)).toEqual(expect.arrayContaining([
                    expect.objectContaining({ account: ref, outcome: expect.objectContaining({ status: 'published' }) }),
                    expect.objectContaining({ account: second, outcome: expect.objectContaining({ status: 'outcome_unknown' }) }),
                ]));
                expect(saved.rows).toHaveLength(2);
                await expect(publishFromAccount({ targets: [{ account: third, parts: [{ text: posts[2]! }] }] },
                    { ...context, invokedAtMs: context.invokedAtMs + 1 })).resolves.toMatchObject({
                    targets: [{ account: third, outcome: { status: 'published', posts: [{ id: 'vendor-post-3' }] } }],
                });
                expect(publishedThreadParts).toEqual(posts);
                return;
            }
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
