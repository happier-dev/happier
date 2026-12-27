import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveArtifactStoredKindV1, getArtifactTeamResourceStoredKindsV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../scripts/pgliteMigrationSession';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

import { countTeamSharedArtifactsInTx, readTeamArtifactPagePositionsInTx, resolveTeamArtifactScopeInTx } from './artifactTeamResourceQuery';

type PlanNode = {
    'Node Type': string;
    'Index Name'?: string;
    'Relation Name'?: string;
    'Index Cond'?: string;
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

describe('W101-2 Team Artifact candidate PostgreSQL EXPLAIN (FORMAT JSON) & parity (PGlite)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-w101-2-pg-'));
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
        session = await openPgliteMigrationSession(process.env, { purpose: 'w101-2-team-artifact-index-scan' });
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

    it('uses zero Seq Scan on ArtifactGrant or Artifact in PostgreSQL EXPLAIN and enforces exact authorization parity', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teamMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const groupMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const folderReader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const directReader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        const team = await db.team.create({ data: { name: 'W101-2 PG Target Team' } });
        const otherTeam = await db.team.create({ data: { name: 'W101-2 PG Other Team' } });

        const groupMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: groupMember.id, role: 'member' },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: teamMember.id, role: 'member' },
                { teamId: team.id, accountId: folderReader.id, role: 'guest' },
                { teamId: team.id, accountId: directReader.id, role: 'guest' },
                { teamId: otherTeam.id, accountId: groupMember.id, role: 'member' },
            ],
        });

        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('PG Group') } });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: groupMembership.id, nativeContribution: true },
        });

        const folder = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'PG Shared Folder' } });
        await db.artifactSharedFolderGrant.create({
            data: {
                folderId: folder.id,
                principalKind: 'account',
                accountId: folderReader.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const base = {
            accountId: owner.id,
            header: bytes({ title: 'PG Doc' }),
            body: bytes('Body'),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            headerVersion: 1,
            bodyVersion: 1,
        };
        const promptKind = getArtifactTeamResourceStoredKindsV1().prompts[0]!;
        const docKind = deriveArtifactStoredKindV1({ kind: 'markdown' });
        const t0 = 1_700_000_000_000;

        const teamOnly = { ...base, id: randomUUID(), kind: promptKind, updatedAt: new Date(t0 + 1_000) };
        const groupOnly = { ...base, id: randomUUID(), kind: promptKind, updatedAt: new Date(t0 + 2_000) };
        const teamInFolder = { ...base, id: randomUUID(), kind: docKind, sharedFolderId: folder.id, updatedAt: new Date(t0 + 3_000) };
        const groupInFolder = { ...base, id: randomUUID(), kind: docKind, sharedFolderId: folder.id, updatedAt: new Date(t0 + 4_000) };
        const groupDirect = { ...base, id: randomUUID(), kind: docKind, updatedAt: new Date(t0 + 5_000) };
        const otherTeamItem = { ...base, id: randomUUID(), kind: promptKind, updatedAt: new Date(t0 + 6_000) };

        // Seed 2,000 unrelated multi-tenant Artifacts and ArtifactGrants so PostgreSQL cost statistics favor Index Scans.
        const noiseTeams: string[] = [];
        const noiseGroups: string[] = [];
        for (let i = 0; i < 20; i += 1) {
            const nt = await db.team.create({ data: { name: `PG Noise Team ${i}` } });
            noiseTeams.push(nt.id);
            const ng = await db.teamGroup.create({ data: { teamId: nt.id, name: storedPlainPrivateLabel(`PG Noise Group ${i}`) } });
            noiseGroups.push(ng.id);
        }
        const noiseOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const noiseFolders = Array.from({ length: 200 }, (_, i) => ({
            id: `pg-noise-folder-${String(i).padStart(3, '0')}-${randomUUID().slice(0, 6)}`,
            accountId: noiseOwner.id,
            name: `PG Noise Folder ${i}`,
        }));
        await db.artifactSharedFolder.createMany({ data: noiseFolders });
        const noiseArtifacts: Prisma.ArtifactCreateManyInput[] = Array.from({ length: 2_000 }, (_, i) => ({
            ...base,
            id: randomUUID(),
            kind: promptKind,
            ...(i < 1_800 ? { sharedFolderId: noiseFolders[i % noiseFolders.length]!.id } : {}),
            updatedAt: new Date(t0 - (i + 1) * 1_000),
        }));
        await db.artifact.createMany({
            data: [teamOnly, groupOnly, teamInFolder, groupInFolder, groupDirect, otherTeamItem, ...noiseArtifacts],
        });
        await db.artifactGrant.createMany({
            data: [
                { artifactId: teamOnly.id, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id },
                { artifactId: groupOnly.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view', createdByAccountId: owner.id },
                { artifactId: teamInFolder.id, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id },
                { artifactId: groupInFolder.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view', createdByAccountId: owner.id },
                { artifactId: groupDirect.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view', createdByAccountId: owner.id },
                { artifactId: groupDirect.id, principalKind: 'account', accountId: directReader.id, accessLevel: 'view', createdByAccountId: owner.id },
                { artifactId: otherTeamItem.id, principalKind: 'team', teamId: otherTeam.id, accessLevel: 'view', createdByAccountId: owner.id },
                ...noiseArtifacts.map((artifact, i): Prisma.ArtifactGrantCreateManyInput => i % 2 === 0
                    ? {
                        artifactId: artifact.id,
                        principalKind: 'team',
                        teamId: noiseTeams[i % noiseTeams.length]!,
                        accessLevel: 'view',
                        createdByAccountId: owner.id,
                    }
                    : {
                        artifactId: artifact.id,
                        principalKind: 'group',
                        teamGroupId: noiseGroups[i % noiseGroups.length]!,
                        accessLevel: 'view',
                        createdByAccountId: owner.id,
                    }),
            ],
        });

        await db.$executeRawUnsafe('ANALYZE');

        captured.length = 0;
        captureActive = true;
        try {
            const folderCount = await db.$transaction(tx => countTeamSharedArtifactsInTx(tx, {
                actorAccountId: folderReader.id,
                sharedWithTeamId: team.id,
            }));
            expect(folderCount).toMatchObject({
                ok: true,
                counts: { projectDocuments: 0, prompts: 0, workflows: 0, reviews: 0, otherArtifacts: 2 },
            });

            const groupPositions = await db.$transaction(async tx => {
                const scope = await resolveTeamArtifactScopeInTx(tx, {
                    actorAccountId: groupMember.id,
                    sharedWithTeamId: team.id,
                });
                if (!scope.ok) throw new Error(scope.error);
                return readTeamArtifactPagePositionsInTx(tx, scope, {
                    actorAccountId: groupMember.id,
                    limit: 20,
                    cursor: null,
                });
            });
            expect(groupPositions.map(row => row.id).sort()).toEqual([
                teamOnly.id,
                groupOnly.id,
                teamInFolder.id,
                groupInFolder.id,
                groupDirect.id,
            ].sort());
        } finally {
            captureActive = false;
        }

        const candidateSelects = captured.filter(stmt =>
            /^\s*SELECT\b/i.test(stmt.query) && stmt.query.includes('"ArtifactGrant"'),
        );
        expect(candidateSelects.length).toBeGreaterThanOrEqual(2);

        for (const stmt of candidateSelects) {
            expect(stmt.query).not.toMatch(/LEFT\s+JOIN\s+"TeamGroup"/i);
            const explained = await db.$transaction(async (tx) => {
                await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
                return tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                    `EXPLAIN (FORMAT JSON) ${stmt.query}`,
                    ...stmt.params,
                );
            });
            const nodes = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
            const seqScans = nodes.filter(node =>
                node['Node Type'] === 'Seq Scan'
                && (node['Relation Name'] === 'ArtifactGrant' || node['Relation Name'] === 'Artifact'),
            );
            expect(seqScans, `Unexpected Seq Scan in PGlite plan: ${JSON.stringify(seqScans)}`).toEqual([]);
            const usedIndexes = new Set(nodes.map(node => node['Index Name']).filter((name): name is string => Boolean(name)));
            expect(usedIndexes.has('ArtifactGrant_teamId_artifactId_idx'), `Missing teamId index: ${[...usedIndexes].join(', ')}`).toBe(true);
            expect(usedIndexes.has('ArtifactGrant_teamGroupId_artifactId_idx'), `Missing teamGroupId index: ${[...usedIndexes].join(', ')}`).toBe(true);
        }

        // Verify parity for teamMember, directReader, folderReader, and outsider.
        const readPositions = (actorAccountId: string) => db.$transaction(async tx => {
            const scope = await resolveTeamArtifactScopeInTx(tx, { actorAccountId, sharedWithTeamId: team.id });
            if (!scope.ok) throw new Error(scope.error);
            return readTeamArtifactPagePositionsInTx(tx, scope, { actorAccountId, limit: 20, cursor: null });
        });
        expect((await readPositions(teamMember.id)).map(row => ({ id: row.id, scope: row.sharingScope }))).toEqual([
            { id: teamInFolder.id, scope: 'team' },
            { id: teamOnly.id, scope: 'team' },
        ]);
        expect((await readPositions(folderReader.id)).map(row => ({ id: row.id, scope: row.sharingScope }))).toEqual([
            { id: groupInFolder.id, scope: 'group' },
            { id: teamInFolder.id, scope: 'team' },
        ]);
        expect((await readPositions(directReader.id)).map(row => ({ id: row.id, scope: row.sharingScope }))).toEqual([
            { id: groupDirect.id, scope: 'group' },
        ]);
        expect(await readPositions(outsider.id)).toEqual([]);
        expect(await db.$transaction(tx => countTeamSharedArtifactsInTx(tx, {
            actorAccountId: outsider.id,
            sharedWithTeamId: team.id,
        }))).toMatchObject({
            ok: true,
            counts: { projectDocuments: 0, prompts: 0, workflows: 0, reviews: 0, otherArtifacts: 0 },
        });
    });
});
