import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createDbMaintenanceClient, db } from '@/storage/db';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { SqliteDriverAdapterFactory, SQLITE_UNICODE_LOWER_FUNCTION } from '@/storage/sqliteDriverAdapter';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { listTeamsForActorInTx } from './queries';

describe('Team directory member search SQL plan & parity (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-team-search-perf-sqlite-',
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    async function withObservedSqliteClient<T>(
        run: (helpers: Readonly<{
            observed: Awaited<ReturnType<typeof createDbMaintenanceClient>>;
            capture: <R>(fn: () => Promise<R>) => Promise<Readonly<{ result: R; statements: readonly DriverStatement[] }>>;
        }>) => Promise<T>,
    ): Promise<T> {
        let activeCapture: DriverStatement[] | null = null;
        const originalConnect = SqliteDriverAdapterFactory.prototype.connect;
        const connectSpy = vi.spyOn(SqliteDriverAdapterFactory.prototype, 'connect')
            .mockImplementation(async function (this: SqliteDriverAdapterFactory) {
                const adapter = await originalConnect.call(this);
                const record = (q: { sql: string; args: readonly unknown[] }) => {
                    activeCapture?.push({ query: q.sql, params: [...q.args] });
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
        const observed = await createDbMaintenanceClient('sqlite');
        const capture = async <R>(fn: () => Promise<R>): Promise<Readonly<{ result: R; statements: readonly DriverStatement[] }>> => {
            const statements: DriverStatement[] = [];
            activeCapture = statements;
            try {
                const result = await fn();
                return { result, statements };
            } finally {
                activeCapture = null;
            }
        };
        try {
            return await run({ observed, capture });
        } finally {
            connectSpy.mockRestore();
            await observed.$disconnect();
        }
    }

    it('drives member Team search from TeamMembership(accountId) before and after ANALYZE (with and without cursor) and preserves Unicode, escaping, and archive parity', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const prefix = randomUUID();

        const noiseTeams = Array.from({ length: 400 }, (_, index) => ({
            id: `${prefix}-noise-${index}`,
            name: `Noise Team ${String(index).padStart(4, '0')}`,
            archivedAt: null,
        }));
        const strangerHorizon = { id: `${prefix}-stranger-horizon`, name: 'Stranger Horizon', archivedAt: null };
        const memberAlpha = { id: `${prefix}-member-alpha`, name: 'Alpha Horizon', archivedAt: null };
        const memberBeta = { id: `${prefix}-member-beta`, name: 'Beta Horizon', archivedAt: null };
        const memberAccented = { id: `${prefix}-member-accented`, name: 'Équipe Zénith', archivedAt: null };
        const memberLiteral = { id: `${prefix}-member-literal`, name: 'Yield 100%_Bonus', archivedAt: null };
        const memberSimilar = { id: `${prefix}-member-similar`, name: 'Yield 100xBonus', archivedAt: null };
        const memberArchived = { id: `${prefix}-member-archived`, name: 'Archived Horizon', archivedAt: new Date() };

        const memberTeams = [
            memberAlpha,
            memberBeta,
            memberAccented,
            memberLiteral,
            memberSimilar,
            memberArchived,
        ];
        await db.team.createMany({ data: [...noiseTeams, strangerHorizon, ...memberTeams] });
        await db.teamMembership.createMany({
            data: [
                ...[...noiseTeams, strangerHorizon].map(team => ({
                    teamId: team.id, accountId: stranger.id, role: 'owner' as const,
                })),
                ...memberTeams.map(team => ({
                    teamId: team.id, accountId: actor.id, role: 'owner' as const,
                })),
            ],
        });

        await withObservedSqliteClient(async ({ observed, capture }) => {
            const verifyMemberSearchPlan = async (
                phase: string,
                statements: readonly DriverStatement[],
            ) => {
                const searchStmts = statements.filter(stmt => stmt.query.includes(SQLITE_UNICODE_LOWER_FUNCTION));
                expect(searchStmts, `${phase}: expected one Team name search SQL statement`).toHaveLength(1);
                const stmt = searchStmts[0]!;
                const planRows = await observed.$queryRawUnsafe<Array<{ detail: string }>>(
                    `EXPLAIN QUERY PLAN ${stmt.query}`,
                    ...stmt.params,
                );
                const details = planRows.map(row => row.detail);
                // Must drive from TeamMembership(accountId) and seek Team by PK, never scanning Team_name_id_idx
                // or probing TeamMembership via a correlated subquery per Team row.
                expect(
                    details[0] ?? '',
                    `${phase}: outer loop must seek TeamMembership by accountId, got plan:\n${details.join('\n')}\nSQL:\n${stmt.query}`,
                ).toMatch(/SEARCH\s+m\s+USING.*accountId=\?/i);
                const badSteps = details.filter(detail =>
                    /\b(?:SCAN|SEARCH)\s+t\s+USING\s+INDEX\s+Team_name_id_idx\b/i.test(detail)
                    || /\bSCAN\s+t\b/i.test(detail)
                    || /\bCORRELATED\s+SCALAR\s+SUBQUERY\b/i.test(detail),
                );
                expect(
                    badSteps,
                    `${phase}: member Team search must not scan Team or Team_name_id_idx, got plan:\n${details.join('\n')}\nSQL:\n${stmt.query}`,
                ).toEqual([]);
            };

            const verifyPhase = async (phase: string) => {
                const page1 = await capture(() => observed.$transaction(tx => listTeamsForActorInTx(tx, {
                    actorAccountId: actor.id,
                    v: 1,
                    scope: 'member',
                    archived: 'active',
                    query: '  hOrizon ',
                    limit: 1,
                })));
                expect(page1.result.ok).toBe(true);
                if (!page1.result.ok) throw new Error('Expected page1 ok');
                expect(page1.result.page.items.map(team => team.id)).toEqual([memberAlpha.id]);
                const { nextCursor } = page1.result.page;
                expect(nextCursor).toBeTruthy();
                await verifyMemberSearchPlan(`${phase}:page1`, page1.statements);

                const page2 = await capture(() => observed.$transaction(tx => listTeamsForActorInTx(tx, {
                    actorAccountId: actor.id,
                    v: 1,
                    scope: 'member',
                    archived: 'active',
                    query: 'hOrizon',
                    cursor: nextCursor!,
                    limit: 1,
                })));
                expect(page2.result.ok).toBe(true);
                if (!page2.result.ok) throw new Error('Expected page2 ok');
                expect(page2.result.page.items.map(team => team.id)).toEqual([memberBeta.id]);
                expect(page2.result.page.nextCursor).toBeNull();
                await verifyMemberSearchPlan(`${phase}:page2-cursor`, page2.statements);

                const noMatch = await capture(() => observed.$transaction(tx => listTeamsForActorInTx(tx, {
                    actorAccountId: actor.id,
                    v: 1,
                    scope: 'member',
                    archived: 'active',
                    query: 'Stranger',
                    limit: 10,
                })));
                expect(noMatch.result.ok).toBe(true);
                if (!noMatch.result.ok) throw new Error('Expected noMatch ok');
                expect(noMatch.result.page.items).toEqual([]);
                await verifyMemberSearchPlan(`${phase}:no-match`, noMatch.statements);

                const accented = await observed.$transaction(tx => listTeamsForActorInTx(tx, {
                    actorAccountId: actor.id,
                    v: 1,
                    scope: 'member',
                    archived: 'active',
                    query: 'ÉQUIPE zénith',
                    limit: 10,
                }));
                expect(accented.ok && accented.page.items.map(team => team.id)).toEqual([memberAccented.id]);

                const escaped = await observed.$transaction(tx => listTeamsForActorInTx(tx, {
                    actorAccountId: actor.id,
                    v: 1,
                    scope: 'member',
                    archived: 'active',
                    query: '100%_b',
                    limit: 10,
                }));
                expect(escaped.ok && escaped.page.items.map(team => team.id)).toEqual([memberLiteral.id]);

                const archived = await observed.$transaction(tx => listTeamsForActorInTx(tx, {
                    actorAccountId: actor.id,
                    v: 1,
                    scope: 'member',
                    archived: 'archived',
                    query: 'horizon',
                    limit: 10,
                }));
                expect(archived.ok && archived.page.items.map(team => team.id)).toEqual([memberArchived.id]);
            };

            await verifyPhase('before-analyze');
            await observed.$executeRawUnsafe('ANALYZE "Team"');
            await observed.$executeRawUnsafe('ANALYZE "TeamMembership"');
            await verifyPhase('after-analyze');
        });
    });
});
