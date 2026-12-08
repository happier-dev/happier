import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol/storage/artifactStoredContent';
import {
    DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
} from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../scripts/pgliteMigrationSession';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { initEncrypt } from '@/modules/encrypt';
import { inTx } from '@/storage/inTx';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { listDeploymentDataPageInTx, listDeploymentDomainPageInTx } from './deploymentAccountPageReadService';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';

describe('account deployment pages on PostgreSQL wire protocol (PGlite)', () => {
    const serverId = `srv_${'d'.repeat(32)}`;
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-deployment-account-page-pg-'));
        const databaseDir = join(root, 'pglite');
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        } finally {
            await database.close();
        }
        applyEnvValues({ HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir, HAPPIER_SERVER_LIGHT_DATA_DIR: root });
        session = await openPgliteMigrationSession(process.env, { purpose: 'deployment-account-page-test' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
            HAPPIER_SERVER_IDENTITY_ID: serverId,
            HANDY_MASTER_SECRET: 'deployment-account-page-pglite-test-only',
        });
        await initEncrypt();
        initDbPostgres();
        await db.$connect();
    }, 120_000);

    afterAll(async () => {
        try {
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it('enforces canonical ProjectSource visibility in capturePostgresPage: excludes Team guests from team principals while admitting group and own sources in one statement without page starvation', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Guest visibility team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const guestMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: guest.id, role: 'guest' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Guest allowed group' } });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: guestMembership.id, nativeContribution: true },
        });

        const createSource = async (
            actorAccountId: string,
            input: Omit<Parameters<typeof createProjectSourceInTx>[2], 'serverId' | 'requestKey'>,
        ) => {
            const result = await inTx(tx => createProjectSourceInTx(tx, actorAccountId, {
                serverId,
                requestKey: randomUUID(),
                ...input,
            }));
            if (!result.ok) throw new Error(result.error);
            return result.source;
        };

        const teamOwnedSource = await createSource(owner.id, {
            name: 'Team Owned Source',
            owner: { kind: 'team', teamId: team.id },
            audience: [],
        });
        const teamAudienceSource = await createSource(owner.id, {
            name: 'Team Audience Source',
            audience: [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }],
        });
        const groupAudienceSource = await createSource(owner.id, {
            name: 'Group Audience Source',
            audience: [{ principal: { kind: 'group', teamId: team.id, groupId: group.id }, level: 'view' }],
        });
        const guestOwnSource = await createSource(guest.id, {
            name: 'Guest Own Source',
            audience: [],
        });

        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });

        const writeArtifact = async (accountId: string, kind: string, grantGroup = false) => {
            const artifact = await db.artifact.create({
                data: {
                    id: randomUUID(),
                    accountId,
                    kind,
                    headerVersion: 1,
                    bodyVersion: 1,
                    header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Visibility fixture' })),
                    body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                    dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                },
            });
            if (grantGroup) {
                await db.artifactGrant.create({
                    data: {
                        principalKind: 'group',
                        teamGroupId: group.id,
                        accessLevel: 'view',
                        createdByAccountId: owner.id,
                        artifactId: artifact.id,
                    },
                });
            }
            return { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };

        const createFixture = async (
            prefix: string,
            accountId: string,
            projectSourceId: string,
            grantGroup = false,
        ) => {
            const envId = `${prefix}-env-${randomUUID()}`;
            const domId = `${prefix}-dom-${randomUUID()}`;
            const envContent = await writeArtifact(accountId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, grantGroup);
            const linkContent = await writeArtifact(accountId, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, grantGroup);
            const domContent = await writeArtifact(accountId, DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, grantGroup);
            const environment = await db.deploymentEnvironment.create({
                data: {
                    id: envId,
                    projectSourceId,
                    createdByAccountId: accountId,
                    controllerMachineId: machine.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    ...envContent,
                },
            });
            const link = await db.deploymentTargetLink.create({
                data: {
                    environmentId: environment.id,
                    createdByAccountId: accountId,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'configured',
                    ...linkContent,
                },
            });
            await db.deploymentEnvironment.update({
                where: { id: environment.id },
                data: { runtimeTargetLinkId: link.id },
            });
            const domain = await db.deploymentDomain.create({
                data: {
                    id: domId,
                    environmentId: environment.id,
                    targetLinkId: link.id,
                    createdByAccountId: accountId,
                    state: 'active',
                    ...domContent,
                },
            });
            return { environment, link, domain };
        };

        // Unauthorized team rows sort lexically BEFORE the authorized group and own rows.
        await createFixture('aaa-team-owned', owner.id, teamOwnedSource.id);
        await createFixture('aab-team-audience', owner.id, teamAudienceSource.id);
        const groupFixture = await createFixture('zzz-group', owner.id, groupAudienceSource.id, true);
        const ownFixture = await createFixture('zzz-own', guest.id, guestOwnSource.id);

        const statements: string[] = [];
        const client = await createDbMaintenanceClient('postgres', session!.databaseUrl, { log: [{ emit: 'event', level: 'query' }] });
        onDbClientQuery(client, event => statements.push(event.query));
        const dataStatements = () => statements.filter(sql => !/^(BEGIN|COMMIT|ROLLBACK|SET TRANSACTION)/i.test(sql.trim()));

        // PGlite framed connection holds runExclusive for one connection at a time.
        await db.$disconnect();
        try {
            await client.$connect();

            statements.length = 0;
            const dataPage = await client.$transaction(tx =>
                listDeploymentDataPageInTx(tx, guest.id, { serverId, limit: 2 }),
            );
            expect(dataStatements(), 'data page executes in one PostgreSQL statement').toHaveLength(1);
            expect(dataPage).toMatchObject({
                ok: true,
                coverage: 'complete',
                nextCursor: null,
                items: [
                    { environment: { id: groupFixture.environment.id } },
                    { environment: { id: ownFixture.environment.id } },
                ],
                runtimeTargetLinks: [
                    expect.objectContaining({ id: groupFixture.link.id, environmentId: groupFixture.environment.id }),
                    expect.objectContaining({ id: ownFixture.link.id, environmentId: ownFixture.environment.id }),
                ],
                projectSources: [
                    { id: groupAudienceSource.id, name: groupAudienceSource.name },
                    { id: guestOwnSource.id, name: guestOwnSource.name },
                ],
            });

            statements.length = 0;
            const domainPage = await client.$transaction(tx =>
                listDeploymentDomainPageInTx(tx, guest.id, { serverId, limit: 2 }),
            );
            expect(dataStatements(), 'domain page executes in one PostgreSQL statement').toHaveLength(1);
            expect(domainPage).toMatchObject({
                ok: true,
                coverage: 'complete',
                nextCursor: null,
                items: [
                    { domain: { id: groupFixture.domain.id }, environment: { id: groupFixture.environment.id } },
                    { domain: { id: ownFixture.domain.id }, environment: { id: ownFixture.environment.id } },
                ],
                projectSources: [
                    { id: groupAudienceSource.id, name: groupAudienceSource.name },
                    { id: guestOwnSource.id, name: guestOwnSource.name },
                ],
            });

            // Disabled accounts must not match any ProjectSource candidates in SQL.
            await client.account.update({ where: { id: guest.id }, data: { status: 'disabled' } });
            statements.length = 0;
            const disabledData = await client.$transaction(tx =>
                listDeploymentDataPageInTx(tx, guest.id, { serverId, limit: 2 }),
            );
            expect(dataStatements(), 'disabled account data page executes in one statement').toHaveLength(1);
            expect(disabledData).toMatchObject({
                ok: true,
                coverage: 'complete',
                items: [],
                runtimeTargetLinks: [],
                projectSources: [],
                artifacts: [],
                nextCursor: null,
            });
        } finally {
            await client.$disconnect();
            await db.$connect();
        }
    });
});
