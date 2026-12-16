import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { applyPostgresMigrations } from '../../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../../scripts/pgliteMigrationSession';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';

import { listMachinePresets } from './machinePresetService';
import { storeOpaquePresetLaunch } from './managedRows';

const HOME_ID = `srv_${'c'.repeat(32)}`;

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

function isTopLevelSelectFrom(sql: string, tableName: string): boolean {
    return new RegExp(
        `^\\s*SELECT\\b(?:(?!\\bFROM\\b)[\\s\\S])*\\bFROM\\s+(?:[\`"]?(?:main|public)[\`"]?\\.)?[\`"]?${tableName}[\`"]?(?=[\\s,;.)]|$)`,
        'i',
    ).test(sql);
}

describe('ManagedMachinePreset list PostgreSQL EXPLAIN (FORMAT JSON) & scope parity (PGlite)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-preset-list-idx-pg-'));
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
            HAPPIER_SERVER_IDENTITY_ID: HOME_ID,
        });
        session = await openPgliteMigrationSession(process.env, { purpose: 'managed-preset-list-index-scan' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_SERVER_IDENTITY_ID: HOME_ID,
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

    it('uses zero Seq Scan or BitmapOr on ManagedMachinePreset and skips wasted Team queries on owner=account', async () => {
        const teamActor = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const team = await db.team.create({ data: { name: 'PG Preset Team' }, select: { id: true } });
        const outsiderTeam = await db.team.create({ data: { name: 'PG Outsider Team' }, select: { id: true } });

        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: teamActor.id, role: 'member', status: 'active' },
                { teamId: outsiderTeam.id, accountId: outsider.id, role: 'owner', status: 'active' },
            ],
        });

        const launch = storeOpaquePresetLaunch({
            contentEncryptionMode: 'plain',
            recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'PG Preset', setup: { scripts: [{ body: 'echo ok' }] } } },
        });

        const personalPresetId = `pg-mp-personal-${randomUUID().slice(0, 8)}`;
        const teamPresetId = `pg-mp-team-${randomUUID().slice(0, 8)}`;
        const outsiderPresetId = `pg-mp-outsider-${randomUUID().slice(0, 8)}`;

        const noiseAccountIds: string[] = [];
        for (let i = 0; i < 15; i += 1) {
            noiseAccountIds.push((await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } })).id);
        }
        const noiseTeamIds: string[] = [];
        for (let i = 0; i < 15; i += 1) {
            noiseTeamIds.push((await db.team.create({ data: { name: `PG Noise Team ${i}` }, select: { id: true } })).id);
        }

        await db.managedMachinePreset.createMany({
            data: [
                { id: personalPresetId, homeId: HOME_ID, custodianAccountId: teamActor.id, name: '', launch },
                { id: teamPresetId, homeId: HOME_ID, teamId: team.id, name: '', launch },
                { id: outsiderPresetId, homeId: HOME_ID, teamId: outsiderTeam.id, name: '', launch },
                ...Array.from({ length: 750 }, (_, i): Prisma.ManagedMachinePresetCreateManyInput => ({
                    id: `pg-mp-noise-acct-${String(i).padStart(4, '0')}`,
                    homeId: HOME_ID,
                    custodianAccountId: noiseAccountIds[i % noiseAccountIds.length]!,
                    name: '',
                    launch,
                })),
                ...Array.from({ length: 750 }, (_, i): Prisma.ManagedMachinePresetCreateManyInput => ({
                    id: `pg-mp-noise-team-${String(i).padStart(4, '0')}`,
                    homeId: HOME_ID,
                    teamId: noiseTeamIds[i % noiseTeamIds.length]!,
                    name: '',
                    launch,
                })),
            ],
        });

        await db.$executeRawUnsafe('ANALYZE');

        // 1. Personal + Team list: zero Seq Scan and zero BitmapOr on ManagedMachinePreset.
        captured.length = 0;
        captureActive = true;
        try {
            const listed = await listMachinePresets({
                accountId: teamActor.id,
                input: { homeId: HOME_ID },
            });
            expect(listed.kind).toBe('listed');
            if (listed.kind !== 'listed') throw new Error('expected listed');
            expect(listed.presets.map((p) => p.id)).toEqual([personalPresetId, teamPresetId].sort());
        } finally {
            captureActive = false;
        }

        const presetSelects = captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'ManagedMachinePreset'));
        expect(presetSelects.length).toBeGreaterThan(0);
        for (const stmt of presetSelects) {
            const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const nodes = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
            const badNodes = nodes.filter(
                (node) =>
                    (node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'ManagedMachinePreset')
                    || node['Node Type'] === 'BitmapOr',
            );
            expect(badNodes, `Unexpected Seq Scan or BitmapOr on ManagedMachinePreset: ${JSON.stringify(badNodes)}`).toEqual([]);
        }

        // 2. Account-owner filter skips all TeamMembership / Team reads.
        captured.length = 0;
        captureActive = true;
        try {
            const ownOnly = await listMachinePresets({
                accountId: teamActor.id,
                input: { homeId: HOME_ID, owner: { kind: 'account', accountId: teamActor.id } },
            });
            expect(ownOnly.kind).toBe('listed');
            if (ownOnly.kind !== 'listed') throw new Error('expected ownOnly');
            expect(ownOnly.presets.map((p) => p.id)).toEqual([personalPresetId]);
        } finally {
            captureActive = false;
        }
        expect(
            captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'TeamMembership') || isTopLevelSelectFrom(stmt.query, 'Team')),
        ).toEqual([]);

        // 3. Unauthorized Team owner filter executes 0 ManagedMachinePreset reads.
        captured.length = 0;
        captureActive = true;
        try {
            expect(await listMachinePresets({
                accountId: teamActor.id,
                input: { homeId: HOME_ID, owner: { kind: 'team', teamId: outsiderTeam.id } },
            })).toEqual({ kind: 'listed', presets: [] });
        } finally {
            captureActive = false;
        }
        expect(captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'ManagedMachinePreset'))).toEqual([]);
    });
});
