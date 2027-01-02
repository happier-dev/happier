import { createHash, randomBytes } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { ACTION_IDS } from '@happier-dev/protocol/actions/actionIds';
import { isProjectWorkspaceSyncOpenActionV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { encodeBase64, decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealTerminalProvisioningV3Response } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { PROJECT_ACCOUNT_ROW_KINDS_V1, type ProjectAccountRowPayloadV1, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { authRoutes } from '@/app/api/routes/auth/authRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { authGetTokenAtEndpoint } from '../../../../../../ui/sources/auth/flows/getToken';
import { withAccountE2eeCustody, type AuthCredentials } from '../../../../../../ui/sources/auth/storage/tokenStorage';
import { readOriginalRecoveryContentKey } from '../../../../../../ui/sources/auth/encryption/readOriginalRecoveryContentKey';
import { resolveTerminalProvisioningMaterial } from '../../../../../../ui/sources/auth/terminal/resolveProvisioningMaterial';
import { rotateAccountRecoveryKeyAndSignIn } from '../../../../../../ui/sources/dev/testkit/historicalAccountRecoveryIntegrationTestkit';
import { getServerProfileById, removeServerProfile, setServerProfileIdentityForUrl, upsertServerProfile } from '../../../../../../ui/sources/sync/domains/server/serverProfiles';
import { createApiProjectAccountRowsTransport, createUiProjectAccountRowsCodec } from '../../../../../../ui/sources/sync/api/account/apiProjectAccountRows';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { openTerminalProvisioningResponse } from '../../../../../../cli/src/auth/terminalProvisioningResponse';
import { persistTerminalEnrollmentCredential } from '../../../../../../cli/src/auth/persistTerminalEnrollmentCredential';
import { projectRequesterAccountActionAuthorization } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { configuration, reloadConfiguration } from '../../../../../../cli/src/configuration';
import { readStoredCredentialsForServerId } from '../../../../../../cli/src/persistence';
import { readProjectAccountRows, type ProjectAccountRowsSelection } from '../../../../../../cli/src/workspaces/projectAccountRows';
import { registerProjectAccountRowRoutes } from './registerProjectAccountRowRoutes';

vi.mock('../../../../../../ui/sources/platform/cryptoRandom', async () =>
    await import('../../../../../../ui/sources/platform/cryptoRandom.node'));
vi.mock('../../../../../../ui/sources/platform/digest', async () =>
    await import('../../../../../../ui/sources/platform/digest.node'));

const homeId = 'srv_projects_recovery';
const selection = { kinds: [...PROJECT_ACCOUNT_ROW_KINDS_V1] };
const wire = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');

function projectRows(revision: string): ProjectAccountRowPayloadV1[] {
    const ref = { id: `folder-${revision}`, serverId: homeId, machineId: 'paired-machine', rootPath: `/work/${revision}`, createdAtMs: 1 };
    const project = { serverId: homeId, projectKey: ref.id };
    return [
        { key: { kind: 'workspace-ref', serverId: homeId, id: ref.id }, value: ref },
        { key: { kind: 'relationship-graph' }, value: { relationships: [] } },
        { key: { kind: 'project-organization', ...project }, value: { label: revision, environmentBindings: { v: 1, bindings: {
            BUILD_TOKEN: { ref: formatSharedSavedSecretRefV1('shared-secret'), revision: 7 },
        } } } },
        { key: { kind: 'services-organization', serverId: homeId }, value: { pinnedEnvironmentIds: ['service'] } },
        { key: { kind: 'project-session-defaults', ...project }, value: { preferredLocalCheckout: 'same_folder' } },
        { key: { kind: 'project-keyword-lists', ...project }, value: { keywordListIds: [`keywords-${revision}`] } },
    ];
}

it('opens all pre- and post-recovery Project rows on the paired computer', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'project-recovery-', initAuth: true, initEncrypt: true, env: {
        HAPPIER_SERVER_IDENTITY_ID: homeId,
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        AUTH_REQUIRED_LOGIN_PROVIDERS: '',
    } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const historyStatuses: number[] = [];
    let profileId: string | undefined;
    app.addHook('onResponse', async (request, reply) => {
        if (request.url === ACCOUNT_RECOVERY_HISTORY_PATH_V1 && request.authTokenKind === 'terminal') {
            historyStatuses.push(reply.statusCode);
        }
    });
    try {
        authRoutes(app);
        featuresRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerProjectAccountRowRoutes(app);
        const serverUrl = await app.listen({ port: 0, host: '127.0.0.1' });
        profileId = (await upsertServerProfile({ serverUrl, name: 'Project recovery test Home' })).id;
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(getServerProfileById(profileId)?.serverIdentityId).toBe(homeId);
        const appProfileId = profileId;
        vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', serverUrl);
        vi.stubEnv('HAPPIER_HOME_DIR', join(harness.baseDir, 'paired-cli'));
        vi.stubEnv('HAPPIER_SERVER_URL', serverUrl);
        reloadConfiguration();

        const recoverySecret = randomBytes(32);
        const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret)).publicKey;
        const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
        const account = await db.account.create({ data: {
            ...createSignedAccountContentBinding(contentPublicKey, signing),
            publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            encryptionMode: 'e2ee',
        } });
        await enrollE2eeFixtureAccount(account.id, recoverySecret);
        const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const requestFor = (bearer: string) => (path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            headers.set('authorization', `Bearer ${bearer}`);
            return fetch(new URL(path, serverUrl), { ...init, headers });
        };
        const currentness = async (bearer: string) => AccountEncryptionCurrentnessResponseSchema.parse(
            await (await requestFor(bearer)('/v1/account/encryption/currentness')).json());
        const appRows = (credentials: AuthCredentials) => {
            const request = requestFor(credentials.token);
            return {
                codec: createUiProjectAccountRowsCodec(credentials, { serverId: appProfileId, serverUrl, request, assertCurrent: () => {} }),
                transport: createApiProjectAccountRowsTransport({ request }),
            };
        };
        const write = async (credentials: AuthCredentials, rows: ProjectAccountRowPayloadV1[]) => {
            const { codec, transport } = appRows(credentials);
            const cipher = await codec.resolveWriteCipher();
            const result = await transport.mutate({ mutations: rows.map(payload => ({
                key: payload.key, expectedRevision: 'absent', content: cipher.seal(payload),
            })), expectedRefs: [], topologyChange: rows.some(({ key }) => key.kind === 'workspace-ref') });
            expect(result.status).toBe('updated');
        };

        const oldRows = projectRows('before');
        await write({ token, secret: wire(recoverySecret) }, oldRows);
        const rotation = await rotateAccountRecoveryKeyAndSignIn({ serverUrl, serverId: homeId, accountId: account.id, token, recoverySecret });
        const rotatedToken = rotation.credentials.token;
        const reseal = await requestFor(rotatedToken)('/v1/account/encryption/reseal/complete', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
                accountXWingPk: wire(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(rotation.secret))),
                expectedSettingsVersion: (await currentness(rotatedToken)).settingsVersion ?? 0, credentials: [],
            }),
        });
        expect(reseal.status).toBe(200);
        expect((await currentness(rotatedToken)).accountScopedResealComplete).toBe(true);
        const freshSignIn = await authGetTokenAtEndpoint({ endpointUrl: serverUrl, serverId: homeId, serverIdentityId: homeId,
            expectedAccountId: account.id, secret: rotation.secret, locator: rotation.locator });
        const freshCredentials = withAccountE2eeCustody({ token: freshSignIn.token, secret: wire(rotation.secret),
            recoveryLocator: wire(rotation.locator), legacyContentKey: await readOriginalRecoveryContentKey({
                request: requestFor(freshSignIn.token), homeId, accountId: account.id, secret: rotation.secret,
                locator: rotation.locator, assertCurrent: () => {},
            }),
        }, 'active');
        const newRows = [projectRows('after')[2]!, projectRows('after')[5]!];
        await write(freshCredentials, newRows);

        const appAfter = appRows(freshCredentials);
        const stored = await appAfter.transport.list({ selection });
        if (stored.status !== 'listed') throw new Error('Expected the Home Project rows');
        const appReader = await appAfter.codec.resolveReader();
        const allRows = [...oldRows, ...newRows];
        const expectAllRows = (rows: readonly (ProjectAccountRowPayloadV1 | null)[]) => {
            expect(rows).toHaveLength(allRows.length);
            expect(rows).toEqual(expect.arrayContaining(allRows));
        };
        expectAllRows(await appReader.openStoredRows!(stored.rows.flatMap((row: ProjectAccountRowV1) =>
            row.content ? [{ key: row.key, content: row.content }] : [])));

        const terminal = tweetnacl.box.keyPair();
        const claim = randomBytes(32);
        const publicKey = encodeBase64(terminal.publicKey);
        const post = (path: string, body: object, bearer?: string) => fetch(new URL(path, serverUrl), {
            method: 'POST', headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
            body: JSON.stringify(body),
        });
        expect((await post('/v1/auth/request', { publicKey, supportsV2: true,
            claimSecretHash: createHash('sha256').update(claim).digest('base64url') })).status).toBe(200);
        const pairing = { secret: randomBytes(32), createdAtMs: 1, expiresAtMs: 100 };
        const material = await resolveTerminalProvisioningMaterial(freshCredentials, await currentness(freshCredentials.token));
        expect(material.type).toBe('rotatedContent');
        const response = sealTerminalProvisioningV3Response({ terminalEphemeralPublicKey: terminal.publicKey,
            pairingSecret: pairing.secret, createdAtMs: pairing.createdAtMs, expiresAtMs: pairing.expiresAtMs, randomBytes }, material);
        expect((await post('/v1/auth/response', { publicKey, responseKind: material.type, response: encodeBase64(response) }, freshCredentials.token)).status).toBe(200);
        const claimed = await post('/v1/auth/request/claim', { publicKey, claimSecret: wire(claim) });
        expect(claimed.status).toBe(200);
        const { token: pairedToken, response: envelope } = await claimed.json();
        const opened = openTerminalProvisioningResponse({ payload: decodeBase64(envelope), terminalSecretKey: terminal.secretKey,
            terminalPublicKey: terminal.publicKey, pairing, nowMs: 2 });
        if (opened.type !== 'rotatedContent') throw new Error('Expected authenticated replacement material in the re-pairing');
        await persistTerminalEnrollmentCredential({ token: pairedToken, opened, runtimeOrigin: serverUrl, httpHomeIdentityId: homeId });
        reloadConfiguration();
        const credentials = await readStoredCredentialsForServerId(configuration.activeServerId);
        if (credentials?.encryption?.type !== 'rotatedContent') throw new Error('Paired computer lost its replacement material');
        const locator = credentials.encryption.recoveryLocator;
        expect(locator !== undefined && Buffer.from(locator).equals(rotation.locator)).toBe(true);
        expect(historyStatuses).toContain(200);

        const priorReads = historyStatuses.length;
        const snapshot = await runWithServerHttpBaseUrl(serverUrl, () => readProjectAccountRows({ credentials, serverId: homeId, selection }));
        expectAllRows(snapshot.rows.map(row => row.payload));
        expect(historyStatuses.slice(priorReads)).toEqual([200]);

        const openActionId = ACTION_IDS.find(isProjectWorkspaceSyncOpenActionV1);
        if (!openActionId) throw new Error('Expected the Project Open Action');
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-project-open', binding: {
            accountId: account.id, authentication: { kind: 'account', tokenEpoch: 1 },
            serverIdentityId: homeId, machineId: 'paired-machine', custodianAccountId: account.id, installationId: 'paired-installation',
            actionId: openActionId, requestId: 'project-open', requestEnvelopeDigest: 'a'.repeat(43),
            target: { kind: 'machine', machineId: 'paired-machine' }, accountEncryptionMode: 'e2ee',
        } });
        // Only the admitted HTTP headers are supplied by the harness. Project reads and history use the real Home.
        const requesterHttpProjection: NonNullable<ExternalActionExecutionAuthorizationV1['requesterHttpProjection']> = {
            accountId: account.id, serverId: homeId, serverIdentityId: homeId,
            serverHttpBaseUrl: serverUrl, accountEncryptionMode: 'e2ee', isCurrent: async () => true,
            createRequestHeaders: async () => ({ authorization: `Bearer ${credentials.token}` }),
        };
        Object.defineProperty(authorization, 'requesterHttpProjection', { value: requesterHttpProjection });
        const projectedRead = await projectRequesterAccountActionAuthorization({
            authorization,
            serverIdentityId: homeId,
            bootstrap: { credentials, serverHttpBaseUrl: serverUrl, isCurrent: async () => true, readAccountSettings: async () => null, attribution: {
                serverId: homeId, accountId: account.id, machineId: 'paired-machine', installationId: 'paired-installation',
            } },
        });
        if (!projectedRead?.requesterAccountProjection?.projectAccountRowCipher) throw new Error('Expected the admitted Project row reader');
        const readAdmitted = (rowSelection: ProjectAccountRowsSelection) =>
            readProjectAccountRows({ authorization: projectedRead, effectActionId: openActionId, serverId: homeId, selection: rowSelection });
        expect((await readAdmitted({ key: newRows[0]!.key })).rows.map(row => row.payload)).toEqual([newRows[0]]);
        expect(historyStatuses.slice(priorReads)).toEqual([200]);
        expect((await readAdmitted({ key: oldRows[2]!.key })).rows.map(row => row.payload)).toEqual([oldRows[2]]);
        expect(historyStatuses.slice(priorReads)).toEqual([200, 200]);
        expectAllRows((await readAdmitted(selection)).rows.map(row => row.payload));
        expect(historyStatuses.slice(priorReads)).toEqual([200, 200, 200]);
    } finally {
        if (profileId) await removeServerProfile(profileId);
        await app.close();
        vi.unstubAllEnvs();
        await harness.close();
        reloadConfiguration();
    }
}, 120_000);
