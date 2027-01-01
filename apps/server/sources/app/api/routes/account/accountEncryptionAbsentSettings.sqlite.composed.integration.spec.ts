import { AccountProfileResponseSchema } from '@happier-dev/protocol/account/profile';
import { ConnectedServiceCredentialRecordV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { ConnectedServiceIdSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { openConnectedServiceCredentialCiphertext } from '@happier-dev/protocol/connect/connectedServiceCipher';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import Fastify, { type FastifyRequest } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { encodeHex } from 'privacy-kit';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    signAccountContentKeyBindingV1, sealAccountScopedBlobCiphertext, encodePlainArtifactStoredContent, decodePlainArtifactStoredContent, deriveAccountRemoteAlertPolicyV1,
    DeploymentEnvironmentCreateResultV1Schema } from '@happier-dev/protocol';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { acquireAccountSessionOwnerMetadataFencesInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import type { DriverStatementObserver } from '@/storage/prismaDriverAdapters';
import { openArtifactSealedHeaderV1 } from '@happier-dev/protocol/artifacts/artifactSealedForV1';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAccountSignInInTx } from '@/app/auth/accountSignIns';
import { publishAccountSignInNotice } from '@/app/auth/publishAccountSignInNotice';
import { deriveAccountEncryptionMigrationKeyFingerprints } from '@/app/encryption/accountEncryptionTransition';
import { storePlainAccountSettingsDbValue } from '@/app/encryption/accountSettingsStorage';
import { captureAccountStoredContentCompatibilityForHttpRequest } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import type { Fastify as AccountApi } from '@/app/api/types';
import { registerAccountEncryptionMigrateRoutes } from './registerAccountEncryptionMigrateRoutes';
import { registerAccountEncryptionRoutes } from './registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from './registerAccountProfileRoute';
import { registerConnectedServiceCredentialRoutesV2 } from '../connect/connectedServicesV2/registerConnectedServiceCredentialRoutesV2';
import { registerConnectedServiceCredentialRoutesV3 } from '../connect/connectedServicesV3/registerConnectedServiceCredentialRoutesV3';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '../connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { mutateQualifiedConnectedServiceCredential } from '../connect/qualifiedConnectedAccounts/credentialRepository';
import { resolveLegacyServiceAccountTokenIdentityFields } from '../connect/qualifiedConnectedAccounts/identity';
import { artifactsRoutes } from '../artifacts/artifactsRoutes';
import { registerDeploymentRoutes } from '../deployments/deploymentRoutes';
import type { AccountEncryptionMigrateRequest } from '@happier-dev/protocol/account/encryptionMigrate';
import { AccountEncryptionMigrateTodosInventoryResponseSchema } from '@happier-dev/protocol/account/encryptionMigrate';
import { DiscussionAccountEncryptionInventoryV1Schema } from '@happier-dev/protocol/discussions/accountEncryptionMigration';
import { ArtifactAccessRecipientCensusResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ArtifactAccountEncryptionMigrationInventoryV1Schema } from '@happier-dev/protocol/artifacts/artifactAccountEncryptionMigrationV1';
import { readAccountNoticeArtifactV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import { openDiscussionTaskWrappedKeyV1 } from '@happier-dev/protocol/discussions/taskKeys';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { createDiscussion } from '@/app/discussions/mutations';
import { readDiscussionMessages } from '@/app/discussions/queries';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { buildAccountEncryptionMigrateToPlainRequest } from '../../../../../../ui/sources/sync/ops/account/buildAccountEncryptionMigrateToPlainRequest';
import { buildAccountEncryptionMigrateToE2eeRequest } from '../../../../../../ui/sources/sync/ops/account/buildAccountEncryptionMigrateToE2eeRequest';
import { buildAccountEncryptionMigrationStorageDirectives, type AccountEncryptionMigrationStorageDirectives, type AccountEncryptionMigrationMachineRow } from '../../../../../../ui/sources/sync/ops/account/buildAccountEncryptionMigrationStorageDirectives';
import { createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { Encryption } from '../../../../../../ui/sources/sync/encryption/encryption';
import { ArtifactEncryption } from '../../../../../../ui/sources/sync/encryption/artifactEncryption';
import { createUiTaskResourceCrypto } from '../../../../../../ui/sources/sync/encryption/taskResourceCrypto';
import type { AccountScopedStorageContext } from '../../../../../../ui/sources/sync/encryption/accountStorageContext';
import { getConnectedServiceCredentialSealed } from '../../../../../../ui/sources/sync/api/account/apiConnectedServicesV2';
import { getConnectedServiceCredentialPlain } from '../../../../../../ui/sources/sync/api/account/apiConnectedServicesV3';
import { getQualifiedConnectedAccountCredentialV4, getQualifiedConnectedAccountConfigurationV4 } from '../../../../../../ui/sources/sync/api/account/apiQualifiedConnectedAccountsV4';
import type { ServerFetch } from '../../../../../../ui/sources/sync/http/client';
import { settingsParse } from '../../../../../../ui/sources/sync/domains/settings/settings';
import { DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
    MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodeBase64 } from '@happier-dev/protocol';
import { openReviewHandoverNoteContentV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { registerReviewHandoverRoutes } from '@/app/reviews/reviewHandoverRoutes';
import { createHostedDeploymentStoredContentInTx } from '@/app/deployments/deploymentStoredContent';

const storageDirectives = { machines: { action: 'assert_empty' as const }, todos: { action: 'assert_empty' as const },
    artifacts: { action: 'assert_empty' as const }, sessions: { action: 'assert_empty' as const },
    reviewComments: { action: 'assert_empty' as const }, sessionOrganization: { action: 'assert_empty' as const }, pets: { action: 'assert_empty' as const } };

describe('UI to v7 Server conversion preserves absent Settings', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let observePostgres: DriverStatementObserver | undefined;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-absent-settings-', initEncrypt: true, initFiles: true,
            onPostgresStatement: statement => observePostgres?.(statement) });
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none', HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: 'http://clickhouse.test:8123' });
    });
    afterAll(async () => { await harness?.close(); });

    async function fixture(fromMode: 'plain' | 'e2ee', rawSettings: Record<string, unknown> | null) {
        // One recovery secret derives the signing, content and current recipient keys, as in the App.
        const secret = tweetnacl.randomBytes(32);
        const credentials = { token: 'test-token', secret: Buffer.from(secret).toString('base64url') };
        const material = { type: 'legacy' as const, secret, contentRoot: deriveAccountContentRootV2(secret) };
        const encryption = await Encryption.create(secret);
        const contentPublicKey = encryption.contentDataKey;
        const signing = tweetnacl.sign.keyPair.fromSeed(secret);
        const contentPublicKeySig = signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey });
        const keyProof = { v: 1 as const, publicKey: Buffer.from(signing.publicKey).toString('base64'),
            contentPublicKey: Buffer.from(contentPublicKey).toString('base64'), contentPublicKeySig: Buffer.from(contentPublicKeySig).toString('base64'),
            sign: (input: Uint8Array) => Buffer.from(tweetnacl.sign.detached(input, signing.secretKey)).toString('base64') };
        const content = rawSettings === null ? null : fromMode === 'plain' ? storePlainAccountSettingsDbValue({ accountId: 'fixture', content: { t: 'plain', v: rawSettings } })
            : sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material: { type: 'legacy', secret },
                payload: rawSettings, randomBytes: length => new Uint8Array(length).fill(9) });
        const account = await db.account.create({ data: { encryptionMode: fromMode, settings: content,
            publicKey: encodeHex(new Uint8Array(signing.publicKey)), contentPublicKey: new Uint8Array(contentPublicKey),
            contentPublicKeySig: new Uint8Array(contentPublicKeySig) } });
        // A keyed Plain Account that never enrolled is enrolled by its conversion to E2EE.
        const enrollment = fromMode === 'e2ee' ? null : await createFirstAccountPqEnrollmentFromRecoverySecretV1({
            homeId: await getOrCreateServerIdentityId(), accountId: account.id, recoverySecret: secret, randomBytes: tweetnacl.randomBytes });
        /** What the App derives from Home currentness before it builds a conversion. */
        const transition = async () => {
            const { encryptionMode, accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: account.id },
                select: { encryptionMode: true, accountScopedWriteV2At: true } });
            const stampedAt = accountScopedWriteV2At?.getTime() ?? null;
            const policy = (mode: 'plain' | 'e2ee') => admitAccountWritePolicy({ mode, accountScopedWriteV2At: stampedAt });
            const sourceStorage: AccountScopedStorageContext = encryptionMode === 'e2ee'
                ? { mode: 'e2ee', material, writePolicy: policy('e2ee') } : { mode: 'plain', material: null, writePolicy: policy('plain') };
            return { sourceStorage, targetWritePolicy: policy(encryptionMode === 'e2ee' ? 'plain' : 'e2ee'),
                ...(encryptionMode === 'plain' && enrollment ? { targetRecipientHomeId: enrollment.binding.homeId,
                    targetAccountRecipient: projectVerifiedOtherResourceRecipientV1(enrollment.binding) } : {}) };
        };
        const headers = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
        const request: ServerFetch = async (url, init) => {
            const response = await app.inject({ method: 'GET', url, headers: { ...headers, ...Object.fromEntries(new Headers(init?.headers)) } });
            return new Response(response.body, { status: response.statusCode });
        };
        const readProfile = async () => {
            const response = await request('/v1/account/profile');
            expect(response.status).toBe(200);
            return AccountProfileResponseSchema.parse(await response.json());
        };
        const readQualification = {
            fetchQualifiedConnectedAccountCredential: (ref: Parameters<typeof getQualifiedConnectedAccountCredentialV4>[1]) =>
                getQualifiedConnectedAccountCredentialV4(credentials, ref, { request }),
            fetchQualifiedConnectedAccountConfiguration: (ref: Parameters<typeof getQualifiedConnectedAccountConfigurationV4>[1]) =>
                getQualifiedConnectedAccountConfigurationV4(credentials, ref, { request }),
        };
        const build = async (source: Record<string, unknown> | null, directives: AccountEncryptionMigrationStorageDirectives = storageDirectives) => {
            const current = await db.account.findUniqueOrThrow({ where: { id: account.id } });
            const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(current);
            const { sourceStorage, targetWritePolicy } = await transition();
            const profile = await readProfile();
            const connectedServiceProfiles = profile.connectedServicesV2.flatMap(service => service.profiles.map(({ profileId }) => ({
                serviceId: ConnectedServiceIdSchema.parse(service.serviceId), profileId,
            })));
            const common = { ...readQualification, expectedAccountVersion: current.seq, expectedSettingsVersion: current.settingsVersion,
                expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint, expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                settings: settingsParse(source ?? {}), rawSettings: source, connectedServiceProfiles, qualifiedConnectedAccounts: profile.connectedAccountsV4, automations: [], storageDirectives: directives };
            // The boundary must retain the nullable Settings baseline, including a present empty object.
            const targetEnrollment = enrollment ?? await createFirstAccountPqEnrollmentFromRecoverySecretV1({
                homeId: await getOrCreateServerIdentityId(), accountId: account.id, recoverySecret: secret, randomBytes: tweetnacl.randomBytes,
            });
            return sourceStorage.mode === 'e2ee' ? buildAccountEncryptionMigrateToPlainRequest({ ...common, sourceStorage,
                fetchConnectedServiceCredentialSealed: identity => getConnectedServiceCredentialSealed(credentials, identity, { request }),
                decryptAutomationTemplateRaw: async () => { throw new Error('No Automations in this fixture'); } })
                : buildAccountEncryptionMigrateToE2eeRequest({ ...common, accountId: account.id, keyProof, targetMaterial: material, targetWritePolicy,
                    recipientProof: { targetAccountRecipient: targetEnrollment },
                    fetchConnectedServiceCredentialPlain: identity => getConnectedServiceCredentialPlain(credentials, identity, { request }) });
        };
        const app = Fastify({ logger: false });
        enableSchemaValidation(app);
        // Only authentication is replaced: the request is the admitted fixture Account owner.
        app.decorate('authenticate', async (request: FastifyRequest) => {
            request.userId = account.id;
            request.authAuthority = 'present_user';
            request.authTokenKind = 'account';
            request.authTokenLegacy = false;
            request.authMachineId = null;
            captureAccountStoredContentCompatibilityForHttpRequest(request);
        });
        const api = app as unknown as AccountApi;
        enableErrorHandlers(api);
        registerAccountEncryptionMigrateRoutes(api);
        registerAccountProfileRoute(api);
        registerConnectedServiceCredentialRoutesV2(api, { credentialMaxLen: 220_000 });
        registerConnectedServiceCredentialRoutesV3(api);
        registerQualifiedConnectedAccountCredentialRoutesV4(api);
        const send = (payload: AccountEncryptionMigrateRequest) => app.inject({ method: 'POST', url: '/v1/account/encryption/migrate', payload, headers });
        return { account, app, build, send, transition, credentials, encryption, material, readProfile, ...readQualification };
    }

    it('seals and opens an ended Google sign-in using the profile and credential routes served by Home', async () => {
        const { account, app, build, send, material, readProfile, fetchQualifiedConnectedAccountCredential } = await fixture('plain', {});
        try {
            const identity = { serviceId: 'gemini', profileId: 'ended-google' } as const;
            const legacy = resolveLegacyServiceAccountTokenIdentityFields({ ...identity, credentialKind: 'oauth' });
            const ref = {
                service: { pluginId: legacy.servicePluginId, localId: legacy.serviceLocalId },
                accountId: legacy.connectedAccountId,
            };
            const record = ConnectedServiceCredentialRecordV1Schema.parse({
                v: 1, ...identity, kind: 'oauth', createdAt: 1, updatedAt: 1, expiresAt: null, token: null,
                oauth: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', idToken: null,
                    scope: null, tokenType: null, providerAccountId: null, providerEmail: null },
            });
            const created = await mutateQualifiedConnectedServiceCredential({
                accountId: account.id, ref, expectedCredentialRevision: null, authenticationModeId: legacy.authenticationModeId,
                content: { t: 'plain', v: record }, metadata: { displayName: 'Ended Google', kind: 'oauth', scopes: [] },
                legacyIdentity: identity,
            });
            if (created.status !== 'written') throw new Error(created.status);
            const readRow = () => db.serviceAccountToken.findFirstOrThrow({ where: { accountId: account.id },
                select: { id: true, token: true } });
            const original = await readRow();
            const expectEnded = async () => {
                const profile = await readProfile();
                expect(profile.connectedServicesV2).toEqual([expect.objectContaining({ serviceId: 'gemini',
                    profiles: [expect.objectContaining({ profileId: identity.profileId, status: 'needs_reauth' })] })]);
                expect(profile.connectedAccountsV4).toEqual([expect.objectContaining({
                    ref, authenticationModeId: null, status: 'needs_reauth',
                })]);
            };
            await expectEnded();
            await expect(fetchQualifiedConnectedAccountCredential(ref)).resolves.toMatchObject({
                content: { t: 'plain', v: record }, authenticationModeId: null,
                health: { v: 1, status: 'needs_reauth', reconnectRequired: true },
            });

            const turnedOn = await send(await build({}));
            expect(turnedOn.statusCode, turnedOn.body).toBe(200);
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { encryptionMode: true } }))
                .toEqual({ encryptionMode: 'e2ee' });
            const sealed = await fetchQualifiedConnectedAccountCredential(ref);
            expect(sealed.content.t).toBe('encrypted');
            if (sealed.content.t !== 'encrypted') throw new Error('Expected the stored credential to be encrypted');
            expect(openConnectedServiceCredentialCiphertext({ material, ciphertext: sealed.content.c })).toMatchObject({ value: record });
            const encrypted = await readRow();
            expect(encrypted.id).toBe(original.id);
            expect(encrypted.token).not.toEqual(original.token);
            await expectEnded();

            const turnedOff = await send(await build({}));
            expect(turnedOff.statusCode, turnedOff.body).toBe(200);
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { encryptionMode: true } }))
                .toEqual({ encryptionMode: 'plain' });
            await expect(fetchQualifiedConnectedAccountCredential(ref)).resolves.toMatchObject({ content: { t: 'plain', v: record } });
            expect((await readRow()).id).toBe(original.id);
            await expectEnded();
        } finally { await app.close(); }
    });

    it('rejects an omitted active encrypted connected account through Home', async () => {
        const { account, app, build, send, material, readProfile } = await fixture('e2ee', {});
        try {
            const identity = { serviceId: 'openai', profileId: 'active-token' } as const;
            const legacy = resolveLegacyServiceAccountTokenIdentityFields({ ...identity, credentialKind: 'token' });
            const ref = {
                service: { pluginId: legacy.servicePluginId, localId: legacy.serviceLocalId },
                accountId: legacy.connectedAccountId,
            };
            const record = ConnectedServiceCredentialRecordV1Schema.parse({
                v: 1, ...identity, kind: 'token', createdAt: 1, updatedAt: 1, expiresAt: null,
                token: { token: 'fixture-token', providerAccountId: null, providerEmail: null },
            });
            const created = await mutateQualifiedConnectedServiceCredential({
                accountId: account.id, ref, expectedCredentialRevision: null, authenticationModeId: legacy.authenticationModeId,
                content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    kind: 'connected_service_credential', material, payload: record, randomBytes: tweetnacl.randomBytes,
                }) },
                metadata: { kind: 'token', scopes: [] }, legacyIdentity: identity,
            });
            expect(created.status).toBe('written');
            expect((await readProfile()).connectedAccountsV4).toEqual([
                expect.objectContaining({ ref, authenticationModeId: legacy.authenticationModeId, status: 'connected' }),
            ]);
            const rejected = await send({ ...await build({}), connectedServices: { action: 'assert_empty' } });
            expect(rejected.statusCode, rejected.body).toBe(400);
            expect(rejected.json()).toEqual({ error: 'connected_services_not_empty' });
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { encryptionMode: true } }))
                .toEqual({ encryptionMode: 'e2ee' });
        } finally { await app.close(); }
    });

    it('rejects the former client default object for a zero-row Settings inventory with the recorded HTTP refusal', async () => {
        const { account, app, build, send } = await fixture('e2ee', null);
        try {
            const formerRequest = await build({});
            const rejected = await send(formerRequest);
            expect(rejected.statusCode, rejected.body).toBe(400);
            expect(rejected.json()).toEqual({ error: 'invalid-params', reason: 'migration_inventory_changed' });
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { settings: true, encryptionMode: true } }))
                .toEqual({ settings: null, encryptionMode: 'e2ee' });
            const admitted = await send({ ...formerRequest, settingsContent: null });
            expect(admitted.statusCode, admitted.body).toBe(200);
        } finally { await app.close(); }
    });

    it.each([
        { fromMode: 'e2ee', absent: true }, { fromMode: 'plain', absent: true },
        { fromMode: 'e2ee', absent: false }, { fromMode: 'plain', absent: false },
    ] as const)('converts $fromMode with absent=$absent Settings through the real route', async ({ fromMode, absent }) => {
        const { account, app, build, send } = await fixture(fromMode, absent ? null : {});
        try {
            const policy = deriveAccountRemoteAlertPolicyV1({ sessionRemoteAlertsEnabled: true });
            await db.account.update({ where: { id: account.id }, data: { remoteAlertPolicy: { settingsVersion: account.settingsVersion, policy } } });
            const request = await build(absent ? null : {});
            const converted = await send(request);
            expect(converted.statusCode, converted.body).toBe(200);
            const stored = await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { settings: true, settingsVersion: true, encryptionMode: true, remoteAlertPolicy: true } });
            expect(stored.settings === null).toBe(absent);
            expect(stored.settingsVersion).toBe(account.settingsVersion + 1);
            expect(stored.remoteAlertPolicy).toEqual({ settingsVersion: stored.settingsVersion, policy });
            expect(stored.encryptionMode).toBe(fromMode === 'e2ee' ? 'plain' : 'e2ee');
        } finally { await app.close(); }
    });

    it('converts an unshared Task and its comment together and rejects an incomplete pair atomically', async () => {
        const { account, app, build, send, transition, credentials, encryption } = await fixture('plain', null);
        try {
            const taskId = crypto.randomUUID();
            const task = await db.userKVStore.create({ data: { accountId: account.id, key: `todo.${taskId}`,
                value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Task', done: false, createdAt: 1, updatedAt: 1 } })) } });
            const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Private Task comment' }] };
            const reader = { actorAccountId: account.id, authentication: createPresentUserSessionAccessAuthentication() };
            const created = await createDiscussion({ ...reader, request: buildDiscussionMutationRequestBodyV1({ kind: 'create',
                creationLocalId: crypto.randomUUID(), anchor: { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, account.id) } },
                titleContent: { t: 'plain', v: { v: 1, title: 'Task' } }, firstMessage: { localId: crypto.randomUUID(),
                    content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] } }) });
            if (!created.ok) throw new Error(created.error);
            const discussionId = created.value.discussion.id;
            const read = () => readDiscussionMessages({ ...reader, discussionId, messageId: created.value.firstMessage.id, includeKeyContext: true });
            const scope = { scope: { accountId: account.id, serverId: 'fixture-home' }, isCurrent: () => true };
            const load = async (domain: 'todos' | 'discussions') => {
                const response = await app.inject({ method: 'GET', url: `/v1/account/encryption/migrate/${domain}/inventory` });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const convert = async (fromMode: 'plain' | 'e2ee') => {
                const todos = AccountEncryptionMigrateTodosInventoryResponseSchema.parse(await load('todos')).items;
                expect(todos).toMatchObject([{ key: task.key, resource: { ownerAccountId: account.id, encryptionMode: fromMode } }]);
                const discussionsInventory = DiscussionAccountEncryptionInventoryV1Schema.parse(await load('discussions'));
                expect(discussionsInventory.items).toMatchObject([{ discussionId, taskKey: task.key }]);
                const directives = await buildAccountEncryptionMigrationStorageDirectives({ ...await transition(), fromMode,
                    toMode: fromMode === 'plain' ? 'e2ee' : 'plain', sourceEncryption: fromMode === 'plain' ? null : encryption,
                    targetEncryption: fromMode === 'plain' ? encryption : null, scope, todos, discussionsInventory,
                    machines: [], artifacts: [], sessions: [], reviewCommentsInventory: { v: 1, items: [] },
                    sessionOrganizationInventory: { version: 0, folders: [], tags: [], labels: [] },
                    sessionSourceCredentials: fromMode === 'plain' ? { token: credentials.token } : credentials,
                    sessionTargetCredentials: fromMode === 'plain' ? credentials : null });
                return directives;
            };

            const forward = await convert('plain');
            const before = await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true, encryptionMode: true } });
            for (const incompletePair of [
                { ...forward, todos: { action: 'migrate' as const, items: [] } },
                { ...forward, discussions: { items: [] } },
            ]) {
                const incomplete = await send(await build(null, incompletePair));
                expect(incomplete.statusCode, incomplete.body).toBe(400);
                expect(incomplete.json()).toEqual({ error: 'invalid-params', reason: 'migration_inventory_changed' });
                expect(await db.userKVStore.findUniqueOrThrow({ where: { id: task.id } })).toEqual(task);
                expect(await db.taskKeyEnvelope.count({ where: { taskId: task.id } })).toBe(0);
                expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject(before);
                expect(await read()).toMatchObject({ ok: true, value: { messages: [{ id: created.value.firstMessage.id, content: { t: 'plain', v: content } }] } });
            }

            const encrypt = await build(null, forward);
            const encrypted = await send(encrypt);
            expect(encrypted.statusCode, encrypted.body).toBe(200);
            const convertedTask = await db.userKVStore.findUniqueOrThrow({ where: { id: task.id } });
            const replayed = await send(encrypt);
            expect(replayed.statusCode, replayed.body).toBe(200);
            expect(await db.userKVStore.findUniqueOrThrow({ where: { id: task.id } })).toEqual(convertedTask);
            const encryptedComment = await read();
            expect(encryptedComment).toMatchObject({ ok: true, value: { messages: [{ id: created.value.firstMessage.id, content: { t: 'encrypted' } }] } });
            if (!encryptedComment.ok || !encryptedComment.value.keyContext?.taskKey) throw new Error('Expected the Task key context');
            const { wrappedDiscussionKey, encryptedTaskKey } = encryptedComment.value.keyContext.taskKey;
            const cryptoForTask = createUiTaskResourceCrypto(encryption, scope.scope);
            const taskDataKey = await cryptoForTask.openKey(encryptedTaskKey);
            if (!taskDataKey) throw new Error('Task key unavailable');
            const discussionDataKey = await openDiscussionTaskWrappedKeyV1(wrappedDiscussionKey, taskDataKey, cryptoForTask.open);
            expect(discussionDataKey).toHaveLength(32);

            const reverse = await convert('e2ee');
            const decrypted = await send(await build(null, reverse));
            expect(decrypted.statusCode, decrypted.body).toBe(200);
            expect(await read()).toMatchObject({ ok: true, value: { messages: [{ id: created.value.firstMessage.id, content: { t: 'plain', v: content } }] } });
            expect(await db.taskGrant.count({ where: { taskId: task.id } })).toBe(0);
            expect(await db.taskKeyEnvelope.count({ where: { taskId: task.id } })).toBe(0);
            expect(await db.discussionGrant.count({ where: { discussionId } })).toBe(0);
            expect(await db.discussionKeyEnvelope.count({ where: { discussionId } })).toBe(0);
        } finally { await app.close(); }
    });

    async function seedPlainReview(accountId: string, reviewId: string) {
        await db.artifact.create({ data: { id: reviewId, accountId, kind: 'v1:other:review.v1',
            header: Buffer.from(encodePlainArtifactStoredContent({ kind: 'review.v1' }), 'base64'),
            body: Buffer.from(encodePlainArtifactStoredContent({ body: '' }), 'base64'),
            dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
            reviewMetadata: { create: { subjectKind: 'comparison', sourceKind: 'direct', state: 'running',
                currentRoundOrdinal: 1, startedAt: new Date(1) } } } });
    }

    it.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres' || !process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID)(
        'rejects a plain Review handover note when encryption switches before admission', async () => {
            const { account, app } = await fixture('plain', null);
            const releaseModeSwitch = Promise.withResolvers<void>();
            try {
                registerReviewHandoverRoutes(app as unknown as AccountApi);
                const reviewId = crypto.randomUUID();
                await seedPlainReview(account.id, reviewId);
                const note = { reviewId, roundOrdinal: 1, fromAccountId: account.id, toAccountId: account.id, message: 'Continue the review' };
                const modeSwitchWritten = Promise.withResolvers<void>();
                // Hold the real Account fence at the commit boundary. The composed switch test
                // above the storage boundary separately verifies conversion of the Review graph.
                const modeSwitch = inTx(async tx => {
                    await acquireAccountSessionOwnerMetadataFencesInTx(tx, [account.id], 'exclusive');
                    await tx.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
                    modeSwitchWritten.resolve();
                    await releaseModeSwitch.promise;
                });
                try {
                    const written = await Promise.race([modeSwitchWritten.promise.then(() => true), modeSwitch.then(() => false)]);
                    expect(written).toBe(true);
                    const giveWaiting = Promise.withResolvers<void>();
                    observePostgres = ({ query, params }) => {
                        if (query.startsWith('SELECT "id" FROM "Account"') && query.includes(' FOR ') && params[0] === account.id) {
                            giveWaiting.resolve();
                        }
                    };
                    const give = app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/handover`,
                        payload: { recipientAccountId: account.id, note: { t: 'plain', v: note } } });
                    const waiting = await Promise.race([giveWaiting.promise.then(() => true), give.then(() => false)]);
                    releaseModeSwitch.resolve();
                    await modeSwitch;
                    const response = await give;
                    expect(waiting).toBe(true);
                    expect(response.statusCode, response.body).toBe(400);
                    expect(response.json()).toEqual({ error: 'review_handover_content_mode_mismatch' });
                    expect(await db.reviewMetadata.findUniqueOrThrow({ where: { artifactId: reviewId },
                        select: { handoverRecipientAccountId: true, handover: true } })).toEqual({ handoverRecipientAccountId: null, handover: null });
                } finally {
                    releaseModeSwitch.resolve();
                    observePostgres = undefined;
                    await modeSwitch;
                }
            } finally { await app.close(); }
        });

    it('switches encryption modes in both directions with a stored Review handover note', async () => {
        const { account, app, build, send, transition, credentials, encryption } = await fixture('plain', null);
        const api = app as unknown as AccountApi;
        registerAccountEncryptionRoutes(api);
        registerReviewHandoverRoutes(api);
        artifactsRoutes(api);
        const reviewId = crypto.randomUUID();
        const note = { reviewId, roundOrdinal: 1, fromAccountId: account.id, toAccountId: account.id, message: 'Continue the review' };
        const scope = { scope: { accountId: account.id, serverId: 'fixture-home' }, isCurrent: () => true };
        const inventory = async () => {
            const response = await app.inject({ method: 'GET', url: '/v1/account/encryption/artifacts' });
            expect(response.statusCode, response.body).toBe(200);
            return ArtifactAccountEncryptionMigrationInventoryV1Schema.parse(response.json());
        };
        try {
            await seedPlainReview(account.id, reviewId);
            const given = await app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/handover`,
                payload: { recipientAccountId: account.id, note: { t: 'plain', v: note } } });
            expect(given.statusCode, given.body).toBe(200);

            for (const fromMode of ['plain', 'e2ee'] as const) {
                const toMode = fromMode === 'plain' ? 'e2ee' : 'plain';
                const source = await inventory();
                expect(source.encryptionMode).toBe(fromMode);
                expect(source.items).toHaveLength(1);
                const directives = await buildAccountEncryptionMigrationStorageDirectives({
                    ...await transition(), fromMode, toMode,
                    sourceEncryption: fromMode === 'e2ee' ? encryption : null,
                    targetEncryption: toMode === 'e2ee' ? encryption : null,
                    scope, artifacts: source.items, machines: [], todos: [], sessions: [], reviewCommentsInventory: { v: 1, items: [] },
                    sessionOrganizationInventory: { version: 0, folders: [], tags: [], labels: [] },
                    sessionSourceCredentials: fromMode === 'e2ee' ? credentials : { token: credentials.token },
                    sessionTargetCredentials: toMode === 'e2ee' ? credentials : null,
                    readArtifactRecipients: async artifactId => {
                        const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}/access/recipients` });
                        expect(response.statusCode, response.body).toBe(200);
                        return ArtifactAccessRecipientCensusResponseV1Schema.parse(response.json());
                    },
                });
                const converted = await send(await build(null, directives));
                expect(converted.statusCode, converted.body).toBe(200);
                const target = await inventory();
                expect(target.encryptionMode).toBe(toMode);
                const [review] = target.items;
                expect(review?.id).toBe(reviewId);
                const stored = review?.reviewGraph?.handovers?.[0]?.content;
                if (!stored) throw new Error('Review handover missing from converted inventory');
                if (toMode === 'plain') {
                    expect(stored).toEqual({ t: 'plain', v: note });
                } else {
                    expect(stored.t).toBe('encrypted');
                    const key = await encryption.decryptEncryptionKey(review.dataEncryptionKey,
                        { ...scope.scope, dataKeyPurpose: review.dataKeyPurpose ?? 'artifact', workClass: 'interactive' });
                    if (!key) throw new Error('Expected the Review key to open');
                    const artifactEncryption = new ArtifactEncryption(key);
                    expect(await openReviewHandoverNoteContentV1({ content: stored, expected: note,
                        open: async content => content.t === 'encrypted' ? artifactEncryption.decryptHeaderRaw(content.c) : null })).toEqual(note);
                }
            }
        } finally { await app.close(); }
    });

    it.each(['e2ee', 'plain'] as const)('converts a fresh %s Account with its sign-in Notice and rejects stale inventory', async fromMode => {
        const { account, app, build, send, transition, credentials, encryption } = await fixture(fromMode, null);
        const api = app as unknown as AccountApi;
        registerAccountEncryptionRoutes(api);
        artifactsRoutes(api);
        const toMode = fromMode === 'e2ee' ? 'plain' : 'e2ee';
        const inventory = async (encryptionMode: 'plain' | 'e2ee') => {
            const response = await app.inject({ method: 'GET', url: '/v1/account/encryption/artifacts' });
            expect(response.statusCode, response.body).toBe(200);
            const page = ArtifactAccountEncryptionMigrationInventoryV1Schema.parse(response.json());
            expect(page).toMatchObject({ ownerAccountId: account.id, encryptionMode, nextCursor: null });
            return page.items;
        };
        try {
            expect(await inventory(fromMode)).toEqual([]);
            const preparedBeforeNotice = await build(null);
            const signInId = await inTx(tx => createAccountSignInInTx(tx, { accountId: account.id, kind: 'account' }));
            await publishAccountSignInNotice(account.id, signInId);

            const sourceInventory = await inventory(fromMode);
            expect(sourceInventory).toHaveLength(1);
            const [notice] = sourceInventory;

            const stale = await send(preparedBeforeNotice);
            expect(stale.statusCode, stale.body).toBe(400);
            expect(stale.json()).toEqual({ error: 'invalid-params', reason: 'migration_inventory_changed' });
            const incomplete = await send(await build(null));
            expect(incomplete.statusCode, incomplete.body).toBe(400);
            expect(incomplete.json()).toEqual({ error: 'invalid-params', reason: 'migration_inventory_changed' });
            expect(await inventory(fromMode)).toEqual(sourceInventory);

            const scope = { scope: { accountId: account.id, serverId: 'fixture-home' }, isCurrent: () => true };
            const directives = await buildAccountEncryptionMigrationStorageDirectives({
                ...await transition(), fromMode, toMode,
                sourceEncryption: fromMode === 'e2ee' ? encryption : null,
                targetEncryption: toMode === 'e2ee' ? encryption : null,
                scope, artifacts: sourceInventory, machines: [], todos: [], sessions: [], reviewCommentsInventory: { v: 1, items: [] },
                sessionOrganizationInventory: { version: 0, folders: [], tags: [], labels: [] },
                sessionSourceCredentials: fromMode === 'e2ee' ? credentials : { token: credentials.token },
                sessionTargetCredentials: toMode === 'e2ee' ? credentials : { token: credentials.token },
                readArtifactRecipients: async artifactId => {
                    const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}/access/recipients` });
                    expect(response.statusCode, response.body).toBe(200);
                    return ArtifactAccessRecipientCensusResponseV1Schema.parse(response.json());
                },
            });
            const converted = await send(await build(null, directives));
            expect(converted.statusCode, converted.body).toBe(200);
            const targetInventory = await inventory(toMode);
            expect(targetInventory).toHaveLength(1);
            const [targetNotice] = targetInventory;
            expect(targetNotice.id).toBe(notice.id);

            const encrypted = fromMode === 'e2ee' ? notice : targetNotice;
            const key = await encryption.decryptEncryptionKey(encrypted.dataEncryptionKey,
                { ...scope.scope, dataKeyPurpose: encrypted.dataKeyPurpose ?? 'artifact', workClass: 'interactive' });
            if (!key) throw new Error('Expected the notice key to open with the Account content key');
            const artifactEncryption = new ArtifactEncryption(key);
            // An encrypted header also names whom it was sealed for; the document itself has no such field.
            const header = openArtifactSealedHeaderV1(await artifactEncryption.decryptHeaderRaw(encrypted.header), encrypted.id)?.header;
            if (!header) throw new Error('Expected a notice header sealed for this very Artifact');
            const body = await artifactEncryption.decryptBody(encrypted.body);
            expect(readAccountNoticeArtifactV1({ header, body: body?.body })).toMatchObject({ signInId, source: { kind: 'host', topic: 'account_sign_in' } });
            const plain = fromMode === 'plain' ? notice : targetNotice;
            const readPlain = (value: string) => JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
            expect(readPlain(plain.header)).toEqual(readPlain(encodePlainArtifactStoredContent(header)));
            expect(readPlain(plain.body)).toEqual(readPlain(encodePlainArtifactStoredContent(body)));
        } finally { await app.close(); }
    });

    it('keeps Home-hosted deployment content out of Account encryption migration inventory', async () => {
        const serverId = await getOrCreateServerIdentityId();
        const reviewedRepository = {
            provider: { id: 'github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'example/live31', defaultBranch: 'main' }, protocol: 'https' as const,
        };
        for (const shape of ['notices', 'environment', 'both'] as const) {
            const { account, app, build, send, transition, credentials, encryption } = await fixture('e2ee', null);
            const api = app as unknown as AccountApi;
            registerAccountEncryptionRoutes(api);
            artifactsRoutes(api);
            registerDeploymentRoutes(api);
            const headers = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
            const inventory = async (encryptionMode: 'plain' | 'e2ee') => {
                const response = await app.inject({ method: 'GET', url: '/v1/account/encryption/artifacts', headers });
                expect(response.statusCode, response.body).toBe(200);
                const page = ArtifactAccountEncryptionMigrationInventoryV1Schema.parse(response.json());
                expect(page).toMatchObject({ ownerAccountId: account.id, encryptionMode, nextCursor: null });
                return page.items;
            };
            const makeDirectives = async (fromMode: 'plain' | 'e2ee', toMode: 'plain' | 'e2ee', artifacts: Awaited<ReturnType<typeof inventory>>) => {
                const targetEnrollment = toMode === 'e2ee' ? await createFirstAccountPqEnrollmentFromRecoverySecretV1({
                    homeId: await getOrCreateServerIdentityId(), accountId: account.id,
                    recoverySecret: Buffer.from(credentials.secret, 'base64url'), randomBytes: tweetnacl.randomBytes,
                }) : null;
                return buildAccountEncryptionMigrationStorageDirectives({ ...await transition(), fromMode, toMode,
                    sourceEncryption: fromMode === 'e2ee' ? encryption : null, targetEncryption: toMode === 'e2ee' ? encryption : null,
                    scope: { scope: { accountId: account.id, serverId }, isCurrent: () => true }, artifacts,
                    ...(targetEnrollment ? { targetRecipientHomeId: targetEnrollment.binding.homeId,
                        targetAccountRecipient: projectVerifiedOtherResourceRecipientV1(targetEnrollment.binding) } : {}),
                    machines: [], todos: [], sessions: [], reviewCommentsInventory: { v: 1, items: [] },
                    sessionOrganizationInventory: { version: 0, folders: [], tags: [], labels: [] },
                    sessionSourceCredentials: fromMode === 'e2ee' ? credentials : { token: credentials.token },
                    sessionTargetCredentials: toMode === 'e2ee' ? credentials : { token: credentials.token },
                    readArtifactRecipients: async artifactId => {
                        const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}/access/recipients`, headers });
                        expect(response.statusCode, response.body).toBe(200);
                        return ArtifactAccessRecipientCensusResponseV1Schema.parse(response.json());
                    },
                });
            };
            let environmentId: string | undefined;
            let environmentBefore: Awaited<ReturnType<typeof db.deploymentEnvironment.findUniqueOrThrow>> | undefined;
            let environmentArtifactBefore: Awaited<ReturnType<typeof db.artifact.findUniqueOrThrow>> | undefined;
            try {
                if (shape !== 'environment') {
                    for (let index = 0; index < 3; index += 1) {
                        const signInId = await inTx(tx => createAccountSignInInTx(tx, { accountId: account.id, kind: 'account' }));
                        await publishAccountSignInNotice(account.id, signInId);
                    }
                }
                if (shape !== 'notices') {
                    await db.account.update({ where: { id: account.id }, data: { plan: 'pro', planSource: 'manual' } });
                    const created = await app.inject({ method: 'POST', url: '/v1/deployments/environments', headers,
                        payload: { serverId, requestKey: crypto.randomUUID(), newProject: { name: 'Hosted Project', requestKey: crypto.randomUUID(),
                            owner: { kind: 'account', accountId: account.id }, repository: reviewedRepository }, controllerMachineId: null,
                            purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', name: 'Production',
                            definition: { from: 'repository', ref: 'main' } } });
                    expect(created.statusCode, created.body).toBe(200);
                    const parsed = DeploymentEnvironmentCreateResultV1Schema.parse(created.json());
                    if (!parsed.ok) throw new Error(created.body);
                    environmentId = parsed.environmentId;
                    const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
                    const telemetry = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environmentId}/telemetry`, headers,
                        payload: { serverId, environmentId, expectedRevision: environment.revision, hostedEvents: true } });
                    expect(telemetry.statusCode, telemetry.body).toBe(200);
                    environmentBefore = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
                    environmentArtifactBefore = await db.artifact.findUniqueOrThrow({ where: { id: environmentBefore.contentArtifactId } });
                }

                const sourceInventory = await inventory('e2ee');
                expect(sourceInventory).toHaveLength(shape === 'environment' ? 0 : 3);
                const off = await send(await build(null, await makeDirectives('e2ee', 'plain', sourceInventory)));
                expect(off.statusCode, off.body).toBe(200);
                const targetInventory = await inventory('plain');
                expect(targetInventory).toHaveLength(shape === 'environment' ? 0 : 3);
                if (targetInventory.length > 0) {
                    const notice = targetInventory[0]!;
                    const header = decodePlainArtifactStoredContent(notice.header);
                    const body = decodePlainArtifactStoredContent(notice.body);
                    expect(readAccountNoticeArtifactV1({ header, body: body?.body })).toBeTruthy();
                }
                const on = await send(await build(null, await makeDirectives('plain', 'e2ee', targetInventory)));
                expect(on.statusCode, on.body).toBe(200);
                if (environmentId && environmentBefore && environmentArtifactBefore) {
                    expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } })).toEqual(environmentBefore);
                    expect(await db.artifact.findUniqueOrThrow({ where: { id: environmentArtifactBefore.id } })).toEqual(environmentArtifactBefore);
                    const read = await app.inject({ method: 'GET', url: `/v1/deployments/environments?serverId=${serverId}&environmentIds=${environmentId}&includeArtifacts=true`, headers });
                    expect(read.statusCode, read.body).toBe(200);
                    expect(read.json()).toMatchObject({ ok: true, items: [{ id: environmentId }] });
                }
            } finally { await app.close(); }
        }
    });

    it('keeps Home-hosted target links and receipts out of every encryption transition', async () => {
        const serverId = await getOrCreateServerIdentityId();
        const reviewedRepository = {
            provider: { id: 'github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'example/live31', defaultBranch: 'main' }, protocol: 'https' as const,
        };
        const { account, app, build, send, transition, credentials, encryption } = await fixture('e2ee', null);
        const api = app as unknown as AccountApi;
        registerAccountEncryptionRoutes(api);
        artifactsRoutes(api);
        registerDeploymentRoutes(api);
        const headers = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
        const inventory = async (encryptionMode: 'plain' | 'e2ee') => {
            const response = await app.inject({ method: 'GET', url: '/v1/account/encryption/artifacts', headers });
            expect(response.statusCode, response.body).toBe(200);
            const page = ArtifactAccountEncryptionMigrationInventoryV1Schema.parse(response.json());
            expect(page).toMatchObject({ ownerAccountId: account.id, encryptionMode, nextCursor: null });
            return page.items;
        };
        const makeDirectives = async (fromMode: 'plain' | 'e2ee', toMode: 'plain' | 'e2ee', artifacts: Awaited<ReturnType<typeof inventory>>,
            machines: readonly AccountEncryptionMigrationMachineRow[] = []) => {
            const targetEnrollment = toMode === 'e2ee' ? await createFirstAccountPqEnrollmentFromRecoverySecretV1({
                homeId: await getOrCreateServerIdentityId(), accountId: account.id,
                recoverySecret: Buffer.from(credentials.secret, 'base64url'), randomBytes: tweetnacl.randomBytes,
            }) : null;
            return buildAccountEncryptionMigrationStorageDirectives({ ...await transition(), fromMode, toMode,
                sourceEncryption: fromMode === 'e2ee' ? encryption : null, targetEncryption: toMode === 'e2ee' ? encryption : null,
                scope: { scope: { accountId: account.id, serverId }, isCurrent: () => true }, artifacts,
                ...(targetEnrollment ? { targetRecipientHomeId: targetEnrollment.binding.homeId,
                    targetAccountRecipient: projectVerifiedOtherResourceRecipientV1(targetEnrollment.binding) } : {}),
                machines, todos: [], sessions: [], reviewCommentsInventory: { v: 1, items: [] },
                sessionOrganizationInventory: { version: 0, folders: [], tags: [], labels: [] },
                sessionSourceCredentials: fromMode === 'e2ee' ? credentials : { token: credentials.token },
                sessionTargetCredentials: toMode === 'e2ee' ? credentials : { token: credentials.token },
                readArtifactRecipients: async artifactId => {
                    const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}/access/recipients`, headers });
                    expect(response.statusCode, response.body).toBe(200);
                    return ArtifactAccessRecipientCensusResponseV1Schema.parse(response.json());
                },
            });
        };
        let environmentId = '';
        let environmentRevision = 0;
        let linkId = '';
        try {
            await db.account.update({ where: { id: account.id }, data: { plan: 'pro', planSource: 'manual' } });
            const created = await app.inject({ method: 'POST', url: '/v1/deployments/environments', headers,
                payload: { serverId, requestKey: crypto.randomUUID(), newProject: { name: 'Hosted Project', requestKey: crypto.randomUUID(),
                    owner: { kind: 'account', accountId: account.id }, repository: reviewedRepository }, controllerMachineId: null,
                    purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', name: 'Production',
                    definition: { from: 'repository', ref: 'main' } } });
            expect(created.statusCode, created.body).toBe(200);
            const parsed = DeploymentEnvironmentCreateResultV1Schema.parse(created.json());
            if (!parsed.ok) throw new Error(created.body);
            environmentId = parsed.environmentId;
            const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
            environmentRevision = environment.revision;
            const hosted = await inTx(async tx => {
                const targetContent = await createHostedDeploymentStoredContentInTx(tx, account.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
                    { nativeOrigin: { projectName: 'Hosted Project', dockerEndpoint: 'unix:///var/run/docker.sock', workingDirectory: '/tmp' } },
                    'Production target', environmentId);
                const link = await tx.deploymentTargetLink.create({ data: { environmentId, role: 'runtime', sourceKind: 'host',
                    hostTargetId: 'home', targetKind: 'ownServer', state: 'configured', createdByAccountId: account.id, ...targetContent } });
                const receiptContent = await createHostedDeploymentStoredContentInTx(tx, account.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
                    createDeploymentReceiptDetailV1().content, 'Production receipt', environmentId);
                const receipt = await tx.deployment.create({ data: { environmentId, targetLinkId: link.id, operation: 'deploy', state: 'succeeded',
                    requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(), requestedByAccountId: account.id,
                    settledAt: new Date(), ...receiptContent } });
                return { link, receipt };
            });
            linkId = hosted.link.id;
            const environmentArtifactId = environment.contentArtifactId;
            const targetArtifactId = hosted.link.contentArtifactId;
            const receiptArtifactId = hosted.receipt.contentArtifactId;
            if (!environmentArtifactId || !targetArtifactId || !receiptArtifactId) throw new Error('Hosted deployment content is incomplete');

            const machineId = crypto.randomUUID();
            const machineKey = tweetnacl.randomBytes(32);
            await encryption.initializeMachines(new Map([[machineId, machineKey]]));
            const machineCipher = encryption.getMachineEncryption(machineId);
            if (!machineCipher) throw new Error('Machine encryption was not initialized');
            const machineMetadata = { host: 'switchoff', platform: 'linux', happyCliVersion: 'test', homeDir: '/tmp', happyHomeDir: '/tmp/.happier' };
            const machineEnvelope = encodeBase64(await encryption.encryptEncryptionKey(machineKey, { suite: 'legacy', purpose: 'machine' }));
            const machine = await db.machine.create({ data: { id: machineId, accountId: account.id,
                metadata: await machineCipher.encryptMetadata(machineMetadata), installationId: crypto.randomUUID(),
                installationMlDsa65PublicKey: new Uint8Array(32).fill(7), dataEncryptionKey: decodeBase64(machineEnvelope) } });
            const encryptedMachineRows: readonly AccountEncryptionMigrationMachineRow[] = [{ id: machine.id, metadata: machine.metadata,
                metadataVersion: machine.metadataVersion, daemonState: machine.daemonState, daemonStateVersion: machine.daemonStateVersion,
                dataEncryptionKey: machineEnvelope }];

            const sourceInventory = await inventory('e2ee');
            expect(sourceInventory).toEqual([]);
            const offRequest = await build(null, await makeDirectives('e2ee', 'plain', sourceInventory, encryptedMachineRows));
            expect((await send(offRequest)).statusCode).toBe(200);
            expect(await inventory('plain')).toEqual([]);
            const replayBeforeAssignment = await send(offRequest);
            expect(replayBeforeAssignment.statusCode, replayBeforeAssignment.body).toBe(200);
            const readOff = await app.inject({ method: 'GET', url: `/v1/deployments/environments/${environmentId}?serverId=${serverId}&includeArtifacts=true`, headers });
            expect(readOff.statusCode, readOff.body).toBe(200);
            expect(readOff.json()).toMatchObject({ ok: true, environment: { id: environmentId }, targetLinks: [{ id: linkId }] });
            const assigned = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environmentId}/controller`, headers,
                payload: { environmentId, serverId, expectedRevision: environmentRevision, controllerMachineId: machine.id } });
            expect(assigned.statusCode, assigned.body).toBe(200);
            const replayAfterAssignment = await send(offRequest);
            expect(replayAfterAssignment.statusCode, replayAfterAssignment.body).toBe(200);

            expect(await inventory('plain')).toHaveLength(3);
            const plainMachine = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
            const plainMachineRows: readonly AccountEncryptionMigrationMachineRow[] = [{ id: plainMachine.id, metadata: plainMachine.metadata,
                metadataVersion: plainMachine.metadataVersion, daemonState: plainMachine.daemonState, daemonStateVersion: plainMachine.daemonStateVersion,
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }];
            const onRequest = await build(null, await makeDirectives('plain', 'e2ee', await inventory('plain'), plainMachineRows));
            expect((await send(onRequest)).statusCode).toBe(200);
            expect(await inventory('e2ee')).toHaveLength(3);
            for (const artifactId of [environmentArtifactId, targetArtifactId, receiptArtifactId]) {
                const readArtifact = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}`, headers });
                expect(readArtifact.statusCode, readArtifact.body).toBe(200);
                expect(readArtifact.json()).toMatchObject({ id: artifactId });
            }
        } finally { await app.close(); }
    });
});
