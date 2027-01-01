import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { encodeHex } from 'privacy-kit';
import type { AccountEncryptionMigrateUnsignedRequest } from '@happier-dev/protocol/account/encryptionMigrate';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { projectDeploymentPreparationAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { DeploymentEnvironmentCreateInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { buildItemSharesKvKeyV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { environmentDeployersShareIdV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentDeployerV1';
import { projectSourceOwnerShareIdV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import { newProjectSourceIdV1 } from '@happier-dev/protocol/projects/sources/projectSourceIdentityV1';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';

import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createAccountSignInInTx } from '@/app/auth/accountSignIns';
import { deriveAccountEncryptionMigrationKeyFingerprints } from '@/app/encryption/accountEncryptionTransition';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { installDisconnectedServerSocketBoundary } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '../../../../ui/sources/dev/testkit/harness/syncSingletonLoader';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '../../../../ui/sources/dev/testkit/harness/externalActionAccountHttpBoundary';
import { addSealingAccountHomeForTests } from '../../../../ui/sources/dev/testkit/harness/accountResourceRecipient';
import { createExternalActionAuthorizedRequestHeaders } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { openItemShareRecordForPress } from '../../../../cli/src/api/client/readShareRecord';
import { resetRuntimeFetch, setRuntimeFetch } from '../../../../ui/sources/utils/system/runtimeFetch';

vi.mock('socket.io-client', async importOriginal =>
    (await import('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('../../../../ui/sources/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('../../../../ui/sources/modal', async () => (await import('../../../../ui/sources/dev/testkit/mocks/modal')).createModalModuleMock().module);
installDisconnectedServerSocketBoundary();

const serverIdentityId = 'srv_kv_app_held_identity';
const assertEmpty = { action: 'assert_empty' as const };

/** The App holds the Account's identity from its connection; a change on the Home never reaches it. */
describe('an Account KV write from an App holding the Account identity', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'kv-app-held-identity-', initAuth: true, initEncrypt: true, initFiles: true, env: {
            HAPPIER_SERVER_IDENTITY_ID: serverIdentityId, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', AUTH_REQUIRED_LOGIN_PROVIDERS: '',
        } });
        await loadSyncSingletonForTests();
    }, 300_000);
    afterAll(async () => { await harness?.close(); });

    async function openApp(accountScopedWriteV2At: Date | null) {
        const secret = new Uint8Array(randomBytes(32));
        const signing = tweetnacl.sign.keyPair.fromSeed(secret);
        const contentKey = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret));
        const { id: accountId } = await db.account.create({ data: { ...createSignedAccountContentBinding(contentKey.publicKey, signing),
            publicKey: encodeHex(new Uint8Array(signing.publicKey)), encryptionMode: 'e2ee' }, select: { id: true } });
        await enrollE2eeFixtureAccount(accountId, secret);
        await db.account.update({ where: { id: accountId }, data: { accountScopedWriteV2At } });

        const requests: string[] = [];
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        app.addHook('onRequest', async request => { requests.push(`${request.method} ${request.url}`); });
        featuresRoutes(app); accountRoutes(app); kvRoutes(app);
        const endpointUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        setRuntimeFetch((input, init) => fetch(input, init));

        const existing = await inTx(tx => createAccountSignInInTx(tx, { accountId, kind: 'account' }));
        const token = await auth.createToken(accountId, undefined, { signIn: { existing }, kind: 'account', authority: 'present_user' });
        const credentials = { token, secret: Buffer.from(secret).toString('base64url') };
        const { createServerFetchAtEndpoint } = await import('../../../../ui/sources/sync/http/client');
        const { createSocketAccountEncryptionObservation } = await import('../../../../ui/sources/sync/api/account/apiAccountEncryptionMode');
        const { createAccountKvJsonTransport } = await import('../../../../ui/sources/sync/ops/account/accountKvJsonTransport');
        const { Encryption } = await import('../../../../ui/sources/sync/encryption/encryption');
        const observation = createSocketAccountEncryptionObservation({ credentials, endpointUrl, runtimeOrigin: endpointUrl,
            homeCarrierEndpointId: null, request: createServerFetchAtEndpoint({ endpointUrl, credentials }), isCurrent: () => true });
        observation.connected();
        await observation.binding.read();
        const transport = createAccountKvJsonTransport({ key: 'workspace:tabs:v1', credentials, encryption: await Encryption.create(secret),
            request: createServerFetchAtEndpoint({ endpointUrl, credentials, accountEncryptionObservation: observation.binding }),
            shouldContinue: () => true });
        requests.length = 0;
        return { accountId, credentials, endpointUrl, secret, transport, requests,
            stored: () => db.userKVStore.findMany({ where: { accountId }, select: { version: true } }),
            async turnEncryptionOff() {
                const current = await db.account.findUniqueOrThrow({ where: { id: accountId } });
                const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(current);
                const response = await app.inject({ method: 'POST', url: '/v1/account/encryption/migrate',
                    headers: { authorization: `Bearer ${token}`,
                        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
                    payload: { toMode: 'plain', expectedAccountVersion: current.seq, expectedSettingsVersion: current.settingsVersion,
                        expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint, expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                        settingsContent: null, connectedServices: assertEmpty, automations: assertEmpty, machines: assertEmpty, todos: assertEmpty,
                        artifacts: assertEmpty, sessions: assertEmpty, reviewComments: assertEmpty, sessionOrganization: assertEmpty, pets: assertEmpty,
                    } satisfies AccountEncryptionMigrateUnsignedRequest });
                expect(response.statusCode, response.body).toBe(200);
                requests.length = 0;
            },
            async close() {
                observation.dispose();
                resetRuntimeFetch();
                await app.close();
            } };
    }

    it('saves the first Environment for all Project members through the App and both encrypted records', async () => {
        const home = await openApp(null);
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        try {
            const { accountId, credentials, endpointUrl, secret } = home;
            const serverUrl = 'https://project-record-home.test';
            const { serverId } = await addSealingAccountHomeForTests(homes, {
                name: 'Project Home', serverUrl, serverIdentityId, accountId, credentials, currentAccount: true,
            });
            const appRequests: string[] = [];
            setRuntimeFetch((input, init) => {
                const url = new URL(input instanceof Request ? input.url : String(input));
                appRequests.push(url.pathname);
                return url.origin === serverUrl && url.pathname.startsWith('/v1/kv')
                    ? fetch(new URL(url.pathname + url.search, endpointUrl), init) : homes.request(input, init);
            });
            const actionId = DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1;
            const key = installationKeyPairFixture();
            const installationId = crypto.randomUUID();
            const machine = await db.machine.create({ data: {
                id: crypto.randomUUID(), accountId, metadata: 'test', active: true,
                installationId, installationMlDsa65PublicKey: key.publicKey,
            } });
            const environmentId = crypto.randomUUID();
            const projectSourceId = newProjectSourceIdV1(environmentId);
            const cliHome = { credentials: { token: credentials.token, encryption: { type: 'legacy' as const, secret } },
                serverBaseUrl: endpointUrl };
            const input = DeploymentEnvironmentCreateInputV1Schema.parse({
                serverId, preparedEnvironmentId: environmentId, requestKey: crypto.randomUUID(),
                newProject: { name: 'New Project', requestKey: crypto.randomUUID(), owner: { kind: 'account' as const, accountId } },
                controllerMachineId: machine.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'members',
                contentArtifactId: crypto.randomUUID(), contentHeaderVersion: 1, contentBodyVersion: 1,
            });
            let saved = false;
            const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
            await answerExternalActionAccountForHome(homes, serverId, {
                actionId, machineId: machine.id, installationId, tokenEpoch: account.tokenEpoch,
                requesterInvocation: 'optional',
                failure: parseActionExecuteFailure,
                execute: async (receivedInput, { target, requestId }) => {
                    if (!requestId) throw new Error('Expected the App request identity');
                    const envelope = { v: 1 as const, requestId, target, input: receivedInput };
                    const authorization = await auth.mintExternalActionExecutionAuthorization({
                        serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
                        actionId, requestId, target, machineId: machine.id,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                        deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, receivedInput),
                    }, { input: receivedInput });
                    const executor = createActionExecutor({
                        itemShareRecord: ({ itemKind }) => openItemShareRecordForPress({
                            ...cliHome, resolveAuthorizationHeaders: ({ method, path, body }) => createExternalActionAuthorizedRequestHeaders({
                                authorization, effectActionId: actionId, target, installationId,
                                method, path, body, privateKey: key.secretKey,
                            }),
                        }, itemKind),
                        deploymentAction: async () => {
                            saved = true;
                            return { ok: true, environmentId, projectSourceId, revision: 1 };
                        },
                    });
                    const result = await executor.execute(actionId, receivedInput, {
                        surface: 'ui', authority: 'present_user', serverId: serverIdentityId, serverIdentityId,
                    });
                    return result.ok ? result.result : result;
                },
            });
            const { createFrontDoorActionExecute } = await import('../../../../ui/sources/sync/ops/actions/frontDoorRuntimeActionExecutor');
            const result = await createFrontDoorActionExecute().confirmed(actionId, input, {
                surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId,
            });
            expect(result, JSON.stringify({ result, appRequests })).toMatchObject({ ok: true, result: { environmentId, projectSourceId } });
            expect(saved).toBe(true);
            const record = await openItemShareRecordForPress(cliHome, 'artifact');
            if (record.mode !== 'e2ee') throw new Error('Expected the saved encrypted share record');
            const document = await record.store.read();
            expect(document.items).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: environmentDeployersShareIdV1(environmentId) }),
                expect.objectContaining({ id: projectSourceOwnerShareIdV1(projectSourceId) }),
            ]));
            expect(home.requests).toContain(`GET /v1/kv/${encodeURIComponent(buildItemSharesKvKeyV1('artifact'))}`);
            expect(home.requests).toContain('POST /v1/kv');
        } finally {
            await homes.reset();
            await home.close();
        }
    }, 60_000);

    it('stores an encrypted row with one request', async () => {
        const home = await openApp(new Date());
        try {
            await expect(home.transport.compareAndSet({ title: 'First' }, -1)).resolves.toEqual({ success: true, version: 0 });
            expect(home.requests).toEqual(['POST /v1/kv']);
            await expect(home.transport.read()).resolves.toEqual({ value: { title: 'First' }, version: 0 });
        } finally { await home.close(); }
    });

    it('is refused after encryption was turned off', async () => {
        const home = await openApp(new Date());
        try {
            await home.turnEncryptionOff();
            await expect(home.transport.compareAndSet({ title: 'Stale' }, -1)).rejects.toThrow();
            expect(await home.stored()).toEqual([]);
            expect(home.requests).toEqual(['POST /v1/kv']);
        } finally { await home.close(); }
    });

    it('seals again once when the Account changed its write form', async () => {
        const home = await openApp(null);
        try {
            await db.account.update({ where: { id: home.accountId }, data: { accountScopedWriteV2At: new Date() } });
            await expect(home.transport.compareAndSet({ title: 'Current form' }, -1)).resolves.toEqual({ success: true, version: 0 });
            expect(home.requests).toEqual(['POST /v1/kv', 'GET /v1/account/encryption/currentness', 'POST /v1/kv']);
            await expect(home.transport.read()).resolves.toEqual({ value: { title: 'Current form' }, version: 0 });
        } finally { await home.close(); }
    });
});
