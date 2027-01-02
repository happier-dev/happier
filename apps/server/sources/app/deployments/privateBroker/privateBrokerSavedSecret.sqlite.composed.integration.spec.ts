import { DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { randomBytes, randomUUID } from 'node:crypto';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { deriveDeploymentTargetLinkIdV1, projectHostedDeploymentOperationV1, projectHostedDeploymentSourceIntentV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import type { DeploymentHostedCredentialPinV1 } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import type { DeploymentTargetLinkProviderContentV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';

import {
    BROKER_JOBS_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelSchemaV1';
import { teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams';
import { TeamCredentialBrokerPermissionReadV1Schema, teamCredentialDirectMaterialPathV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { BROKER_WITHDRAW_PERMISSION_PATH_V1, HOME_BROKER_PERMISSIONS_PATH_V1, computeBrokerPermissionDigestV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { DEPLOYMENT_CANCEL_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealSavedSecretResourceStoredContentV1, SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, DeploymentTargetCheckResultV1Schema, DeploymentTargetHostedCheckInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readProjectSourceRepositoryIdentityV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { projectHostedDeploymentInspectionOperands } from '@happier-dev/protocol/deployments/deploymentTargetInspectionV1';
import { isJsonObject, projectNativeJsonValueForTransport, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';

import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerPrivateLabelRecipientCensusRoute } from '@/app/api/routes/account/registerPrivateLabelRecipientCensusRoute';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createHostedDeploymentStoredContentInTx } from '../deploymentStoredContent';
import { requestCancelDeploymentInTx } from '../deploymentService';
import { startDeploymentWorker } from '@/app/workers/deploymentWorker';
import { brokerDeploymentEffectResultV1 } from '../hostedDeploymentOperationContract';
import { readPlatformDeploymentContributionKey, readPlatformDeploymentTarget } from '@/app/workers/platformTargetRole';
import { finishTeamCredentialBrokerWithdrawal, readHostedDeploymentCredentialUseInTx, readTeamCredentialBrokerRecipientKey, teamCredentialBrokerRecipientKeySelect } from '@/app/teams/credentials/privateBrokerRecipient';
import { revokeTeamCredentialAudienceForMembershipsInTx } from '@/app/teams/credentials/resourceAudience';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { deleteTeamCredentialResourceInTx } from '@/app/teams/credentials/resourceDelete';
import { readTeamCredentialCatalogInTx } from '@/app/teams/credentials/resourceRead';
import { upsertTeamCredentialRecipientMaterialsBatchInTx } from '@/app/teams/credentials/recipientMaterial';
import { projectTeamCredentialUsageSourceMemberKey } from '@/app/teams/credentials/sourceResolution';
import { db } from '@/storage/db';
import { inTx, TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import {
    prepareInstalledBrokerEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal, signInstalledDeploymentTargetClaim, verifyInstalledBrokerWithdrawalReceipt,
} from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import type { LazyActionAccountContext } from '../../../../../ui/sources/sync/ops/actions/actionAccountContext';
import { createUiConnectedAccountBroker } from '../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountBroker';
import { prepareInstalledBrokerPersonPermissions, prepareInstalledBrokerPersonPress } from '../../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission';
import { hostedTargetChecks, hostedTargetOptions, normalEnvironment, repository, tokenValue, vercel } from '../hostedDeploymentTargetRead.testFixture';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

const deviceValues = vi.hoisted(() => new Map<string, string>());
// Only the installed App may sign for an Account without encryption.
vi.mock('react-native', async original => {
    const module = await original<{ Platform: object }>();
    return { ...module, Platform: { ...module.Platform, OS: 'ios' } };
});
vi.mock('expo-updates', async () => (await import('../../../../../ui/sources/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());
vi.mock('expo-secure-store', () => ({
    getItemAsync: async (key: string) => deviceValues.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { deviceValues.set(key, value); },
    deleteItemAsync: async (key: string) => { deviceValues.delete(key); },
}));
vi.mock('@react-native-async-storage/async-storage', () => {
    const values = new Map<string, string>();
    return { default: {
        getItem: async (key: string) => values.get(key) ?? null,
        setItem: async (key: string, value: string) => { values.set(key, value); },
        removeItem: async (key: string) => { values.delete(key); },
    } };
});

it.each([
    { encryptionMode: 'e2ee', edit: 'none' },
    { encryptionMode: 'plain', edit: 'none' },
    { encryptionMode: 'plain', edit: 'rename' },
    { encryptionMode: 'plain', edit: 'replace' },
] as const)('uses the pinned Saved Secret until withdrawal ($encryptionMode, edit=$edit)', async ({ encryptionMode, edit }) => {
    const submitToken = randomBytes(32).toString('base64url');
    const origin = 'https://broker.example.test';
    const home = await createLightSqliteHarness({
        initAuth: true, initEncrypt: true,
        tempDirPrefix: 'broker-saved-secret-',
        env: {
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
            HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY: 'broker',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
        },
    });
    try {
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Missing fixture Home identity');
        const brokerId = 'private-broker';
        const keyId = 'broker-saved-secret-key';
        const proofLifetimeMs = 55_000;
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const contentKeys = async (recoverySecret: Uint8Array) => {
            const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
            const contentPublicKey = tweetnacl.box.keyPair().publicKey;
            return {
                publicKey: Buffer.from(signing.publicKey).toString('hex'),
                contentPublicKey: Buffer.from(contentPublicKey),
                contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signing.secretKey, contentPublicKey,
                })),
                pqSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret))),
            };
        };
        const recoverySecret = randomBytes(32);
        const otherSecret = randomBytes(32);
        const { id: accountId } = await db.account.create({
            data: { encryptionMode, ...(encryptionMode === 'e2ee' ? await contentKeys(recoverySecret) : {}) },
        });
        const otherKeys = encryptionMode === 'e2ee' ? await contentKeys(otherSecret) : undefined;
        const { id: otherAccountId } = await db.account.create({
            data: { encryptionMode, ...otherKeys },
        });
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const otherToken = await createAccountTokenForTests(otherAccountId, { kind: 'account', authority: 'present_user' });
        const authority = {
            homeId, accountId, encryptionMode, isCurrent: () => true,
            credentials: encryptionMode === 'plain' ? { token } : { token, secret: encodeBase64(recoverySecret, 'base64url') },
        };
        const resourceId = randomUUID();
        const prepare = (revision: number, id = resourceId, secret = tokenValue, renews = false) => prepareInstalledBrokerEntry(authority, {
            brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
            renews,
            entry: {
                entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'savedSecret',
                ref: { savedSecret: id, revision }, settings: {}, destination: null,
            },
            secret,
        });
        const original = await prepare(1);
        const rotated = await prepare(2);
        expect(original?.signedEntry.entry.ref).toEqual({ savedSecret: resourceId, revision: 1 });
        expect(rotated?.signedEntry.entry.ref).toEqual({ savedSecret: resourceId, revision: 2 });
        if (!original || !rotated) throw new Error('Expected the App to sign both Saved Secret revisions');
        const brokerDb = await createBrokerTestDatabase();
        try {
            const fetchProvider = vi.fn<typeof fetch>();
            const broker = await createPrivateDeploymentBroker({
                fetchProvider, resolveProviderAddresses: async () => ['93.184.215.14'],
                databaseUrl: brokerDb.url, brokerId, proofLifetimeMs,
                key: { keyId, publicKey, privateKey }, submissionTokens: [{ homeId, token: submitToken }],
            });
            const homeApi = createAuthenticatedTestApp({ authentication: 'real' });
            registerAccountEncryptionRoutes(homeApi);
            registerPrivateLabelRecipientCensusRoute(homeApi);
            registerHomeBrokerRoutes(homeApi);
            registerDeploymentRoutes(homeApi);
            registerSavedSecretResourceRoutes(homeApi);
            registerTeamCredentialResourceRoutes(homeApi);
            const relayedWithdrawal = Promise.withResolvers<number>();
            const sendToBroker: typeof fetch = async (target, init) => {
                const url = new URL(String(target));
                expect(url.origin).toBe(origin);
                const result = await broker.app.inject({
                    method: 'POST', url: url.pathname + url.search, headers: Object.fromEntries(new Headers(init?.headers)),
                    payload: String(init?.body),
                });
                if (url.pathname === BROKER_WITHDRAW_PERMISSION_PATH_V1) relayedWithdrawal.resolve(result.statusCode);
                return new Response(result.body, { status: result.statusCode });
            };
            const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(sendToBroker);
            const send = (url: string, payload: object, bearer = token) => homeApi.inject({
                method: 'POST', url, headers: { authorization: `Bearer ${bearer}` }, payload,
            });
            try {
                const changedRevision = {
                    ...original.enrollment,
                    entry: { ...original.enrollment.entry, ref: { savedSecret: resourceId, revision: 2 } },
                };
                expect((await send(HOME_BROKER_ENTRIES_PATH_V1, changedRevision)).statusCode).toBe(403);
                expect((await send(HOME_BROKER_ENTRIES_PATH_V1, original.enrollment, otherToken)).statusCode).toBe(403);
                for (const entry of [original, rotated]) {
                    const response = await send(HOME_BROKER_ENTRIES_PATH_V1, entry.enrollment);
                    expect(response.statusCode).toBe(201);
                    expect(response.json()).toEqual({ ok: true, entryDigest: entry.entryDigest });
                    expect(response.body).not.toContain('fixture-provider-credential');
                }
                if (encryptionMode === 'plain') {
                    const signingPublicKey = decodeBase64(original.signedEntry.entry.ownerSigningPublicKey, 'base64url');
                    await db.account.update({ where: { id: accountId }, data: { plainBrokerSigningPublicKey: Buffer.from(signingPublicKey) } });
                }
                const selection = {
                    serverId: homeId, projectSourceId: randomUUID(), controllerMachineId: null,
                    hostedCredential: { resourceId, resourceRevision: 2 },
                };
                const sendRead = (payload: object) => broker.app.inject({
                    method: 'POST', url: BROKER_JOBS_PATH_V1,
                    headers: { authorization: `Bearer ${submitToken}` }, payload,
                });
                const signRead = async (input: unknown, entry = rotated) => {
                    const job = await prepareInstalledBrokerPress(authority, {
                        brokerId, proofLifetimeMs, entries: [entry], actionId: DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, input: StrictJsonValueSchema.parse(input),
                    });
                    if (!job) throw new Error('Expected the App to sign the target read');
                    return job;
                };
                const team = await db.team.create({ data: { name: 'Deployment team' } });
                const teamId = team.id;
                await db.teamMembership.create({ data: { teamId, accountId, role: 'owner' } });
                const teamCredentialResourceId = randomUUID();
                const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
                const sharedSavedSecretId = randomUUID();
                const initialRevision = encryptionMode === 'plain' ? 1 : 2;
                const sharedRevision = edit === 'none' ? initialRevision : initialRevision + 1;
                const initialEntry = await prepare(initialRevision, sharedSavedSecretId,
                    edit === 'replace' ? 'retired-provider-key' : tokenValue);
                const sharedEntry = edit === 'replace'
                    ? await prepare(sharedRevision, sharedSavedSecretId, tokenValue, true) : initialEntry;
                const memberOwnedId = randomUUID();
                const memberAuthority = {
                    homeId, accountId: otherAccountId, encryptionMode, isCurrent: () => true,
                    credentials: encryptionMode === 'plain' ? { token: otherToken } : { token: otherToken, secret: encodeBase64(otherSecret, 'base64url') },
                };
                const ownEntry = await prepareInstalledBrokerEntry(memberAuthority, {
                    brokerId, wrappingKey, entry: {
                        entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'savedSecret',
                        ref: { savedSecret: memberOwnedId, revision: 1 }, settings: {}, destination: null,
                    }, secret: 'member-owned-key',
                });
                if (!sharedEntry || !ownEntry) throw new Error('Expected App-signed Saved Secret entries');
                const memberSigningPublicKey = ownEntry.signedEntry.entry.ownerSigningPublicKey;
                if (encryptionMode === 'plain') {
                    await db.account.update({ where: { id: otherAccountId },
                        data: { plainBrokerSigningPublicKey: Buffer.from(decodeBase64(memberSigningPublicKey, 'base64url')) } });
                }
                if (!initialEntry) throw new Error('Expected the App to sign the original key');
                for (const [id, ownerAccountId, revision, entry, value] of [
                    [sharedSavedSecretId, accountId, initialRevision, initialEntry, tokenValue],
                    [memberOwnedId, otherAccountId, 1, ownEntry, 'member-owned-key'],
                ] as const) {
                    const brokerEntry = { signedEntry: entry.signedEntry, entryDigest: entry.entryDigest };
                    const secret = { name: 'Deployment key', kind: 'token' as const, brokerEntry };
                    if (encryptionMode === 'plain' && id === sharedSavedSecretId) {
                        const saved = await send('/v1/account/saved-secrets/resources', {
                            resourceId: id, displayName: 'Deployment key', kind: 'token', encryptionMode: 'plain',
                            storedContent: sealSavedSecretResourceStoredContentV1({ mode: 'plain', resourceId: id, content: { ...secret, v: 4 } }),
                        });
                        expect(saved.statusCode, saved.body).toBe(200);
                        expect(saved.json()).toMatchObject({ resourceId: id, revision });
                        if (edit !== 'none') {
                            const name = edit === 'rename' ? 'Renamed deployment key' : secret.name;
                            const nextBrokerEntry = { signedEntry: sharedEntry.signedEntry, entryDigest: sharedEntry.entryDigest };
                            const storedContent = sealSavedSecretResourceStoredContentV1({
                                mode: 'plain', resourceId: id, content: { ...secret, v: 4, name, brokerEntry: nextBrokerEntry },
                            });
                            let withdrawal;
                            if (edit === 'replace') {
                                for (const { enrollment } of [initialEntry, sharedEntry]) {
                                    expect((await send(HOME_BROKER_ENTRIES_PATH_V1, enrollment)).statusCode).toBe(201);
                                }
                                withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
                                    brokerId, wrappingKey, proofLifetimeMs, entry: initialEntry,
                                    replacementEntryDigest: sharedEntry.entryDigest,
                                });
                                if (!withdrawal) throw new Error('Expected the App to sign retirement of the first key');
                            }
                            const updated = await send(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'], {
                                resourceId: id, expectedRevision: initialRevision, displayName: name, kind: 'token', storedContent,
                                ...(withdrawal ? { brokerWithdrawal: withdrawal } : {}),
                            });
                            expect(updated.statusCode, updated.body).toBe(200);
                            expect(updated.json()).toMatchObject({ resourceId: id, revision: sharedRevision });
                        }
                        continue;
                    }
                    const content = sealSavedSecretResourceStoredContentV1(encryptionMode === 'plain'
                        ? { mode: 'plain', resourceId: id, content: { ...secret, v: 4 } }
                        : { mode: 'e2ee', resourceId: id, resourceDataKey: randomBytes(32), randomBytes,
                            content: { ...secret, v: 1, value } });
                    await db.savedSecretResource.create({ data: {
                        id, ownerAccountId, revision, displayName: '', kind: 'token', encryptionMode,
                        storedContent: encodeSensitiveContentForAtRestStorage({ contentMode: encryptionMode,
                            keyPath: ['storage', 'saved_secret_resource', id, 'v1'], content,
                            contentSchema: SavedSecretResourceStoredContentV1Schema }),
                    } });
                }
                if (edit !== 'replace') {
                    expect((await send(HOME_BROKER_ENTRIES_PATH_V1, sharedEntry.enrollment)).statusCode).toBe(201);
                }
                const source = { v: 1, kind: 'saved_secret', resourceId: sharedSavedSecretId, resourceRevision: sharedRevision } as const;
                const { v: _sourceVersion, kind: _sourceKind, ...pin } = source;
                const sharedPin: DeploymentHostedCredentialPinV1 = { ...pin, teamCredentialResourceId };
                const carla = encryptionMode === 'plain' ? await db.account.create({ data: { encryptionMode: 'plain' } }) : null;
                const carlaToken = carla && await createAccountTokenForTests(carla.id, { kind: 'account', authority: 'present_user' });
                if (carla && carlaToken) {
                    const carlaAuthority = { ...authority, accountId: carla.id, credentials: { token: carlaToken } };
                    const signer = await prepareInstalledBrokerEntry(carlaAuthority, {
                        brokerId, wrappingKey, entry: {
                            entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'savedSecret',
                            ref: { savedSecret: randomUUID(), revision: 1 }, settings: {}, destination: null,
                        }, secret: 'unused-fixture-secret',
                    });
                    if (!signer) throw new Error('Expected Carla’s installed signer');
                    await db.account.update({ where: { id: carla.id }, data: {
                        plainBrokerSigningPublicKey: Buffer.from(decodeBase64(signer.signedEntry.entry.ownerSigningPublicKey, 'base64url')),
                    } });
                    await db.teamMembership.create({ data: { teamId, accountId: carla.id, role: 'member' } });
                }
                const project = await inTx(tx => createProjectSourceInTx(tx, accountId, {
                    serverId: homeId, requestKey: randomUUID(), name: 'Hosted worker source', audience: [], repository,
                    owner: { kind: 'team', teamId },
                }));
                if (!project.ok) throw new Error('Expected Git source for the hosted worker');
                const createRuntime = async () => {
                    const workerEnvironment = await db.deploymentEnvironment.create({ data: {
                        projectSourceId: project.source.id, createdByAccountId: otherAccountId, protection: 'unprotected', purpose: 'production',
                        deployerMode: 'all', contentHeaderVersion: 0, contentBodyVersion: 0,
                    } });
                    const link = await db.deploymentTargetLink.create({ data: {
                        environmentId: workerEnvironment.id, role: 'runtime', sourceKind: 'plugin', targetKind: 'vercel', state: 'configured',
                        pluginId: vercel.target.pluginId, contributionLocalId: vercel.target.localId,
                        contentHeaderVersion: 1, contentBodyVersion: 1,
                    } });
                    await db.deploymentEnvironment.update({ where: { id: workerEnvironment.id }, data: { runtimeTargetLinkId: link.id } });
                    return { id: workerEnvironment.id, link };
                };
                const workerEnvironment = await createRuntime();
                const { link } = workerEnvironment;
                const environment = { id: workerEnvironment.id, owner: { kind: 'team' as const, teamId } };
                const authentication = { authenticationAuthority: 'present_user' } as const;
                const admit = (
                    credential: DeploymentHostedCredentialPinV1,
                    owner = environment.owner,
                    requesterAccountId = otherAccountId,
                ) => inTx(tx => readHostedDeploymentCredentialUseInTx(tx, {
                    homeId, requesterAccountId, authentication,
                    environment: { ...environment, owner }, credential,
                }));
                await expect(admit(pin)).resolves.toMatchObject({ ok: false, errorCode: 'broker_credential_owner_required' });
                await expect(admit({ resourceId: memberOwnedId, resourceRevision: 1 })).resolves.toMatchObject({
                    ok: true, kind: 'own', custody: 'broker', entryDigest: ownEntry.entryDigest,
                });
                if (encryptionMode === 'plain') {
                    const created = await send(homeDomainActionPathForMethod('teams.credentials.create', 'POST'), {
                        teamId, resourceId: teamCredentialResourceId,
                        displayName: { content: { t: 'plain', v: 'Deployment key' }, recipients: [] },
                        source, sessionUsePolicy: 'personal_allowed', brokerPlacement: null, requestPolicy: null,
                        allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [], usageLimits: [],
                    });
                    expect(created.statusCode, created.body).toBe(200);
                }
                const resource = encryptionMode === 'plain'
                    ? await db.teamCredentialResource.findUniqueOrThrow({ where: { id: teamCredentialResourceId } })
                    : await db.teamCredentialResource.create({ data: {
                    id: teamCredentialResourceId, teamId, custodianAccountId: accountId, displayName: 'Deployment key',
                    disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
                    sourceBindingJson: JSON.stringify(source), allMembersDeliveryMode: 'brokered',
                } });
                const admitSharer = (credential = sharedPin, owner = environment.owner) => admit(credential, owner, accountId);
                await expect(admitSharer()).resolves.toEqual({ ok: true, kind: 'own', custody: 'broker', entryDigest: sharedEntry.entryDigest });
                const secondTeam = await db.team.create({ data: { name: 'Other deployment team' } });
                await expect(admitSharer(sharedPin, { kind: 'team', teamId: secondTeam.id })).resolves.toMatchObject({
                    ok: false, errorCode: 'deployment_access_denied',
                });
                for (const wrongPin of [{ ...sharedPin, resourceId: memberOwnedId }, { ...sharedPin, resourceRevision: sharedRevision + 1 }]) {
                    await expect(admitSharer(wrongPin)).resolves.toMatchObject({ ok: false, errorCode: 'broker_credential_replaced' });
                }
                await expect(admit(sharedPin)).resolves.toMatchObject({ ok: false, errorCode: 'access_removed' });
                const shareInput = { teamId, resourceId: teamCredentialResourceId, source };
                const appUrl = 'https://home.example.test';
                const plainTransport = {
                    accountId, serverId: homeId, serverIdentityId: homeId, endpointUrl: appUrl,
                    credentials: { token },
                    accountLifetime: { scope: { accountId, serverId: homeId }, isCurrent: () => true,
                        onRetire: () => ({ dispose() {} }) },
                    invocationSignal: undefined,
                    assertCurrent() {},
                    async resolveAccountEncryption() { return { accountMode: 'plain' as const, encryption: null }; },
                    async request(path: string, init?: RequestInit) {
                        const headers = new Headers(init?.headers);
                        headers.set('authorization', `Bearer ${token}`);
                        const response = await homeApi.inject({
                            method: (init?.method ?? 'GET') as 'GET' | 'PUT' | 'POST',
                            url: path, headers: Object.fromEntries(headers),
                            payload: typeof init?.body === 'string' ? init.body : undefined,
                        });
                        return new Response(response.body || null, { status: response.statusCode });
                    },
                } satisfies Pick<LazyActionAccountContext, 'accountId' | 'serverId' | 'serverIdentityId' | 'endpointUrl'
                    | 'credentials' | 'accountLifetime' | 'invocationSignal' | 'assertCurrent' | 'resolveAccountEncryption' | 'request'>;
                const plainApp = encryptionMode === 'plain' ? createUiConnectedAccountBroker(plainTransport as LazyActionAccountContext, undefined, {
                    v: 1, homeId, homeOrigin: appUrl, brokerId, wrappingKey, proofLifetimeMs,
                    callbackUrl: origin + '/oauth/callback', appCallbackUrl: appUrl + '/oauth/callback',
                }) : null;
                if (encryptionMode === 'plain' && !plainApp) throw new Error('Expected the Plain App to bind its Broker');
                await plainApp?.share(shareInput);
                const member = await db.teamMembership.create({ data: { teamId, accountId: otherAccountId, role: 'admin' } });
                await plainApp?.reconcilePermissions();
                const missingPermission = 'share_again_required';
                await expect(admit(sharedPin)).resolves.toMatchObject({ ok: false, errorCode: missingPermission });
                const readShare = () => homeApi.inject({
                    method: 'GET', url: teamCredentialDirectMaterialPathV1({ teamId, resourceId: teamCredentialResourceId }) + '?view=broker-permission',
                    headers: { authorization: `Bearer ${otherToken}` },
                });
                const readCatalog = () => inTx(tx => readTeamCredentialCatalogInTx(tx, {
                    teamId, resourceId: teamCredentialResourceId, actorAccountId: otherAccountId, authentication,
                }));
                const missing = await readShare();
                expect(missing.statusCode, missing.body).toBe(403);
                expect(missing.json()).toMatchObject({ error: missingPermission });
                await expect(readCatalog()).resolves.toMatchObject({ ok: true, page: { resources: [{
                    id: teamCredentialResourceId, readiness: { kind: 'source_unavailable', reason: missingPermission },
                }] } });
                if (plainApp) {
                    await plainApp.share({ ...shareInput, shareAgainForAccountId: otherAccountId });
                } else {
                    const nameKey = randomBytes(32);
                    const memberContentKey = otherKeys?.contentPublicKey;
                    if (!memberContentKey) throw new Error('Expected the member content key');
                    const nameEnvelope = sealEncryptedDataKeyEnvelopeV1({
                        purpose: 'private-label', suite: 'legacy', dataKey: nameKey, recipientPublicKey: memberContentKey, randomBytes,
                    });
                    const binding = teamCredentialDisplayNamePrivateLabelBindingV1(teamCredentialResourceId);
                    const storedName = sealPrivateLabelV1({
                        mode: 'e2ee', binding, value: 'Shared deployment credential', teamId, dataKey: nameKey, randomBytes,
                        recipients: [{ accountId: otherAccountId, envelope: {
                            encryptedDataKey: encodeBase64(nameEnvelope, 'base64'),
                            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(memberContentKey),
                        } }],
                    });
                    const [share] = await prepareInstalledBrokerPersonPermissions(authority, {
                        brokerId, wrappingKey, entries: [sharedEntry],
                    }, [{ subject: { kind: 'person', teamId, resourceId: teamCredentialResourceId,
                        accountId: otherAccountId, signingPublicKey: memberSigningPublicKey,
                        savedSecret: { ...pin, name: projectPrivateLabelForRecipientV1({
                            recipientAccountId: otherAccountId, stored: storedName,
                        }) },
                    } }]) ?? [];
                    if (!share) throw new Error('Expected the custodian to sign for the other Account');
                    const enrolledShare = await send(HOME_BROKER_PERMISSIONS_PATH_V1, { permissions: [share.enrollment] });
                    expect(enrolledShare.json()).toMatchObject({ ok: true, results: [{ status: 201 }] });
                    const sourceMemberKey = projectTeamCredentialUsageSourceMemberKey(source);
                    const recipient = readTeamCredentialBrokerRecipientKey(await db.account.findUniqueOrThrow({
                        where: { id: otherAccountId }, select: teamCredentialBrokerRecipientKeySelect,
                    }));
                    if (!sourceMemberKey || !recipient) throw new Error('Expected the current recipient signer');
                    const { permission, signature } = share.enrollment;
                    const published = await inTx(tx => upsertTeamCredentialRecipientMaterialsBatchInTx(tx, {
                        actorAccountId: accountId, teamId, resourceId: teamCredentialResourceId, homeId, authentication,
                        items: [{ recipientAccountId: otherAccountId, sourceMemberKey, sourceVersion: sharedEntry.entryDigest,
                            recipientMode: recipient.recipientMode, recipientContentPublicKeyFingerprint: recipient.fingerprint,
                            stored: { t: 'broker_permission', permission, signature },
                            expectedResourceRevision: resource.revision, expectedStoredSourceVersion: null, expectedPublishedSourceVersion: null }],
                    }));
                    expect(published).toMatchObject({ ok: true, results: [{ ok: true }] });
                }
                const sharedPermission = await readShare();
                expect(sharedPermission.statusCode, sharedPermission.body).toBe(200);
                const { stored: enrollment, ownerSigningPublicKey: sharedSigner } = TeamCredentialBrokerPermissionReadV1Schema.parse(sharedPermission.json());
                const grantedPermission = {
                    permissionId: enrollment.permission.permissionId,
                    permissionDigest: computeBrokerPermissionDigestV1(enrollment.permission),
                };
                await expect(readCatalog()).resolves.toMatchObject({ ok: true, page: { resources: [{
                    id: teamCredentialResourceId, readiness: { kind: 'available' },
                }] } });
                await expect(admit(sharedPin, { kind: 'team', teamId: randomUUID() })).resolves.toMatchObject({
                    ok: false, errorCode: 'deployment_access_denied',
                });
                await expect(admit({ ...sharedPin, resourceRevision: sharedRevision + 1 })).resolves.toMatchObject({
                    ok: false, errorCode: 'broker_credential_replaced',
                });
                const unenrolledSigningKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(randomBytes(32)));
                const unenrolled = await db.account.create({
                    data: { encryptionMode: 'e2ee', pqSigningPublicKey: Buffer.from(unenrolledSigningKey) },
                });
                await db.teamMembership.create({ data: { teamId, accountId: unenrolled.id, role: 'member' } });
                await expect(admit(sharedPin, environment.owner, unenrolled.id)).resolves.toMatchObject({
                    ok: false, errorCode: 'share_again_required',
                });
                const admitted = await admit(sharedPin);
                expect(admitted).toMatchObject({
                    ok: true, kind: 'shared', custody: 'broker', ownerAccountId: accountId,
                    entryDigest: sharedEntry.entryDigest, permission: grantedPermission,
                });
                expect(JSON.stringify(admitted)).not.toContain(tokenValue);
                if (!admitted.ok || admitted.kind !== 'shared') throw new Error('Expected Home to admit the selected share');
                const earlierDeploymentId = randomUUID();
                const providerDeploymentId = 'dpl_shared';
                const rawProviderMarker = 'provider-body-must-stay-at-broker';
                const prepareOperation = async (
                    role: 'deploy' | 'rollback', pin: typeof sharedPin, operationId: string, priorDeploymentId: string,
                    runtime = workerEnvironment,
                ) => {
                    const currentLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: runtime.link.id } });
                    const currentEnvironment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: runtime.id } });
                    const operation = { role, operands: {
                        v: 1, serverId: homeId, actionOperationId: operationId, environmentId: runtime.id,
                        expectedRevision: currentEnvironment.revision, targetLinkId: currentLink.id, expectedTargetLinkRevision: currentLink.revision,
                        credentialPrincipal: { kind: 'account', accountId,
                            purpose: { consumer: { pluginId: vercel.target.pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                            target: { kind: 'hosted', hostedCredential: pin } },
                        providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
                        providerEnvironment: normalEnvironment,
                        ...(role === 'deploy' ? {
                            sourceMethod: 'gitIntegration', sourceIntent: { kind: 'repositoryRef',
                                projectSourceId: project.source.id, sourceRevision: 1, commitSha: 'a'.repeat(40) },
                            repositoryAccess: {
                                status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' },
                            },
                            preparedNative: { projectName: 'fixture', gitSource: { type: 'github', repoId: '123' } },
                        } : { priorDeployment: { environmentId: runtime.id, deploymentId: priorDeploymentId,
                            expectedRevision: 1, providerDeploymentId } }),
                    } };
                    return { target: vercel.target.pluginId + '/vercel', operation };
                };
                const prepareShared = async (
                    actionId: typeof DEPLOYMENT_DEPLOY_ACTION_ID_V1 | typeof DEPLOYMENT_ROLLBACK_ACTION_ID_V1 | typeof DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1,
                    role: 'deploy' | 'rollback' = 'deploy', pin = sharedPin, operationId = randomUUID(),
                ) => {
                    const { target, operation } = await prepareOperation(role, pin, operationId, earlierDeploymentId);
                    const prepared = await prepareInstalledBrokerPersonPress(memberAuthority, {
                        enrollment, ownerSigningPublicKey: sharedSigner, wrappingKey, actionId, operationId,
                        sessionId: null, expiresAt: Date.now() + proofLifetimeMs,
                        input: projectNativeJsonValueForTransport({ target, ...operation }),
                    });
                    if (!prepared) throw new Error('Expected the member to sign their press');
                    prepared.close();
                    return { job: prepared.job, receipt: { target, operation, credential: pin, brokerJob: prepared.job } };
                };
                const prepareOwn = async (role: 'deploy' | 'rollback', priorDeploymentId: string, runtime = workerEnvironment) => {
                    const use = await admitSharer();
                    if (!use.ok || use.kind !== 'own' || use.custody !== 'broker' || use.entryDigest !== sharedEntry.entryDigest) {
                        throw new Error('Expected the sharer to use their own Broker entry');
                    }
                    const operationId = randomUUID();
                    const { target, operation } = await prepareOperation(role, sharedPin, operationId, priorDeploymentId, runtime);
                    const actionId = role === 'deploy' ? DEPLOYMENT_DEPLOY_ACTION_ID_V1 : DEPLOYMENT_ROLLBACK_ACTION_ID_V1;
                    const job = await prepareInstalledBrokerPress(authority, {
                        brokerId, proofLifetimeMs, entries: [sharedEntry], actionId, operationId,
                        input: projectNativeJsonValueForTransport({ target, ...operation }),
                    });
                    if (!job) throw new Error('Expected the sharer to sign their own press');
                    return { job, receipt: { target, operation, credential: sharedPin, brokerJob: job } };
                };
                const queue = async (prepared: Awaited<ReturnType<typeof prepareShared | typeof prepareOwn>>) => {
                    const { operationId: id, requester } = prepared.job.press.request;
                    const acceptedHostedOperation = projectNativeJsonValueForTransport(prepared.receipt);
                    if (!isJsonObject(acceptedHostedOperation)) throw new Error("Expected an object receipt");
                    const { environmentId, targetLinkId, credentialPrincipal, providerIdentity, providerEnvironment,
                        expectedTargetLinkRevision } = prepared.receipt.operation.operands;
                    const content = await inTx(tx => createHostedDeploymentStoredContentInTx(tx, requester.accountId,
                        DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, {
                            sourceMethod: 'gitIntegration',
                            sourceIntent: { kind: 'repositoryRef', projectSourceId: project.source.id, sourceRevision: 1,
                                commitSha: 'a'.repeat(40) },
                            machines: [], images: [], machineResults: [], steps: [],
                            platform: { credentialPrincipal, providerIdentity, providerEnvironment,
                                targetLinkRevision: expectedTargetLinkRevision,
                                observation: { v: 1, state: 'queued', observedAtMs: Date.now() } },
                        }, 'Hosted Git deployment', environmentId, { owner: environment.owner, authentication, deploymentId: id }));
                    const { role, operands } = prepared.receipt.operation;
                    await db.deployment.create({ data: {
                        id, environmentId, targetLinkId, actionOperationId: id, operation: role,
                        state: 'queued', requestKey: id, requestedByAccountId: requester.accountId,
                        rollbackOfDeploymentId: 'priorDeployment' in operands ? operands.priorDeployment?.deploymentId : undefined,
                        acceptedHostedOperation,
                        ...content,
                    } });
                    return id;
                };
                const denied = await sendRead((await prepareShared(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1)).job);
                expect(denied.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                for (const [actionId, wrongRole] of [
                    [DEPLOYMENT_DEPLOY_ACTION_ID_V1, 'rollback'],
                    [DEPLOYMENT_ROLLBACK_ACTION_ID_V1, 'deploy'],
                ] as const) {
                    const mismatch = await sendRead((await prepareShared(actionId, wrongRole)).job);
                    expect(mismatch.statusCode, mismatch.body).toBe(403);
                }
                const signedRollback = await prepareShared(DEPLOYMENT_ROLLBACK_ACTION_ID_V1, 'rollback');
                const { operands: rollbackOperands } = signedRollback.receipt.operation;
                if (!('priorDeployment' in rollbackOperands) || !rollbackOperands.priorDeployment) throw new Error('Expected rollback operands');
                const changedInput = { target: signedRollback.receipt.target, ...signedRollback.receipt.operation,
                    operands: { ...rollbackOperands, priorDeployment: { ...rollbackOperands.priorDeployment, deploymentId: randomUUID() } } };
                const changedRequest = {
                    ...signedRollback.job.press.request,
                    inputDigest: computeActionInputApprovalDigestV1(DEPLOYMENT_ROLLBACK_ACTION_ID_V1, projectNativeJsonValueForTransport(changedInput)),
                };
                expect((await sendRead({ ...signedRollback.job, press: { ...signedRollback.job.press, request: changedRequest } })).statusCode).toBe(403);
                for (const pin of [{ ...sharedPin, teamCredentialResourceId: randomUUID() }, { ...sharedPin, resourceRevision: sharedRevision + 1 }]) {
                    const wrong = await sendRead((await prepareShared(DEPLOYMENT_DEPLOY_ACTION_ID_V1, 'deploy', pin)).job);
                    expect(wrong.statusCode, wrong.body).toBe(403);
                }
                expect(fetchProvider).not.toHaveBeenCalled();

                let rollbackStarted = Promise.withResolvers<void>();
                let rollbackCanFinish = Promise.withResolvers<void>();
                let serving = false;
                let rolledBack = false;
                let memberPhase = false;
                let checkingProject = false;
                let dispatch: { started: PromiseWithResolvers<void>; finish: PromiseWithResolvers<void> } | undefined;
                let pendingOwnProviderId: string | undefined;
                const cancelledProviderPaths: string[] = [];
                const nativeActions: string[] = [];
                fetchProvider.mockImplementation(async (url, init) => {
                    const { origin, pathname } = new URL(String(url));
                    if (origin === 'https://shared.vercel.app' && pathname === '/health') {
                        return new Response(null, { status: serving ? 200 : 503 });
                    }
                    expect(origin).toBe('https://api.vercel.com');
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + tokenValue);
                    const nativeDeployment = { id: providerDeploymentId, projectId: 'prj_exact', target: 'production',
                        readyState: 'READY', aliasAssigned: true, url: 'shared.vercel.app', rawProviderMarker };
                    if (init?.method === 'PATCH') {
                        const id = pendingOwnProviderId;
                        expect(pathname).toBe('/v12/deployments/' + id + '/cancel');
                        cancelledProviderPaths.push(pathname);
                        return Response.json({ ...nativeDeployment, id, readyState: 'CANCELED', aliasAssigned: false });
                    }
                    if (init?.method === 'POST') {
                        nativeActions.push(pathname);
                        if (pathname === '/v1/projects/prj_exact/rollback/' + providerDeploymentId) {
                            if (memberPhase) {
                                rollbackStarted.resolve();
                                await rollbackCanFinish.promise;
                            }
                            rolledBack = true;
                            return new Response(null, { status: 201 });
                        }
                        const ownProviderId = !memberPhase || pendingOwnProviderId === 'dpl_sharer_route_stop'
                            ? pendingOwnProviderId : undefined;
                        if (dispatch) {
                            dispatch.started.resolve();
                            await dispatch.finish.promise;
                        }
                        if (ownProviderId) {
                            return Response.json({ ...nativeDeployment, id: ownProviderId, readyState: 'QUEUED', aliasAssigned: false });
                        }
                        return Response.json(memberPhase ? { ...nativeDeployment, readyState: 'QUEUED', aliasAssigned: false } : nativeDeployment);
                    }
                    if (checkingProject) return Response.json(hostedTargetChecks[0].respond(pathname));
                    if (pathname === '/v13/deployments/' + pendingOwnProviderId) {
                        return Response.json({ ...nativeDeployment, id: pendingOwnProviderId, readyState: 'QUEUED', aliasAssigned: false });
                    }
                    if (pathname === '/v13/deployments/' + providerDeploymentId) return Response.json(nativeDeployment);
                    expect(pathname).toBe('/v9/projects/prj_exact');
                    serving = true;
                    return Response.json({
                        id: 'prj_exact', accountId: 'team_exact', autoAssignCustomDomains: true,
                        targets: { production: { id: providerDeploymentId, aliasAssigned: true, url: 'shared.vercel.app' } },
                        ...(rolledBack ? { lastAliasRequest: { type: 'rollback', toDeploymentId: providerDeploymentId, jobStatus: 'succeeded' } } : {}),
                    });
                });
                const readReceipt = (id: string) => db.deployment.findUniqueOrThrow({ where: { id } });
                const runOwnOperation = async (role: 'deploy' | 'rollback', priorDeploymentId: string) => {
                    const id = await queue(await prepareOwn(role, priorDeploymentId));
                    const worker = startDeploymentWorker();
                    try {
                        await worker.settled();
                        expect(await readReceipt(id)).toMatchObject({
                            state: 'succeeded', requestedByAccountId: accountId,
                            ...(role === 'rollback' ? { rollbackOfDeploymentId: priorDeploymentId } : {}),
                            acceptedHostedOperation: { outcome: { result: { providerDeploymentId } } },
                        });
                    } finally {
                        await worker.stop();
                    }
                    return id;
                };
                const ownDeployId = await runOwnOperation('deploy', earlierDeploymentId);
                await runOwnOperation('rollback', ownDeployId);
                expect(nativeActions).toEqual(['/v13/deployments', '/v1/projects/prj_exact/rollback/' + providerDeploymentId]);
                expect(await db.teamCredentialRecipientMaterial.count({
                    where: { resourceId: teamCredentialResourceId, recipientAccountId: accountId },
                })).toBe(0);
                const runPendingOwnDeploy = async (providerId: string, runtime = workerEnvironment) => {
                    pendingOwnProviderId = providerId;
                    const id = await queue(await prepareOwn('deploy', ownDeployId, runtime));
                    const worker = startDeploymentWorker();
                    try {
                        await worker.settled();
                        expect(await readReceipt(id)).toMatchObject({
                            state: 'running', acceptedHostedOperation: { pendingAtProvider: { providerDeploymentId: providerId } },
                        });
                    } finally {
                        await worker.stop();
                    }
                    return id;
                };
                const stopOwnDeploy = async (id: string) => {
                    const { revision: expectedReceiptRevision, environmentId } = await readReceipt(id);
                    const brokerJob = await prepareInstalledBrokerPress(authority, {
                        brokerId, proofLifetimeMs, entries: [sharedEntry], actionId: DEPLOYMENT_CANCEL_ACTION_ID_V1,
                        input: { originalOperationId: id, expectedReceiptRevision },
                    });
                    if (!brokerJob) throw new Error('Expected the sharer to sign Stop');
                    return inTx(tx => requestCancelDeploymentInTx(tx, accountId, {
                        serverId: homeId, environmentId, deploymentId: id, expectedReceiptRevision, brokerJob,
                    }, authentication));
                };
                const stoppableId = await runPendingOwnDeploy('dpl_sharer_stop');
                await expect(stopOwnDeploy(stoppableId)).resolves.toMatchObject({ ok: true });
                const stopWorker = startDeploymentWorker();
                try {
                    await stopWorker.settled();
                    expect(await readReceipt(stoppableId)).toMatchObject({ state: 'cancelled' });
                    expect(cancelledProviderPaths).toEqual(['/v12/deployments/dpl_sharer_stop/cancel']);
                } finally {
                    await stopWorker.stop();
                }
                const withdrawalRuntime = await createRuntime();
                const withdrawnProviderId = 'dpl_sharer_withdrawn';
                const pendingOwnId = await runPendingOwnDeploy(withdrawnProviderId, withdrawalRuntime);
                memberPhase = true;
                rolledBack = false;
                nativeActions.length = 0;
                fetchProvider.mockClear();
                let assertWithdrawnAtHome: (() => Promise<void>) | undefined;
                if (plainApp && carla && carlaToken) {
                    await db.savedSecretResource.delete({ where: { id: memberOwnedId } });
                    expect(await db.savedSecretResource.count({ where: { ownerAccountId: otherAccountId } })).toBe(0);
                    expect(await db.machine.count()).toBe(0);
                    const teamProject = await inTx(tx => createProjectSourceInTx(tx, accountId, {
                        serverId: homeId, requestKey: randomUUID(), name: 'Shared hosted source', audience: [],
                        owner: { kind: 'team', teamId }, repository,
                    }));
                    if (!teamProject.ok) throw new Error(teamProject.error);
                    const created = await send('/v1/deployments/environments', {
                        serverId: homeId, projectSourceId: teamProject.source.id, requestKey: randomUUID(), controllerMachineId: null,
                        name: 'Shared production', purpose: 'standard', protection: 'production',
                        deployerMode: 'members', definition: { from: 'repository', ref: 'main' },
                    }, otherToken);
                    expect(created.statusCode, created.body).toBe(200);
                    const { environmentId, revision } = created.json<{ environmentId: string; revision: number }>();
                    const path = '/v1/deployments/environments/' + environmentId;
                    const read = (url: string, bearer: string) => homeApi.inject({
                        method: 'GET', url: url + '?serverId=' + homeId, headers: { authorization: `Bearer ${bearer}` },
                    });
                    const checkInput = DeploymentTargetHostedCheckInputV1Schema.parse({
                        ...vercel, serverId: homeId, projectSourceId: teamProject.source.id, environmentId,
                        controllerMachineId: null, hostedCredential: pin,
                    });
                    const relatedRepository = readProjectSourceRepositoryIdentityV1(teamProject.source.repository);
                    const contributionKey = readPlatformDeploymentContributionKey(vercel.target.pluginId, vercel.target.localId);
                    if (!relatedRepository || !contributionKey) throw new Error('Expected the Team Git source and platform target');
                    const checkJob = await signRead({
                        kind: 'check', selection: checkInput, operands: projectHostedDeploymentInspectionOperands({
                            selection: checkInput, repository: relatedRepository, requesterAccountId: accountId,
                            environment: { id: environmentId, revision }, target: readPlatformDeploymentTarget(contributionKey),
                        }),
                    }, sharedEntry);
                    // The preaccepted worker jobs above use synthetic Links without inventory content.
                    const workerLinkIds = [link.id, withdrawalRuntime.link.id];
                    const hideWorkerLinks = (detachedAt: Date | null) => db.deploymentTargetLink.updateMany({
                        where: { id: { in: workerLinkIds } }, data: { detachedAt },
                    });
                    await hideWorkerLinks(new Date());
                    checkingProject = true;
                    const checked = await send(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, { ...checkInput, brokerJob: checkJob })
                        .finally(async () => {
                            checkingProject = false;
                            await hideWorkerLinks(null);
                        });
                    expect(checked.statusCode, checked.body).toBe(200);
                    const inspected = DeploymentTargetCheckResultV1Schema.parse(checked.json());
                    if (inspected.kind !== 'ready') throw new Error(checked.body);
                    expect(inspected.provider.providerIdentity).toMatchObject({ providerResourceId: 'prj_exact' });
                    expect(inspected.provider.credentialPrincipal).toMatchObject({ kind: 'account', accountId,
                        target: { kind: 'hosted', hostedCredential: pin } });
                    const principal = inspected.provider.credentialPrincipal;
                    if (principal.kind !== 'account' || principal.target.kind !== 'hosted') throw new Error('Expected Anna’s key');
                    const target = principal.target;
                    const withCredential = (hostedCredential: DeploymentHostedCredentialPinV1): DeploymentTargetLinkProviderContentV1 => ({
                        ...inspected.provider, credentialPrincipal: { ...principal, target: { ...target, hostedCredential } },
                    });
                    const tryLink = (provider: DeploymentTargetLinkProviderContentV1, bearer: string, requestKey = randomUUID()) =>
                        send(path + '/targets', {
                            serverId: homeId, environmentId, expectedRevision: revision, requestKey,
                            role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                            source: { kind: 'plugin', contribution: vercel.target }, hostedProvider: { t: 'plain', v: provider },
                        }, bearer);
                    const withoutShare = await tryLink(inspected.provider, otherToken);
                    expect(withoutShare.json(), withoutShare.body).toMatchObject({ ok: false, errorCode: 'broker_credential_owner_required' });
                    const foreignTeam = await db.team.create({ data: { name: 'Different Team' } });
                    const foreignShare = await db.teamCredentialResource.create({ data: {
                        id: randomUUID(), teamId: foreignTeam.id, custodianAccountId: accountId, displayName: 'Other Team key',
                        disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
                        sourceBindingJson: JSON.stringify(source), allMembersDeliveryMode: 'brokered',
                    } });
                    expect((await tryLink(withCredential({ ...sharedPin, teamCredentialResourceId: foreignShare.id }), otherToken)).json())
                        .toMatchObject({ ok: false, error: 'deployment_access_denied' });
                    const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
                    const outsiderToken = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user' });
                    const provider = withCredential(sharedPin);
                    expect((await read(path, outsiderToken)).statusCode).toBe(404);
                    expect((await tryLink(provider, outsiderToken)).statusCode).toBe(404);
                    expect((await tryLink(provider, carlaToken)).json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
                    const unsignedManager = await db.account.create({ data: { encryptionMode: 'plain' } });
                    await db.teamMembership.create({ data: { teamId, accountId: unsignedManager.id, role: 'admin' } });
                    const unsignedManagerToken = await createAccountTokenForTests(unsignedManager.id,
                        { kind: 'account', authority: 'present_user' });
                    const unsignedLink = await tryLink(provider, unsignedManagerToken);
                    expect(unsignedLink.statusCode, unsignedLink.body).toBe(403);
                    expect(unsignedLink.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    const colleagueLink = await tryLink(provider, otherToken);
                    expect(colleagueLink.json(), colleagueLink.body).toMatchObject({ ok: false, errorCode: 'broker_credential_owner_required' });
                    const requestKey = randomUUID();
                    const targetClaim = await signInstalledDeploymentTargetClaim(authority, {
                        environmentId, targetLinkId: deriveDeploymentTargetLinkIdV1(environmentId, requestKey), provider,
                        target: vercel.target.pluginId + '/vercel', targetLocalId: vercel.target.localId,
                    });
                    if (!targetClaim) throw new Error('Expected Anna’s installed App to sign the checked target');
                    const claim = { ...provider, targetClaim };
                    const linked = await tryLink(claim, token, requestKey);
                    expect(linked.statusCode, linked.body).toBe(200);
                    const { targetLinkId } = linked.json<{ targetLinkId: string }>();
                    expect((await read(path, otherToken)).json()).toMatchObject({ targetLinks: [expect.objectContaining({ id: targetLinkId })] });
                    fetchProvider.mockClear();
                    const runInput = { serverId: homeId, environmentId, targetLinkId, hostedCredential: sharedPin };
                    const scheduled = await homeApi.inject({
                        method: 'POST', url: path + '/deploy',
                        headers: { authorization: `Bearer ${otherToken}`, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' },
                        payload: { ...runInput, requestKey: randomUUID(), commitSha: 'a'.repeat(40) },
                    });
                    expect(scheduled.statusCode, scheduled.body).toBe(403);
                    expect(scheduled.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
                    expect(await db.deployment.count({ where: { environmentId } })).toBe(0);
                    expect(fetchProvider).not.toHaveBeenCalled();
                    const receiptPath = (id: string) => path + '/deployments/' + id;
                    const preparePress = async (bearer = otherToken, requester = memberAuthority, prior?: { id: string; revision: number }) => {
                        const current = (await read(path, bearer)).json<{
                            environment: { revision: number }; targetLinks: Array<{ id: string; revision: number }>;
                        }>();
                        const targetLink = current.targetLinks.find(link => link.id === targetLinkId);
                        if (!targetLink) throw new Error('Expected the linked production target');
                        const operationId = randomUUID();
                        const address = { serverId: homeId, environmentId, environmentRevision: current.environment.revision,
                            actionOperationId: operationId, targetLinkId, targetLinkRevision: targetLink.revision, claim };
                        const commitSha = 'a'.repeat(40);
                        const operation = projectHostedDeploymentOperationV1(prior ? {
                            ...address, role: 'rollback', priorDeployment: { environmentId, deploymentId: prior.id,
                                expectedRevision: prior.revision, providerDeploymentId },
                        } : { ...address, role: 'deploy', sourceIntent: projectHostedDeploymentSourceIntentV1({
                            source: { id: teamProject.source.id, revision: teamProject.source.revision,
                                defaultBranch: teamProject.source.repository?.repository.defaultBranch ?? undefined }, target: vercel.target.pluginId + '/vercel', commitSha,
                        }) });
                        const target = vercel.target.pluginId + '/vercel';
                        const operationInput = projectNativeJsonValueForTransport({ target, ...operation });
                        const actionId = prior ? DEPLOYMENT_ROLLBACK_ACTION_ID_V1 : DEPLOYMENT_DEPLOY_ACTION_ID_V1;
                        let brokerJob;
                        if (requester.accountId === accountId) {
                            brokerJob = await prepareInstalledBrokerPress(authority, {
                                brokerId, proofLifetimeMs, entries: [sharedEntry], actionId, operationId, input: operationInput,
                            });
                        } else {
                            const access = await homeApi.inject({
                                method: 'GET', url: teamCredentialDirectMaterialPathV1({ teamId, resourceId: teamCredentialResourceId }) + '?view=broker-permission',
                                headers: { authorization: `Bearer ${bearer}` },
                            });
                            expect(access.statusCode, access.body).toBe(200);
                            const permission = TeamCredentialBrokerPermissionReadV1Schema.parse(access.json());
                            const signed = await prepareInstalledBrokerPersonPress(requester, {
                                enrollment: permission.stored, ownerSigningPublicKey: permission.ownerSigningPublicKey, wrappingKey,
                                actionId, operationId, sessionId: null, expiresAt: Date.now() + proofLifetimeMs, input: operationInput,
                            });
                            brokerJob = signed?.job;
                            signed?.close();
                        }
                        if (!brokerJob) throw new Error('Expected the requester’s signed job');
                        expect('permission' in brokerJob).toBe(requester.accountId !== accountId);
                        const input = { ...runInput, brokerJob, ...(prior ? { deploymentId: prior.id } : { commitSha }) };
                        const endpoint = path + (prior ? '/rollback' : '/deploy');
                        return () => send(endpoint, input, bearer);
                    };
                    const deployBeforeShareUpdate = await preparePress(token, authority);
                    // Saved Secret was edited while the linked share still pins the old revision.
                    await db.savedSecretResource.update({
                        where: { id: sharedSavedSecretId }, data: { revision: sharedRevision + 1 },
                    });
                    try {
                        const replaced = await deployBeforeShareUpdate();
                        expect(replaced.json(), replaced.body).toMatchObject({
                            ok: false, errorCode: 'broker_credential_replaced',
                        });
                        expect(fetchProvider).not.toHaveBeenCalled();
                    } finally {
                        await db.savedSecretResource.update({
                            where: { id: sharedSavedSecretId }, data: { revision: sharedRevision },
                        });
                    }
                    const start = async (...args: Parameters<typeof preparePress>) => {
                        const response = await (await preparePress(...args))();
                        expect(response.statusCode, response.body).toBe(200);
                        return { ...response.json<{ deploymentId: string; deploymentRevision: number }>() };
                    };
                    const cancel = (
                        attempt: { deploymentId: string; deploymentRevision: number },
                        bearer = otherToken,
                        brokerJob?: Awaited<ReturnType<typeof prepareInstalledBrokerPress>>,
                    ) => send(receiptPath(attempt.deploymentId) + '/transitions', {
                        kind: 'cancel', serverId: homeId, environmentId, deploymentId: attempt.deploymentId,
                        expectedReceiptRevision: attempt.deploymentRevision, ...(brokerJob ? { brokerJob } : {}),
                    }, bearer);
                    const queued = await start();
                    expect((await read(receiptPath(queued.deploymentId), otherToken)).json()).toMatchObject({ ok: true, cancellable: true });
                    expect((await cancel(queued)).json()).toMatchObject({ ok: true, state: 'cancelled' });
                    expect(fetchProvider).not.toHaveBeenCalled();

                    const deployed = await start();
                    const dispatched = { started: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>() };
                    dispatch = dispatched;
                    const worker = startDeploymentWorker();
                    const ready = async (id: string, bearer: string) => {
                        let receipt = { id, revision: 0 };
                        await vi.waitFor(async () => {
                            const result = await read(receiptPath(id), bearer);
                            expect(result.json()).toMatchObject({ ok: true, deployment: { id, state: 'succeeded' } });
                            receipt = result.json<{ deployment: typeof receipt }>().deployment;
                        }, { timeout: 20_000 });
                        return receipt;
                    };
                    const waitForDispatch = (inFlight: NonNullable<typeof dispatch>) =>
                        Promise.race([inFlight.started.promise, worker.settled().then(() => {
                            throw new Error('The deployment worker settled before sending the deploy');
                        })]);
                    try {
                        await waitForDispatch(dispatched);
                        const inFlight = (await read(receiptPath(deployed.deploymentId), otherToken)).json();
                        expect(inFlight).toMatchObject({ ok: true, cancellable: false, deployment: { state: 'running' } });
                        expect((await cancel({ ...deployed, deploymentRevision: inFlight.deployment.revision })).json())
                            .toMatchObject({ ok: false, error: 'deployment_cancel_too_late' });
                        dispatched.finish.resolve();
                        dispatch = undefined;
                        const prior = await ready(deployed.deploymentId, otherToken);
                        expect((await read(receiptPath(deployed.deploymentId), outsiderToken)).statusCode).toBe(404);
                        rollbackCanFinish.resolve();
                        const rollback = await start(otherToken, memberAuthority, prior);
                        await ready(rollback.deploymentId, otherToken);
                        const carlaAuthority = { ...memberAuthority, accountId: carla.id, credentials: { token: carlaToken } };
                        const colleague = await start(carlaToken, carlaAuthority);
                        const carlaPrior = await ready(colleague.deploymentId, carlaToken);
                        const carlaRollback = await start(carlaToken, carlaAuthority, carlaPrior);
                        await ready(carlaRollback.deploymentId, carlaToken);
                        const sharer = await start(token, authority);
                        const annaPrior = await ready(sharer.deploymentId, token);
                        const annaRollback = await start(token, authority, annaPrior);
                        await ready(annaRollback.deploymentId, token);

                        const annaDispatch = { started: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>() };
                        dispatch = annaDispatch;
                        const previousPendingProviderId = pendingOwnProviderId;
                        pendingOwnProviderId = 'dpl_sharer_route_stop';
                        try {
                            const running = await start(token, authority);
                            await waitForDispatch(annaDispatch);
                            const runningPath = receiptPath(running.deploymentId);
                            const annaView = await read(runningPath, token);
                            expect(annaView.json(), annaView.body).toMatchObject({
                                ok: true, cancellable: true, deployment: { state: 'running' },
                            });
                            const { deployment: { revision: deploymentRevision } } =
                                annaView.json<{ deployment: { revision: number } }>();
                            const attempt = { ...running, deploymentRevision };
                            for (const bearer of [otherToken, carlaToken]) {
                                const otherView = await read(runningPath, bearer);
                                expect(otherView.json(), otherView.body).toMatchObject({
                                    ok: true, cancellable: false, deployment: { state: 'running' },
                                });
                                const refused = await cancel(attempt, bearer);
                                expect(refused.json(), refused.body).toMatchObject({
                                    ok: false, errorCode: 'broker_credential_owner_required',
                                });
                            }
                            annaDispatch.finish.resolve();
                            dispatch = undefined;
                            await worker.settled();
                            const current = await read(runningPath, token);
                            expect(current.json(), current.body).toMatchObject({ ok: true, cancellable: true, deployment: { state: 'running' } });
                            const currentRevision = current.json<{ deployment: { revision: number } }>().deployment.revision;
                            const stop = await prepareInstalledBrokerPress(authority, {
                                brokerId, proofLifetimeMs, entries: [sharedEntry], actionId: DEPLOYMENT_CANCEL_ACTION_ID_V1,
                                input: { originalOperationId: running.deploymentId, expectedReceiptRevision: currentRevision },
                            });
                            if (!stop) throw new Error('Expected Anna to sign Stop with her own key');
                            const stopped = await cancel({ ...running, deploymentRevision: currentRevision }, token, stop);
                            expect(stopped.statusCode, stopped.body).toBe(200);
                            expect(stopped.json()).toMatchObject({ ok: true });
                            await worker.settled();
                            const afterStop = await read(runningPath, token);
                            expect(afterStop.json(), afterStop.body).toMatchObject({
                                ok: true, cancellable: false, deployment: { state: 'cancelled' },
                            });
                            expect(cancelledProviderPaths.slice(1)).toEqual(['/v12/deployments/dpl_sharer_route_stop/cancel']);
                        } finally {
                            annaDispatch.finish.resolve();
                            dispatch = undefined;
                            pendingOwnProviderId = previousPendingProviderId;
                        }
                        const health = 'https://shared.vercel.app/health';
                        expect((await fetchProvider(health)).status).toBe(200);
                        const nextPresses = [await preparePress(), await preparePress(carlaToken, carlaAuthority), await preparePress(token, authority)];
                        assertWithdrawnAtHome = async () => {
                            const before = nativeActions.length;
                            for (const nextPress of nextPresses) {
                                const next = await nextPress();
                                expect(next.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                            }
                            expect(nativeActions).toHaveLength(before);
                            expect((await fetchProvider(health)).status).toBe(200);
                            expect(await ready(colleague.deploymentId, carlaToken)).toMatchObject({ id: colleague.deploymentId });
                        };
                    } finally {
                        dispatched.finish.resolve();
                        dispatch = undefined;
                        await worker.stop();
                    }
                    const rollbackPath = '/v1/projects/prj_exact/rollback/' + providerDeploymentId;
                    expect(nativeActions).toEqual([
                        '/v13/deployments', rollbackPath, '/v13/deployments', rollbackPath, '/v13/deployments', rollbackPath,
                        '/v13/deployments',
                    ]);
                    rolledBack = false;
                    rollbackStarted = Promise.withResolvers<void>();
                    rollbackCanFinish = Promise.withResolvers<void>();
                    nativeActions.length = 0;
                    fetchProvider.mockClear();
                }

                const deployment = await prepareShared(DEPLOYMENT_DEPLOY_ACTION_ID_V1, 'deploy', sharedPin, earlierDeploymentId);
                const deployId = await queue(deployment);
                const freshObservation = await broker.app.inject({
                    method: 'POST', url: BROKER_JOBS_PATH_V1 + '?observe=1',
                    headers: { authorization: `Bearer ${submitToken}` }, payload: deployment.job,
                });
                expect(freshObservation.statusCode, freshObservation.body).toBe(403);
                expect(fetchProvider).not.toHaveBeenCalled();
                const worker = startDeploymentWorker();
                try {
                    await worker.settled();
                    expect(await readReceipt(deployId)).toMatchObject({ state: 'running',
                        acceptedHostedOperation: { pendingAtProvider: { providerDeploymentId } } });
                    const benBeforeStop = await readReceipt(deployId);
                    await expect(inTx(tx => requestCancelDeploymentInTx(tx, otherAccountId, {
                        serverId: homeId, environmentId: environment.id, deploymentId: deployId,
                        expectedReceiptRevision: benBeforeStop.revision,
                    }, authentication))).resolves.toMatchObject({ ok: false, error: 'deployment_cancel_too_late' });
                    expect(await readReceipt(deployId)).toEqual(benBeforeStop);
                    const replay = await sendRead(deployment.job);
                    expect(brokerDeploymentEffectResultV1.parse(replay.json()).result).toMatchObject({ providerDeploymentId });
                    expect(replay.body).not.toContain(tokenValue);
                    expect(replay.body).not.toContain(rawProviderMarker);
                    await vi.waitFor(async () => expect(await readReceipt(deployId)).toMatchObject({ state: 'succeeded',
                        acceptedHostedOperation: { outcome: { result: { providerDeploymentId } } },
                    }), { timeout: 20_000 });
                    expect(nativeActions).toHaveLength(1);
                } finally {
                    await worker.stop();
                }
                const rollback = await prepareShared(DEPLOYMENT_ROLLBACK_ACTION_ID_V1, 'rollback');
                const rollbackId = await queue(rollback);
                const rollbackWorker = startDeploymentWorker();
                try {
                    await Promise.race([rollbackStarted.promise, rollbackWorker.settled().then(() => {
                        throw new Error('The Home worker settled without reaching the provider rollback');
                    })]);
                    const linkedBeforeWithdrawal = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: link.id } });
                    const runningBeforeWithdrawal = await readReceipt(ownDeployId);
                    // The worker may still observe the already admitted deploy while the share is withdrawn.
                    const countProviderCallsExceptPendingObservation = () => fetchProvider.mock.calls.filter(([url, init]) =>
                        (init?.method !== undefined && init.method !== 'GET')
                        || new URL(String(url)).pathname !== '/v13/deployments/' + withdrawnProviderId).length;
                    const providerCalls = countProviderCallsExceptPendingObservation();
                    if (encryptionMode === 'e2ee') {
                        await inTx(async tx => {
                            await tx.teamMembership.delete({ where: { id: member.id } });
                            await revokeTeamCredentialAudienceForMembershipsInTx(tx, {
                                teamId, memberships: [{ teamMembershipId: member.id, accountId: otherAccountId }],
                                actor: { kind: 'account', accountId },
                            });
                        });
                        await expect(admit(sharedPin)).resolves.toMatchObject({ ok: false, errorCode: 'access_removed' });
                        expect(await relayedWithdrawal.promise).toBe(200);
                    }
                    const { revision: withdrawalRevision } = await db.teamCredentialResource.findUniqueOrThrow({
                        where: { id: teamCredentialResourceId }, select: { revision: true },
                    });
                    if (encryptionMode === 'plain') {
                        const removed = await send(homeDomainActionPathForMethod('teams.credentials.delete', 'POST'), {
                            resourceId: teamCredentialResourceId, expectedRevision: withdrawalRevision,
                        });
                        expect(removed.statusCode, removed.body).toBe(200);
                    } else {
                        const remove = () => inTx(tx => deleteTeamCredentialResourceInTx(tx, {
                            actorAccountId: accountId, resourceId: teamCredentialResourceId, expectedRevision: withdrawalRevision, authentication,
                        }));
                        let deletion = await remove();
                        if (!deletion.ok && deletion.error === 'broker_unavailable') {
                            await expect(admit(sharedPin)).resolves.toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                            await expect(admitSharer()).resolves.toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                            for (const ending of deletion.pendingWithdrawals) {
                                expect(await finishTeamCredentialBrokerWithdrawal(ending, accountId, new AbortController().signal)).toBe(true);
                            }
                            deletion = await remove();
                        }
                        expect(deletion).toEqual({ ok: true });
                    }
                    for (const requester of [accountId, otherAccountId, unenrolled.id]) {
                        // Link, Deploy and Roll back all consume this exact credential-use decision.
                        await expect(admit(sharedPin, environment.owner, requester)).resolves.toEqual({
                            ok: false, errorCode: 'broker_credential_withdrawn',
                        });
                    }
                    const pendingOwnBeforeStop = await readReceipt(pendingOwnId);
                    await expect(stopOwnDeploy(pendingOwnId)).resolves.toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                    expect(await readReceipt(pendingOwnId)).toEqual(pendingOwnBeforeStop);
                    await expect(admit(pin, environment.owner, accountId)).resolves.toMatchObject({ ok: true, kind: 'own' });
                    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: link.id } })).toEqual(linkedBeforeWithdrawal);
                    expect(await readReceipt(ownDeployId)).toEqual(runningBeforeWithdrawal);
                    expect(countProviderCallsExceptPendingObservation()).toBe(providerCalls);
                    await assertWithdrawnAtHome?.();
                    const next = await sendRead((await prepareShared(DEPLOYMENT_DEPLOY_ACTION_ID_V1)).job);
                    expect(next.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                    rollbackCanFinish.resolve();
                    await rollbackWorker.settled();
                    const settled = await db.deployment.findUniqueOrThrow({ where: { id: rollbackId } });
                    expect(settled).toMatchObject({ state: 'succeeded', requestedByAccountId: otherAccountId,
                        acceptedHostedOperation: { outcome: { result: { providerDeploymentId } } } });
                    const replay = await sendRead(rollback.job);
                    expect(brokerDeploymentEffectResultV1.parse(replay.json()).result).toMatchObject({ providerDeploymentId });
                    expect(replay.body).not.toContain(tokenValue);
                    expect(replay.body).not.toContain(rawProviderMarker);
                    expect(await db.deployment.findUniqueOrThrow({ where: { id: rollbackId } })).toEqual(settled);
                    expect(nativeActions).toEqual(['/v13/deployments', '/v1/projects/prj_exact/rollback/' + providerDeploymentId]);
                } finally {
                    rollbackCanFinish.resolve();
                    await rollbackWorker.stop();
                }
                fetchProvider.mockClear();
                if (encryptionMode === 'plain') return;
                const operationsAfterDeploy = await brokerDb.database.query('SELECT operation_id FROM broker_operation');
                for (const { target, fields, origin: providerOrigin, respond, calls, providerResourceId } of hostedTargetChecks) {
                    fetchProvider.mockReset().mockImplementation(async (url, init) => {
                        expect(new URL(String(url)).origin).toBe(providerOrigin);
                        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${tokenValue}`);
                        return Response.json(respond(new URL(String(url)).pathname));
                    });
                    const key = readPlatformDeploymentContributionKey(target.pluginId, target.localId);
                    if (!key) throw new Error('Expected a hosted target');
                    const request = DeploymentTargetHostedCheckInputV1Schema.parse({ ...selection, target, fields,
                        ...(target.pluginId === vercel.target.pluginId ? { branch: 'main' } : {}),
                    });
                    const job = await signRead({ kind: 'check', selection: request, operands: projectHostedDeploymentInspectionOperands({
                        selection: request, requesterAccountId: accountId, environment: undefined,
                        repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' },
                        target: readPlatformDeploymentTarget(key),
                    }) });
                    const response = await sendRead(job);
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ ok: true, result: { kind: 'ready', provider: {
                        providerIdentity: { providerResourceId },
                    } } });
                    expect(response.body).not.toContain(tokenValue);
                    expect(fetchProvider).toHaveBeenCalledTimes(calls);
                }
                for (const { target, fields, fieldPath, origin: providerOrigin, path, upstream, value } of hostedTargetOptions) {
                    fetchProvider.mockReset().mockImplementation(async (url, init) => {
                        expect(new URL(String(url)).origin).toBe(providerOrigin);
                        expect(new URL(String(url)).pathname).toBe(path);
                        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${tokenValue}`);
                        return Response.json(upstream);
                    });
                    const job = await signRead({ kind: 'options', selection: { ...selection, target, fields, fieldPath } });
                    const response = await sendRead(job);
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ ok: true, result: { options: expect.arrayContaining([expect.objectContaining({ value })]) } });
                    expect(response.body).not.toContain(tokenValue);
                    expect(fetchProvider).toHaveBeenCalledTimes(path === null ? 0 : 1);
                }
                const option = hostedTargetOptions[0]!;
                const optionsInput = { kind: 'options', selection: { ...selection, target: option.target, fields: option.fields, fieldPath: option.fieldPath } };
                const options = await signRead(optionsInput);
                fetchProvider.mockReset().mockResolvedValue(Response.json(option.upstream));
                const afterMetadataEdit = await sendRead(await signRead(optionsInput, original));
                expect(afterMetadataEdit.statusCode, afterMetadataEdit.body).toBe(200);
                fetchProvider.mockReset();
                const invalid = [
                    await sendRead(await signRead({
                        ...optionsInput,
                        selection: { ...optionsInput.selection, hostedCredential: { resourceId: randomUUID(), resourceRevision: 2 } },
                    }, original)),
                    await send(HOME_BROKER_JOBS_PATH_V1, options),
                    await sendRead({ ...options, input: { kind: 'options', selection: { ...optionsInput.selection, fieldPath: 'projectId' } } }),
                    await sendRead({ input: options.input }),
                ];
                expect(invalid.map(response => response.statusCode)).toEqual([403, 403, 403, 403]);
                expect(fetchProvider).not.toHaveBeenCalled();
                const candidates = await Promise.all(Array.from({ length: 20 }, async (_, index) => {
                    const id = randomUUID();
                    const entry = await prepare(1, id);
                    if (!entry) throw new Error('Expected the App to sign the candidate entry');
                    return {
                        entry,
                        candidate: {
                            entryDigest: entry.entryDigest, target: vercel.target,
                            operands: {
                                v: 1, serverId: homeId, environmentId: randomUUID(), expectedRevision: 1,
                                targetLinkId: randomUUID(), expectedTargetLinkRevision: 1,
                                credentialPrincipal: {
                                    kind: 'account', accountId,
                                    purpose: { consumer: { pluginId: vercel.target.pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                                    target: { kind: 'hosted', hostedCredential: { resourceId: id, resourceRevision: 1 } },
                                },
                                providerIdentity: { providerAccountId: 'team_exact', providerResourceId: `prj_${index}`, providerEnvironment: 'production' },
                                providerEnvironment: normalEnvironment,
                            },
                        },
                    };
                }));
                for (const { entry } of candidates) {
                    const enrolled = await send(HOME_BROKER_ENTRIES_PATH_V1, entry.enrollment);
                    expect(enrolled.statusCode).toBe(201);
                }
                const headSha = 'a'.repeat(40);
                const signPreview = async (count: number, replaceDigest = false) => {
                    const selected = candidates.slice(0, count);
                    const candidateInputs = selected.map(({ candidate }, index) => index === 0 && replaceDigest
                        ? { ...candidate, entryDigest: original.entryDigest } : candidate);
                    const job = await prepareInstalledBrokerPress(authority, {
                        brokerId, proofLifetimeMs, entries: selected.map(({ entry }) => entry),
                        actionId: DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1,
                        input: StrictJsonValueSchema.parse({
                            kind: 'findPreview', candidates: candidateInputs,
                            repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' },
                            selector: { pullRequestNumber: 42, headBranch: 'feat/preview', headSha },
                        }),
                    });
                    if (!job) throw new Error('Expected the App to sign the preview lookup');
                    return job;
                };
                fetchProvider.mockImplementation(async (url, init) => {
                    const parsed = new URL(String(url));
                    expect(parsed.origin).toBe('https://api.vercel.com');
                    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${tokenValue}`);
                    const projectId = parsed.searchParams.get('projectId');
                    return Response.json({ deployments: [{
                        uid: `dpl_${projectId}`, url: `${projectId}.vercel.app`, readyState: 'READY', target: 'preview',
                        meta: { githubPrId: '42', githubCommitSha: headSha },
                    }] });
                });
                const query = vi.spyOn(Pool.prototype, 'query');
                try {
                    const counts = [];
                    for (const count of [2, 20]) {
                        const job = await signPreview(count);
                        const statements = query.mock.calls.length;
                        fetchProvider.mockClear();
                        const response = await sendRead(job);
                        expect(response.statusCode, response.body).toBe(200);
                        expect(response.json()).toMatchObject({ ok: true, result: candidates.slice(0, count).map(({ candidate }, index) => ({
                            environmentId: candidate.operands.environmentId, targetLinkId: candidate.operands.targetLinkId,
                            result: { kind: 'matched', providerDeploymentId: `dpl_prj_${index}` },
                        })) });
                        expect(response.body).not.toContain(tokenValue);
                        expect(fetchProvider).toHaveBeenCalledTimes(count);
                        counts.push(query.mock.calls.length - statements);
                    }
                    expect(counts).toEqual([1, 1]);
                    fetchProvider.mockClear();
                    const unpinned = await sendRead(await signPreview(2, true));
                    expect(unpinned.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    expect(fetchProvider).not.toHaveBeenCalled();
                } finally {
                    query.mockRestore();
                }
                const ledger = await brokerDb.database.query('SELECT operation_id FROM broker_operation');
                expect(ledger.rows).toEqual(operationsAfterDeploy.rows);
                const dataKey = randomBytes(32);
                const secret = { v: 1 as const, name: 'Deployment key', kind: 'token' as const, value: tokenValue };
                const { signedEntry, entryDigest } = original;
                const currentContent = sealSavedSecretResourceStoredContentV1({ mode: 'e2ee', resourceId, resourceDataKey: dataKey,
                    randomBytes, content: { ...secret, brokerEntry: { signedEntry, entryDigest } } });
                await db.savedSecretResource.create({ data: {
                    id: resourceId, ownerAccountId: accountId, displayName: '', kind: secret.kind, encryptionMode: 'e2ee', revision: 1,
                    storedContent: encodeSensitiveContentForAtRestStorage({ contentMode: 'e2ee',
                        keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'], content: currentContent,
                        contentSchema: SavedSecretResourceStoredContentV1Schema }),
                } });
                const createSource = (ownerAccountId: string) => inTx(tx => createProjectSourceInTx(tx, ownerAccountId, {
                    serverId: homeId, requestKey: randomUUID(), name: 'Hosted target source', audience: [], repository,
                }));
                const ownerSource = await createSource(accountId);
                const otherSource = await createSource(otherAccountId);
                if (!ownerSource.ok || !otherSource.ok) throw new Error('Expected Git sources');

                fetchProvider.mockClear();
                const beforeChecks = relay.mock.calls.length;
                for (const [source, bearer, pinRevision, status, code] of [
                    [ownerSource, token, 1, 403, 'broker_signer_unavailable'],
                    [ownerSource, token, 2, 403, 'deployment_access_denied'],
                    [otherSource, otherToken, 1, 403, 'deployment_access_denied'],
                    [ownerSource, otherToken, 1, 404, 'deployment_unavailable'],
                ] as const) {
                    const response = await homeApi.inject({
                        method: 'POST', url: '/v1/deployments/targets/check',
                        headers: { authorization: `Bearer ${bearer}`, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' },
                        payload: { ...selection, ...vercel, projectSourceId: source.source.id,
                            hostedCredential: { resourceId, resourceRevision: pinRevision } },
                    });
                    expect(response.statusCode, response.body).toBe(status);
                    expect(response.json()).toMatchObject({ ok: false, errorCode: code });
                }
                expect(relay.mock.calls).toHaveLength(beforeChecks);
                expect(fetchProvider).not.toHaveBeenCalled();

                const updatePath = SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'];
                const update = { resourceId, expectedRevision: 1, kind: secret.kind,
                    storedContent: sealSavedSecretResourceStoredContentV1({ mode: 'e2ee', resourceId, content: secret, resourceDataKey: dataKey, randomBytes }) };
                const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - proofLifetimeMs - 1);
                const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
                    brokerId, proofLifetimeMs, entry: original,
                    wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                }).finally(() => clock.mockRestore());
                if (!withdrawal) throw new Error('Expected owner-signed withdrawal');
                const beforeWithdrawal = relay.mock.calls.length;
                // The normal public Broker relay may not bypass the Saved Secret mutation authority.
                expect((await send(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal)).statusCode).toBe(403);
                const unsigned = await send(updatePath, update);
                expect(unsigned.statusCode, unsigned.body).toBe(403);
                expect(unsigned.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                const stale = await send(updatePath, { ...update, expectedRevision: 0, brokerWithdrawal: withdrawal });
                expect(stale.json()).toEqual({ error: 'resource_changed' });
                expect(relay.mock.calls).toHaveLength(beforeWithdrawal);
                // Losing the Broker reply cannot be interpreted as a committed Home write.
                relay.mockImplementationOnce(async (target, init) => {
                    const acknowledged = await sendToBroker(target, init);
                    expect(acknowledged.status).toBe(200);
                    expect(await verifyInstalledBrokerWithdrawalReceipt(authority, withdrawal, await acknowledged.json())).toBe(true);
                    return Response.json({
                        ok: false, errorCode: 'broker_operation_outcome_uncertain', error: 'broker_operation_outcome_uncertain',
                    }, { status: 503 });
                });
                const unacknowledged = await send(updatePath, { ...update, brokerWithdrawal: withdrawal });
                expect(unacknowledged.statusCode, unacknowledged.body).toBe(503);
                expect(unacknowledged.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_outcome_uncertain' });
                expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toMatchObject({ revision: 1 });
                const atBroker = Promise.withResolvers<void>();
                const releaseBroker = Promise.withResolvers<void>();
                relay.mockImplementationOnce(async (target, init) => {
                    atBroker.resolve();
                    await releaseBroker.promise;
                    return await sendToBroker(target, init);
                });
                const transaction = db.$transaction;
                let writeAttempts = 0;
                // Simulate a serialization failure at the DB boundary after the real write
                // callback. The first attempt rolls back and the retry runs on a fresh transaction.
                db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
                    const [work, options] = args;
                    if (typeof work !== 'function') return Reflect.apply(target, receiver, args);
                    return Reflect.apply(target, receiver, [async (tx: Tx) => {
                        const wrapped: { result: unknown } = await work(tx);
                        const { result } = wrapped;
                        if (result && typeof result === 'object' && 'value' in result && result.value
                            && typeof result.value === 'object' && 'resourceId' in result.value && result.value.resourceId === resourceId
                            && ++writeAttempts === 1) {
                            throw new TransactionReplayRequiredError('transaction-account-audience-changed');
                        }
                        return wrapped;
                    }, options]);
                } });
                const callsBeforeRetry = relay.mock.calls.length;
                const response = send(updatePath, { ...update, brokerWithdrawal: withdrawal });
                let siblingWrite: Promise<unknown> | undefined;
                try {
                    await Promise.race([atBroker.promise, response.then(result => {
                        throw new Error(`The Home completed before requesting the Broker: ${result.body}`);
                    })]);
                    let siblingCommitted = false;
                    siblingWrite = inTx(tx => tx.account.update({ where: { id: otherAccountId },
                        data: { settingsVersion: { increment: 1 } } })).then(() => { siblingCommitted = true; });
                    await vi.waitFor(() => expect(siblingCommitted).toBe(true), { timeout: 1_000 }).catch(error => {
                        expect.soft(siblingCommitted, String(error)).toBe(true);
                    });
                } finally {
                    releaseBroker.resolve();
                    try {
                        await Promise.all([response, siblingWrite]);
                    } finally {
                        db.$transaction = transaction;
                    }
                }
                const ended = await response;
                expect(ended.statusCode, ended.body).toBe(200);
                const result = ended.json();
                expect(result).toMatchObject({ resourceId, revision: 2 });
                expect(await verifyInstalledBrokerWithdrawalReceipt(authority, withdrawal, result.brokerWithdrawalReceipt)).toBe(true);
                expect(await verifyInstalledBrokerWithdrawalReceipt(authority, withdrawal, undefined)).toBe(false);
                expect(writeAttempts).toBe(2);
                expect(relay.mock.calls).toHaveLength(callsBeforeRetry + 1);
                const oldRead = await signRead({
                    ...optionsInput, selection: { ...optionsInput.selection, hostedCredential: { resourceId, resourceRevision: 1 } },
                }, original);
                expect((await sendRead(oldRead)).json()).toMatchObject({
                    ok: false, errorCode: 'broker_credential_withdrawn',
                });
                expect(fetchProvider).not.toHaveBeenCalled();
            } finally {
                relay.mockRestore();
                await homeApi.close();
                await broker.close();
            }
        } finally {
            await brokerDb.close();
        }
    } finally {
        await home.close();
    }
});
