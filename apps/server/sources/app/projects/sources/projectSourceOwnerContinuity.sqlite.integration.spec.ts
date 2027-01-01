import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash, randomUUID } from 'node:crypto';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    SavedSecretResourceStoredContentV1Schema,
} from '@happier-dev/protocol';
import {
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
} from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { machineSecretGrantSubjectKey } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { createProjectSourceInTx } from './projectSourceService';
import { readProjectSourceOwnerContinuityInTx } from './projectSourceOwnerContinuity';

const serverId = `srv_${'e'.repeat(32)}`;

describe('readProjectSourceOwnerContinuityInTx query batching (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-source-continuity-batch-',
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    async function createArtifact(accountId: string, kind: string, storedKind: string, teamId: string) {
        const art = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId,
                kind: storedKind,
                headerVersion: 1,
                bodyVersion: 1,
                header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Continuity test' })),
                body: decodeBase64(encodePlainArtifactStoredContent({})),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            },
        });
        await db.artifactGrant.create({
            data: {
                artifactId: art.id,
                principalKind: 'team',
                teamId,
                accessLevel: 'admin',
                createdByAccountId: accountId,
            },
        });
        return art;
    }

    it('batches teardown, machine installation, and secret grant reads across environments', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Continuity Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });

        const keys = installationKeyPairFixture();
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                metadata: '{}',
                installationId: randomUUID(),
                installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            },
        });
        await db.machineGrant.create({
            data: {
                machineId: machine.id,
                principalKind: 'team',
                teamId: team.id,
                accessLevel: 'admin',
                createdByAccountId: owner.id,
            },
        });

        const secretId = randomUUID();
        const secretResource = await db.savedSecretResource.create({
            data: {
                id: secretId,
                ownerAccountId: owner.id,
                displayName: 'SHARED_KEY',
                kind: 'apiKey',
                encryptionMode: 'plain',
                revision: 1,
                storedContent: encodeSensitiveContentForAtRestStorage({
                    contentMode: 'plain',
                    keyPath: ['storage', 'saved_secret_resource', secretId, 'v1'],
                    content: { t: 'plain', v: { v: 1, name: 'SHARED_KEY', kind: 'apiKey', value: 'secret-value' } },
                    contentSchema: SavedSecretResourceStoredContentV1Schema,
                }),
            },
        });
        await db.savedSecretTeamGrant.create({
            data: {
                resourceId: secretResource.id,
                teamId: team.id,
                createdByAccountId: owner.id,
            },
        });

        const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Batched Move Source',
            audience: [],
        }));
        if (!created.ok) throw new Error(`Failed to create source: ${created.error}`);

        const envCount = 4;
        const createdEnvIds: string[] = [];
        for (let i = 0; i < envCount; i++) {
            const envArt = await createArtifact(owner.id, 'deployment-environment.v1', DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, team.id);
            const activeLinkArt = await createArtifact(owner.id, 'deployment-target-link.v1', DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, team.id);
            const retainedLinkArt = await createArtifact(owner.id, 'deployment-target-link.v1', DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, team.id);
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: created.source.id,
                    createdByAccountId: owner.id,
                    controllerMachineId: machine.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'members',
                    contentArtifactId: envArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                    referencedSavedSecretRevisions: [
                        {
                            resourceId: secretResource.id,
                            revision: 1,
                            requiredBindings: [{ purpose: 'variable', phase: 'runtime' }],
                        },
                    ],
                },
            });
            createdEnvIds.push(env.id);

            const activeLink = await db.deploymentTargetLink.create({
                data: {
                    environmentId: env.id,
                    createdByAccountId: owner.id,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'configured',
                    contentArtifactId: activeLinkArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            await db.deploymentTargetLinkMachine.create({
                data: {
                    targetLinkId: activeLink.id,
                    machineId: machine.id,
                    installationId: machine.installationId!,
                    position: 0,
                    state: 'active',
                },
            });
            await db.deploymentEnvironment.update({
                where: { id: env.id },
                data: { runtimeTargetLinkId: activeLink.id },
            });

            // Retained deleted link with a complete teardown receipt
            const retainedLink = await db.deploymentTargetLink.create({
                data: {
                    environmentId: env.id,
                    createdByAccountId: owner.id,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'none',
                    deletedAt: new Date(),
                    contentArtifactId: retainedLinkArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            await db.deploymentTargetLinkMachine.create({
                data: {
                    targetLinkId: retainedLink.id,
                    machineId: machine.id,
                    installationId: machine.installationId!,
                    position: 0,
                    state: 'active',
                },
            });

            const subjectKey = createHash('sha256')
                .update(machineSecretGrantSubjectKey({
                    v: 1,
                    kind: 'secret',
                    environmentId: env.id,
                    resourceId: secretResource.id,
                    resourceRevision: 1,
                    machineId: machine.id,
                    installationId: machine.installationId!,
                }))
                .digest('hex');
            await db.machineSecretGrant.create({
                data: {
                    subjectKey,
                    kind: 'secret',
                    environmentId: env.id,
                    resourceId: secretResource.id,
                    resourceRevision: 1,
                    machineId: machine.id,
                    installationId: machine.installationId!,
                    contentEnvelope: JSON.stringify({ t: 'sealed', v: 'ciphertext' }),
                },
            });
        }

        const requests: Array<{ model?: string; action: string }> = [];
        const stop = observePrismaRequests(db, {
            before: request => {
                requests.push({ model: request.model, action: request.action });
            },
        });
        let result: Awaited<ReturnType<typeof readProjectSourceOwnerContinuityInTx>>;
        try {
            result = await inTx(tx => readProjectSourceOwnerContinuityInTx(tx, owner.id, {
                source: created.source,
                owner: { kind: 'team', teamId: team.id },
            }));
        } finally {
            stop();
        }

        expect(result).toBeNull();

        const readActions = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany']);
        const countReads = (model: string) => requests.filter(r => r.model === model && readActions.has(r.action)).length;
        const rawQueries = requests.filter(r => r.action === '$queryRaw' || r.action === '$queryRawUnsafe').length;

        // 1 batched query each instead of O(environments + links) N+1 reads inside the environments loop.
        expect(countReads('Deployment')).toBeLessThanOrEqual(1);
        expect(countReads('MachineSecretGrant')).toBeLessThanOrEqual(1);
        expect(rawQueries).toBeLessThanOrEqual(1);

        // Negative case: deleting one required grant fails continuity cleanly.
        await db.machineSecretGrant.deleteMany({ where: { environmentId: createdEnvIds[0]! } });
        const missingGrantResult = await inTx(tx => readProjectSourceOwnerContinuityInTx(tx, owner.id, {
            source: created.source,
            owner: { kind: 'team', teamId: team.id },
        }));
        expect(missingGrantResult).toBe('source_move_secrets_unavailable');
    });
});
