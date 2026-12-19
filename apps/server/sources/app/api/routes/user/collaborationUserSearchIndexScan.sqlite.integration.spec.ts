import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildAccountTextPrefixFilter } from '@/app/account/accountTextPrefixFilter';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import * as shareEligibility from '@/app/teams/shareEligibility';
import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { AccountStatus } from '@/storage/prisma';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { createAppCloseTracker } from '../../testkit/appLifecycle';
import { userRoutes } from './userRoutes';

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

function isTopLevelSelectFrom(sql: string, tableName: string): boolean {
    return new RegExp(
        `^\\s*SELECT\\b(?:(?!\\bFROM\\b)[\\s\\S])*\\bFROM\\s+(?:[\`"]?(?:main|public)[\`"]?\\.)?[\`"]?${tableName}[\`"]?(?=[\\s,;.)]|$)`,
        'i',
    ).test(sql);
}

describe('Collaboration user search index plans and canonical eligibility parity (SQLite)', () => {
    let sqlite: LightSqliteHarness | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;
    let restoreConnectSpy: (() => void) | undefined;

    beforeAll(async () => {
        const originalConnect = SqliteDriverAdapterFactory.prototype.connect;
        const connectSpy = vi.spyOn(SqliteDriverAdapterFactory.prototype, 'connect')
            .mockImplementation(async function (this: SqliteDriverAdapterFactory) {
                const adapter = await originalConnect.call(this);
                const record = (q: { sql: string; args: readonly unknown[] }) => {
                    if (captureActive) captured.push({ query: q.sql, params: [...q.args] });
                };
                const origQueryRaw = adapter.queryRaw.bind(adapter);
                adapter.queryRaw = async (q) => {
                    const res = await origQueryRaw(q);
                    record(q);
                    return res;
                };
                const origStartTx = adapter.startTransaction.bind(adapter);
                adapter.startTransaction = async (isolationLevel) => {
                    const tx = await origStartTx(isolationLevel);
                    const origTxQueryRaw = tx.queryRaw.bind(tx);
                    tx.queryRaw = async (q) => {
                        const res = await origTxQueryRaw(q);
                        record(q);
                        return res;
                    };
                    return tx;
                };
                return adapter;
            });
        restoreConnectSpy = () => connectSpy.mockRestore();

        sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'happier-collab-search-idx-sqlite-',
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '0',
                HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '0',
            },
        });
    }, 600_000);

    afterAll(async () => {
        try {
            await closeTrackedApps();
            await sqlite?.close();
        } finally {
            restoreConnectSpy?.();
        }
    });

    it('eliminates full Account table scans on SQLite and matches canonical buildShareEligibleAccountWhere across all eligibility, status, relationship, cross-account, query, and revocation edge cases', async () => {
        const app = createTestApp();
        await userRoutes(app as any);
        await app.ready();

        const prefix = `cs${randomUUID().slice(0, 6)}`;
        const actor = await db.account.create({
            data: { publicKey: `${prefix}-pk-actor`, username: `${prefix}_actor`, name: `${prefix} Actor` },
            select: { id: true },
        });
        const isolatedActor = await db.account.create({
            data: { publicKey: `${prefix}-pk-isolated`, username: `${prefix}_isolated`, name: `${prefix} Isolated` },
            select: { id: true },
        });
        const suspendedSelfActor = await db.account.create({
            data: { publicKey: `${prefix}-pk-suspended-self`, username: `${prefix}_suspended_self`, name: `${prefix} Suspended Self` },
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
        const outsiderTeammate = await db.account.create({
            data: { publicKey: `${prefix}-pk-outsider-teammate`, username: null, name: `${prefix} Outsider Teammate` },
            select: { id: true },
        });
        const incomingFriend = await db.account.create({
            data: { publicKey: `${prefix}-pk-in-friend`, username: `${prefix}_friend_in`, name: `${prefix} Incoming Friend` },
            select: { id: true },
        });
        const outgoingFriend = await db.account.create({
            data: { publicKey: `${prefix}-pk-out-friend`, username: `${prefix}_friend_out`, name: `${prefix} Outgoing Friend` },
            select: { id: true },
        });
        const pendingUser = await db.account.create({
            data: { publicKey: `${prefix}-pk-pending`, username: `${prefix}_pending`, name: `${prefix} Pending` },
            select: { id: true },
        });
        const requestedUser = await db.account.create({
            data: { publicKey: `${prefix}-pk-requested`, username: `${prefix}_requested`, name: `${prefix} Requested` },
            select: { id: true },
        });
        const rejectedUser = await db.account.create({
            data: { publicKey: `${prefix}-pk-rejected`, username: `${prefix}_rejected`, name: `${prefix} Rejected` },
            select: { id: true },
        });
        const noneRelUser = await db.account.create({
            data: { publicKey: `${prefix}-pk-none-rel`, username: `${prefix}_none_rel`, name: `${prefix} NoneRel` },
            select: { id: true },
        });
        const activeTeammate = await db.account.create({
            data: { publicKey: `${prefix}-pk-teammate`, username: null, name: `${prefix} Nameless Teammate` },
            select: { id: true },
        });
        const suspendedTeammate = await db.account.create({
            data: { publicKey: `${prefix}-pk-suspended`, username: `${prefix}_suspended`, name: `${prefix} Suspended` },
            select: { id: true },
        });
        const archivedTeamColleague = await db.account.create({
            data: { publicKey: `${prefix}-pk-archived-colleague`, username: `${prefix}_archived`, name: `${prefix} Archived` },
            select: { id: true },
        });
        const colleagueInSuspendedSelfTeam = await db.account.create({
            data: { publicKey: `${prefix}-pk-suspended-self-colleague`, username: `${prefix}_susp_self_col`, name: `${prefix} Suspended Self Colleague` },
            select: { id: true },
        });
        const inactiveFriend = await db.account.create({
            data: { publicKey: `${prefix}-pk-inactive`, username: `${prefix}_inactive`, name: `${prefix} Inactive`, status: AccountStatus.suspended },
            select: { id: true },
        });
        const disabledFriend = await db.account.create({
            data: { publicKey: `${prefix}-pk-disabled`, username: `${prefix}_disabled`, name: `${prefix} Disabled`, status: AccountStatus.disabled },
            select: { id: true },
        });

        // Seed 12 extra matching colleagues for keyset pagination (>10 page boundary).
        const pagedColleagues: string[] = [];
        for (let i = 0; i < 12; i += 1) {
            const row = await db.account.create({
                data: {
                    publicKey: `${prefix}-pk-page-${i}`,
                    username: null,
                    name: `${prefix} Shared Name`,
                },
                select: { id: true },
            });
            pagedColleagues.push(row.id);
        }

        // Seed 600 unrelated noise Accounts matching the prefix so any Account table scan is exposed.
        const noiseAccounts: Prisma.AccountCreateManyInput[] = Array.from({ length: 600 }, (_, i) => ({
            id: `${prefix}-noise-${String(i).padStart(4, '0')}`,
            publicKey: `${prefix}-pk-noise-${i}`,
            username: `${prefix}_noise_${i}`,
            name: `${prefix} Noise ${i}`,
        }));
        for (const chunk of portableQueryChunks({ values: noiseAccounts, bindingsPerValue: 4 })) {
            await db.account.createMany({ data: [...chunk] });
        }

        await db.userRelationship.createMany({
            data: [
                { fromUserId: incomingFriend.id, toUserId: actor.id, status: 'friend' },
                { fromUserId: actor.id, toUserId: outgoingFriend.id, status: 'friend' },
                { fromUserId: pendingUser.id, toUserId: actor.id, status: 'pending' },
                { fromUserId: actor.id, toUserId: requestedUser.id, status: 'requested' },
                { fromUserId: rejectedUser.id, toUserId: actor.id, status: 'rejected' },
                { fromUserId: actor.id, toUserId: rejectedUser.id, status: 'rejected' },
                { fromUserId: noneRelUser.id, toUserId: actor.id, status: 'none' },
                { fromUserId: inactiveFriend.id, toUserId: actor.id, status: 'friend' },
                { fromUserId: actor.id, toUserId: disabledFriend.id, status: 'friend' },
                { fromUserId: outsiderFriend.id, toUserId: outsiderAccount.id, status: 'friend' },
                { fromUserId: incomingFriend.id, toUserId: suspendedSelfActor.id, status: 'rejected' },
            ],
        });

        // Seed 200 unrelated noise UserRelationship rows so SQLite's planner uses
        // UserRelationship_toUserId_status_idx / UserRelationship_fromUserId_status_idx after ANALYZE
        // rather than scanning a single-page table.
        const noiseRelationships: Prisma.UserRelationshipCreateManyInput[] = Array.from({ length: 200 }, (_, i) => ({
            fromUserId: noiseAccounts[i * 2]!.id!,
            toUserId: noiseAccounts[i * 2 + 1]!.id!,
            status: 'friend',
        }));
        for (const chunk of portableQueryChunks({ values: noiseRelationships, bindingsPerValue: 6 })) {
            await db.userRelationship.createMany({ data: [...chunk] });
        }

        const activeTeam = await db.team.create({ data: { name: `${prefix} Active Team` }, select: { id: true } });
        const archivedTeam = await db.team.create({
            data: { name: `${prefix} Archived Team`, archivedAt: new Date() },
            select: { id: true },
        });
        const actorSuspendedTeam = await db.team.create({ data: { name: `${prefix} Actor Suspended Team` }, select: { id: true } });
        const outsiderTeam = await db.team.create({ data: { name: `${prefix} Outsider Team` }, select: { id: true } });
        await db.teamMembership.createMany({
            data: [
                { teamId: activeTeam.id, accountId: actor.id, role: 'member', status: 'active' },
                { teamId: activeTeam.id, accountId: activeTeammate.id, role: 'member', status: 'active' },
                { teamId: activeTeam.id, accountId: suspendedTeammate.id, role: 'member', status: 'suspended' },
                { teamId: activeTeam.id, accountId: suspendedSelfActor.id, role: 'member', status: 'suspended' },
                ...pagedColleagues.map((accountId) => ({
                    teamId: activeTeam.id,
                    accountId,
                    role: 'member' as const,
                    status: 'active' as const,
                })),
                { teamId: archivedTeam.id, accountId: actor.id, role: 'member', status: 'active' },
                { teamId: archivedTeam.id, accountId: archivedTeamColleague.id, role: 'member', status: 'active' },
                { teamId: actorSuspendedTeam.id, accountId: actor.id, role: 'member', status: 'suspended' },
                { teamId: actorSuspendedTeam.id, accountId: colleagueInSuspendedSelfTeam.id, role: 'member', status: 'active' },
                { teamId: outsiderTeam.id, accountId: outsiderAccount.id, role: 'member', status: 'active' },
                { teamId: outsiderTeam.id, accountId: outsiderTeammate.id, role: 'member', status: 'active' },
            ],
        });

        // Seed unrelated noise Teams and 200 TeamMembership rows so SQLite's planner uses
        // TeamMembership_accountId_status_teamId_idx / TeamMembership_teamId_accountId_key after ANALYZE.
        const noiseTeams: Prisma.TeamCreateManyInput[] = Array.from({ length: 20 }, (_, i) => ({
            id: `${prefix}-noise-team-${String(i).padStart(2, '0')}`,
            name: `${prefix} Noise Team ${i}`,
        }));
        await db.team.createMany({ data: noiseTeams });
        const noiseMemberships: Prisma.TeamMembershipCreateManyInput[] = Array.from({ length: 200 }, (_, i) => ({
            teamId: noiseTeams[i % noiseTeams.length]!.id!,
            accountId: noiseAccounts[i]!.id!,
            role: 'member',
            status: 'active',
        }));
        for (const chunk of portableQueryChunks({ values: noiseMemberships, bindingsPerValue: 8 })) {
            await db.teamMembership.createMany({ data: [...chunk] });
        }

        const expectedAllIds = [
            incomingFriend.id,
            outgoingFriend.id,
            activeTeammate.id,
            ...pagedColleagues,
        ].sort();

        const searchAllPages = async (actorId: string, query: string) => {
            const ids: string[] = [];
            let cursor: string | null = null;
            for (let page = 0; page < 20; page += 1) {
                const url = `/v1/user/search?query=${encodeURIComponent(query)}&purpose=collaboration${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
                const res = await app.inject({
                    method: 'GET',
                    url,
                    headers: { 'x-test-user-id': actorId },
                });
                expect(res.statusCode, `searchAllPages status: ${res.body}`).toBe(200);
                const body = res.json() as { users: Array<{ id: string }>; nextCursor: string | null };
                ids.push(...body.users.map((u) => u.id));
                cursor = body.nextCursor;
                if (!cursor) break;
            }
            expect(cursor, `searchAllPages did not exhaust pagination for actor=${actorId} query=${JSON.stringify(query)}`).toBeNull();
            return ids;
        };

        const assertIndexedPlan = async (phase: string) => {
            captured.length = 0;
            captureActive = true;
            try {
                const firstPage = await app.inject({
                    method: 'GET',
                    url: `/v1/user/search?query=${encodeURIComponent(prefix)}&purpose=collaboration`,
                    headers: { 'x-test-user-id': actor.id },
                });
                expect(firstPage.statusCode, `${phase}: status (${firstPage.body})`).toBe(200);
                const body = firstPage.json() as { users: Array<{ id: string }>; nextCursor: string | null };
                expect(body.users.length, `${phase}: first page length`).toBe(10);
                expect(body.nextCursor, `${phase}: nextCursor`).toBeTruthy();
            } finally {
                captureActive = false;
            }

            const relevant = captured.filter((stmt) =>
                /^\s*SELECT\b/i.test(stmt.query)
                && /[`"]?(?:Account|UserRelationship|TeamMembership)[`"]?(?=[\s,;.)]|$)/.test(stmt.query),
            );
            expect(relevant.length, `${phase}: expected SELECT statements`).toBeGreaterThan(0);

            for (const stmt of relevant) {
                const planRows = await db.$queryRawUnsafe<Array<{ detail: string }>>(
                    `EXPLAIN QUERY PLAN ${stmt.query}`,
                    ...stmt.params,
                );
                const details = planRows.map((row) => row.detail);
                const aliases = new Set<string>(['Account', 'UserRelationship', 'TeamMembership']);
                for (const match of stmt.query.matchAll(/[`"]?(?:Account|UserRelationship|TeamMembership)[`"]?\s+(?:AS\s+)?[`"]?([A-Za-z_]\w*)[`"]?/gi)) {
                    if (match[1]) aliases.add(match[1]);
                }
                const badScans = details.filter((detail) => {
                    const scanMatch = /\bSCAN\s+(?:(?:[`"]?main[`"]?\.)?[`"]?([A-Za-z_]\w*)[`"]?)/i.exec(detail);
                    return Boolean(scanMatch?.[1] && aliases.has(scanMatch[1]));
                });
                expect(badScans, `${phase}: unexpected SCAN:\nSQL: ${stmt.query}\nPLAN:\n${details.join('\n')}`).toEqual([]);
            }

            // Isolated actor with 0 friends and 0 Teams executes 0 Account SELECT statements.
            captured.length = 0;
            captureActive = true;
            try {
                const emptyRes = await app.inject({
                    method: 'GET',
                    url: `/v1/user/search?query=${encodeURIComponent(prefix)}&purpose=collaboration`,
                    headers: { 'x-test-user-id': isolatedActor.id },
                });
                expect(emptyRes.statusCode, `${phase}: empty status (${emptyRes.body})`).toBe(200);
                expect(emptyRes.json()).toEqual({ users: [], nextCursor: null });
            } finally {
                captureActive = false;
            }
            const accountReadsForIsolated = captured.filter((stmt) => isTopLevelSelectFrom(stmt.query, 'Account'));
            expect(accountReadsForIsolated, `${phase}: isolated actor should execute 0 Account reads`).toEqual([]);
        };

        const parityActors = [
            actor.id,
            isolatedActor.id,
            suspendedSelfActor.id,
            outsiderAccount.id,
        ] as const;
        const parityQueries = [
            '',
            prefix,
            prefix.toUpperCase(),
            `${prefix}_friend`,
            `${prefix}_FRIEND_IN`,
            `${prefix} Shared`,
            `${prefix} NAMELESS`,
            `zzz_no_match_${prefix}`,
        ] as const;

        const assertCanonicalEligibilityParity = async (label: string) => {
            const readEligibleIds = (
                shareEligibility as Partial<{
                    readShareEligibleAccountIdsInTx: (
                        tx: Tx,
                        actorAccountId: string,
                    ) => Promise<readonly string[]>;
                }>
            ).readShareEligibleAccountIdsInTx;
            expect(typeof readEligibleIds, `${label}: expected readShareEligibleAccountIdsInTx export`).toBe('function');
            if (!readEligibleIds) return;

            for (const actorId of parityActors) {
                const { candidateIds, newShapeIds, canonicalIds } = await db.$transaction(async (tx) => {
                    const resolvedCandidates = await readEligibleIds(tx, actorId);
                    const viaNewShape = resolvedCandidates.length === 0
                        ? []
                        : await tx.account.findMany({
                            where: { id: { in: [...resolvedCandidates] }, status: AccountStatus.active },
                            select: { id: true },
                            orderBy: [{ id: 'asc' }],
                        });
                    const viaCanonical = await tx.account.findMany({
                        where: shareEligibility.buildShareEligibleAccountWhere(actorId),
                        select: { id: true },
                        orderBy: [{ id: 'asc' }],
                    });
                    return {
                        candidateIds: resolvedCandidates,
                        newShapeIds: viaNewShape.map((row) => row.id),
                        canonicalIds: viaCanonical.map((row) => row.id),
                    };
                });

                expect(
                    newShapeIds,
                    `${label}: readShareEligibleAccountIdsInTx + AccountStatus.active must match buildShareEligibleAccountWhere for actor=${actorId}`,
                ).toEqual(canonicalIds);
                expect(candidateIds, `${label}: actor must never self-discover`).not.toContain(actorId);

                for (const query of parityQueries) {
                    const textPrefix = buildAccountTextPrefixFilter(query, 'sqlite');
                    const canonicalRows = await db.account.findMany({
                        where: {
                            OR: [{ name: textPrefix }, { username: textPrefix }],
                            AND: [shareEligibility.buildShareEligibleAccountWhere(actorId)],
                        },
                        select: { id: true },
                        orderBy: [{ id: 'asc' }],
                    });
                    expect(
                        await searchAllPages(actorId, query),
                        `${label}: /v1/user/search?purpose=collaboration must match buildShareEligibleAccountWhere for actor=${actorId} query=${JSON.stringify(query)}`,
                    ).toEqual(canonicalRows.map((row) => row.id));
                }
            }
        };

        await assertIndexedPlan('sqlite-before-analyze');
        await db.$executeRawUnsafe('ANALYZE');
        await assertIndexedPlan('sqlite-after-analyze');

        // Full keyset pagination + canonical eligibility parity across every actor and query edge case.
        expect(await searchAllPages(actor.id, prefix)).toEqual(expectedAllIds);
        expect(await searchAllPages(outsiderAccount.id, prefix)).toEqual([outsiderFriend.id, outsiderTeammate.id].sort());
        expect(await searchAllPages(suspendedSelfActor.id, prefix)).toEqual([]);
        await assertCanonicalEligibilityParity('before-revocation');

        // Revocation takes effect immediately on the next search and stays identical to canonical eligibility.
        await db.userRelationship.deleteMany({ where: { fromUserId: incomingFriend.id, toUserId: actor.id } });
        await db.teamMembership.updateMany({
            where: { teamId: activeTeam.id, accountId: activeTeammate.id },
            data: { status: 'suspended' },
        });
        expect(await searchAllPages(actor.id, prefix)).toEqual(
            expectedAllIds.filter((id) => id !== incomingFriend.id && id !== activeTeammate.id),
        );
        await assertCanonicalEligibilityParity('after-revocation');
    });
});
