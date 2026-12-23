import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1, TeamsPageV1Schema } from '@happier-dev/protocol/teams/projections';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';

import { registerTeamRoutes } from './registerTeamRoutes';

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')('Team directory search (PostgreSQL)', () => {
    const statements: DriverStatement[] = [];

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        initDbPostgres({ onDriverStatement: statement => { statements.push(statement); } });
        await db.$connect();
    });
    afterAll(async () => { await shutdownDbClient(); });

    it('filters visible names before paging and binds the continuation to the lookup', async () => {
        vi.stubEnv('HAPPIER_FEATURE_TEAMS__ENABLED', '1');
        const app = createAuthenticatedTestApp();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const prefix = randomUUID();
        const regular = Array.from({ length: TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1 }, (_, index) => ({
            id: `${prefix}-${index}`, name: `Ahead ${index}`, archivedAt: null,
        }));
        const matches = ['Yellow Horizon', 'Zebra Horizon'].map((name, index) => ({
            id: `${prefix}-match-${index}`, name, archivedAt: null,
        }));
        const archived = { id: `${prefix}-archive`, name: 'Archived Horizon', archivedAt: new Date() };
        const stranger = { id: `${prefix}-stranger`, name: 'Outside Horizon', archivedAt: null };
        const literal = { id: `${prefix}-literal`, name: 'Yield 100%_Bonus' };
        const similar = { id: `${prefix}-similar`, name: 'Yield 100xBonus' };
        const accented = { id: `${prefix}-accented`, name: 'Équipe Zénith' };
        const teams = [...regular, ...matches, archived, stranger, literal, similar, accented];
        try {
            await db.team.createMany({ data: teams });
            await db.teamMembership.createMany({ data: [...regular, ...matches, archived, literal, similar, accented].map(({ id: teamId }) => ({
                accountId: account.id, teamId, role: 'owner',
            })) });
            registerTeamRoutes(app);
            const list = (input: { query?: string; cursor?: string; limit?: number } = {}) => app.inject({
                method: 'POST', url: '/v1/teams/list', headers: { 'x-test-user-id': account.id },
                payload: { v: 1, scope: 'member', archived: 'active', ...input },
            });
            async function page(input?: Parameters<typeof list>[0]) {
                const response = await list(input);
                expect(response.statusCode, response.body).toBe(200);
                return TeamsPageV1Schema.parse(response.json());
            }
            async function boundedBrowsePage(input?: Parameters<typeof list>[0]) {
                statements.length = 0;
                const result = await page(input);
                // Match the directory ordering and its own LIMIT, after any nested summary reads.
                const order = /\bORDER BY\s+(?:\w+\.)?name\s+ASC,\s*(?:\w+\.)?id\s+ASC\b(?:\s+LIMIT\s+\$(\d+))?/i;
                const limits = statements.flatMap(({ query, params }) => {
                    const ordering = order.exec(query.replace(/"/g, ''));
                    if (!ordering) return [];
                    const limitParameter = ordering[1];
                    return [limitParameter === undefined ? undefined : Number(params[Number(limitParameter) - 1])];
                });
                expect(limits, 'Expected the ordered Team directory projection').not.toHaveLength(0);
                // Response slicing would hide an unbounded projection at the database.
                for (const limit of limits) {
                    expect(limit, 'Expected the Team directory projection to be bounded in PostgreSQL')
                        .toBe(TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1 + 1);
                }
                return result;
            }

            const first = await boundedBrowsePage();
            expect(first.items).toHaveLength(TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1);
            expect(first.items.map(team => team.id)).not.toContain(matches[0]!.id);
            expect(first.nextCursor).toBeTruthy();

            const browseNext = await boundedBrowsePage({ cursor: first.nextCursor! });
            expect(browseNext.items.map(team => team.id)).toContain(matches[0]!.id);
            expect(browseNext.nextCursor).toBeNull();

            const found = await page({ query: '  hOrizon ', limit: 1 });
            expect(found.items.map(team => team.id)).toEqual([matches[0]!.id]);
            expect(found.nextCursor).toBeTruthy();
            const cursor = found.nextCursor!;
            const second = await page({ query: 'hOrizon', cursor });
            expect(second.items.map(team => team.id)).toEqual([matches[1]!.id]);
            expect(second.nextCursor).toBeNull();

            const punctuation = await page({ query: '100%_b' });
            expect(punctuation.items.map(team => team.id)).toEqual([literal.id]);
            expect(punctuation.nextCursor).toBeNull();

            // Stored name and lookup fold through the same database LOWER, non-ASCII included.
            const folded = await page({ query: 'ÉQUIPE zénith' });
            expect(folded.items.map(team => team.id)).toEqual([accented.id]);

            const different = await list({ query: 'Ahead', cursor });
            expect(different.statusCode).toBe(400);
            expect(different.json()).toMatchObject({ error: 'invalid_team_cursor' });
        } finally {
            await app.close();
            await db.team.deleteMany({ where: { id: { in: teams.map(team => team.id) } } });
            await db.account.delete({ where: { id: account.id } });
            vi.unstubAllEnvs();
        }
    });
});
