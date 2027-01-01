import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import nacl from 'tweetnacl';
import {
    ArtifactAccessRecipientCensusResponseV1Schema,
    ArtifactJsonCreateHttpInputV1Schema,
    ArtifactRecipientKeyEnvelopeCommitResponseV1Schema,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import {
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

describe('deployment candidate receipt E2EE ProjectSource.audience key envelopes', () => {
    const serverId = `srv_${'e'.repeat(32)}`;
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'happier-candidate-receipt-audience-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    async function sealArtifactKey(accountId: string, dataKey: Uint8Array) {
        const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId);
        if (!recipient) throw new Error('Expected an enrolled Artifact recipient');
        return await sealAccountRecipientDataKey({
            recipient: { kind: 'other', recipient: recipient.recipient }, purpose: 'artifact', dataKey, randomBytes: nacl.randomBytes,
        });
    }

    const createE2eeArtifactInput = async (id: string, kind: string, ownerAccountId: string) => {
        const dataKey = nacl.randomBytes(32);
        const ownerEnvelope = await sealArtifactKey(ownerAccountId, dataKey);
        const body = ArtifactJsonCreateHttpInputV1Schema.parse({
            id,
            kind,
            header: privacyKit.encodeBase64(nacl.randomBytes(48)),
            body: privacyKit.encodeBase64(nacl.randomBytes(48)),
            dataEncryptionKey: ownerEnvelope.encryptedDataKey,
            expectedOwnerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
        });
        const storedBytes = {
            header: privacyKit.decodeBase64(body.header),
            body: privacyKit.decodeBase64(body.body),
            dataEncryptionKey: privacyKit.decodeBase64(body.dataEncryptionKey),
        };
        return { body, dataKey, storedBytes };
    };

    it('seals E2EE receipt key envelopes for pre-granted ProjectSource.audience members without creating persistent ArtifactGrant rows', async () => {
        const owner = await createRotatedE2eeAccount();
        const preGrantedGuest = await createRotatedE2eeAccount();
        const unrelatedAccount = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        await db.userRelationship.createMany({
            data: [
                { fromUserId: owner.accountId, toUserId: preGrantedGuest.accountId, status: 'friend' },
                { fromUserId: preGrantedGuest.accountId, toUserId: owner.accountId, status: 'friend' },
            ],
        });

        const installationKey = installationKeyPairFixture();
        const machineId = randomUUID();
        const installationId = randomUUID();
        await db.machine.create({
            data: {
                id: machineId,
                accountId: owner.accountId,
                installationId,
                installationMlDsa65PublicKey: new Uint8Array(installationKey.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: 'Deploy carrier',
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/tmp',
                    happyHomeDir: '/tmp/happier',
                }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            },
        });

        const sourceResult = await inTx(tx => createProjectSourceInTx(tx, owner.accountId, {
            serverId,
            requestKey: randomUUID(),
            name: 'Pre-granted E2EE project',
            owner: { kind: 'account', accountId: owner.accountId },
            audience: [{ principal: { kind: 'account', accountId: preGrantedGuest.accountId }, level: 'view' }],
        }));
        if (!sourceResult.ok) throw new Error(sourceResult.error);

        const envArtifact = await createE2eeArtifactInput(randomUUID(), DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, owner.accountId);
        await db.artifact.create({
            data: { ...envArtifact.storedBytes, id: envArtifact.body.id, accountId: owner.accountId, kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 },
        });
        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceResult.source.id,
                createdByAccountId: owner.accountId,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                controllerMachineId: machineId,
                contentArtifactId: envArtifact.body.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const linkArtifact = await createE2eeArtifactInput(randomUUID(), DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, owner.accountId);
        await db.artifact.create({
            data: { ...linkArtifact.storedBytes, id: linkArtifact.body.id, accountId: owner.accountId, kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                createdByAccountId: owner.accountId,
                role: 'runtime',
                state: 'configured',
                sourceKind: 'host',
                targetKind: 'ownServer',
                hostTargetId: 'own-server',
                contentArtifactId: linkArtifact.body.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });

        const target = { kind: 'machine' as const, machineId };
        const requestId = randomUUID();
        const deployInput = { serverId, environmentId: environment.id, targetLinkId: link.id, requestKey: randomUUID() };
        const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: deployInput });
        const authorization = await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId: serverId,
            accountId: owner.accountId,
            authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
            actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
            requestId,
            target,
            machineId,
            environmentId: environment.id,
            requestEnvelopeDigest,
        }, { input: deployInput });
        const candidate = authorization.binding.deploymentCandidatePublication!;
        expect(candidate).toBeDefined();

        const receiptInput = await createE2eeArtifactInput(
            candidate.contentArtifactId,
            DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
            owner.accountId,
        );
        const guestToken = await auth.createToken(preGrantedGuest.accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const carrierRequest = (method: 'GET' | 'POST' | 'PUT', path: string, body?: object) =>
                app.inject({
                    method,
                    url: path,
                    ...(body === undefined ? {} : { payload: body }),
                    headers: {
                        ...currentAccountStoredContentCompatibilityHeaders,
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token,
                            effectActionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
                            target,
                            requestId: authorization.binding.requestId,
                            installationId,
                            method,
                            path,
                            body,
                            privateKey: installationKey.secretKey,
                        }),
                    },
                });

            // 1. Create candidate receipt Artifact before tx.deployment exists.
            const createRes = await carrierRequest('POST', '/v1/artifacts', receiptInput.body);
            expect(createRes.statusCode, createRes.body).toBe(200);

            // 2. Recipient census MUST include the pre-granted ProjectSource.audience E2EE guest.
            const censusRes = await carrierRequest('GET', `/v1/artifacts/${candidate.contentArtifactId}/access/recipients`);
            expect(censusRes.statusCode).toBe(200);
            const census = ArtifactAccessRecipientCensusResponseV1Schema.parse(censusRes.json());
            expect(census.recipients).toContainEqual(expect.objectContaining({
                recipientAccountId: preGrantedGuest.accountId,
                contentKey: expect.objectContaining({ status: 'available' }),
            }));
            expect(census.recipients.map(r => r.recipientAccountId)).not.toContain(unrelatedAccount.id);

            // 3. Commit sealed KeyEnvelope for pre-granted guest before tx.deployment exists.
            const envelopeBody = {
                artifactId: candidate.contentArtifactId,
                expectedDataEncryptionKey: receiptInput.body.dataEncryptionKey,
                recipientKeyEnvelopes: [await sealArtifactKey(preGrantedGuest.accountId, receiptInput.dataKey)],
            };
            const commitRes = await carrierRequest('POST', `/v1/artifacts/${candidate.contentArtifactId}/access/key-envelopes`, envelopeBody);
            expect(commitRes.statusCode).toBe(200);
            const committed = ArtifactRecipientKeyEnvelopeCommitResponseV1Schema.parse(commitRes.json());
            expect(committed.appliedRecipientAccountIds).toEqual([preGrantedGuest.accountId]);
            expect(committed.skippedRecipientAccountIds).toEqual([]);

            // Idempotent retry must still pass containment.
            const retryRes = await carrierRequest('POST', `/v1/artifacts/${candidate.contentArtifactId}/access/key-envelopes`, envelopeBody);
            expect(retryRes.statusCode).toBe(200);

            // 3b. Stage candidate receipt content update (POST /v1/artifacts/:id) after key-envelopes and BEFORE tx.deployment exists.
            const updateBody = {
                header: privacyKit.encodeBase64(nacl.randomBytes(48)),
                expectedHeaderVersion: 1,
                body: privacyKit.encodeBase64(nacl.randomBytes(48)),
                expectedBodyVersion: 1,
            };
            const updateRes = await carrierRequest('POST', `/v1/artifacts/${candidate.contentArtifactId}`, updateBody);
            expect(updateRes.statusCode).toBe(200);
            expect(updateRes.json()).toEqual({ success: true, headerVersion: 2, bodyVersion: 2 });

            // 3c. Idempotent POST /v1/artifacts retry with the same candidate ID after key-envelopes and BEFORE tx.deployment exists.
            const idempotentCreateRes = await carrierRequest('POST', '/v1/artifacts', receiptInput.body);
            expect(idempotentCreateRes.statusCode).toBe(200);

            // 4. Confirm zero persistent ArtifactGrant row was created for preGrantedGuest.
            const persistentGrants = await db.artifactGrant.findMany({
                where: { artifactId: candidate.contentArtifactId, accountId: preGrantedGuest.accountId },
            });
            expect(persistentGrants).toHaveLength(0);

            // 5. Commit tx.deployment referencing the candidate receipt Artifact.
            await db.deployment.create({
                data: {
                    environmentId: environment.id,
                    targetLinkId: link.id,
                    operation: 'deploy',
                    state: 'succeeded',
                    requestKey: deployInput.requestKey,
                    actionOperationId: randomUUID(),
                    requestedByAccountId: owner.accountId,
                    contentArtifactId: candidate.contentArtifactId,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });

            // 6. Pre-granted guest reads exact receipt artifact and batch read cleanly (200, not 409).
            const guestGet = await app.inject({
                method: 'GET',
                url: `/v1/artifacts/${candidate.contentArtifactId}`,
                headers: {
                    ...currentAccountStoredContentCompatibilityHeaders,
                    authorization: `Bearer ${guestToken}`,
                },
            });
            expect(guestGet.statusCode).toBe(200);

            const guestBatchRead = await app.inject({
                method: 'POST',
                url: '/v1/artifacts/read',
                payload: { artifactIds: [candidate.contentArtifactId] },
                headers: {
                    ...currentAccountStoredContentCompatibilityHeaders,
                    authorization: `Bearer ${guestToken}`,
                },
            });
            expect(guestBatchRead.statusCode).toBe(200);
            expect(guestBatchRead.json().items).toContainEqual(expect.objectContaining({
                artifactId: candidate.contentArtifactId,
                ok: true,
            }));

            // 7. Removing guest from ProjectSource.audience immediately revokes inherited content access.
            const revokeResult = await inTx(tx => updateProjectSourceInTx(tx, owner.accountId, {
                serverId,
                sourceId: sourceResult.source.id,
                expectedRevision: sourceResult.source.revision,
                patch: { audience: [] },
            }));
            if (!revokeResult.ok) throw new Error(revokeResult.error);

            const revokedGet = await app.inject({
                method: 'GET',
                url: `/v1/artifacts/${candidate.contentArtifactId}`,
                headers: {
                    ...currentAccountStoredContentCompatibilityHeaders,
                    authorization: `Bearer ${guestToken}`,
                },
            });
            expect(revokedGet.statusCode).toBe(404);
        }, { authentication: 'real' });
    });

    it('excludes ungranted Group Guests (fullReceiptHistory: false) from candidate receipt recipients and key envelopes, and admits them only when granted on the candidate link', async () => {
        const owner = await createRotatedE2eeAccount();
        const groupMember = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const groupGuest = await createRotatedE2eeAccount();

        const team = await db.team.create({ data: { name: 'Guest Boundary Team' } });
        const [memberMembership, guestMembership] = await Promise.all([
            db.teamMembership.create({ data: { teamId: team.id, accountId: groupMember.id, role: 'member' } }),
            db.teamMembership.create({ data: { teamId: team.id, accountId: groupGuest.accountId, role: 'guest' } }),
            db.teamMembership.create({ data: { teamId: team.id, accountId: owner.accountId, role: 'owner' } }),
        ]);
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Deploy Viewers' } });
        await db.teamGroupMembership.createMany({
            data: [
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: memberMembership.id },
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: guestMembership.id },
            ],
        });

        const installationKey = installationKeyPairFixture();
        const machineId = randomUUID();
        const installationId = randomUUID();
        await db.machine.create({
            data: {
                id: machineId,
                accountId: owner.accountId,
                installationId,
                installationMlDsa65PublicKey: new Uint8Array(installationKey.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: 'Deploy carrier',
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/tmp',
                    happyHomeDir: '/tmp/happier',
                }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            },
        });

        const sourceResult = await inTx(tx => createProjectSourceInTx(tx, owner.accountId, {
            serverId,
            requestKey: randomUUID(),
            name: 'Group Guest E2EE project',
            owner: { kind: 'account', accountId: owner.accountId },
            audience: [{ principal: { kind: 'group', teamId: team.id, groupId: group.id }, level: 'view' }],
        }));
        if (!sourceResult.ok) throw new Error(sourceResult.error);

        const envArtifact = await createE2eeArtifactInput(randomUUID(), DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, owner.accountId);
        await db.artifact.create({
            data: { ...envArtifact.storedBytes, id: envArtifact.body.id, accountId: owner.accountId, kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 },
        });
        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceResult.source.id,
                createdByAccountId: owner.accountId,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                controllerMachineId: machineId,
                contentArtifactId: envArtifact.body.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const linkArtifact = await createE2eeArtifactInput(randomUUID(), DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, owner.accountId);
        await db.artifact.create({
            data: { ...linkArtifact.storedBytes, id: linkArtifact.body.id, accountId: owner.accountId, kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                createdByAccountId: owner.accountId,
                role: 'runtime',
                state: 'configured',
                sourceKind: 'host',
                targetKind: 'ownServer',
                hostTargetId: 'own-server',
                contentArtifactId: linkArtifact.body.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });

        const target = { kind: 'machine' as const, machineId };
        const requestId = randomUUID();
        const deployInput = { serverId, environmentId: environment.id, targetLinkId: link.id, requestKey: randomUUID() };
        const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: deployInput });
        const authorization = await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId: serverId,
            accountId: owner.accountId,
            authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
            actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
            requestId,
            target,
            machineId,
            environmentId: environment.id,
            requestEnvelopeDigest,
        }, { input: deployInput });
        const candidate = authorization.binding.deploymentCandidatePublication!;
        expect(candidate).toBeDefined();

        const receiptInput = await createE2eeArtifactInput(
            candidate.contentArtifactId,
            DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
            owner.accountId,
        );

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const carrierRequest = (method: 'GET' | 'POST' | 'PUT', path: string, body?: object) =>
                app.inject({
                    method,
                    url: path,
                    ...(body === undefined ? {} : { payload: body }),
                    headers: {
                        ...currentAccountStoredContentCompatibilityHeaders,
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token,
                            effectActionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
                            target,
                            requestId: authorization.binding.requestId,
                            installationId,
                            method,
                            path,
                            body,
                            privateKey: installationKey.secretKey,
                        }),
                    },
                });

            const createRes = await carrierRequest('POST', '/v1/artifacts', receiptInput.body);
            expect(createRes.statusCode, createRes.body).toBe(200);

            // Group member (fullReceiptHistory: true) is included; ungranted Group Guest (fullReceiptHistory: false) is excluded.
            const censusBeforeGrant = await carrierRequest('GET', `/v1/artifacts/${candidate.contentArtifactId}/access/recipients`);
            expect(censusBeforeGrant.statusCode).toBe(200);
            const recipientIdsBefore = ArtifactAccessRecipientCensusResponseV1Schema.parse(censusBeforeGrant.json())
                .recipients.map(r => r.recipientAccountId);
            expect(recipientIdsBefore).toContain(groupMember.id);
            expect(recipientIdsBefore).not.toContain(groupGuest.accountId);

            // Attempting to commit a KeyEnvelope for the ungranted Group Guest must be skipped.
            const guestEnvelopeBody = {
                artifactId: candidate.contentArtifactId,
                expectedDataEncryptionKey: receiptInput.body.dataEncryptionKey,
                recipientKeyEnvelopes: [await sealArtifactKey(groupGuest.accountId, receiptInput.dataKey)],
            };
            const skippedCommit = await carrierRequest('POST', `/v1/artifacts/${candidate.contentArtifactId}/access/key-envelopes`, guestEnvelopeBody);
            expect(skippedCommit.statusCode).toBe(200);
            expect(ArtifactRecipientKeyEnvelopeCommitResponseV1Schema.parse(skippedCommit.json())).toEqual({
                appliedRecipientAccountIds: [],
                skippedRecipientAccountIds: [groupGuest.accountId],
            });
            expect(await db.artifactKeyEnvelope.findUnique({
                where: { artifactId_recipientAccountId: { artifactId: candidate.contentArtifactId, recipientAccountId: groupGuest.accountId } },
            })).toBeNull();

            // Once granted on the candidate's targetLinkId, the Group Guest is admitted for this link's candidate receipt.
            await db.artifactGrant.create({
                data: {
                    artifactId: linkArtifact.body.id,
                    principalKind: 'account',
                    accountId: groupGuest.accountId,
                    accessLevel: 'view',
                    createdByAccountId: owner.accountId,
                },
            });

            const censusAfterGrant = await carrierRequest('GET', `/v1/artifacts/${candidate.contentArtifactId}/access/recipients`);
            expect(censusAfterGrant.statusCode).toBe(200);
            expect(ArtifactAccessRecipientCensusResponseV1Schema.parse(censusAfterGrant.json()).recipients.map(r => r.recipientAccountId))
                .toContain(groupGuest.accountId);

            const appliedCommit = await carrierRequest('POST', `/v1/artifacts/${candidate.contentArtifactId}/access/key-envelopes`, guestEnvelopeBody);
            expect(appliedCommit.statusCode).toBe(200);
            expect(ArtifactRecipientKeyEnvelopeCommitResponseV1Schema.parse(appliedCommit.json())).toEqual({
                appliedRecipientAccountIds: [groupGuest.accountId],
                skippedRecipientAccountIds: [],
            });
        }, { authentication: 'real' });
    });
});
