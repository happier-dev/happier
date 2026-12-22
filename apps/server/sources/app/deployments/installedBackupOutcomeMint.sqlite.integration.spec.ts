import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import nacl from 'tweetnacl';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import {
    ExternalActionExecutionAuthorizationV1Schema,
    bindExternalActionExecutionAuthorizationHttpPathV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions';
import {
    buildDeploymentBackupActionInputV1,
    DeploymentBackupRestoreConfirmInputV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { auth } from '@/app/auth/auth';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';

const SNAPSHOT_ID = 'a'.repeat(64);

describe('P45 installed backup outcome Home mint authorization boundary', () => {
    const serverId = `srv_${'b'.repeat(32)}`;
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-p45-backup-mint-',
            initEncrypt: true,
            initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    async function createInstalledMachine(accountId: string) {
        const keys = nacl.sign.keyPair();
        const metadata = MachinePublishedMetadataV1Schema.parse({
            host: 'backup-host',
            platform: 'linux',
            happyCliVersion: 'test',
            homeDir: '/home/backup',
            happyHomeDir: '/home/backup/.happier',
        });
        const row = await db.machine.create({
            data: {
                id: crypto.randomUUID(),
                accountId,
                metadata: encodePlainMachineStoredContent(metadata),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                active: true,
                installationId: crypto.randomUUID(),
                installationPublicKey: new Uint8Array(keys.publicKey),
            },
        });
        return { ...row, installationId: row.installationId! };
    }

    async function createStoredContent(ownerAccountId: string, kind: string, teamId?: string) {
        const body = kind === 'deployment-environment.v1'
            ? { body: JSON.stringify(createDeploymentEnvironmentDetailV1().content) }
            : {};
        const created = await createArtifact({
            actorUserId: ownerAccountId,
            artifactId: crypto.randomUUID(),
            kind: `v1:other:${kind}`,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'P45' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent(body)),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!created.ok) throw new Error(created.error);
        if (teamId) {
            await db.artifactGrant.create({
                data: {
                    ...teamResourceGrantFixture({ teamId, accessLevel: 'admin', createdByAccountId: ownerAccountId }),
                    artifactId: created.artifact.id,
                },
            });
        }
        return { contentArtifactId: created.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    }

    async function createBackupFixture(ownerKind: 'account' | 'team') {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(requester.id, owner.id);

        const team = ownerKind === 'team' ? await db.team.create({ data: { name: 'P45 Backup Team' } }) : null;
        if (team) {
            await db.teamMembership.createMany({
                data: [
                    { teamId: team.id, accountId: owner.id, role: 'owner' },
                    { teamId: team.id, accountId: requester.id, role: 'admin' },
                ],
            });
        }

        const member = await createInstalledMachine(owner.id);
        if (team) {
            await db.machineGrant.create({
                data: {
                    ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id }),
                    machineId: member.id,
                },
            });
        } else {
            const granted = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: owner.id,
                machineId: member.id,
                principal: { kind: 'account', accountId: requester.id },
                level: 'admin',
            }));
            expect(granted).toMatchObject({ kind: 'saved', readiness: 'ready' });
        }

        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: crypto.randomUUID(),
            name: ownerKind === 'team' ? 'Team Backup Project' : 'Account Backup Project',
            ...(team
                ? { owner: { kind: 'team' as const, teamId: team.id }, audience: [] }
                : { audience: [{ principal: { kind: 'account' as const, accountId: requester.id }, level: 'view' as const }] }),
        }));
        if (!source.ok) throw new Error(source.error);

        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: team ? 'managers' : 'chosen',
                controllerMachineId: member.id,
                ...await createStoredContent(owner.id, 'deployment-environment.v1', team?.id),
            },
        });
        if (!team) {
            await db.deploymentEnvironmentDeployer.create({
                data: {
                    environmentId: environment.id,
                    purpose: 'deploy',
                    principalKind: 'account',
                    principalId: requester.id,
                    createdByAccountId: owner.id,
                },
            });
        }
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                state: 'deployed',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                machines: {
                    create: [{ machineId: member.id, installationId: member.installationId, position: 0, state: 'active' }],
                },
                ...await createStoredContent(owner.id, 'deployment-target-link.v1', team?.id),
            },
        });
        const receipt = await db.deployment.create({
            data: {
                environmentId: environment.id,
                targetLinkId: link.id,
                operation: 'deploy',
                state: 'succeeded',
                requestKey: crypto.randomUUID(),
                actionOperationId: crypto.randomUUID(),
                requestedByAccountId: owner.id,
                ...await createStoredContent(owner.id, 'deployment-receipt.v1', team?.id),
            },
        });
        await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: receipt.id } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });

        return { owner, requester, stranger, team, member, environment, link, receipt };
    }

    async function mintOverHttp(actionId: string, actorAccountId: string, machineId: string, input: unknown) {
        const bearer = await auth.createToken(actorAccountId, undefined, {
            signIn: { none: 'readiness' },
            kind: 'account',
            authority: 'present_user',
        });
        const envelope = {
            v: 1 as const,
            requestId: crypto.randomUUID(),
            target: { kind: 'machine' as const, machineId },
            input,
        };
        let response!: Awaited<ReturnType<Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0]['inject']>>;
        await withAuthenticatedTestApp(registerExternalActionRoutes, async app => {
            response = await app.inject({
                method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${bearer}` },
                payload: { v: 1, machineId, envelope },
            });
        }, { authentication: 'real' });
        return response;
    }

    it('stamps admitted Environment owning Account for a distinct admitted requester across all four backup actions, refuses caller-supplied owner, omits for Team, and refuses foreign requester', async () => {
        const accountOwned = await createBackupFixture('account');
        const base = {
            serverId,
            environmentId: accountOwned.environment.id,
            targetLinkId: accountOwned.link.id,
            deploymentId: accountOwned.receipt.id,
            machineId: accountOwned.member.id,
            installationId: accountOwned.member.installationId,
            expectedRevision: accountOwned.environment.revision,
        };

        const runInput = buildDeploymentBackupActionInputV1('deployments.backups.run', { ...base, configRevision: 1 });
        const verifyInput = buildDeploymentBackupActionInputV1('deployments.backups.verify', {
            ...base, configRevision: 1, backupOperationId: 'op-run-1', snapshotId: SNAPSHOT_ID, level: 'manifestReadBack',
        });
        const pruneInput = buildDeploymentBackupActionInputV1('deployments.backups.prune', {
            ...base, configRevision: 1, retention: { kind: 'keep', last: 3 },
        });
        const restoreInput = DeploymentBackupRestoreConfirmInputV1Schema.parse({
            ...base, mode: 'confirm', prepareOperationId: 'op-prepare-1',
            source: { kind: 'repository', snapshotId: SNAPSHOT_ID },
        });

        // 1. Distinct admitted requester on Account-owned Environment gets signed binding carrying owning Account.
        for (const [actionId, input] of [
            ['deployments.backups.run', runInput],
            ['deployments.backups.verify', verifyInput],
            ['deployments.backups.prune', pruneInput],
            ['deployments.backups.restore', restoreInput],
        ] as const) {
            const response = await mintOverHttp(actionId, accountOwned.requester.id, accountOwned.member.id, input);
            expect(response.statusCode, `${actionId}: ${response.body}`).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(response.json());
            const binding = await auth.verifyExternalActionExecutionAuthorization(authorization.token);
            expect(binding).toMatchObject({
                accountId: accountOwned.requester.id,
                custodianAccountId: accountOwned.owner.id,
                environmentId: accountOwned.environment.id,
                deploymentEnvironmentOwnerAccountId: accountOwned.owner.id,
            });
        }

        // 2. Caller-supplied deploymentEnvironmentOwnerAccountId is refused fail-closed by Home.
        const forgedEnvelope = {
            v: 1 as const,
            requestId: crypto.randomUUID(),
            target: { kind: 'machine' as const, machineId: accountOwned.member.id },
            input: runInput,
        };
        await expect(auth.mintExternalActionExecutionAuthorization({
            serverIdentityId: serverId,
            accountId: accountOwned.requester.id,
            authentication: { kind: 'account', tokenEpoch: accountOwned.requester.tokenEpoch },
            actionId: 'deployments.backups.run',
            machineId: accountOwned.member.id,
            target: forgedEnvelope.target,
            requestId: forgedEnvelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(forgedEnvelope),
            deploymentEnvironmentOwnerAccountId: accountOwned.owner.id,
        } as Parameters<typeof auth.mintExternalActionExecutionAuthorization>[0], { input: runInput })).rejects.toThrow();

        // 3. Foreign / unauthorized requester is refused fail-closed by Home.
        const foreignResponse = await mintOverHttp('deployments.backups.run', accountOwned.stranger.id, accountOwned.member.id, runInput);
        expect([403, 409]).toContain(foreignResponse.statusCode);
        expect(foreignResponse.json()).not.toHaveProperty('token');

        // 4. Team-owned Environment omits deploymentEnvironmentOwnerAccountId (never stamped as personal owner).
        const teamOwned = await createBackupFixture('team');
        const teamRunInput = buildDeploymentBackupActionInputV1('deployments.backups.run', {
            serverId,
            environmentId: teamOwned.environment.id,
            targetLinkId: teamOwned.link.id,
            deploymentId: teamOwned.receipt.id,
            machineId: teamOwned.member.id,
            installationId: teamOwned.member.installationId,
            expectedRevision: teamOwned.environment.revision,
            configRevision: 1,
        });
        const teamResponse = await mintOverHttp('deployments.backups.run', teamOwned.requester.id, teamOwned.member.id, teamRunInput);
        expect(teamResponse.statusCode, teamResponse.body).toBe(200);
        const teamAuth = ExternalActionExecutionAuthorizationV1Schema.parse(teamResponse.json());
        const teamBinding = await auth.verifyExternalActionExecutionAuthorization(teamAuth.token);
        expect(teamBinding).toMatchObject({
            accountId: teamOwned.requester.id,
            environmentId: teamOwned.environment.id,
        });
        expect(teamBinding?.deploymentEnvironmentOwnerAccountId).toBeUndefined();
    });
});
