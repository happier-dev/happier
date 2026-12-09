import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { readLatestDeploymentTeardownInTx } from './deploymentTeardownProof';

describe('readLatestDeploymentTeardownInTx narrow projection cost contract (W34-K)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'w34k-deploy-teardown-perf-',
            env: { HAPPIER_SQL_TELEMETRY: '1' },
            initEncrypt: true,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.deployment.deleteMany(),
            () => db.deploymentTargetLinkMachine.deleteMany(),
            () => db.deploymentTargetLink.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('projects only the 11 narrow TeardownAttempt columns instead of SELECT * including wide acceptedHostedOperation blobs', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const serverId = 'srv_w34k_teardown';
        const source = await inTx((tx) => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Teardown Perf Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: owner.id, metadata: '{}', installationId: randomUUID() },
            select: { id: true, installationId: true },
        });
        const makeContent = async (kind: string) => {
            const artifact = await createArtifact({
                actorUserId: owner.id,
                artifactId: randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: kind })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'ok' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };

        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                protection: 'nonProduction',
                deployerMode: 'managers',
                controllerMachineId: machine.id,
                purpose: 'standard',
                ...(await makeContent('deployment-environment.v1')),
            },
            select: { id: true },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                ...(await makeContent('deployment-target-link.v1')),
            },
            select: { id: true },
        });
        const settledAt = new Date('2026-12-01T12:00:00.000Z');
        const teardownProof = {
            targetLinkRevision: 1,
            machines: [{ machineId: machine.id, installationId: machine.installationId! }],
            workloadAbsent: true as const,
            retainedProviderResource: false,
            steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] as const,
        };
        const deployment = await db.deployment.create({
            data: {
                environmentId: env.id,
                targetLinkId: link.id,
                operation: 'teardown',
                state: 'succeeded',
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                requestedByAccountId: owner.id,
                acceptedControllerMachineId: machine.id,
                acceptedControllerInstallationId: machine.installationId!,
                acceptedHostedOperation: { largePayload: 'x'.repeat(16_384) },
                teardownProof,
                startedAt: settledAt,
                settledAt,
                ...(await makeContent('deployment-receipt.v1')),
            },
            select: { id: true },
        });

        const observedSelects: Array<Record<string, unknown> | undefined> = [];
        const stop = observeSqliteRequests({
            before: (request) => {
                if (request.model === 'Deployment' && request.action === 'findFirst') {
                    observedSelects.push((request.args as { select?: Record<string, unknown> } | undefined)?.select);
                }
            },
        });
        let captured: Awaited<ReturnType<typeof captureSqlTelemetry<Awaited<ReturnType<typeof readLatestDeploymentTeardownInTx>>>>>;
        try {
            captured = await captureSqlTelemetry(() =>
                inTx((tx) => readLatestDeploymentTeardownInTx(tx, { id: link.id, environmentId: env.id })),
            );
        } finally {
            stop();
        }

        expect(captured.result.latest?.id).toBe(deployment.id);
        expect(captured.result.accepted?.controller).toEqual({
            machineId: machine.id,
            installationId: machine.installationId,
        });
        expect(captured.result.proof).toEqual(teardownProof);

        // Cost contract: explicit narrow select omitting wide acceptedHostedOperation and unused columns.
        expect(observedSelects).toHaveLength(1);
        const select = observedSelects[0];
        expect(select).toBeDefined();
        expect(select?.acceptedHostedOperation).toBeUndefined();
        expect(select?.contentArtifactId).toBeUndefined();
        expect(select?.requestedByAccountId).toBeUndefined();
        expect(Object.keys(select ?? {}).length).toBeLessThanOrEqual(11);
        expect(captured.summary?.sqlCount ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(4);
    });
});
