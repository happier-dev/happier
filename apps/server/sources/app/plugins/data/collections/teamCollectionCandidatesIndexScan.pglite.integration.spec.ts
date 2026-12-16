import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { applyPostgresMigrations } from '../../../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../../../scripts/pgliteMigrationSession';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

import { materializePluginCollectionContractsFromManifestTx } from './contracts';
import { countTeamSharedCollectionsInTx } from './sharingResourceService';

type PlanNode = {
    'Node Type': string;
    'Index Name'?: string;
    'Relation Name'?: string;
    Plans?: PlanNode[];
};

function collectPlanNodes(root: PlanNode): PlanNode[] {
    const out: PlanNode[] = [];
    const visit = (node: PlanNode) => {
        out.push(node);
        node.Plans?.forEach(visit);
    };
    visit(root);
    return out;
}

describe('Team-shared PluginCollection PostgreSQL EXPLAIN (FORMAT JSON) & parity (PGlite)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-team-coll-idx-pg-'));
        const databaseDir = join(root, 'pglite');
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        } finally {
            await database.close();
        }
        applyEnvValues({
            HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: root,
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        });
        session = await openPgliteMigrationSession(process.env, { purpose: 'team-collection-candidates-index-scan' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        });
        initDbPostgres({
            onDriverStatement: (stmt) => {
                if (captureActive) captured.push(stmt);
            },
        });
        await db.$connect();
    }, 120_000);

    beforeEach(() => {
        captured.length = 0;
        captureActive = false;
    });

    afterAll(async () => {
        try {
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it('uses zero Seq Scan on PluginCollectionRow or PluginCollectionGrant in PostgreSQL EXPLAIN and enforces exact parity', async () => {
        const pluginId = `example.team.coll.pg.${randomUUID().slice(0, 8)}`;
        const collectionId = 'items';
        const manifest = {
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'PG Team collection index parity',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: [{
                    id: collectionId,
                    schemaVersion: 1,
                    rowIdField: 'id',
                    schema: {
                        type: 'object',
                        properties: { id: { type: 'string', maxLength: 64 } },
                        required: ['id'],
                        additionalProperties: false,
                    },
                    serverReadable: ['id'],
                    indexes: [],
                }],
            },
        };
        const refs = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        const contractRef = refs[0]!;
        const contractRow = await db.pluginCollectionContract.findFirstOrThrow({ where: { pluginId, collectionId } });

        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teamMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const groupMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        const team = await db.team.create({ data: { name: 'PG Coll Target Team' } });
        const groupMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: groupMember.id, role: 'member' },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: teamMember.id, role: 'member' },
            ],
        });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('PG Coll Group') } });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: groupMembership.id, nativeContribution: true },
        });

        const makeRow = (rowId: string): Prisma.PluginCollectionRowCreateManyInput => ({
            id: randomUUID(),
            accountId: owner.id,
            pluginId,
            collectionId,
            rowId,
            revision: 1,
            schemaVersion: contractRef.schemaVersion,
            contractId: contractRow.id,
            contractDigest: contractRef.contractDigest,
            contentEnvelope: { t: 'plain', v: { id: rowId } },
        });

        const teamRow = makeRow('pg-team-row');
        const groupRow = makeRow('pg-group-row');
        const noiseTeams: string[] = [];
        for (let i = 0; i < 15; i += 1) {
            noiseTeams.push((await db.team.create({ data: { name: `PG Coll Noise ${i}` } })).id);
        }
        const noiseRows = Array.from({ length: 1_500 }, (_, i) => makeRow(`pg-noise-${String(i).padStart(4, '0')}`));
        await db.pluginCollectionRow.createMany({ data: [teamRow, groupRow, ...noiseRows] });
        await db.pluginCollectionGrant.createMany({
            data: [
                { rowDbId: teamRow.id!, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id },
                { rowDbId: groupRow.id!, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view', createdByAccountId: owner.id },
                ...noiseRows.map((row, i): Prisma.PluginCollectionGrantCreateManyInput => ({
                    rowDbId: row.id!,
                    principalKind: 'team',
                    teamId: noiseTeams[i % noiseTeams.length]!,
                    accessLevel: 'view',
                    createdByAccountId: owner.id,
                })),
            ],
        });

        await db.$executeRawUnsafe('ANALYZE');

        captured.length = 0;
        captureActive = true;
        try {
            expect(await db.$transaction(tx => countTeamSharedCollectionsInTx(tx, {
                actorAccountId: groupMember.id,
                sharedWithTeamId: team.id,
            }))).toEqual({
                ok: true,
                collections: [{ collection: { pluginId, collectionId }, count: 2 }],
            });
        } finally {
            captureActive = false;
        }

        const relevant = captured.filter(stmt =>
            /^\s*SELECT\b/i.test(stmt.query)
            && (stmt.query.includes('"PluginCollectionRow"') || stmt.query.includes('"PluginCollectionGrant"')),
        );
        expect(relevant.length).toBeGreaterThan(0);

        for (const stmt of relevant) {
            const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const nodes = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
            const seqScans = nodes.filter(node =>
                node['Node Type'] === 'Seq Scan'
                && (node['Relation Name'] === 'PluginCollectionRow' || node['Relation Name'] === 'PluginCollectionGrant'),
            );
            expect(seqScans, `Unexpected Seq Scan on PluginCollectionRow/Grant: ${JSON.stringify(seqScans)}`).toEqual([]);
        }

        expect(await db.$transaction(tx => countTeamSharedCollectionsInTx(tx, {
            actorAccountId: teamMember.id,
            sharedWithTeamId: team.id,
        }))).toEqual({
            ok: true,
            collections: [{ collection: { pluginId, collectionId }, count: 1 }],
        });
        expect(await db.$transaction(tx => countTeamSharedCollectionsInTx(tx, {
            actorAccountId: outsider.id,
            sharedWithTeamId: team.id,
        }))).toEqual({
            ok: true,
            collections: [],
        });
    });
});
