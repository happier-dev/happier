import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    computeDeploymentTransitionRequestDigestV1,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { linkDeploymentTargetInTx } from './deploymentTargetLinkService';
import { createDeploymentInTx, transitionDeploymentInTx } from './deploymentService';
import { readDeploymentEnvironmentInTx, readDeploymentReceiptInTx } from './deploymentReadService';

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>;

function countStatements(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter(entry => entry.verb === verb && entry.table === table)
        .reduce((acc, entry) => acc + entry.count, 0);
}

const plainMachineContent = {
    metadata: encodePlainMachineStoredContent({
        host: 'w24e-host',
        platform: 'linux',
        happyCliVersion: '0.3.0-test',
        homeDir: '/home/w24e',
        happyHomeDir: '/home/w24e/.happier',
    }),
    dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
};

describe('W24-E Deployments Strictly Dialect-Neutral SQL Diet (SQLite)', () => {
    const serverId = `srv_${'d'.repeat(32)}`;
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w24e-deploy-sql-',
            initEncrypt: true,
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
                HAPPIER_SERVER_IDENTITY_ID: serverId,
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.repeatKey.deleteMany(),
            () => db.deployment.deleteMany(),
            () => db.deploymentTargetLinkMachine.deleteMany(),
            () => db.deploymentTargetLink.deleteMany(),
            () => db.deploymentEnvironmentDeployer.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.artifactGrant.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function createContentArtifact(actorAccountId: string, kind: string, bodyObj: unknown) {
        const created = await createArtifact({
            actorUserId: actorAccountId,
            artifactId: randomUUID(),
            kind: `v1:other:${kind}`,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: `W24E ${kind}` })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(bodyObj) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!created.ok) throw new Error(created.error);
        return {
            contentArtifactId: created.artifact.id,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        };
    }

    async function seedEnvironment(options?: Readonly<{ storedPersonalOwner?: boolean; deployerAccountId?: string }>) {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture();
        const installationId = randomUUID();
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                ...plainMachineContent,
                active: true,
                installationId,
                installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            },
        });
        let sourceId: string;
        if (options?.storedPersonalOwner) {
            const created = await db.projectSource.create({
                data: {
                    name: 'Stored Personal Source',
                    createdByAccountId: owner.id,
                    owner: { kind: 'account', accountId: owner.id },
                    audience: options.deployerAccountId
                        ? [{ principal: { kind: 'account', accountId: options.deployerAccountId }, level: 'view' }]
                        : [],
                    attachments: [],
                },
            });
            sourceId = created.id;
        } else {
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId,
                requestKey: randomUUID(),
                name: 'W24E Source',
                audience: options?.deployerAccountId
                    ? [{ principal: { kind: 'account', accountId: options.deployerAccountId }, level: 'view' }]
                    : [],
            }));
            if (!source.ok) throw new Error(source.error);
            sourceId = source.source.id;
        }
        const envContent = await createContentArtifact(owner.id, 'deployment-environment.v1', createDeploymentEnvironmentDetailV1().content);
        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceId,
                createdByAccountId: owner.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: options?.deployerAccountId ? 'members' : 'managers',
                controllerMachineId: machine.id,
                buildMachineId: machine.id,
                referencedSavedSecretRevisions: [],
                ...envContent,
            },
        });
        return { owner, machine, installationId, keys, sourceId, environment };
    }

    it('DEP-10 linkDeploymentTargetInTx avoids redundant unlinked-predecessor and active-actor audience reads', async () => {
        const f = await seedEnvironment();
        const linkContent = await createContentArtifact(f.owner.id, 'deployment-target-link.v1', {});

        const { result, summary } = await captureSqlTelemetry(() => inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, {
            serverId,
            environmentId: f.environment.id,
            expectedRevision: f.environment.revision,
            requestKey: randomUUID(),
            targetId: 'own-server',
            role: 'runtime',
            machines: [{ machineId: f.machine.id, installationId: f.installationId }],
            ...linkContent,
        })));

        expect(result.ok).toBe(true);
        if (!summary) throw new Error('Expected telemetry summary');
        const linkSelects = countStatements(summary, 'SELECT', 'DeploymentTargetLink');
        const accountSelects = countStatements(summary, 'SELECT', 'Account');
        console.log('[W24-E SQLITE DEP-10]', JSON.stringify({
            sqlCount: summary.sqlCount,
            ormCount: summary.ormCount,
            linkSelects,
            accountSelects,
        }));
        // Single DeploymentTargetLink read covers both active links and unlinked runtime predecessor lookup
        // (+ 1 SQLite post-insert returning read = 2 total, down from 3).
        expect(linkSelects).toBe(2);
        // Eliminates the redundant Account SELECT inside resolveProjectSourceAudienceInTx for an already-admitted active actor
        // (down from 5 to 4 on SQLite).
        expect(accountSelects).toBeLessThanOrEqual(4);
    });

    it('DEP-11 createDeploymentInTx combines repeat-key and busy-receipt probes and skips redundant active-actor audience read', async () => {
        const f = await seedEnvironment();
        const linkContent = await createContentArtifact(f.owner.id, 'deployment-target-link.v1', {});
        const linked = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, {
            serverId,
            environmentId: f.environment.id,
            expectedRevision: f.environment.revision,
            requestKey: randomUUID(),
            targetId: 'own-server',
            role: 'runtime',
            machines: [{ machineId: f.machine.id, installationId: f.installationId }],
            ...linkContent,
        }));
        if (!linked.ok) throw new Error(linked.error);

        const receiptContent = await createContentArtifact(f.owner.id, 'deployment-receipt.v1', { v: 1, operation: 'deploy' });
        const requestKey = randomUUID();
        const actionOperationId = randomUUID();

        const { result, summary } = await captureSqlTelemetry(() => inTx(tx => createDeploymentInTx(tx, f.owner.id, {
            serverId,
            environmentId: f.environment.id,
            targetLinkId: linked.targetLinkId,
            expectedRevision: linked.revision,
            expectedTargetLinkRevision: linked.targetLinkRevision,
            requestKey,
            actionOperationId,
            ...receiptContent,
        }, 'deploy')));

        expect(result.ok).toBe(true);
        if (!result.ok || !('deploymentId' in result)) throw new Error('Expected deployment receipt result');
        if (!summary) throw new Error('Expected telemetry summary');
        const deploymentSelects = countStatements(summary, 'SELECT', 'Deployment');
        const accountSelects = countStatements(summary, 'SELECT', 'Account');
        console.log('[W24-E SQLITE DEP-11]', JSON.stringify({
            sqlCount: summary.sqlCount,
            ormCount: summary.ormCount,
            deploymentSelects,
            accountSelects,
        }));
        // Combined repeat-key + busy-receipt lookup uses 1 Deployment SELECT instead of 2.
        expect(deploymentSelects).toBe(1);
        // Eliminates redundant Account SELECT inside resolveProjectSourceAudienceInTx for already-admitted active actor
        // (down from 5 to 4 on SQLite).
        expect(accountSelects).toBeLessThanOrEqual(4);

        // Idempotent replay with same requestKey returns the same receipt even while in-progress.
        const replay = await inTx(tx => createDeploymentInTx(tx, f.owner.id, {
            serverId,
            environmentId: f.environment.id,
            targetLinkId: linked.targetLinkId,
            expectedRevision: linked.revision,
            expectedTargetLinkRevision: linked.targetLinkRevision,
            requestKey,
            actionOperationId,
            ...receiptContent,
        }, 'deploy'));
        expect(replay).toMatchObject({ ok: true, deploymentId: result.deploymentId });

        // Distinct requestKey while deployment is queued refuses with deployment_in_progress.
        const busyReceiptContent = await createContentArtifact(f.owner.id, 'deployment-receipt.v1', { v: 1, operation: 'deploy' });
        const busyRefusal = await inTx(tx => createDeploymentInTx(tx, f.owner.id, {
            serverId,
            environmentId: f.environment.id,
            targetLinkId: linked.targetLinkId,
            expectedRevision: linked.revision + 1,
            expectedTargetLinkRevision: linked.targetLinkRevision,
            requestKey: randomUUID(),
            actionOperationId: randomUUID(),
            ...busyReceiptContent,
        }, 'deploy'));
        expect(busyRefusal).toMatchObject({ ok: false, error: 'deployment_in_progress' });
    });

    it('preserves stored personal Source deployer receipt and standalone Link View grant parity', async () => {
        const deployer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const f = await seedEnvironment({ storedPersonalOwner: true, deployerAccountId: deployer.id });

        // Link runtime target on stored personal Source
        const linkContent1 = await createContentArtifact(f.owner.id, 'deployment-target-link.v1', {});
        const linked1 = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, {
            serverId,
            environmentId: f.environment.id,
            expectedRevision: f.environment.revision,
            requestKey: randomUUID(),
            targetId: 'own-server',
            role: 'runtime',
            machines: [{ machineId: f.machine.id, installationId: f.installationId }],
            ...linkContent1,
        }));
        expect(linked1.ok).toBe(true);
        if (!linked1.ok) throw new Error(linked1.error);

        // Grant standalone Link View access to guest (no ProjectSource access!)
        await db.artifactGrant.create({
            data: {
                artifactId: linkContent1.contentArtifactId,
                principalKind: 'account',
                accountId: guest.id,
                accessLevel: 'view',
                createdByAccountId: f.owner.id,
            },
        });

        // Guest can read the Environment through standalone Link View grant
        const guestEnvBefore = await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, {
            serverId,
            environmentId: f.environment.id,
        }));
        expect(guestEnvBefore.ok).toBe(true);

        // Replace runtime link — Link View grant migrates cleanly with batched Artifact audience read
        const linkContent2 = await createContentArtifact(f.owner.id, 'deployment-target-link.v1', {});
        const { result: linked2, summary: replaceSummary } = await captureSqlTelemetry(() => inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, {
            serverId,
            environmentId: f.environment.id,
            expectedRevision: linked1.revision,
            replacesLinkId: linked1.targetLinkId,
            expectedTargetLinkRevision: linked1.targetLinkRevision,
            requestKey: randomUUID(),
            targetId: 'own-server',
            role: 'runtime',
            machines: [{ machineId: f.machine.id, installationId: f.installationId }],
            ...linkContent2,
        })));
        expect(linked2.ok).toBe(true);
        if (!linked2.ok) throw new Error(linked2.error);
        if (!replaceSummary) throw new Error('Expected telemetry summary');
        const replaceArtifactSelects = countStatements(replaceSummary, 'SELECT', 'Artifact');
        console.log('[W24-E SQLITE DEP-10 REPLACE]', JSON.stringify({
            sqlCount: replaceSummary.sqlCount,
            replaceArtifactSelects,
        }));
        // Batched readArtifactAudiencesForPublicationInTx cuts redundant Artifact SELECTs on link replacement (down from 8).
        expect(replaceArtifactSelects).toBeLessThan(8);

        // Guest retains standalone Link View access after replacement
        const guestEnvAfter = await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, {
            serverId,
            environmentId: f.environment.id,
        }));
        expect(guestEnvAfter.ok).toBe(true);

        // Deployer-authored receipt on stored personal Source with owner admin grant
        const deployerReceipt = await createContentArtifact(deployer.id, 'deployment-receipt.v1', { v: 1, operation: 'deploy' });
        await db.artifactGrant.create({
            data: {
                artifactId: deployerReceipt.contentArtifactId,
                principalKind: 'account',
                accountId: f.owner.id,
                accessLevel: 'admin',
                createdByAccountId: deployer.id,
            },
        });
        const actionOperationId = randomUUID();
        const deployed = await inTx(tx => createDeploymentInTx(tx, deployer.id, {
            serverId,
            environmentId: f.environment.id,
            targetLinkId: linked2.targetLinkId,
            expectedRevision: linked2.revision,
            expectedTargetLinkRevision: linked2.targetLinkRevision,
            requestKey: randomUUID(),
            actionOperationId,
            ...deployerReceipt,
        }, 'deploy'));
        expect(deployed.ok).toBe(true);
        if (!deployed.ok || !('deploymentId' in deployed)) throw new Error(deployed.ok ? 'Expected receipt result' : deployed.error);

        // Read back receipt as owner on stored personal Source
        const receiptRead = await inTx(tx => readDeploymentReceiptInTx(tx, f.owner.id, {
            serverId,
            environmentId: f.environment.id,
            deploymentId: deployed.deploymentId,
        }));
        expect(receiptRead.ok).toBe(true);

        // Stamp accepted controller and verify signed transition running -> succeeded
        await db.deployment.update({
            where: { id: deployed.deploymentId },
            data: {
                acceptedControllerMachineId: f.machine.id,
                acceptedControllerInstallationId: f.installationId,
                acceptedBuildMachineId: f.machine.id,
                acceptedBuildInstallationId: f.installationId,
            },
        });
        const runningBody = {
            serverId,
            environmentId: f.environment.id,
            deploymentId: deployed.deploymentId,
            actionOperationId,
            machineId: f.machine.id,
            installationId: f.installationId,
            expectedRevision: deployed.deploymentRevision,
            kind: 'stage' as const,
            state: 'running' as const,
        };
        const running = await inTx(tx => transitionDeploymentInTx(tx, f.owner.id, {
            ...runningBody,
            proof: signMachineInstallationProof({
                payload: {
                    version: 1,
                    machineId: f.machine.id,
                    installationId: f.installationId,
                    accountId: f.owner.id,
                    deploymentTransition: {
                        serverId,
                        environmentId: f.environment.id,
                        deploymentId: deployed.deploymentId,
                        actionOperationId,
                        expectedRevision: deployed.deploymentRevision,
                        requestBodyDigest: computeDeploymentTransitionRequestDigestV1(runningBody),
                    },
                },
                privateKey: f.keys.secretKey,
            }),
        }));
        expect(running.ok).toBe(true);
    });
});
