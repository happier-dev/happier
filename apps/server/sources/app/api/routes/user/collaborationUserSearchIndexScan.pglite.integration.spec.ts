import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { applyPostgresMigrations } from '../../../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../../../scripts/pgliteMigrationSession';
import { buildAccountTextPrefixFilter } from '@/app/account/accountTextPrefixFilter';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import * as shareEligibility from '@/app/teams/shareEligibility';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { AccountStatus } from '@/storage/prisma';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';

import { createAppCloseTracker } from '../../testkit/appLifecycle';
import { userRoutes } from './userRoutes';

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

const { trackApp, closeTrackedApps } = createAppCloseTracker();

function createTestApp() {
    const app = Fastify();
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;

    typed.decorate('authenticate', async (request: any, reply: any) => {
        const userId = request.headers['x-test-user-id'];
        if (typeof userId !== 'string' || !userId) {
            return reply.code(401).send({ error: 'Unauthorized' });
        }
        request.userId = userId;
    });

    return trackApp(typed);
}

describe('Collaboration user search PostgreSQL EXPLAIN (FORMAT JSON) & canonical eligibility parity (PGlite)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-collab-search-idx-pg-'));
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
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '0',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '0',
        });
        session = await openPgliteMigrationSession(process.env, { purpose: 'collaboration-user-search-index-scan' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '0',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '0',
        });
        initDbPostgres({
            onDriverStatement: (stmt) => {
                if (captureActive) captured.push(stmt);
            },
        });
        await db.$connect();
    }, 600_000);

    beforeEach(() => {
        captured.length = 0;
        captureActive = false;
    });

    afterAll(async () => {
        try {
            await closeTrackedApps();
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it('uses zero Seq Scan on Account in PostgreSQL EXPLAIN and matches canonical buildShareEligibleAccountWhere across all eligibility and query edge cases', async () => {
        const app = createTestApp();
        await userRoutes(app as any);
        await app.ready();

        const prefix = `pgcs${randomUUID().slice(0, 6)}`;
        const actor = await db.account.create({
            data: { publicKey: `${prefix}-pk-actor`, username: `${prefix}_actor`, name: `${prefix} Actor` },
            select: { id: true },
        });
        const isolatedActor = await db.account.create({
            data: { publicKey: `${prefix}-pk-isolated`, username: `${prefix}_isolated`, name: `${prefix} Isolated` },
            select: { id: true },
        });
        const outsiderAccount = await db.account.create({
            data: { publicKey: `${prefix}-pk-outsider`, username: `${prefix}_outsider`, name: `${prefix} Outsider` },
            select: { id: true },
        });
        const outsiderFriend = await db.account.create({
            data: { publicKey: `${prefix}-pk-outsider-friend`, username: `${prefix}_outsider_friend`, name: `${prefix} Outsider Friend` },
            select: { id: true },
        });
        const friend = await db.account.create({
            data: { publicKey: `${prefix}-pk-friend`, username: `${prefix}_friend`, name: `${prefix} Friend` },
            select: { id: true },
        });
        const suspendedFriend = await db.account.create({
            data: { publicKey: `${prefix}-pk-suspended`, username: `${prefix}_suspended`, name: `${prefix} Suspended`, status: AccountStatus.suspended },
            select: { id: true },
        });
        const rejectedUser = await db.account.create({
            data: { publicKey: `${prefix}-pk-rejected`, username: `${prefix}_rejected`, name: `${prefix} Rejected` },
            select: { id: true },
        });
        const teammate = await db.account.create({
            data: { publicKey: `${prefix}-pk-teammate`, username: null, name: `${prefix} Teammate` },
            select: { id: true },
        });
        const archivedColleague = await db.account.create({
            data: { publicKey: `${prefix}-pk-archived`, username: `${prefix}_archived`, name: `${prefix} Archived` },
            select: { id: true },
        });

        const noiseAccounts: Prisma.AccountCreateManyInput[] = Array.from({ length: 1_500 }, (_, i) => ({
            id: `${prefix}-noise-${String(i).padStart(4, '0')}`,
            publicKey: `${prefix}-pk-noise-${i}`,
            username: `${prefix}_noise_${i}`,
            name: `${prefix} Noise ${i}`,
        }));
        await db.account.createMany({ data: noiseAccounts });

        await db.userRelationship.createMany({
            data: [
                { fromUserId: friend.id, toUserId: actor.id, status: 'friend' },
                { fromUserId: suspendedFriend.id, toUserId: actor.id, status: 'friend' },
                { fromUserId: rejectedUser.id, toUserId: actor.id, status: 'rejected' },
                { fromUserId: actor.id, toUserId: rejectedUser.id, status: 'rejected' },
                { fromUserId: outsiderFriend.id, toUserId: outsiderAccount.id, status: 'friend' },
            ],
        });
        const activeTeam = await db.team.create({ data: { name: `${prefix} Team` }, select: { id: true } });
        const archivedTeam = await db.team.create({
            data: { name: `${prefix} Archived Team`, archivedAt: new Date() },
            select: { id: true },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: activeTeam.id, accountId: actor.id, role: 'member', status: 'active' },
                { teamId: activeTeam.id, accountId: teammate.id, role: 'member', status: 'active' },
                { teamId: archivedTeam.id, accountId: actor.id, role: 'member', status: 'active' },
                { teamId: archivedTeam.id, accountId: archivedColleague.id, role: 'member', status: 'active' },
            ],
        });

        await db.$executeRawUnsafe('ANALYZE');

        captured.length = 0;
        captureActive = true;
        try {
            const res = await app.inject({
                method: 'GET',
                url: `/v1/user/search?query=${encodeURIComponent(prefix)}&purpose=collaboration`,
                headers: { 'x-test-user-id': actor.id },
            });
            expect(res.statusCode, `pglite status: ${res.body}`).toBe(200);
            const body = res.json() as { users: Array<{ id: string }>; nextCursor: string | null };
            expect(body.users.map((u) => u.id)).toEqual([friend.id, teammate.id].sort());
            expect(body.nextCursor).toBeNull();
        } finally {
            captureActive = false;
        }

        const accountSelects = captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'Account'));
        expect(accountSelects.length).toBeGreaterThan(0);

        for (const stmt of accountSelects) {
            const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const nodes = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
            const seqScans = nodes.filter(
                (node) => node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'Account',
            );
            expect(seqScans, `Unexpected Seq Scan on Account: ${JSON.stringify(seqScans)}`).toEqual([]);
        }

        // Isolated actor executes 0 Account SELECT queries.
        captured.length = 0;
        captureActive = true;
        try {
            const emptyRes = await app.inject({
                method: 'GET',
                url: `/v1/user/search?query=${encodeURIComponent(prefix)}&purpose=collaboration`,
                headers: { 'x-test-user-id': isolatedActor.id },
            });
            expect(emptyRes.statusCode, `pglite empty status: ${emptyRes.body}`).toBe(200);
            expect(emptyRes.json()).toEqual({ users: [], nextCursor: null });
        } finally {
            captureActive = false;
        }
        expect(captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'Account'))).toEqual([]);

        // Canonical eligibility parity on PostgreSQL: direct owner shape and route queries vs buildShareEligibleAccountWhere.
        const readEligibleIds = (
            shareEligibility as Partial<{
                readShareEligibleAccountIdsInTx: (
                    tx: Tx,
                    actorAccountId: string,
                ) => Promise<readonly string[]>;
            }>
        ).readShareEligibleAccountIdsInTx;
        expect(typeof readEligibleIds, 'expected readShareEligibleAccountIdsInTx export').toBe('function');
        if (!readEligibleIds) return;

        const parityActors = [actor.id, isolatedActor.id, outsiderAccount.id] as const;
        const parityQueries = [
            '',
            prefix,
            prefix.toUpperCase(),
            `${prefix}_FRIEND`,
            `${prefix} TEAMMATE`,
            `zzz_no_match_${prefix}`,
        ] as const;
        for (const actorId of parityActors) {
            const { newShapeIds, canonicalIds } = await db.$transaction(async (tx) => {
                const candidateIds = await readEligibleIds(tx, actorId);
                const viaNewShape = candidateIds.length === 0
                    ? []
                    : await tx.account.findMany({
                        where: { id: { in: [...candidateIds] }, status: AccountStatus.active },
                        select: { id: true },
                        orderBy: [{ id: 'asc' }],
                    });
                const viaCanonical = await tx.account.findMany({
                    where: shareEligibility.buildShareEligibleAccountWhere(actorId),
                    select: { id: true },
                    orderBy: [{ id: 'asc' }],
                });
                return {
                    newShapeIds: viaNewShape.map((row) => row.id),
                    canonicalIds: viaCanonical.map((row) => row.id),
                };
            });
            expect(newShapeIds, `pglite direct parity for actor=${actorId}`).toEqual(canonicalIds);

            for (const query of parityQueries) {
                const textPrefix = buildAccountTextPrefixFilter(query, 'postgres');
                const canonicalRows = await db.account.findMany({
                    where: {
                        OR: [{ name: textPrefix }, { username: textPrefix }],
                        AND: [shareEligibility.buildShareEligibleAccountWhere(actorId)],
                    },
                    select: { id: true },
                    orderBy: [{ id: 'asc' }],
                });
                const res = await app.inject({
                    method: 'GET',
                    url: `/v1/user/search?query=${encodeURIComponent(query)}&purpose=collaboration`,
                    headers: { 'x-test-user-id': actorId },
                });
                expect(res.statusCode, `pglite parity status: ${res.body}`).toBe(200);
                const body = res.json() as { users: Array<{ id: string }>; nextCursor: string | null };
                expect(body.nextCursor).toBeNull();
                expect(
                    body.users.map((u) => u.id),
                    `pglite route parity for actor=${actorId} query=${JSON.stringify(query)}`,
                ).toEqual(canonicalRows.map((row) => row.id));
            }
        }
    });
});
