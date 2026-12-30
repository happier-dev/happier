import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { initEncrypt } from '@/modules/encrypt';
import { db, getDbProviderFromEnv, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { listDeploymentEnvironmentsInTx } from './deploymentReadService';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Environment Link grant read cost on PostgreSQL', () => {
    const serverId = `srv_${'c'.repeat(32)}`;
    const priorServerId = process.env.HAPPIER_SERVER_IDENTITY_ID;
    const priorSecret = process.env.HANDY_MASTER_SECRET;
    let connected = false;

    beforeAll(async () => {
        const target = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID || !target || process.env.DATABASE_URL !== target) {
            throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        }
        process.env.HAPPIER_SERVER_IDENTITY_ID = serverId;
        process.env.HANDY_MASTER_SECRET ??= 'deployment-link-read-cost-test-only';
        await initEncrypt();
        initDbPostgres();
        await db.$connect();
        connected = true;
    });

    afterAll(async () => {
        if (connected) await db.$disconnect();
        if (priorServerId === undefined) delete process.env.HAPPIER_SERVER_IDENTITY_ID;
        else process.env.HAPPIER_SERVER_IDENTITY_ID = priorServerId;
        if (priorSecret === undefined) delete process.env.HANDY_MASTER_SECRET;
        else process.env.HANDY_MASTER_SECRET = priorSecret;
    });

    it('uses the admitted lineage instead of reading Link grants again for serving receipts', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Link grant native cost', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: randomUUID() } });
        const content = async (kind: string) => {
            const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id, kind,
                header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Link grant native cost' })),
                body: decodeBase64(encodePlainArtifactStoredContent({})),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1 } });
            return { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: machine.id, ...await content(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1) } });
        const linkContent = await content(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1);
        const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
            createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'deployed', ...linkContent,
            machines: { create: [{ machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' }] } } });
        const receipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
            requestedByAccountId: owner.id, operation: 'deploy', state: 'succeeded', requestKey: randomUUID(),
            actionOperationId: randomUUID(), ...await content(DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1) } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
        await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: receipt.id } });
        await db.artifactGrant.create({ data: { principalKind: 'account', accountId: guest.id, accessLevel: 'view',
            createdByAccountId: owner.id, artifactId: linkContent.contentArtifactId } });

        const client = await createDbMaintenanceClient('postgres', undefined, { log: [{ emit: 'event', level: 'query' }] });
        const statements: string[] = [];
        onDbClientQuery(client, event => statements.push(event.query));
        try {
            const result = await client.$transaction(tx => listDeploymentEnvironmentsInTx(tx, guest.id,
                { serverId, projectSourceId: source.source.id }));
            expect(result).toMatchObject({ ok: true, items: [{ id: environment.id }],
                currentDeployments: [{ id: receipt.id }], servingDeployments: [{ id: receipt.id }] });
            // The candidate lookup starts from the person's own Link grants (f3b7cd647ce); this counts the lineage scan.
            const grantReads = statements.filter(query => /FROM\s+"public"\."DeploymentTargetLink" AS "t0"/i.test(query)
                && /FROM\s+"public"\."ArtifactGrant"/i.test(query));
            console.info('Environment list cost', { statements: statements.length, lineageGrantReads: grantReads.length });
            expect(grantReads, `one Link grant scan across ${statements.length} PostgreSQL statements`).toHaveLength(1);
        } finally { await client.$disconnect(); }
    });
});
