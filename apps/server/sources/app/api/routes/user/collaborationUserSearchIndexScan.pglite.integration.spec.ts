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
import { resolveSessionAccessPrincipalsInTx } from '@/app/session/access/sessionAccessPrincipalResolution';
import * as shareEligibility from '@/app/teams/shareEligibility';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { AccountStatus, TeamMembershipStatus } from '@/storage/prisma';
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

/**
 * Test-local specification oracle for share eligibility on PostgreSQL.
 * Production derives every surface from `readShareEligibleAccountIdsInTx`.
 */
function buildTestOracleShareEligibleAccountWhere(actorAccountId: string): Prisma.AccountWhereInput {
    return {
        id: { not: actorAccountId },
        status: AccountStatus.active,
        OR: [
            {
                RelationshipsFrom: {
                    some: { toUserId: actorAccountId, status: 'friend' },
                },
            },
            {
                RelationshipsTo: {
                    some: { fromUserId: actorAccountId, status: 'friend' },
                },
            },
            {
                teamMemberships: {
                    some: {
                        status: TeamMembershipStatus.active,
                        team: {
                            archivedAt: null,
                            memberships: {
                                some: {
                                    accountId: actorAccountId,
                                    status: TeamMembershipStatus.active,
                                },
                            },
                        },
                    },
                },
            },
        ],
    };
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

    it('uses zero Seq Scan on Account in PostgreSQL EXPLAIN and enforces single-owner eligibility parity across all 4 surfaces', async () => {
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

        // Canonical single-owner eligibility and EXPLAIN contracts on PostgreSQL.
        expect(
            'buildShareEligibleAccountWhere' in shareEligibility,
            'pglite: duplicate buildShareEligibleAccountWhere must be deleted from shareEligibility',
        ).toBe(false);

        type ReadEligibleFn = (
            tx: Tx,
            actorAccountId: string,
            options?: Readonly<{ candidateAccountIds?: readonly string[] }>,
        ) => Promise<readonly string[]>;
        const readEligibleIds = (
            shareEligibility as Partial<{ readShareEligibleAccountIdsInTx: ReadEligibleFn }>
        ).readShareEligibleAccountIdsInTx;
        expect(typeof readEligibleIds, 'expected readShareEligibleAccountIdsInTx export').toBe('function');
        if (!readEligibleIds) return;

        // Friend fast-path skips co-member TeamMembership read on PostgreSQL.
        captured.length = 0;
        captureActive = true;
        try {
            const friendOnly = await db.$transaction((tx) =>
                readEligibleIds(tx, actor.id, { candidateAccountIds: [friend.id] }),
            );
            expect(friendOnly).toEqual([friend.id]);
        } finally {
            captureActive = false;
        }
        expect(captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'TeamMembership')).length).toBe(1);
        expect(captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'Account')).length).toBe(0);

        // resolveShareAccountSubjectsInTx & resolveShareSubjectWithDetailsInTx execute only 1 Account SELECT.
        captured.length = 0;
        captureActive = true;
        try {
            const batch = await db.$transaction((tx) =>
                shareEligibility.resolveShareAccountSubjectsInTx(tx, {
                    actorAccountId: actor.id,
                    resourceOwnerAccountId: actor.id,
                    subjectAccountIds: [friend.id, teammate.id, rejectedUser.id, suspendedFriend.id],
                    hasExistingGrant: false,
                }),
            );
            expect(batch).toEqual([
                { ok: true, subject: { kind: 'account', accountId: friend.id } },
                { ok: true, subject: { kind: 'account', accountId: teammate.id } },
                { ok: false, error: 'subject_ineligible' },
                { ok: false, error: 'subject_ineligible' },
            ]);
        } finally {
            captureActive = false;
        }
        expect(captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'Account')).length).toBe(1);

        captured.length = 0;
        captureActive = true;
        try {
            const detailed = await db.$transaction((tx) =>
                shareEligibility.resolveShareSubjectWithDetailsInTx(tx, {
                    actorAccountId: actor.id,
                    resourceOwnerAccountId: actor.id,
                    subject: { kind: 'account', accountId: teammate.id },
                    hasExistingGrant: false,
                }),
            );
            expect(detailed.ok).toBe(true);
        } finally {
            captureActive = false;
        }
        expect(captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'Account')).length).toBe(1);

        // resolveSessionAccessPrincipalsInTx uses zero Seq Scan and zero correlated EXISTS on Account.
        captured.length = 0;
        captureActive = true;
        try {
            const resolvedPrincipals = await db.$transaction((tx) =>
                resolveSessionAccessPrincipalsInTx({
                    tx,
                    actorAccountId: actor.id,
                    subjects: [
                        { kind: 'account', accountId: friend.id },
                        { kind: 'account', accountId: teammate.id },
                        { kind: 'account', accountId: rejectedUser.id },
                        { kind: 'account', accountId: suspendedFriend.id },
                        { kind: 'account', accountId: actor.id },
                    ],
                }),
            );
            expect(
                resolvedPrincipals.principals.map((p) => (p.kind === 'account' ? p.accountId : null)),
            ).toEqual([friend.id, teammate.id]);
        } finally {
            captureActive = false;
        }
        const principalAccountSelects = captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'Account'));
        expect(principalAccountSelects.length).toBe(1);
        for (const stmt of principalAccountSelects) {
            expect(/\bEXISTS\b/i.test(stmt.query), `Unexpected EXISTS on Account SELECT:\n${stmt.query}`).toBe(false);
            const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const nodes = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
            const seqScans = nodes.filter(
                (node) => node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'Account',
            );
            expect(seqScans, `Unexpected Seq Scan on Account in resolveSessionAccessPrincipalsInTx: ${JSON.stringify(seqScans)}`).toEqual([]);
        }

        const allFixtureCandidateIds = [
            actor.id,
            isolatedActor.id,
            outsiderAccount.id,
            outsiderFriend.id,
            friend.id,
            suspendedFriend.id,
            rejectedUser.id,
            teammate.id,
            archivedColleague.id,
            `${prefix}-missing-account`,
        ] as const;
        const existingFixtureAccountIds = new Set<string>(allFixtureCandidateIds.slice(0, -1));
        const allCandidateSet = new Set<string>(allFixtureCandidateIds);

        const parityActors = [actor.id, isolatedActor.id, outsiderAccount.id] as const;
        const parityQueries = [
            '',
            prefix,
            prefix.toUpperCase(),
            `${prefix}_FRIEND`,
            `${prefix} TEAMMATE`,
            `zzz_no_match_${prefix}`,
        ] as const;

        const assertPostgresParity = async (label: string) => {
            for (const actorId of parityActors) {
                const {
                    newShapeIds,
                    scopedActiveIds,
                    canonicalIds,
                    batchVerdicts,
                    detailedVerdicts,
                    resolvedPrincipalIds,
                } = await db.$transaction(async (tx) => {
                    const candidateIds = await readEligibleIds(tx, actorId);
                    const viaNewShape = candidateIds.length === 0
                        ? []
                        : await tx.account.findMany({
                            where: { id: { in: [...candidateIds] }, status: AccountStatus.active },
                            select: { id: true },
                            orderBy: [{ id: 'asc' }],
                        });
                    const viaScoped = await readEligibleIds(tx, actorId, { candidateAccountIds: allFixtureCandidateIds });
                    const viaScopedActive = viaScoped.length === 0
                        ? []
                        : await tx.account.findMany({
                            where: { id: { in: [...viaScoped] }, status: AccountStatus.active },
                            select: { id: true },
                            orderBy: [{ id: 'asc' }],
                        });
                    const viaCanonical = await tx.account.findMany({
                        where: buildTestOracleShareEligibleAccountWhere(actorId),
                        select: { id: true },
                        orderBy: [{ id: 'asc' }],
                    });
                    const batch = await shareEligibility.resolveShareAccountSubjectsInTx(tx, {
                        actorAccountId: actorId,
                        resourceOwnerAccountId: friend.id,
                        subjectAccountIds: allFixtureCandidateIds,
                        hasExistingGrant: false,
                    });
                    const detailed = await Promise.all(
                        allFixtureCandidateIds.map((accountId) =>
                            shareEligibility.resolveShareSubjectWithDetailsInTx(tx, {
                                actorAccountId: actorId,
                                resourceOwnerAccountId: friend.id,
                                subject: { kind: 'account', accountId },
                                hasExistingGrant: false,
                            }),
                        ),
                    );
                    const principals = await resolveSessionAccessPrincipalsInTx({
                        tx,
                        actorAccountId: actorId,
                        subjects: allFixtureCandidateIds.map((accountId) => ({ kind: 'account' as const, accountId })),
                    });
                    return {
                        newShapeIds: viaNewShape.map((row) => row.id),
                        scopedActiveIds: viaScopedActive.map((row) => row.id),
                        canonicalIds: viaCanonical.map((row) => row.id),
                        batchVerdicts: batch,
                        detailedVerdicts: detailed,
                        resolvedPrincipalIds: principals.principals
                            .flatMap((principal) => (principal.kind === 'account' ? [principal.accountId] : []))
                            .sort(),
                    };
                });
                const canonicalSet = new Set(canonicalIds);
                expect(newShapeIds, `${label}: pglite unscoped parity for actor=${actorId}`).toEqual(canonicalIds);
                expect(
                    scopedActiveIds,
                    `${label}: pglite scoped parity for actor=${actorId}`,
                ).toEqual(canonicalIds.filter((id) => allCandidateSet.has(id)));
                const expectedBatch = allFixtureCandidateIds.map((accountId) => {
                    if (accountId === friend.id) return { ok: false, error: 'owner_grant_invalid' };
                    if (accountId === actorId) return { ok: false, error: 'self_grant_invalid' };
                    if (!existingFixtureAccountIds.has(accountId)) return { ok: false, error: 'subject_not_found' };
                    if (canonicalSet.has(accountId)) return { ok: true, subject: { kind: 'account', accountId } };
                    return { ok: false, error: 'subject_ineligible' };
                });
                expect(batchVerdicts, `${label}: pglite batch parity for actor=${actorId}`).toEqual(expectedBatch);
                expect(
                    detailedVerdicts.map((verdict) =>
                        verdict.ok
                            ? { ok: true, subject: verdict.subject }
                            : { ok: false, error: verdict.error },
                    ),
                    `${label}: pglite detailed parity for actor=${actorId}`,
                ).toEqual(expectedBatch);
                expect(
                    resolvedPrincipalIds,
                    `${label}: pglite principals parity for actor=${actorId}`,
                ).toEqual(canonicalIds.filter((id) => allCandidateSet.has(id)));

                for (const query of parityQueries) {
                    const textPrefix = buildAccountTextPrefixFilter(query, 'postgres');
                    const canonicalRows = await db.account.findMany({
                        where: {
                            OR: [{ name: textPrefix }, { username: textPrefix }],
                            AND: [buildTestOracleShareEligibleAccountWhere(actorId)],
                        },
                        select: { id: true },
                        orderBy: [{ id: 'asc' }],
                    });
                    const res = await app.inject({
                        method: 'GET',
                        url: `/v1/user/search?query=${encodeURIComponent(query)}&purpose=collaboration`,
                        headers: { 'x-test-user-id': actorId },
                    });
                    expect(res.statusCode, `${label}: pglite parity status: ${res.body}`).toBe(200);
                    const body = res.json() as { users: Array<{ id: string }>; nextCursor: string | null };
                    expect(body.nextCursor).toBeNull();
                    expect(
                        body.users.map((u) => u.id),
                        `${label}: pglite route parity for actor=${actorId} query=${JSON.stringify(query)}`,
                    ).toEqual(canonicalRows.map((row) => row.id));
                }
            }
        };

        await assertPostgresParity('before-revocation');

        // Revocation takes effect immediately across all 4 surfaces on PostgreSQL.
        await db.userRelationship.deleteMany({ where: { fromUserId: friend.id, toUserId: actor.id } });
        await db.teamMembership.updateMany({
            where: { teamId: activeTeam.id, accountId: teammate.id },
            data: { status: 'suspended' },
        });
        await assertPostgresParity('after-revocation');
    });
});
