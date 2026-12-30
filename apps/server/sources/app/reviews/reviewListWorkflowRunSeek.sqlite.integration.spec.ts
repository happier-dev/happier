import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { encodeArtifactKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { ReviewCommentOperationError } from './comments/errors';
import { listReviewsInTx } from './reviewListService';

function countTopLevelFromTable(statements: readonly DriverStatement[], tableName: string): number {
    const pattern = new RegExp(
        `^\\s*SELECT\\b[\\s\\S]*?\\bFROM\\s+(?:[\`"]?main[\`"]?\\.)?[\`"]?${tableName}[\`"]?(?![A-Za-z0-9_])`,
        'i',
    );
    return statements.filter(stmt => {
        let topLevel = '';
        let depth = 0;
        for (const ch of stmt.query) {
            if (ch === '(') depth += 1;
            else if (ch === ')') depth = Math.max(0, depth - 1);
            else if (depth === 0) topLevel += ch;
        }
        return pattern.test(topLevel);
    }).length;
}

function referencesArtifactOrReviewMetadata(stmt: DriverStatement): boolean {
    return /^\s*SELECT\b/i.test(stmt.query)
        && /[`"]?(?:Artifact|ReviewMetadata)[`"]?(?![A-Za-z0-9_])/.test(stmt.query);
}

describe('Review list workflowRunId index seek, short-circuit, and access/pagination parity (SQLite)', () => {
    const captured: DriverStatement[] = [];
    let captureActive = false;
    let connectSpy: ReturnType<typeof vi.spyOn> | undefined;
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        const originalConnect = SqliteDriverAdapterFactory.prototype.connect;
        connectSpy = vi.spyOn(SqliteDriverAdapterFactory.prototype, 'connect')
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

        sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'happier-review-wf-seek-sqlite-',
            initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' },
        });
    }, 600_000);

    afterAll(async () => {
        try {
            await sqlite?.close();
        } finally {
            connectSpy?.mockRestore();
        }
    });

    it('seeks ReviewWorkflowRun indexes without correlated EXISTS (before & after ANALYZE), short-circuits empty matches, and preserves access, space, and My Work pagination parity', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teammate = await db.account.create({ data: { encryptionMode: 'plain' } });
        const peer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        const team = await db.team.create({ data: { name: 'Review Workflow Seek Team' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: teammate.id, role: 'member' },
            ],
        });

        const projectSourceId = randomUUID();
        const directRunId = `run-direct-${randomUUID()}`;
        const originRunId = `run-origin-${randomUUID()}`;
        const composedRunId = `run-composed-${randomUUID()}`;
        const myWorkRunId = `run-mywork-${randomUUID()}`;
        const reviewKind = encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 });

        const makeReview = async (opts: Readonly<{
            accountId: string;
            atMs: number;
            deletedAt?: Date | null;
            runId?: string;
            originRunId?: string;
            composedWorkflowRunId?: string | null;
            shareWithTeamId?: string;
            shareWithAccountId?: string;
        }>): Promise<string> => {
            const reviewId = randomUUID();
            const at = new Date(opts.atMs);
            await db.artifact.create({
                data: {
                    id: reviewId,
                    accountId: opts.accountId,
                    kind: reviewKind,
                    header: new Uint8Array(),
                    body: new Uint8Array(),
                    dataEncryptionKey: new Uint8Array(),
                    createdAt: at,
                    updatedAt: at,
                    deletedAt: opts.deletedAt ?? null,
                    reviewMetadata: {
                        create: {
                            projectSourceId,
                            originRunId: opts.originRunId,
                            subjectKind: 'comparison',
                            sourceKind: 'workflow',
                            state: 'completed',
                            currentRoundOrdinal: 1,
                            startedAt: at,
                        },
                    },
                },
            });
            if (opts.runId) {
                await db.reviewWorkflowRun.create({
                    data: {
                        reviewId,
                        roundOrdinal: 1,
                        runId: opts.runId,
                        composedWorkflowRunId: opts.composedWorkflowRunId ?? null,
                    },
                });
            }
            if (opts.shareWithTeamId) {
                await db.artifactGrant.create({
                    data: {
                        artifactId: reviewId,
                        principalKind: 'team',
                        teamId: opts.shareWithTeamId,
                        accessLevel: 'view',
                        createdByAccountId: opts.accountId,
                    },
                });
            }
            if (opts.shareWithAccountId) {
                await db.artifactGrant.create({
                    data: {
                        artifactId: reviewId,
                        principalKind: 'account',
                        accountId: opts.shareWithAccountId,
                        accessLevel: 'view',
                        createdByAccountId: opts.accountId,
                    },
                });
            }
            return reviewId;
        };

        const directId = await makeReview({
            accountId: owner.id,
            atMs: 1_700_000_010_000,
            runId: directRunId,
            originRunId,
            shareWithTeamId: team.id,
        });
        const composedId = await makeReview({
            accountId: owner.id,
            atMs: 1_700_000_020_000,
            runId: `inner-${randomUUID()}`,
            composedWorkflowRunId: composedRunId,
        });
        // Deleted review and outsider review with SAME directRunId must never leak.
        await makeReview({
            accountId: owner.id,
            atMs: 1_700_000_012_000,
            deletedAt: new Date(1_700_000_013_000),
            runId: directRunId,
        });
        await makeReview({
            accountId: outsider.id,
            atMs: 1_700_000_005_000,
            runId: directRunId,
        });

        // My Work pagination fixtures on myWorkRunId:
        // - myWorkOpenSharedId (newest): shared by teammate with open request for owner -> included
        // - myWorkPassiveSharedId (middle): shared by teammate without request for owner -> excluded from myWork
        // - myWorkSettledSharedId: shared by teammate, requested [owner, peer], settled by peer -> excluded from myWork
        // - myWorkOwnedId (oldest): owned by owner -> included
        const myWorkOwnedId = await makeReview({
            accountId: owner.id,
            atMs: 1_700_000_030_000,
            runId: myWorkRunId,
        });
        const myWorkSettledSharedId = await makeReview({
            accountId: teammate.id,
            atMs: 1_700_000_035_000,
            runId: myWorkRunId,
            shareWithAccountId: owner.id,
        });
        await db.reviewRequestedReviewer.create({
            data: {
                reviewId: myWorkSettledSharedId,
                roundOrdinal: 1,
                required: true,
                principalKey: randomUUID(),
                principal: { kind: 'account', accountId: owner.id },
                eligibleAccounts: { create: [{ accountId: owner.id }, { accountId: peer.id }] },
            },
        });
        await db.reviewVerdict.create({
            data: { reviewId: myWorkSettledSharedId, roundOrdinal: 1, accountId: peer.id, verdict: 'approve' },
        });
        await makeReview({
            accountId: teammate.id,
            atMs: 1_700_000_040_000,
            runId: myWorkRunId,
            shareWithAccountId: owner.id,
        });
        const myWorkOpenSharedId = await makeReview({
            accountId: teammate.id,
            atMs: 1_700_000_050_000,
            runId: myWorkRunId,
            shareWithAccountId: owner.id,
        });
        await db.reviewRequestedReviewer.create({
            data: {
                reviewId: myWorkOpenSharedId,
                roundOrdinal: 1,
                required: true,
                principalKey: randomUUID(),
                principal: { kind: 'account', accountId: owner.id },
                eligibleAccounts: { create: [{ accountId: owner.id }] },
            },
        });

        // Space membership fixture: manual review with no workflow run link.
        const spaceId = randomUUID();
        const manualOnlyId = await makeReview({
            accountId: owner.id,
            atMs: 1_700_000_008_000,
        });
        await db.resourceSpaceMembership.create({
            data: { accountId: owner.id, spaceId, resourceKind: 'artifact', resourceId: manualOnlyId },
        });

        // Seed 350 noise reviews for owner so any Artifact/ReviewMetadata scan or correlated EXISTS is exposed.
        const noiseArtifacts: Prisma.ArtifactCreateManyInput[] = [];
        const noiseMetadata: Prisma.ReviewMetadataCreateManyInput[] = [];
        const noiseRuns: Prisma.ReviewWorkflowRunCreateManyInput[] = [];
        for (let i = 0; i < 350; i += 1) {
            const id = randomUUID();
            const at = new Date(1_700_000_000_000 + i * 10);
            noiseArtifacts.push({
                id,
                accountId: owner.id,
                kind: reviewKind,
                header: new Uint8Array(),
                body: new Uint8Array(),
                dataEncryptionKey: new Uint8Array(),
                createdAt: at,
                updatedAt: at,
            });
            noiseMetadata.push({
                artifactId: id,
                projectSourceId,
                subjectKind: 'comparison',
                sourceKind: 'workflow',
                state: 'completed',
                currentRoundOrdinal: 1,
                startedAt: at,
            });
            noiseRuns.push({
                reviewId: id,
                roundOrdinal: 1,
                runId: `noise-run-${i}-${randomUUID()}`,
                composedWorkflowRunId: i % 2 === 0 ? `noise-composed-${i}-${randomUUID()}` : null,
            });
        }
        for (const chunk of portableQueryChunks({ values: noiseArtifacts, bindingsPerValue: 8 })) {
            await db.artifact.createMany({ data: [...chunk] });
        }
        for (const chunk of portableQueryChunks({ values: noiseMetadata, bindingsPerValue: 7 })) {
            await db.reviewMetadata.createMany({ data: [...chunk] });
        }
        for (const chunk of portableQueryChunks({ values: noiseRuns, bindingsPerValue: 4 })) {
            await db.reviewWorkflowRun.createMany({ data: [...chunk] });
        }

        const verifyPhase = async (phase: string) => {
            // 1. Direct workflowRunId list seeks ReviewWorkflowRun indexes and embeds zero correlated EXISTS.
            captured.length = 0;
            captureActive = true;
            const directList = await (async () => {
                try {
                    return await db.$transaction(tx => listReviewsInTx(tx, {
                        actorAccountId: owner.id,
                        workflowRunId: directRunId,
                        limit: 10,
                    }));
                } finally {
                    captureActive = false;
                }
            })();
            expect(directList.items.map(item => item.reviewId), `${phase}: direct workflowRunId`).toEqual([directId]);

            const topLevelWfCount = countTopLevelFromTable(captured, 'ReviewWorkflowRun');
            expect(topLevelWfCount, `${phase}: expected direct runId + composedWorkflowRunId seeks on ReviewWorkflowRun`).toBeGreaterThanOrEqual(2);

            const artifactQueries = captured.filter(referencesArtifactOrReviewMetadata);
            expect(artifactQueries.length, `${phase}: expected Artifact candidate/hydration queries`).toBeGreaterThan(0);

            const artifactWithCorrelatedWf = artifactQueries.filter(stmt =>
                /[`"]?ReviewWorkflowRun[`"]?(?![A-Za-z0-9_])/.test(stmt.query),
            );
            expect(
                artifactWithCorrelatedWf,
                `${phase}: Artifact/ReviewMetadata query must not embed correlated ReviewWorkflowRun EXISTS`,
            ).toEqual([]);

            const wfSelects = captured.filter(stmt => countTopLevelFromTable([stmt], 'ReviewWorkflowRun') === 1);
            for (const stmt of wfSelects) {
                const planRows = await db.$queryRawUnsafe<Array<{ detail: string }>>(
                    `EXPLAIN QUERY PLAN ${stmt.query}`,
                    ...stmt.params,
                );
                const details = planRows.map(row => row.detail);
                const badScans = details.filter(detail => /\bSCAN\b/i.test(detail));
                expect(
                    badScans,
                    `${phase}: unexpected SCAN on ReviewWorkflowRun:\nSQL: ${stmt.query}\nPLAN:\n${details.join('\n')}`,
                ).toEqual([]);
            }

            for (const stmt of artifactQueries) {
                const planRows = await db.$queryRawUnsafe<Array<{ id: number | bigint; parent: number | bigint; detail: string }>>(
                    `EXPLAIN QUERY PLAN ${stmt.query}`,
                    ...stmt.params,
                );
                const details = planRows.map(row => row.detail);
                const tableAliases = new Map<string, Set<string>>();
                for (const match of stmt.query.matchAll(
                    /\b(?:FROM|JOIN)\s+(?:[`"]?main[`"]?\.)?[`"]?([A-Za-z_]\w*)[`"]?(?:\s+(?:AS\s+)?[`"]?([A-Za-z_]\w*)[`"]?)?/gi,
                )) {
                    const table = match[1];
                    const alias = match[2];
                    if (!table) continue;
                    const key = alias && !/^(?:ON|WHERE|LEFT|RIGHT|INNER|OUTER|CROSS|JOIN|UNION|ORDER|GROUP|LIMIT|SET|AND|OR)$/i.test(alias)
                        ? alias
                        : table;
                    let tables = tableAliases.get(key);
                    if (!tables) {
                        tables = new Set<string>();
                        tableAliases.set(key, tables);
                    }
                    tables.add(table);
                }
                const guardedTables = new Set(['Artifact', 'ReviewMetadata', 'ReviewWorkflowRun']);
                const exclusivelyGuarded = new Set<string>(guardedTables);
                const sharedGuarded = new Set<string>();
                for (const [alias, tables] of tableAliases.entries()) {
                    const hasGuarded = [...tables].some(table => guardedTables.has(table));
                    if (!hasGuarded) continue;
                    const hasNonGuarded = [...tables].some(table => !guardedTables.has(table));
                    if (hasNonGuarded) sharedGuarded.add(alias);
                    else exclusivelyGuarded.add(alias);
                }
                // Direct children of top-level / review candidate coroutines (`owned_reviews`, `received_reviews`)
                // always bind `Artifact` and `ReviewMetadata` (never nested `TeamMembership m` grant subqueries).
                const reviewParentIds = new Set<number>([0]);
                for (const row of planRows) {
                    if (/^(?:CO-ROUTINE|MATERIALIZE)\s+(?:owned_reviews|received_reviews)\b/i.test(row.detail)) {
                        reviewParentIds.add(Number(row.id));
                    }
                }
                const badScans = planRows
                    .filter(row => {
                        const scanMatch = /\bSCAN\s+(?:(?:[`"]?main[`"]?\.)?[`"]?([A-Za-z_]\w*)[`"]?)/i.exec(row.detail);
                        const target = scanMatch?.[1];
                        if (!target) return false;
                        if (exclusivelyGuarded.has(target)) return true;
                        if (sharedGuarded.has(target) && reviewParentIds.has(Number(row.parent))) return true;
                        return false;
                    })
                    .map(row => row.detail);
                expect(
                    badScans,
                    `${phase}: unexpected SCAN on Artifact/ReviewMetadata/ReviewWorkflowRun:\nSQL: ${stmt.query}\nPLAN:\n${details.join('\n')}`,
                ).toEqual([]);
                if (/[`"]?ReviewMetadata[`"]?(?![A-Za-z0-9_])/.test(stmt.query)) {
                    expect(
                        details.some(detail => /\bSEARCH\b.*ReviewMetadata/i.test(detail)),
                        `${phase}: expected index SEARCH on ReviewMetadata:\nSQL: ${stmt.query}\nPLAN:\n${details.join('\n')}`,
                    ).toBe(true);
                }
            }

            // 2. Nonexistent workflowRunId short-circuits with ZERO Artifact/ReviewMetadata queries.
            captured.length = 0;
            captureActive = true;
            const missingList = await (async () => {
                try {
                    return await db.$transaction(tx => listReviewsInTx(tx, {
                        actorAccountId: owner.id,
                        workflowRunId: `missing-${randomUUID()}`,
                        limit: 10,
                    }));
                } finally {
                    captureActive = false;
                }
            })();
            expect(missingList, `${phase}: missing workflowRunId returns empty`).toEqual({ items: [], cursor: null });
            expect(
                captured.filter(referencesArtifactOrReviewMetadata).length,
                `${phase}: zero Artifact/ReviewMetadata queries on empty workflowRunId`,
            ).toBe(0);
        };

        await verifyPhase('sqlite-before-analyze');
        await db.$executeRawUnsafe('ANALYZE');
        await verifyPhase('sqlite-after-analyze');

        // 3. Composed workflowRunId parity.
        const composedList = await db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: owner.id,
            workflowRunId: composedRunId,
            limit: 10,
        }));
        expect(composedList.items.map(item => item.reviewId)).toEqual([composedId]);

        // 4. My Work pagination parity (limit: 1 + cursor) on workflowRunId.
        const myWorkPage1 = await db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: owner.id,
            workflowRunId: myWorkRunId,
            scope: 'myWork',
            limit: 1,
        }));
        expect(myWorkPage1.items.map(item => item.reviewId)).toEqual([myWorkOpenSharedId]);
        expect(myWorkPage1.items[0]?.needsYou.requestedVerdict).toBe(true);
        expect(myWorkPage1.cursor).toBeTypeOf('string');

        const myWorkPage2 = await db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: owner.id,
            workflowRunId: myWorkRunId,
            scope: 'myWork',
            limit: 1,
            cursor: myWorkPage1.cursor!,
        }));
        expect(myWorkPage2.items.map(item => item.reviewId)).toEqual([myWorkOwnedId]);
        expect(myWorkPage2.cursor).toBeNull();

        // 5. Team scope parity + outsider isolation + revocation.
        const teamList = await db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: teammate.id,
            sharedWithTeamId: team.id,
            workflowRunId: directRunId,
            limit: 10,
        }));
        expect(teamList.items.map(item => item.reviewId)).toEqual([directId]);

        const outsiderTeamList = await db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: outsider.id,
            sharedWithTeamId: team.id,
            workflowRunId: directRunId,
            limit: 10,
        }));
        expect(outsiderTeamList).toEqual({ items: [], cursor: null });

        // 6. Manual members stay in a Space regardless of either Run filter.
        for (const [runFilter, emptyRunFilter] of [
            [{ workflowRunId: directRunId }, { workflowRunId: `missing-${directRunId}` }],
            [{ originRunId }, { originRunId: `missing-${originRunId}` }],
        ] as const) {
            const readSpace = (spaceMembershipMode: 'manual_only' | 'filter_or_manual', filter: typeof runFilter | typeof emptyRunFilter) =>
                db.$transaction(tx => listReviewsInTx(tx, {
                    actorAccountId: owner.id,
                    ...filter,
                    spaceId,
                    spaceMembershipMode,
                    limit: 10,
                }));

            const manualSpaceList = await readSpace('manual_only', runFilter);
            expect(manualSpaceList.items.map(item => item.reviewId), JSON.stringify(runFilter)).toEqual([manualOnlyId]);

            const filterOrManualList = await readSpace('filter_or_manual', runFilter);
            expect(filterOrManualList.items.map(item => item.reviewId), JSON.stringify(runFilter)).toEqual([directId, manualOnlyId]);

            const filterOrManualEmpty = await readSpace('filter_or_manual', emptyRunFilter);
            expect(filterOrManualEmpty.items.map(item => item.reviewId), JSON.stringify(emptyRunFilter)).toEqual([manualOnlyId]);
        }

        // 7. reviewIds intersection + disjoint short-circuit.
        const intersected = await db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: owner.id,
            workflowRunId: myWorkRunId,
            reviewIds: [myWorkOwnedId, composedId],
            limit: 10,
        }));
        expect(intersected.items.map(item => item.reviewId)).toEqual([myWorkOwnedId]);

        captured.length = 0;
        captureActive = true;
        const disjoint = await (async () => {
            try {
                return await db.$transaction(tx => listReviewsInTx(tx, {
                    actorAccountId: owner.id,
                    workflowRunId: directRunId,
                    reviewIds: [composedId],
                    limit: 10,
                }));
            } finally {
                captureActive = false;
            }
        })();
        expect(disjoint).toEqual({ items: [], cursor: null });
        expect(captured.filter(referencesArtifactOrReviewMetadata).length).toBe(0);

        // 8. Invalid cursor still fails closed even when workflowRunId matches 0 rows.
        await expect(db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: owner.id,
            workflowRunId: `missing-${randomUUID()}`,
            cursor: 'not-valid-base64-json',
            limit: 10,
        }))).rejects.toMatchObject({ code: 'review_comment_invalid_filter' });
        expect(ReviewCommentOperationError).toBeDefined();

        // 9. Grant revocation takes effect immediately on the next workflowRunId read.
        await db.artifactGrant.deleteMany({ where: { artifactId: directId } });
        const afterRevoke = await db.$transaction(tx => listReviewsInTx(tx, {
            actorAccountId: teammate.id,
            sharedWithTeamId: team.id,
            workflowRunId: directRunId,
            limit: 10,
        }));
        expect(afterRevoke).toEqual({ items: [], cursor: null });
    });
});
