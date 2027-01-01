import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    AccountEncryptionMigrateSuccessResponseSchema,
    type AccountEncryptionMigrateUnsignedRequest,
} from '@happier-dev/protocol/account/encryptionMigrate';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { BotTemplateReleaseV1Schema, projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import {
    createMachineDataEncryptionKeyV1,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol/machines/machineStoredContent';
import { deriveSessionCreationTagV1, PRESENT_USER_SESSION_CREATION_NAMESPACE } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { sealSessionRequesterBootstrapRpcRequestV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionPendingTemplateOnboardingResponseV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import {
    createPlainSessionOwnerMetadataEnvelopeV1,
    encodeSessionOwnerMetadataEnvelopeV1,
    sealSessionOwnerMetadataEnvelopeV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SESSION_SHARED_METADATA_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { installationRecipientFixture, installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { encrypt } from '../../../../../../cli/src/api/encryption';

import { registerAccountEncryptionMigrateRoutes } from '@/app/api/routes/account/registerAccountEncryptionMigrateRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createAccountSignInInTx } from '@/app/auth/accountSignIns';
import { auth } from '@/app/auth/auth';
import { deriveAccountEncryptionMigrationKeyFingerprints } from '@/app/encryption/accountEncryptionTransition';
import { serializeMachineKeyBasis } from '@/app/machines/machineSerialization';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountPqMigrationRecipient, signAccountPqModeConversion } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { sessionPendingRoutes } from './pendingRoutes';

describe('Account mode conversion with a waiting first message', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-prepared-first-account-mode-',
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none',
                HAPPIER_PUBLIC_SERVER_URL: 'https://migration.example.test',
            },
        });
    }, 480_000);
    afterAll(async () => { await harness?.close(); });

    it.each([
        { fromMode: 'e2ee', toMode: 'plain', marker: 19 },
        { fromMode: 'plain', toMode: 'e2ee', marker: 23 },
    ] as const)('converts $fromMode to $toMode while preserving the admitted first message', async ({ fromMode, toMode, marker }) => {
        const owner = await createAccountPqMigrationRecipient(fromMode, marker);
        const homeId = await getOrCreateServerIdentityId();
        const installationId = randomUUID();
        const installation = installationKeyPairFixture();
        const contentRoot = deriveAccountContentRootV2(owner.recoverySecret);
        const machineKey = createMachineDataEncryptionKeyV1({ contentRoot, randomBytes });
        const machineMetadata = {
            host: 'fixture', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier',
        };
        const machineContent = {
            plain: { metadata: encodePlainMachineStoredContent(machineMetadata), dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER },
            e2ee: {
                metadata: encodeBase64(encrypt(machineKey.encryptionKey, machineKey.encryptionVariant, machineMetadata)),
                dataEncryptionKey: encodeBase64(machineKey.dataEncryptionKey),
            },
        };
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, installationId, active: false,
            installationMlDsa65PublicKey: new Uint8Array(installation.publicKey),
            installationXWingPublicKey: installationXWingPublicKeyFixture(installation.publicKey),
            metadata: machineContent[fromMode].metadata,
            dataEncryptionKey: new Uint8Array(decodeBase64(machineContent[fromMode].dataEncryptionKey)),
        } });
        const ownerMetadata = { v: 1 } as const;
        const ownerEnvelopes = {
            plain: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata),
            e2ee: sealSessionOwnerMetadataEnvelopeV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                ownerMetadata, material: { type: 'legacy', secret: owner.recoverySecret, contentRoot }, randomBytes,
            }),
        };
        const release = BotTemplateReleaseV1Schema.parse({
            v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: {
                v: 1, identity: { name: 'Build helper', description: 'Read the build output' },
                startsAs: {
                    preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'build-preset', name: 'Build',
                        createdAt: 1, updatedAt: 1 }),
                    role: { name: 'Build', instructions: roleInstructionsFromTextV1('Read build output.'),
                        runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true },
                    skills: [],
                },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] },
            },
        });
        const edition = { v: 1, state: 'released', release } as const;
        const header = projectBotTemplateArtifactHeaderV1(edition);
        const body = { body: JSON.stringify(edition) };
        const artifactKey = randomBytes(32);
        const { encryptedDataKey } = await sealAccountRecipientDataKey({
            purpose: 'artifact', dataKey: artifactKey, randomBytes,
            recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(owner.enrollment.binding) },
        });
        const artifactContent = {
            plain: { dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent(body) },
            e2ee: { dataEncryptionKey: encryptedDataKey, header: encodeBase64(encrypt(artifactKey, 'dataKey', header)),
                body: encodeBase64(encrypt(artifactKey, 'dataKey', body)) },
        };
        const initialArtifact = artifactContent[fromMode];
        const artifact = await db.artifact.create({ data: {
            id: randomUUID(), accountId: owner.id, kind: deriveArtifactStoredKindV1({ kind: 'bot_template.v1' }),
            dataEncryptionKey: Buffer.from(initialArtifact.dataEncryptionKey, 'base64'),
            header: Buffer.from(initialArtifact.header, 'base64'), body: Buffer.from(initialArtifact.body, 'base64'),
            headerVersion: 1, bodyVersion: 1, bodyWrittenBy: owner.id,
        } });
        const readArtifactRevision = () => db.artifact.findUniqueOrThrow({ where: { id: artifact.id },
            select: { headerVersion: true, bodyVersion: true } });

        const creationKey = randomUUID();
        const sessionId = randomUUID();
        const sessionKey = randomBytes(32);
        const sharedMetadata = { v: SESSION_SHARED_METADATA_VERSION_V1 };
        const metadata = fromMode === 'plain' ? JSON.stringify(sharedMetadata)
            : encodeBase64(encrypt(sessionKey, 'dataKey', sharedMetadata));
        const session = await db.session.create({ data: {
            id: sessionId, accountId: owner.id, encryptionMode: fromMode,
            tag: deriveSessionCreationTagV1({ callerCreationNamespace: PRESENT_USER_SESSION_CREATION_NAMESPACE, creationKey }),
            metadata, metadataLayoutVersion: 1,
            ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(ownerEnvelopes[fromMode]),
            active: false, currentStorageState: 'hosted',
            runtimeMachineTarget: { homeId, accountId: owner.id, sessionId, machineId: machine.id, installationId },
        } });
        await db.accessKey.create({ data: { accountId: owner.id, sessionId, machineId: machine.id, data: 'opaque' } });
        // Conversion requires an unbound Account sign-in. Its Notice is outside this fixture's inventory.
        const signInId = await inTx(tx => createAccountSignInInTx(tx, { accountId: owner.id, kind: 'account', notify: false }));
        const token = await auth.createToken(owner.id, undefined, {
            signIn: { existing: signInId }, kind: 'account', authority: 'present_user',
        });
        const localId = buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: session.tag });
        const spawnInput = SessionSpawnNewInputV2Schema.parse({
            creationKey, executionTarget: { serverId: homeId, machineId: machine.id }, directory: { kind: 'managed' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        });
        const { requesterBootstrap } = sealSessionRequesterBootstrapRpcRequestV1({
            request: { kind: 'requester_session_bootstrap_v1', input: spawnInput, requesterBootstrap: {
                v: 1, disposition: 'ordinary_requester', credentials: { token }, sessionId, sessionCreationDisposition: 'created',
            } },
            installationId, ...installationRecipientFixture(installation, installationId), randomBytes,
        });
        const firstTurn = { role: 'user', content: { type: 'text', text: 'Start with the exact text that was held.' } };
        const content = fromMode === 'plain' ? { t: 'plain', v: firstTurn } as const
            : { t: 'encrypted', c: encodeBase64(encrypt(sessionKey, 'dataKey', firstTurn)) } as const;

        await withAuthenticatedTestApp(async app => {
            registerAccountEncryptionMigrateRoutes(app);
            await sessionPendingRoutes(app);
        }, async app => {
            const headers = { authorization: `Bearer ${token}`, ...currentAccountStoredContentCompatibilityHeaders };
            const pendingPath = `/v2/sessions/${sessionId}/pending`;
            const enqueued = await app.inject({
                method: 'POST', url: `${pendingPath}/template-onboarding`, headers,
                payload: { request: { v: 1, sessionId, localId, targetMachineId: machine.id, preparedFirstMessage: true,
                    requesterBootstrap, content, requestedAction: { v: 1, kind: 'send_now' } } },
            });
            expect(enqueued.statusCode, enqueued.body).toBe(200);
            expect(SessionPendingTemplateOnboardingResponseV1Schema.parse(enqueued.json())).toEqual({
                v: 1, result: { status: 'accepted', localId }, waiting: { machineId: machine.id },
            });
            const readReceipt = () => app.inject({
                method: 'GET', url: `${pendingPath}?activationRequestId=${encodeURIComponent(localId)}`, headers,
            });
            const waiting = await readReceipt();
            expect(waiting.statusCode, waiting.body).toBe(200);
            expect(waiting.json()).toMatchObject({
                preparedFirstInput: true, waiting: { machineId: machine.id }, pending: [{ localId, content }],
            });

            const current = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
            const { signingKeyFingerprint, contentKeyFingerprint } = deriveAccountEncryptionMigrationKeyFingerprints(current);
            const unsigned = {
                toMode, expectedAccountVersion: current.seq, expectedSettingsVersion: current.settingsVersion,
                expectedSigningKeyFingerprint: signingKeyFingerprint, expectedContentKeyFingerprint: contentKeyFingerprint,
                settingsContent: null, connectedServices: { action: 'assert_empty' }, automations: { action: 'assert_empty' },
                todos: { action: 'assert_empty' }, reviewComments: { action: 'assert_empty' },
                artifacts: { action: 'migrate', items: [{
                    artifactId: artifact.id, expectedHeaderVersion: 1, expectedBodyVersion: 1,
                    expectedDataEncryptionKey: initialArtifact.dataEncryptionKey,
                    ...artifactContent[toMode], blobs: [], revisions: [], recipientKeyEnvelopes: [],
                }] },
                sessionOrganization: { action: 'assert_empty' }, pets: { action: 'assert_empty' },
                machines: { action: 'migrate', items: [{
                    machineId: machine.id, expectedDataEncryptionKey: serializeMachineKeyBasis(machine).dataEncryptionKey,
                    expectedMetadataVersion: machine.metadataVersion, expectedDaemonStateVersion: machine.daemonStateVersion,
                    ...machineContent[toMode], daemonState: null, contentPublicKeyFingerprint: null,
                }] },
                sessions: { action: 'migrate', items: [{
                    sessionId, expectedMetadataLayoutVersion: 1, expectedOwnerMetadata: ownerEnvelopes[fromMode],
                    ownerMetadata: ownerEnvelopes[toMode],
                }] },
            } satisfies AccountEncryptionMigrateUnsignedRequest;
            const migrated = await app.inject({
                method: 'POST', url: '/v1/account/encryption/migrate', headers,
                payload: toMode === 'plain' ? unsigned : await signAccountPqModeConversion(unsigned, owner),
            });
            expect(migrated.statusCode, migrated.body).toBe(200);
            expect(AccountEncryptionMigrateSuccessResponseSchema.parse(migrated.json())).toMatchObject({ success: true, mode: toMode });
            expect(await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { encryptionMode: true } }))
                .toEqual({ encryptionMode: toMode });
            expect(await readArtifactRevision()).toEqual({ headerVersion: 2, bodyVersion: 1 });
            const afterSwitch = await readReceipt();
            expect(afterSwitch.statusCode, afterSwitch.body).toBe(200);
            expect(afterSwitch.json()).toEqual({
                preparedFirstInput: true, preparedFirstResendRequired: 'account_encryption_changed', pending: [],
            });
            const stored = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
            expect(stored).toMatchObject({ status: 'discarded', content, authorAccountId: owner.id, requesterBootstrap: null });
            const withdrawn = await app.inject({
                method: 'POST', url: `${pendingPath}/${encodeURIComponent(localId)}/withdraw`, headers, payload: {},
            });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect(withdrawn.json()).toMatchObject({ ok: true, outcome: 'removed' });
            expect(await readArtifactRevision()).toEqual({ headerVersion: 2, bodyVersion: 1 });
            const released = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
            expect(released).toMatchObject({ active: false, pendingActivationRequestId: null, pendingCount: 0 });
        }, { authentication: 'real' });
    });
});
