import { eventRouter } from '@/app/events/connectionEventRouter';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { createPlainSessionCurrentProjectionRecordFixture } from '../../../../../ui/sources/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '../../../../../ui/sources/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createDeferred } from '../../../../../ui/sources/dev/testkit/hooks/createDeferred';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { publishTeamChangedInTx, publishTeamCredentialMaterialChangedInTx } from '@/app/teams/teamChanges';
import { addTeamMemberForActorInTx, removeTeamMemberForActorInTx } from '@/app/teams/memberships/memberAdministration';
import { ChangesResponseSchema, readTeamCredentialMembershipChangeV1, type PushedAccountChangesPageV1 } from '@happier-dev/protocol/changes';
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
    BROKER_ENTRIES_PATH_V1, BrokerEntrySubmissionV1Schema, BrokerJobV1Schema, HOME_BROKER_ENTRIES_PATH_V1,
    HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_SOCIAL_MEDIA_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, computeBrokerEntryDigestV1, readBrokerEntryHeaderV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1 } from '@happier-dev/protocol/teams/credentials/actionIdsV1';
import {
    BrokerPersonJobSealedAnswerV1Schema, computeBrokerPermissionDigestV1, createBrokerPermissionWithdrawalSigningInputV1, HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import {
    materializeTeamCredentialDirectMaterialV1, TeamCredentialBrokerPermissionReadV1Schema, TeamCredentialBrokerShareValueInputV1Schema,
} from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountMlDsa65PublicKey, signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';

import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { readQualifiedConnectedAccountSourceIdentityInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { readTeamCredentialActionDeclaration } from '@/app/teams/credentials/actionDeclarationAdmission';
import { readCurrentTeamCredentialRecipientMaterialInTx } from '@/app/teams/credentials/recipientMaterial';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/social/src/manifest';
import { adoptBrokerSignerChangeInTx, deliverBrokerSignerChange } from '@/app/encryption/brokerSignerChange';
import { prepareCurrentE2eePrivateLabelForAccount } from '@/testkit/privateLabelFixture';
import {
    createConversionRecipientFixture, createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding, enrollE2eeFixtureAccount,
    storeAccountPqEnrollmentFixture,
} from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { readScheduledPostHistoryPage } from '../../../../../../packages/plugins/social/src/postRecords';
import { socialAccountActions } from '../../../../../../packages/plugins/social/src/socialAccountActions';
import { publishFromAccount } from '../../../../../../packages/plugins/social/src/accountPublications';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '../../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest, settleInitialHomeReadsForTest } from '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { createBrokerTestDatabase, signBrokerSignerChange } from './privateBroker.testFixture';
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

it.each(['text', 'picture'] as const)('keeps a publication unconfirmed when the App loses its %s receipt', transport =>
    exerciseBrokerAccount('e2ee', { loseComposeReply: true, pictureReply: transport === 'picture' }));

it.each(['single', 'group'] as const)('settles a refused ordinary %s press across a later publish', ordinaryPublication =>
    exerciseBrokerAccount('e2ee', { ordinaryPublication }));

it.each(['refused', 'uncertain', 'same-profile', 'different-profile'] as const)(
    'continues a group member from History with no Computer (%s)', retryGroupMember =>
        exerciseBrokerAccount('e2ee', { retryGroupMember }),
);

it('reopens a partial publication and uploads the saved picture with the remaining reply', () =>
    exerciseBrokerAccount('e2ee', { continueImmediateThread: true, pictureReply: true }));

it.each([2, 20])('publishes after a later Team join reaches the connected App (%i members)', memberCount =>
    exerciseBrokerAccount('e2ee', { teamShare: true, memberCount }));

it.each(['refused', 'unknown'] as const)('reopens a single-target Action after the second part is %s', outcome =>
    exerciseBrokerAccount('e2ee', { singleThread: outcome }));

it('gives a typed Broker value to current Team members and keeps later joiners waiting until Share is pressed', () =>
    exerciseBrokerAccount('e2ee', { teamShare: true, typed: true, typedValue: true }));

it('gives the value to a member granted only Direct delivery', () =>
    exerciseBrokerAccount('e2ee', { teamShare: true, typed: true, typedValue: 'direct_only' }));

it('delivers after an encrypted member moves from Use to Direct-only, then refuses replay after removal', () =>
    exerciseBrokerAccount('e2ee', { teamShare: true, typed: true, typedValue: 'direct_only', directTransition: 'same_key' }));

it.each(['unsigned', 'signed'] as const)('checks the ended permission pin after a %s recipient key change', directTransition =>
    exerciseBrokerAccount('e2ee', { teamShare: true, typed: true, typedValue: 'direct_only', directTransition }));

it('leaves a Broker value Share unconfirmed when the Home drops the answer', () =>
    exerciseBrokerAccount('e2ee', { teamShare: true, typed: true, typedValue: 'drop_answer' }));

async function exerciseBrokerAccount(mode: 'plain' | 'e2ee', options?: {
    loseComposeReply?: boolean;
    singleThread?: 'refused' | 'unknown';
    retryGroupMember?: 'refused' | 'uncertain' | 'same-profile' | 'different-profile';
    ordinaryPublication?: 'single' | 'group';
    directTransition?: 'same_key' | 'unsigned' | 'signed';
    takeFirstEntry?: boolean; loseSigningDevice?: boolean; reconnect?: boolean; loseThreadResponse?: boolean; interruptGroupReceipt?: boolean; continueImmediateThread?: boolean; pictureReply?: boolean; loseContinuationReply?: boolean; teamShare?: boolean; memberCount?: number; typed?: boolean; typedValue?: boolean | 'drop_answer' | 'direct_only';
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
        let vendorProfileId = 'vendor-user';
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
                if (path.endsWith('/users/me')) return Response.json({ data: { id: vendorProfileId, username: 'broker-user', name: authorizingForeignEntry ? foreignDisplayName : 'Broker User' } });
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fresh-access');
                const body = await new Response(init?.body).json();
                if (picture && path === '/2/media/upload') {
                    const upload = uploads.push(Buffer.from(body.media, 'base64'));
                    return Response.json({ data: { id: `media-${upload}` } }, { status: 201 });
                }
                expect(path).toBe('/2/tweets');
                if (options?.loseComposeReply || options?.ordinaryPublication) {
                    const number = attemptedReplies.push(body);
                    if (options.ordinaryPublication && number === 1) return Response.json({ error: 'rate_limited' }, { status: 429 });
                    return Response.json({ data: { id: `vendor-post-${number}` } }, { status: 201 });
                }
                if (options?.singleThread || options?.continueImmediateThread || options?.retryGroupMember) {
                    const number = attemptedReplies.push(body);
                    if (number === 3 && options?.retryGroupMember === 'uncertain') throw new Error('Provider response lost');
                    if (number === 2 || (number === 3 && options?.retryGroupMember === 'refused')) {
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
        changesRoutes(homeApi);
        if (options?.teamShare) registerAccountEncryptionRoutes(homeApi);
        const listShares = homeDomainActionTransportV1('teams.credentials.list').path;
        const createShare = homeDomainActionTransportV1('teams.credentials.create').path;
        const listEntitled = homeDomainActionTransportV1('teams.credentials.entitled.list').path;
        const disconnection: string[] = [];
        let replayedPress = false;
        let valuePresses = 0;
        let lastValuePress: string | undefined;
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
        let lostComposeReceipt: { operationId: string; path: string } | undefined;
        function returnPublicationAnswer(path: string, response: { body: string; statusCode: number }) {
            if (response.statusCode === 200 && options?.loseComposeReply && !lostComposeReceipt) {
                lostComposeReceipt = { operationId: JSON.parse(response.body).result.operationId, path };
                throw new TypeError('Network request failed');
            }
            return new Response(response.body, { status: response.statusCode });
        }
        const publicationPresses: {
            operationId: string;
            expiresAt: number;
            response: { body: string; statusCode: number };
            replay(): Promise<{ body: string; statusCode: number }>;
        }[] = [];
        const preparation = { inventory: 0, recipients: 0, enrollment: 0, signatures: 0, material: 0 };
        const permissionEffectsByToken: string[] = [];
        const preparedTeamScopes: string[] = [];
        const messageSessionId = options?.memberCount === 2 ? (await db.session.create({
            data: { accountId, tag: 'membership-page-session', encryptionMode: 'plain', metadata: '{}' },
            select: { id: true },
        })).id : null;
        const messageText = 'Message on the Team membership page';
        let sessionHead = 0;
        let heldEnrollment: ReturnType<typeof createDeferred<void>> | undefined;
        let recipientPreparationRead: ReturnType<typeof createDeferred<void>> | undefined;
        const requestHome: NonNullable<Parameters<typeof restoreServerAccountForTest>[0]['request']> = async (input, init) => {
            const url = new URL(String(input));
            const headers = new Headers(init?.headers);
            if (options?.teamShare && (url.pathname === HOME_BROKER_PERMISSIONS_PATH_V1
                || (init?.method === 'PUT' && url.pathname.includes('/direct-material')))) {
                permissionEffectsByToken.push(headers.get('authorization') ?? '');
            }
            if (options?.teamShare && headers.get('authorization') === `Bearer ${token}`) {
                if (url.pathname === listShares && typeof init?.body === 'string') {
                    const { projection, membershipTeamId } = JSON.parse(init.body);
                    if (projection === 'broker-permissions') {
                        preparation.inventory++;
                        if (typeof membershipTeamId === 'string') preparedTeamScopes.push(membershipTeamId);
                    }
                }
                if (url.searchParams.get('view') === 'broker-permission-preparation') preparation.recipients++;
                if (url.pathname === HOME_BROKER_PERMISSIONS_PATH_V1 && typeof init?.body === 'string') {
                    preparation.enrollment++;
                    preparation.signatures += JSON.parse(init.body).permissions.length;
                    if (heldEnrollment) await heldEnrollment.promise;
                }
                if (init?.method === 'PUT' && url.pathname.includes('/direct-material')) preparation.material++;
            }
            const readSharerCurrentness = options?.teamShare && url.pathname === '/v1/account/encryption/currentness'
                && headers.get('authorization') === `Bearer ${token}`;
            if (!readSharerCurrentness && !(options?.teamShare && (url.pathname === '/v2/cursor' || url.pathname === '/v2/changes')) && !url.pathname.startsWith('/v1/broker/') && !url.pathname.startsWith('/v4/connect/qualified/credential')
                && url.pathname !== '/v4/connect/qualified/accounts' && url.pathname !== '/v4/connect/qualified/configuration'
                && url.pathname !== createShare && url.pathname !== listShares && url.pathname !== listEntitled
                && !url.pathname.startsWith('/v1/kv') && !url.pathname.startsWith('/v2/teams/')) {
                return homes.request(input, init);
            }
            if (url.pathname === HOME_BROKER_SOCIAL_MEDIA_PATH_V1) {
                const response = await homeApi.inject({ method: 'POST', url: url.pathname,
                    headers: Object.fromEntries(headers), payload: Buffer.from(await new Response(init?.body).arrayBuffer()) });
                return returnPublicationAnswer(url.pathname, response);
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
            if (options?.loseComposeReply && url.pathname === HOME_BROKER_JOBS_PATH_V1) {
                return returnPublicationAnswer(url.pathname, response);
            }
            if ((options?.ordinaryPublication || options?.retryGroupMember === 'refused')
                && url.pathname === HOME_BROKER_JOBS_PATH_V1 && request.payload) {
                const { press: { request: { operationId, expiresAt } } } = BrokerJobV1Schema.parse(JSON.parse(request.payload));
                publicationPresses.push({ operationId, expiresAt, response, replay: () => homeApi.inject(request) });
            }
            if (url.pathname === HOME_BROKER_JOBS_PATH_V1 && response.statusCode === 200 && dropNextPublicationReply) {
                dropNextPublicationReply = false;
                return new Response(null, { status: 503 });
            }
            if (url.pathname === HOME_BROKER_JOBS_PATH_V1 && response.statusCode === 200) {
                const submitted = request.payload && JSON.parse(request.payload);
                if (submitted?.press?.request.actionId === TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1) {
                    valuePresses++;
                    lastValuePress = request.payload;
                    expect(BrokerPersonJobSealedAnswerV1Schema.safeParse(response.json().result).success).toBe(true);
                    expect(response.body).not.toContain('first-key');
                    const { recipients } = TeamCredentialBrokerShareValueInputV1Schema.parse(submitted.input);
                    if (recipients.every(recipient => !recipient.valueOnly)) {
                        const replay = await homeApi.inject(request);
                        expect(replay.statusCode).toBe(200);
                        expect(BrokerPersonJobSealedAnswerV1Schema.safeParse(replay.json().result).success).toBe(true);
                    }
                    if (options?.typedValue === 'drop_answer') return Response.json({ ok: true, result: {} });
                } else {
                    const replay = await homeApi.inject(request);
                    expect(replay.statusCode).toBe(200);
                    expect(replay.json()).toEqual(response.json());
                    replayedPress = true;
                }
            }
            if (url.pathname === HOME_BROKER_WITHDRAW_ENTRY_PATH_V1) disconnection.push(`withdrawal:${response.statusCode}`);
            if (method === 'DELETE') disconnection.push(url.searchParams.get('reviewOnly') === 'true' ? 'review' : 'delete');
            return new Response(response.body, { status: response.statusCode });
        };
        let sharerFeedReads = 0;
        let holdMembershipReply: Readonly<{
            arrived: ReturnType<typeof createDeferred<void>>;
            release: ReturnType<typeof createDeferred<void>>;
        }> | undefined;
        const deliveredMembershipPages: PushedAccountChangesPageV1[] = [];
        connection = await restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId, credentials,
            configureSocket: configureConnectedServerSocketBoundary,
            request: createSessionReadBatchFetchBoundary(async (input, init) => {
                const url = new URL(String(input));
                if (messageSessionId && url.pathname === '/v2/sessions/' + messageSessionId) {
                    return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({ id: messageSessionId, seq: sessionHead }) });
                }
                if (messageSessionId && url.pathname === '/v1/sessions/' + messageSessionId + '/messages') {
                    return Response.json({ messages: sessionHead === 0 ? [] : [{
                        id: messageSessionId + '-message', seq: 1, localId: null, createdAt: 1, updatedAt: 1,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: messageText } } },
                    }], hasMore: false });
                }
                if (messageSessionId && url.pathname === '/v1/sessions/' + messageSessionId + '/turns') {
                    return Response.json({ v: 1, sessionId: messageSessionId, updatedAt: 1, turns: [] });
                }
                const response = await requestHome(input, init);
                if (url.searchParams.get('view') === 'broker-permission-preparation' && response?.ok) {
                    recipientPreparationRead?.resolve();
                }
                if (url.pathname === '/v2/changes') {
                    sharerFeedReads++;
                    if (response?.ok) {
                        const page = ChangesResponseSchema.parse(await response.clone().json());
                        const after = Number(url.searchParams.get('after') ?? new Headers((init as RequestInit | undefined)?.headers).get('x-happier-changes-after'));
                        if (page.changes.some(change => readTeamCredentialMembershipChangeV1(change))) {
                            deliveredMembershipPages.push({ v: 1, after, page });
                            const holding = holdMembershipReply;
                            if (holding) {
                                holding.arrived.resolve();
                                await holding.release.promise;
                            }
                        }
                    }
                }
                return response;
            }),
        });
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
        const installedConfig = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: pin });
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
                const secretSettings = { publishKey: 'fixture-private-publish-setting' };
                const save = async (token: string, previous: Row, device = freshApp()) =>
                    device.saveTyped({
                        intent: previous ? 'reconnect' : 'connect', service: ref.service, accountId: ref.accountId,
                        authenticationModeId: 'token', expectedCredentialRevision: previous?.credentialRevision ?? null,
                        expectedCredentialConfigurationRevision: previous?.configurationRevision ?? null,
                        expectedConfigurationRevision: 'unconfigured', sourceCustody: { kind: 'host' },
                        stagedCredentials: { token, providerId: '4' }, displayName: 'Broker Writer', scopes: [],
                    }, options.typedValue === true || options.typedValue === 'direct_only'
                        ? { settings: {}, secrets: secretSettings } : undefined);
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
                if (options.typedValue) {
                    const initialSecret = randomBytes(32);
                    const initial = await createEnrolledE2eeFixtureAccount(initialSecret);
                    const later = await createEnrolledE2eeFixtureAccount();
                    const [initialToken, laterToken] = await Promise.all([initial, later].map(
                        ({ id }) => createAccountTokenForTests(id, { kind: 'account', authority: 'present_user' }),
                    ));
                    const team = await db.team.create({ data: { name: 'Social Team' } });
                    await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'owner' } });
                    const initialMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: initial.id, role: 'member' } });
                    const identity = await inReadSnapshot(tx => readQualifiedConnectedAccountSourceIdentityInTx(tx, { accountId, ref }));
                    if (!identity) throw new Error('Expected the credential retained by the installed sharer');
                    const resourceId = randomUUID();
                    const source = { v: 1, kind: 'connected_account', target: { kind: 'account', account: ref },
                        credentialIncarnation: identity.incarnation } as const;
                    const displayName = await prepareCurrentE2eePrivateLabelForAccount(accountId, {
                        entity: 'team_credential_resource', field: 'displayName', id: resourceId,
                    }, 'Shared publisher', { teamIds: [team.id] });
                    const { openTeamCredentialShareRecord } = await import('../../../../../ui/sources/sync/ops/teams/teamCredentialShareRecord');
                    const routes: ['brokered', 'direct'] = ['brokered', 'direct'];
                    const directOnly = options.typedValue === 'direct_only';
                    const transition = options.directTransition;
                    const memberGrant = (route: 'brokered' | 'direct') => ({
                        teamMembershipId: initialMembership.id, allowedRoutes: [route],
                    });
                    const postHome = async (target: string, operationBody: unknown, accountToken = token) => {
                        const reply = await homeApi.inject({ method: 'POST', url: target,
                            headers: { authorization: `Bearer ${accountToken}` }, payload: operationBody });
                        expect(reply.statusCode).toBe(200);
                        return reply.json();
                    };
                    const offer = await executeTeamCredentialShareAction({
                        kind: 'create', openRecord: () => openTeamCredentialShareRecord(account),
                        readResource: async () => { throw new Error('Unexpected read on initial Share'); },
                        input: { resourceId, teamId: team.id, displayName, source,
                            deliveryPolicy: { preferredAllowedModes: routes }, sessionUsePolicy: 'personal_allowed',
                            brokerPlacement: null, requestPolicy: null, allMembersAllowedRoutes: directOnly ? null : routes,
                            groupGrants: [], memberGrants: directOnly ? [memberGrant(transition ? 'brokered' : 'direct')] : [], usageLimits: [] },
                        callHome: operationBody => postHome(createShare, operationBody),
                    });
                    const { revision } = z.object({ id: z.literal(resourceId), revision: z.number() }).parse(offer);
                    const share = { source, teamId: team.id, resourceId, giveValue: { resourceRevision: revision } };
                    const readSelections = async (accountToken: string) => {
                        const result = await postHome(listEntitled, { teamId: team.id, resourceId }, accountToken);
                        return result.resources[0]?.connectedServiceSelections ?? [];
                    };
                    const readWaiting = async () => {
                        const reply = await homeApi.inject({ method: 'GET',
                            url: `/v2/teams/${team.id}/credential-resources/${resourceId}/direct-material?view=readiness`,
                            headers: { authorization: `Bearer ${token}` } });
                        expect(reply.statusCode).toBe(200);
                        return reply.json().counts.pending;
                    };
                    if (options.typedValue === 'drop_answer') {
                        await expect(app.share(share)).rejects.toMatchObject({ errorCode: 'outcome_unknown' });
                        expect(valuePresses).toBe(1);
                        expect(await readSelections(initialToken)).not.toContainEqual({
                            source: 'team_resource', resourceId, deliveryMode: 'direct', disclosedMember: ref,
                        });
                        return;
                    }
                    const setMemberRoute = async (expectedRevision: number, route?: 'brokered' | 'direct') =>
                        z.object({ revision: z.number() }).parse(await postHome(
                            homeDomainActionTransportV1('teams.credentials.audience.set').path,
                            { resourceId, expectedRevision, allMembersAllowedRoutes: null,
                                groupGrants: [], memberGrants: route ? [memberGrant(route)] : [] },
                        )).revision;
                    const readPermission = () => homeApi.inject({ method: 'GET',
                        url: `/v2/teams/${team.id}/credential-resources/${resourceId}/direct-material?view=broker-permission`,
                        headers: { authorization: `Bearer ${initialToken}` } });
                    let valueShare = share;
                    let currentRecipient = initial;
                    let standingPermission: z.output<typeof TeamCredentialBrokerPermissionReadV1Schema>['stored']['permission'] | undefined;
                    if (transition) {
                        await app.share({ source, teamId: team.id, resourceId, selectedAccountIds: [initial.id] });
                        const standing = await readPermission();
                        expect(standing.statusCode).toBe(200);
                        standingPermission = TeamCredentialBrokerPermissionReadV1Schema.parse(standing.json()).stored.permission;
                        expect(valuePresses).toBe(0);
                        const nextRevision = await setMemberRoute(revision, 'direct');
                        // Changing the offer ends the standing permission here at once, and at the Broker right after the commit.
                        expect((await readPermission()).statusCode).toBe(404);
                        await vi.waitFor(async () => expect(await db.teamCredentialRecipientMaterial.count({
                            where: { resourceId, recipientAccountId: initial.id },
                        })).toBe(0), { timeout: 10_000 });
                        const { rows: endedRows } = await storage.database.query<{ withdrawn: boolean }>(
                            'SELECT withdrawn FROM broker_credential_binding WHERE resource_id = $1', [`permission:${standingPermission.permissionId}`]);
                        expect(endedRows).toEqual([{ withdrawn: true }]);
                        valueShare = { ...share, giveValue: { resourceRevision: nextRevision } };
                        if (transition !== 'same_key') {
                            // Only the Home directory changes here; the Broker still has the old signed permission.
                            const nextSecret = randomBytes(32);
                            await db.account.update({ where: { id: initial.id }, data: createSignedAccountContentBinding(
                                initial.content.publicKey, tweetnacl.sign.keyPair.fromSeed(nextSecret)) });
                            const { enrollment: next } = await createConversionRecipientFixture(initial.id, nextSecret);
                            await storeAccountPqEnrollmentFixture(initial.id, next);
                            expect(await readWaiting()).toBe(1);
                            if (transition === 'unsigned') {
                                await expect(app.share(valueShare, true)).rejects.toMatchObject({ errorCode: 'broker_signer_unavailable' });
                                expect(await readWaiting()).toBe(1);
                                expect(await readSelections(initialToken)).toEqual([]);
                                expect(await db.teamCredentialRecipientMaterial.count({
                                    where: { resourceId, recipientAccountId: initial.id },
                                })).toBe(0);
                                return;
                            }
                            const { signerChange } = await signBrokerSignerChange({
                                brokerId: pin.brokerId, homeId, accountId: initial.id,
                                signingPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(initialSecret)), 'base64url'),
                                nextSigningPublicKey: next.binding.mlDsa65Pk, issuedAt: Date.now(),
                            }, async bytes => encodeBase64(await signInitialAccountMlDsa65Proof(bytes, initialSecret, randomBytes), 'base64url'));
                            // The Home stores the statement with the next key and hands it to the Broker.
                            await inTx(tx => adoptBrokerSignerChangeInTx(tx, { accountId: initial.id, change: signerChange }));
                            expect((await deliverBrokerSignerChange(initial.id, new AbortController().signal))?.delivery)
                                .toEqual({ status: 'delivered', reconnect: [] });
                            currentRecipient = { ...initial, cliEncryption: {
                                ...initial.cliEncryption, contentRoot: deriveAccountContentRootV2(nextSecret),
                            } };
                        }
                    }
                    if (directOnly) expect(await readWaiting()).toBe(1);
                    await app.share(valueShare, transition ? true : undefined);
                    const { manifest: installedSocial } = (() => {
                        const declaration = ingestPluginManifestV2(PLUGIN_MANIFEST);
                        if (!declaration.ok) throw new Error('Expected the bundled Social declaration');
                        return declaration;
                    })();
                    const openAs = async (recipient: typeof initial, testOtherAccount: boolean) => {
                        const installationId = randomUUID();
                        const machine = await db.machine.create({ data: {
                            id: randomUUID(), accountId: recipient.id, installationId, active: true,
                            metadata: encodePlainMachineStoredContent({ host: 'recipient-controller', platform: 'linux',
                                happyCliVersion: '0.3.0', homeDir: '/home/recipient', happyHomeDir: '/home/recipient/.happier' }),
                            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                        } });
                        await db.accountPluginIntent.upsert({
                            where: { accountId_pluginId: { accountId: recipient.id, pluginId: installedSocial.id } },
                            create: { accountId: recipient.id, pluginId: installedSocial.id, enabled: true, writableCollections: [],
                                releaseLessDeclaration: createReleaseLessDeclarationV1(installedSocial) },
                            update: {},
                        });
                        const purpose = { consumer: { pluginId: installedSocial.id, localId: SOCIAL_ACTIONS.publishOnComputer }, purpose: SOCIAL_PURPOSE };
                        const consumer = { kind: 'action_operation' as const, operationId: randomUUID(), purpose,
                            actionId: `${installedSocial.id}/actions/${purpose.consumer.localId}` as const, pluginVersion: installedSocial.version };
                        const preparedDeclaration = await readTeamCredentialActionDeclaration({ accountId: recipient.id,
                            machineId: machine.id, machineInstallationId: installationId, consumer });
                        const ready = await inTx(tx => readCurrentTeamCredentialRecipientMaterialInTx(tx, {
                            teamId: team.id, resourceId, recipientAccountId: recipient.id, disclosedMember: ref,
                            slot: { kind: 'connected_service_purpose', purpose }, consumer,
                            actionAdmission: { rootActionId: consumer.actionId, declarationAccountId: recipient.id,
                                machineId: machine.id, installationId, preparedDeclaration },
                            authentication: { authenticationAuthority: 'present_user' },
                            sessionAuthentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
                        }));
                        if (!ready.ok) throw new Error(`Social Direct material refused: ${ready.outcome === 'unavailable' ? ready.reason : ready.error}`);
                        const kem = await loadXWingDraft11();
                        const openWith = async (credentials: typeof initial) => materializeTeamCredentialDirectMaterialV1({
                            stored: ready.stored, recipientMode: 'e2ee',
                            other: { kem, recipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(credentials.cliEncryption.contentRoot)) },
                            expected: { homeServerIdentityId: recipient.homeId, teamId: team.id, resourceId,
                                resourceRevision: ready.resourceRevision, recipientAccountId: recipient.id,
                                sourceMemberKey: ready.sourceMemberKey, sourceVersion: ready.sourceVersion },
                        });
                        const opened = await openWith(recipient);
                        expect(opened?.material).toMatchObject({
                            kind: 'qualified_connected_account',
                            credential: { values: { token: 'first-key' } },
                        });
                        expect(opened?.material.kind === 'qualified_connected_account' && opened.material.configuration)
                            .toEqual({ values: {}, secretValues: secretSettings });
                        if (testOtherAccount) expect((await openWith(later)) === null).toBe(true);
                    };
                    const receivedValue = { source: 'team_resource', resourceId, deliveryMode: 'direct', disclosedMember: ref };
                    if (directOnly) {
                        expect(await readWaiting()).toBe(0);
                        expect(await readSelections(initialToken)).toEqual([receivedValue]);
                        expect(valuePresses).toBe(1);
                        await openAs(currentRecipient, true);
                        expect((await readPermission()).statusCode).toBe(404);
                        if (transition === 'same_key') {
                            if (!lastValuePress) throw new Error('Expected a signed Direct-only press');
                            const input = JSON.parse(lastValuePress).input;
                            const proof = TeamCredentialBrokerShareValueInputV1Schema.parse(input).recipients[0]!;
                            const { valueOnly, ...withoutGrant } = proof;
                            if (!standingPermission) throw new Error('Expected the previous Use permission');
                            const permissionRef = { permissionId: standingPermission.permissionId,
                                permissionDigest: computeBrokerPermissionDigestV1(standingPermission) };
                            expect(TeamCredentialBrokerShareValueInputV1Schema.safeParse({ ...input,
                                recipients: [{ ...withoutGrant, valueOnly, permissionRef }],
                            }).success).toBe(false);
                            expect(TeamCredentialBrokerShareValueInputV1Schema.safeParse({ ...input,
                                recipients: [withoutGrant],
                            }).success).toBe(false);
                            await setMemberRoute(valueShare.giveValue.resourceRevision);
                            expect(await readSelections(initialToken)).toEqual([]);
                            const replay = await homeApi.inject({ method: 'POST', url: HOME_BROKER_JOBS_PATH_V1,
                                headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                                payload: lastValuePress });
                            expect(replay.statusCode).toBe(403);
                            expect(replay.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                            expect(replay.json().result).toBeUndefined();
                            expect(await db.teamCredentialRecipientMaterial.count({
                                where: { resourceId, recipientAccountId: initial.id },
                            })).toBe(0);
                        }
                        return;
                    }
                    // Everybody has the value: its sharer doesn't wait for themselves.
                    expect(await readWaiting()).toBe(0);
                    expect(valuePresses).toBe(1);
                    expect(await readSelections(initialToken)).toContainEqual(receivedValue);
                    await openAs(initial, true);
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: later.id, role: 'member' } });
                    await app.reconcilePermissions();
                    expect(await readSelections(laterToken)).toEqual([]);
                    expect(valuePresses).toBe(1);
                    expect(await readWaiting()).toBe(1);
                    const waiting = await postHome(listEntitled, { teamId: team.id, resourceId }, laterToken);
                    expect(waiting.resources[0]).toMatchObject({
                        readiness: { kind: 'source_unavailable', reason: 'share_again_required' }, mayReceiveDirect: true,
                    });
                    expect(waiting.resources[0].directMaterialState).not.toBe('current');
                    const setEnabled = async (enabled: boolean, expectedRevision: number) => z.object({ revision: z.number() })
                        .parse(await postHome(homeDomainActionTransportV1('teams.credentials.update').path,
                            { resourceId, expectedRevision, enabled })).revision;
                    const disabledRevision = await setEnabled(false, revision);
                    const renewedRevision = await setEnabled(true, disabledRevision);
                    await app.reconcilePermissions();
                    expect(valuePresses).toBe(1);
                    expect(await readSelections(initialToken)).not.toContainEqual(receivedValue);
                    expect(await readSelections(laterToken)).toEqual([]);
                    const renewed = { ...share, giveValue: { resourceRevision: renewedRevision } };
                    await app.share(renewed, true);
                    expect(valuePresses).toBe(2);
                    expect(await readSelections(laterToken)).toContainEqual(receivedValue);
                    expect(await readWaiting()).toBe(0);
                    await openAs(later, false);
                    const plain = await db.account.create({ data: { encryptionMode: 'plain' } });
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: plain.id, role: 'member' } });
                    await expect(app.share({ ...renewed, selectedAccountIds: [plain.id] }))
                        .rejects.toMatchObject({ code: 'recipient_binding_changed' });
                    expect(valuePresses).toBe(2);
                    // Without a key another Share can't give them anything, so they aren't waiting for one.
                    expect(await readWaiting()).toBe(0);
                    const plainWithKey = await db.account.create({ data: { encryptionMode: 'plain',
                        plainBrokerSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(randomBytes(32))) } });
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: plainWithKey.id, role: 'member' } });
                    const plainToken = await createAccountTokenForTests(plainWithKey.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
                    const readPlain = async () => (await postHome(listEntitled, { teamId: team.id, resourceId }, plainToken)).resources[0].readiness;
                    expect(await readPlain()).toMatchObject({ reason: 'share_again_required' });
                    expect(await readWaiting()).toBe(1);
                    // Existing encrypted copies are current, so its count would never fall.
                    const { allMembersDeliveryMode } = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resourceId } });
                    await db.teamCredentialResource.update({ where: { id: resourceId }, data: { allMembersDeliveryMode: 'direct' } });
                    expect(await readWaiting()).toBe(0);
                    await db.teamCredentialResource.update({ where: { id: resourceId }, data: { allMembersDeliveryMode } });
                    // A standing permission serves this recipient.
                    await expect.soft(app.share({ ...renewed, selectedAccountIds: [plainWithKey.id] })).resolves.toBeUndefined();
                    expect(await readPlain()).not.toMatchObject({ reason: 'share_again_required' });
                    expect(valuePresses).toBe(2);
                    expect(await readWaiting()).toBe(0);

                    if (!lastValuePress) throw new Error('Expected the signed value press');
                    const { recipients } = TeamCredentialBrokerShareValueInputV1Schema.parse(JSON.parse(lastValuePress).input);
                    const permission = recipients.find(recipient => recipient.accountId === later.id)?.permissionRef;
                    if (!permission) throw new Error('Expected the later member’s permission');
                    const withdrawal = { ...permission, v: 1 as const, homeId, brokerId: pin.brokerId,
                        ownerAccountId: accountId, issuedAt: Date.now() };
                    const signature = encodeBase64(await signInitialAccountMlDsa65Proof(
                        createBrokerPermissionWithdrawalSigningInputV1(withdrawal), secret, randomBytes,
                    ), 'base64url');
                    expect(await postHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, { request: withdrawal, signature }))
                        .toMatchObject({ state: 'withdrawn' });
                    const refused = await homeApi.inject({ method: 'POST', url: HOME_BROKER_JOBS_PATH_V1,
                        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, payload: lastValuePress });
                    expect(refused.statusCode).toBe(403);
                    expect(refused.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });

                    // The owner replaces the real private-service entry while this offer remains live.
                    expect(await save('next-key', await owner.readCredential(ref))).toMatchObject({ status: 'connected' });
                    expect.soft(await readPlain()).toMatchObject({ reason: 'share_again_required' });
                    expect.soft(await readWaiting()).toBe(3);
                    await app.share(renewed, true);
                    expect(await readPlain()).toMatchObject({ kind: 'available' });
                    expect(await readWaiting()).toBe(0);
                    return;
                }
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
                for (let index = 2; index < (options.memberCount ?? 2); index++) {
                    const existing = await createEnrolledE2eeFixtureAccount();
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: existing.id, role: 'member' } });
                }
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
                await settleInitialHomeReadsForTest();
                const sharerLifetime = scope.captureActiveServerAccountScopeLifetime();
                if (!sharerLifetime) throw new Error('Expected the installed sharer');
                // Establish the existing permissions at the same owner the App uses on initial sync.
                await appBroker.reconcileUiTeamBrokerPermissions(sharerLifetime.scope, new AbortController().signal);
                const { sync } = await import('../../../../../ui/sources/sync/syncEngine');
                const catchUp = (sync as unknown as {
                    resumeViaChanges(input: { accountId: string; waitController: AbortController; pushedPage?: PushedAccountChangesPageV1 }): Promise<void>;
                }).resumeViaChanges.bind(sync);
                await catchUp({ accountId, waitController: new AbortController() });
                const beforeUnrelated = { ...preparation };
                await inTx(async tx => {
                    await tx.team.update({ where: { id: team.id }, data: { name: 'Renamed Team' } });
                    await publishTeamChangedInTx(tx, { teamId: team.id, discussions: 'unchanged' });
                });
                await catchUp({ accountId, waitController: new AbortController() });
                expect(preparation).toEqual(beforeUnrelated);
                await inTx(tx => publishTeamCredentialMaterialChangedInTx(tx, { teamId: team.id }));
                await catchUp({ accountId, waitController: new AbortController() });
                expect(preparation).toEqual(beforeUnrelated);

                const other = await db.team.create({ data: { name: 'Other Team' } });
                await db.teamMembership.create({ data: { teamId: other.id, accountId, role: 'owner' } });
                const unrelatedJoin = await inTx(tx => addTeamMemberForActorInTx(tx, {
                    teamId: other.id, actorAccountId: accountId, accountId: member.id, role: 'member', historyAccess: 'all_existing',
                }));
                expect(unrelatedJoin).toMatchObject({ ok: true });
                await catchUp({ accountId, waitController: new AbortController() });
                expect(preparation).toEqual(beforeUnrelated);

                const departed = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(),
                    pqSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(randomBytes(32)))),
                } });
                const joinedThenRemoved = await inTx(tx => addTeamMemberForActorInTx(tx, {
                    teamId: team.id, actorAccountId: accountId, accountId: departed.id, role: 'member', historyAccess: 'all_existing',
                }));
                if (!joinedThenRemoved.ok || !('value' in joinedThenRemoved)) throw new Error('Expected the temporary member to join');
                expect(await inTx(tx => removeTeamMemberForActorInTx(tx, {
                    teamId: team.id, actorAccountId: accountId, membershipId: joinedThenRemoved.value.id,
                }))).toMatchObject({ ok: true, value: { status: 'removed' } });
                const beforeRemovalRead = { ...preparation };
                const readRemovedRoster = createDeferred<void>();
                recipientPreparationRead = readRemovedRoster;
                try {
                    await catchUp({ accountId, waitController: new AbortController() });
                    await readRemovedRoster.promise;
                } finally {
                    recipientPreparationRead = undefined;
                }
                expect(preparation).toMatchObject({
                    enrollment: beforeRemovalRead.enrollment, signatures: beforeRemovalRead.signatures, material: beforeRemovalRead.material,
                });

                const { storage } = await import('../../../../../ui/sources/sync/domains/state/storage');
                const { clearRouteAnchorSessionId, markSessionSurfaceHidden, markSessionSurfaceVisible, setRouteAnchorSessionId } =
                    await import('../../../../../ui/sources/sync/domains/session/sessionSurfaceVisibility');
                const sharerServerId = connection.serverId;
                if (messageSessionId) {
                    setRouteAnchorSessionId(messageSessionId, sharerServerId);
                    markSessionSurfaceVisible(messageSessionId, sharerServerId);
                    await expect(sync.ensureSessionVisibleForMessageRoute(messageSessionId, {
                        serverId: sharerServerId, hydrateMessages: true, includeTurnsProjection: true,
                    })).resolves.toMatchObject({ kind: 'available', sessionId: messageSessionId });
                }
                const beforeJoinReads = sharerFeedReads;
                const beforeJoinPreparation = { ...preparation };
                const emitted = vi.spyOn(eventRouter, 'emitUpdate');
                const added = await inTx(async tx => {
                    const result = await addTeamMemberForActorInTx(tx, {
                        teamId: team.id, actorAccountId: accountId, accountId: member.id, role: 'member', historyAccess: 'all_existing',
                    });
                    if (messageSessionId) {
                        await tx.session.update({ where: { id: messageSessionId }, data: { seq: 1 } });
                        await markAccountChanged(tx, {
                            accountId, kind: 'session', entityId: messageSessionId, hint: { lastMessageSeq: 1 }, sessionRowWrittenInTx: true,
                        });
                    }
                    return result;
                });
                const homeWake = emitted.mock.calls.map(([delivery]) => delivery)
                    .find(delivery => delivery.userId === accountId && delivery.payload.body.t === 'account-change');
                emitted.mockRestore();
                if (!homeWake) throw new Error('Expected the Home to wake the sharer after the join');
                expect(added).toMatchObject({ ok: true, value: { accountId: member.id } });
                expect(await db.teamMembership.count({ where: { teamId: team.id, status: 'active' } })).toBe(options.memberCount);
                const memberPage = await homeApi.inject({ method: 'GET', url: '/v2/changes', headers: { authorization: `Bearer ${memberToken}` } });
                expect(memberPage.statusCode, memberPage.body).toBe(200);
                expect(ChangesResponseSchema.parse(memberPage.json()).changes.map(readTeamCredentialMembershipChangeV1)).not.toContain(team.id);
                const catalog = async () => {
                    const answer = await homeApi.inject({ method: 'POST', url: listEntitled, headers: { authorization: `Bearer ${memberToken}` },
                        payload: { teamId: team.id, resourceId: resource.id } });
                    expect(answer.statusCode, answer.body).toBe(200);
                    return answer.json().resources[0];
                };
                expect(await catalog()).toMatchObject({
                    readiness: { kind: 'source_unavailable', reason: 'share_again_required' }, connectedServiceSelections: [],
                });
                // Deliver the Home's real publication at the App's transport boundary.
                const deliverWake = () => (sync as unknown as { handleUpdate(update: unknown): Promise<void> }).handleUpdate(homeWake.payload);
                if (messageSessionId) {
                    const holding = createDeferred<void>();
                    heldEnrollment = holding;
                    sessionHead = 1;
                    try {
                        await deliverWake();
                        await vi.waitFor(() => expect(preparation.enrollment).toBe(beforeJoinPreparation.enrollment + 1));
                        expect(deliveredMembershipPages.at(-1)?.page.changes).toContainEqual(
                            expect.objectContaining({ kind: 'session', entityId: messageSessionId }),
                        );
                        await vi.waitFor(() => {
                            const messages = Object.values(storage.getState().sessionMessages[messageSessionId]?.messagesById ?? {});
                            expect(messages, 'The message on the membership page should appear while the Broker answer is pending')
                                .toContainEqual(expect.objectContaining({ kind: 'user-text', text: messageText }));
                        });
                    } finally {
                        heldEnrollment = undefined;
                        holding.resolve();
                        markSessionSurfaceHidden(messageSessionId, sharerServerId);
                        clearRouteAnchorSessionId(messageSessionId);
                    }
                } else {
                    await deliverWake();
                }
                await vi.waitFor(async () => expect(await catalog()).toMatchObject({
                    connectedServiceSelections: [{ source: 'team_resource', resourceId: resource.id, deliveryMode: 'brokered' }],
                }));
                expect(sharerFeedReads).toBeGreaterThanOrEqual(beforeJoinReads + 1);
                const completedPreparation = { ...preparation };
                expect(preparedTeamScopes.at(-1)).toBe(team.id);
                expect(completedPreparation).toMatchObject({
                    inventory: beforeJoinPreparation.inventory + 1,
                    recipients: beforeJoinPreparation.recipients + 1,
                    enrollment: beforeJoinPreparation.enrollment + 1,
                    signatures: beforeJoinPreparation.signatures + 1,
                    material: beforeJoinPreparation.material + 1,
                });
                const pushedPage = deliveredMembershipPages.at(-1);
                expect(pushedPage?.after).toBeGreaterThan(0);
                expect(pushedPage?.page.changes.map(readTeamCredentialMembershipChangeV1)).toContain(team.id);
                if (!pushedPage) throw new Error('Expected the exact Home membership page');
                await catchUp({ accountId, waitController: new AbortController(), pushedPage });
                expect(preparation).toEqual(completedPreparation);
                const { connectedServiceSelections: [selection] } = await catalog();
                expect(selection).toEqual({ source: 'team_resource', resourceId: resource.id, deliveryMode: 'brokered' });
                async function addAnotherMember() {
                    const candidate = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(),
                        pqSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(randomBytes(32)))),
                    } });
                    const result = await inTx(tx => addTeamMemberForActorInTx(tx, {
                        teamId: team.id, actorAccountId: accountId, accountId: candidate.id, role: 'member', historyAccess: 'all_existing',
                    }));
                    if (!result.ok || !('value' in result)) throw new Error('Expected the later member to join');
                    return result.value.id;
                }
                const withoutSigner = await addAnotherMember();
                const beforeNoSigner = { ...preparation };
                installedConfig.mockReturnValue({});
                try {
                    const beforePage = deliveredMembershipPages.length;
                    await catchUp({ accountId, waitController: new AbortController() });
                    expect(deliveredMembershipPages).toHaveLength(beforePage + 1);
                    expect(preparation).toEqual(beforeNoSigner);
                } finally {
                    installedConfig.mockReturnValue({ happierCloudBrokerPin: pin });
                }
                expect(await inTx(tx => removeTeamMemberForActorInTx(tx, {
                    teamId: team.id, actorAccountId: accountId, membershipId: withoutSigner,
                }))).toMatchObject({ ok: true, value: { status: 'removed' } });

                await addAnotherMember();
                const beforeSwitch = [...permissionEffectsByToken];
                const held = { arrived: createDeferred<void>(), release: createDeferred<void>() };
                holdMembershipReply = held;
                const oldCatchUp = catchUp({ accountId, waitController: new AbortController() });
                const oldResult = Promise.allSettled([oldCatchUp]);
                try {
                    await Promise.race([held.arrived.promise, oldCatchUp.then(() => {
                        throw new Error('Expected a pending membership page when the App switches Accounts');
                    })]);
                    await connection.dispose();
                } finally {
                    holdMembershipReply = undefined;
                    held.release.resolve();
                }
                const memberCredentials = { token: memberToken, secret: encodeBase64(memberSecret, 'base64url') };
                await homes.addHome({ name: 'Social Home', serverUrl: homeOrigin, serverIdentityId: homeId,
                    accountId: member.id, credentials: memberCredentials, accountEncryptionMode: 'e2ee' });
                homes.answer(serverId, '/v1/account/encryption/currentness', {
                    body: createAccountEncryptionCurrentnessFixtureForCredentials(memberCredentials),
                });
                connection = await restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId: member.id,
                    credentials: memberCredentials, configureSocket: configureConnectedServerSocketBoundary, request: requestHome });
                await oldResult;
                await settleInitialHomeReadsForTest();
                await catchUp({ accountId: member.id, waitController: new AbortController() });
                expect(permissionEffectsByToken).toEqual(beforeSwitch);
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
                    await expect(action.run(continuation, later)).rejects.toMatchObject({ code: 'outcome_unknown' });
                    expect(attemptedReplies).toHaveLength(3);
                    await expect(action.run(continuation, { ...later, invokedAtMs: later.invokedAtMs + 1 }))
                        .rejects.toMatchObject({ code: 'broker_operation_unavailable' });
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
            if (options?.loseComposeReply) {
                const history = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID }).collection;
                const signal = new AbortController().signal;
                const artifactId = randomUUID();
                const revision = { bodyVersion: 1 };
                const computer = { ...ref, accountId: 'computer-profile' };
                const action = socialAccountActions[SOCIAL_ACTIONS.publish];
                const context = {
                    surface: 'ui', invocationId: randomUUID(), invokedAtMs: Date.now(), signal,
                    services: {
                        connectedAccounts: { getBinding: async () => ({ account: ref, secretLocation: 'broker' }) },
                        actions: { cloudSocialSchedule: publish, async execute(id: string | { localId: string }, input: unknown, options?: ActionExecutionOptions) {
                            if (id === 'artifact.get' && picture) {
                                expect(input).toEqual({ artifactId, revision });
                                options?.artifactBinaryTransfer?.opened?.(artifactId, picture);
                                return { artifact: { revision, body: {
                                    sha256: createHash('sha256').update(picture).digest('hex'),
                                    mime: 'image/png', sizeBytes: picture.byteLength,
                                } } };
                            }
                            expect(id).toMatchObject({ localId: SOCIAL_ACTIONS.publishOnComputer });
                            expect(input).toEqual({ targets: [{ account: computer, parts: [{ text: 'Computer post' }] }] });
                            return { targets: [{ account: computer, outcome: { status: 'published' } }] };
                        } },
                        storage: { account: { collection: () => history } },
                    },
                } as unknown as Parameters<typeof publishFromAccount>[1];
                const input = action.inputSchema.parse({ targets: [
                    { account: ref, parts: [{ text: 'Broker post', ...(picture ? {
                        media: [{ path: 'picture.png', artifactId, artifactRevision: revision }],
                    } : {}) }] },
                    { account: computer, parts: [{ text: 'Computer post' }] },
                ] });
                const result = await action.run(input, context);
                expect(attemptedReplies.map(({ text }) => text)).toEqual(['Broker post']);
                expect(lostComposeReceipt).toMatchObject({
                    operationId: expect.any(String),
                    path: picture ? HOME_BROKER_SOCIAL_MEDIA_PATH_V1 : HOME_BROKER_JOBS_PATH_V1,
                });
                if (picture) expect(uploads).toEqual([picture]);
                expect(result).toMatchObject({ targets: [
                    { account: ref, outcome: { status: 'outcome_unknown' } },
                    { account: computer, outcome: { status: 'published' } },
                ] });
                const page = await readScheduledPostHistoryPage(undefined, context as Parameters<typeof readScheduledPostHistoryPage>[1]);
                if (!('rows' in page)) throw new Error('Expected the Account publication history');
                expect(page.rows).toHaveLength(1);
                const [unconfirmed] = page.rows;
                expect(unconfirmed?.value).toMatchObject({ account: ref,
                    outcome: { status: 'outcome_unknown', brokerOperationId: lostComposeReceipt?.operationId },
                });
                await expect(action.run(action.inputSchema.parse({
                    account: ref, scheduledPostId: unconfirmed!.rowId, parts: unconfirmed!.value.parts,
                }), { ...context, invocationId: randomUUID() })).rejects.toMatchObject({ code: 'already_settled' });
                expect(attemptedReplies.map(({ text }) => text)).toEqual(['Broker post']);
                return;
            }
            if (options?.ordinaryPublication) {
                const history = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID }).collection;
                const signal = new AbortController().signal;
                const context = {
                    invokedAtMs: Date.now(), signal,
                    services: {
                        connectedAccounts: { getBinding: async () => ({ account: ref, secretLocation: 'broker' }) },
                        actions: { cloudSocialSchedule: publish, async execute() { throw new Error('No Computer is available'); } },
                        storage: { account: { collection: () => history } },
                    },
                } as unknown as Parameters<typeof publishFromAccount>[1];
                const action = socialAccountActions[SOCIAL_ACTIONS.publish];
                const parts = [{ text: 'Ready to publish' }];
                const input = action.inputSchema.parse(options.ordinaryPublication === 'group'
                    ? { targets: [{ account: ref, parts }] }
                    : { parts });
                if (options.ordinaryPublication === 'group') {
                    await expect(action.run(input, context)).resolves.toMatchObject({
                        targets: [{ account: ref, outcome: { status: 'failed', cause: { code: 'rate_limited' } } }],
                    });
                } else {
                    await expect(action.run(input, context)).rejects.toMatchObject({ code: 'rate_limited' });
                }
                const firstResponse = publicationPresses[0]?.response;
                expect(firstResponse?.statusCode).toBe(409);
                expect(JSON.parse(firstResponse!.body)).toMatchObject({ ok: false, errorCode: 'rate_limited' });
                const published = { status: 'published', posts: [{ id: 'vendor-post-2' }] };
                await expect(action.run(input, { ...context, invokedAtMs: context.invokedAtMs + 1 }))
                    .resolves.toMatchObject(options.ordinaryPublication === 'group'
                        ? { targets: [{ account: ref, outcome: published }] }
                        : published);
                const [refused, sent] = publicationPresses;
                if (!refused || !sent) throw new Error('Expected both App-signed presses');
                expect(refused.operationId).not.toBe(sent.operationId);
                expect(refused.expiresAt).toBeGreaterThan(Date.now());
                const replay = await refused.replay();
                expect(attemptedReplies.map(({ text }) => text)).toEqual(['Ready to publish', 'Ready to publish']);
                expect(replay.statusCode).toBe(409);
                expect(JSON.parse(replay.body)).toMatchObject({ ok: false, errorCode: 'rate_limited' });
                return;
            }
            if (options?.retryGroupMember) {
                const second = { ...ref, accountId: 'publisher-second' };
                expect(await finish(await begin(null, null, second))).toEqual(second);
                const history = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID }).collection;
                const signal = new AbortController().signal;
                const action = socialAccountActions[SOCIAL_ACTIONS.publish];
                const context = {
                    invokedAtMs: Date.now(), signal,
                    services: {
                        connectedAccounts: { getBinding: async (_purpose: string, { expectedAccount }: { expectedAccount: typeof ref }) =>
                            ({ account: expectedAccount, secretLocation: 'broker' }) },
                        actions: { cloudSocialSchedule: publish, async execute() { throw new Error('No Computer is available'); } },
                        storage: { account: { collection: () => history } },
                    },
                } as unknown as Parameters<typeof publishFromAccount>[1];
                const first = await action.run(action.inputSchema.parse({ targets: [
                    { account: ref, parts: [{ text: 'Post A' }] },
                    { account: second, parts: [{ text: 'Post B' }] },
                ] }), context);
                expect(first).toMatchObject({ targets: [
                    { account: ref, outcome: { status: 'published' } },
                    { account: second, outcome: { status: 'failed', cause: { code: 'rate_limited' } } },
                ] });
                const historyPage = () => history.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'asc' }, { signal });
                const failed = (await historyPage()).rows.find(item => item.value.account.accountId === second.accountId);
                expect(failed?.value.outcome).toMatchObject({ status: 'failed', code: 'rate_limited' });
                const retry = action.inputSchema.parse({
                    account: second, scheduledPostId: failed!.rowId, startIndex: 0, parts: failed!.value.parts,
                });
                const { retryGroupMember } = options;
                if (retryGroupMember === 'same-profile' || retryGroupMember === 'different-profile') {
                    const previous = await owner.readCredential(second);
                    const before = await owner.readBrokerCredential(second);
                    if (!previous || !before) throw new Error('Expected the original credential');
                    if (retryGroupMember === 'different-profile') vendorProfileId = 'different-vendor-user';
                    expect(await finish(await begin(previous.credentialRevision, previous.configurationRevision, second))).toEqual(second);
                    const after = await owner.readBrokerCredential(second);
                    expect(after?.entryDigest).not.toBe(before.entryDigest);
                    expect(after?.completion?.accountId).toBe(vendorProfileId);
                }
                const continueFromHistory = (attempt: number) => action.run(retry, {
                    ...context, invokedAtMs: context.invokedAtMs + attempt, services: {
                        ...context.services,
                        actions: { ...context.services.actions,
                            cloudSocialSchedule: socialSchedule.createUiCloudSocialScheduleBroker(lifetime.scope, signal) },
                        connectedAccounts: {
                            ...context.services.connectedAccounts,
                            getBinding: async purpose => ({
                                purpose, account: second, service: second.service,
                                target: { kind: 'account', displayName: 'Publisher B' }, secretLocation: 'broker',
                            }),
                        },
                    },
                });
                if (retryGroupMember === 'different-profile') {
                    await expect(continueFromHistory(1)).rejects.toMatchObject({ code: 'cloud_effect_outcome_unknown' });
                    expect((await historyPage()).rows.find(item => item.rowId === failed!.rowId)).toEqual(failed);
                    expect(attemptedReplies.map(({ text }) => text)).toEqual(['Post A', 'Post B']);
                    return;
                }
                if (retryGroupMember === 'uncertain') {
                    dropNextPublicationReply = true;
                    await expect(continueFromHistory(1)).rejects.toMatchObject({ code: 'outcome_unknown' });
                    expect(dropNextPublicationReply).toBe(false);
                    expect((await historyPage()).rows.find(item => item.rowId === failed!.rowId)).toEqual(failed);
                    await expect(continueFromHistory(2)).rejects.toMatchObject({ code: 'broker_operation_unavailable' });
                    expect(attemptedReplies.map(({ text }) => text)).toEqual(['Post A', 'Post B', 'Post B']);
                    return;
                }
                const repeated = retryGroupMember === 'refused';
                if (repeated) {
                    await expect(continueFromHistory(1)).rejects.toMatchObject({ code: 'rate_limited' });
                    expect((await historyPage()).rows.find(item => item.rowId === failed!.rowId)).toEqual(failed);
                }
                const lastAttempt = repeated ? 2 : 1;
                await expect(continueFromHistory(lastAttempt)).resolves.toMatchObject({
                    status: 'published', posts: [{ id: repeated ? 'vendor-post-4' : 'vendor-post-3' }],
                });
                await expect(continueFromHistory(lastAttempt + 1)).rejects.toMatchObject({ code: 'already_settled' });
                if (repeated) {
                    const [, refused, sent] = publicationPresses;
                    if (!refused || !sent) throw new Error('Expected both App-signed continuation presses');
                    expect(refused.operationId).toBe(sent.operationId);
                    expect(refused.expiresAt).toBeGreaterThan(Date.now());
                    const replay = await refused.replay();
                    expect(replay.statusCode).toBe(409);
                    expect(JSON.parse(replay.body)).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                }
                expect((await historyPage()).rows).toEqual([
                    expect.objectContaining({ value: expect.objectContaining({ account: ref, outcome: expect.objectContaining({
                        status: 'published', posts: [expect.objectContaining({ id: 'vendor-post-1' })],
                    }) }) }),
                    expect.objectContaining({ rowId: failed!.rowId, value: expect.objectContaining({ account: second,
                        outcome: expect.objectContaining({ status: 'published' }) }) }),
                ]);
                expect(attemptedReplies.map(({ text }) => text)).toEqual(repeated
                    ? ['Post A', 'Post B', 'Post B', 'Post B'] : ['Post A', 'Post B', 'Post B']);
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
