import { randomBytes, randomUUID } from 'node:crypto';
import { encodeArtifactKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReviewGetHttpResponseV1Schema, ReviewListResponseV1Schema, ReviewSeenBeforeResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { db } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { resolveReviewAccessInTx } from './reviewAccess';
import { listReviewsInTx, readReviewHistoryInTx, readAdmittedReviewDetailInTx } from './reviewListService';
import { createReviewCommentOperations } from './comments/operations';
import { createSqlReviewCommentStore } from './comments/store';
import { registerReviewReadRoutes } from './readRoutes';
import { registerReviewCommentRoutes } from './comments/routes';
import { writeReviewRoundState } from './reviewRecordService';
import { executeReviewCommentTransportV1, type ReviewCommentTransportContextV1 } from '@happier-dev/protocol/reviews/comments/transport';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeCanonicalDomainSeparatedKeyedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { REVIEW_COMMENT_RESOURCE_COMMITMENT_DOMAIN_V1 } from '@happier-dev/protocol/reviews/comments/content';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';

type ExplainNode = Readonly<{
    'Relation Name'?: string;
    'Actual Rows': number;
    'Actual Loops': number;
    'Rows Removed by Filter'?: number;
    Plans?: readonly ExplainNode[];
}>;

function artifactRowsVisited(plan: ExplainNode): number {
    const here = plan['Relation Name'] === 'Artifact'
        ? (plan['Actual Rows'] + (plan['Rows Removed by Filter'] ?? 0)) * plan['Actual Loops'] : 0;
    return here + (plan.Plans ?? []).reduce((rows, node) => rows + artifactRowsVisited(node), 0);
}

describe('Review metadata demand', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let candidateStatements: DriverStatement[] | undefined;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'happier-review-list-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SQL_TELEMETRY: '1' },
            onPostgresStatement: statement => {
                if (statement.query.includes('"Artifact"') && /ORDER BY[\s\S]+"updatedAt"[\s\S]+LIMIT\b/i.test(statement.query)) {
                    candidateStatements?.push(statement);
                }
            },
        });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['plain', 'e2ee'] as const)('counts a fixed finding reported again by a later %s Review round', async mode => {
        const owner = await db.account.create({
            data: { encryptionMode: mode, ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}) },
        });
        const artifact = await db.artifact.create({ data: {
            id: randomUUID(), accountId: owner.id, kind: encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 }),
            header: mode === 'plain' ? Buffer.from(encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1 }), 'base64') : randomBytes(40),
            body: mode === 'plain' ? Buffer.from(encodePlainArtifactStoredContent({}), 'base64') : randomBytes(40),
            dataEncryptionKey: mode === 'plain' ? Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') : randomBytes(80),
        } });
        const reviewId = artifact.id;
        const actor = { kind: 'user', userId: owner.id } as const;
        const material = { type: 'dataKey', machineKey: randomBytes(32) } as const;
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
        const context: ReviewCommentTransportContextV1 = { accountId: owner.id, mode, material: null,
            resource: { reviewId, mode,
                open: async envelope => envelope.t === 'plain' ? envelope.v
                    : openAccountScopedBlobCiphertext({ kind: 'review_comment_sensitive', material, ciphertext: envelope.c })?.value,
                seal: async value => mode === 'plain' ? { t: 'plain', v: value }
                    : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'review_comment_sensitive', material,
                        payload: value, writePolicy, randomBytes }) },
                commitment: (purpose, input) => computeCanonicalDomainSeparatedKeyedDigest(material.machineKey,
                    REVIEW_COMMENT_RESOURCE_COMMITMENT_DOMAIN_V1, [reviewId, purpose, input]),
            },
        };
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        registerReviewReadRoutes(app);
        registerReviewCommentRoutes(app);
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };
        const writeRound = (currentRoundOrdinal: number, startedAt: number) => inTx(tx => writeReviewRoundState(tx, {
            ...(currentRoundOrdinal === 1 ? { isCreate: true as const } : {}),
            reviewId, actorAccountId: owner.id, metadata: { subjectKind: 'comparison', sourceKind: 'direct',
                state: 'completed', currentRoundOrdinal, startedAt, finishedAt: startedAt },
        }));
        const mutate = async (actionId: 'reviews.comments.create' | 'reviews.comments.transition', input: Record<string, unknown>) => {
            const result = await executeReviewCommentTransportV1({
                actionId, input: { ...input, reviewId, clientMutationId: randomUUID() }, actor, context, randomBytes,
                request: async request => {
                    const response = await app.inject({ method: request.method === 'get' ? 'GET' : 'POST',
                        url: request.path, headers, payload: request.body });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                },
            });
            return ReviewCommentV1Schema.parse((result as { comment: unknown }).comment);
        };
        const report = (roundOrdinal: number) => mutate('reviews.comments.create', {
            roundOrdinal, findingIdentity: 'a'.repeat(64), findingSeverity: 'blocker', anchor: { kind: 'file', filePath: 'a.ts' },
            snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the input.', authorIntent: 'open',
            appearance: { roundOrdinal, runId: `run-${roundOrdinal}`, reviewerId: 'codex' },
        });
        const transition = (comment: ReturnType<typeof ReviewCommentV1Schema.parse>, toState: 'open' | 'resolved') =>
            mutate('reviews.comments.transition', { commentId: comment.id, expectedState: comment.state,
                expectedServerRevision: comment.serverRevision, toState, reviewTriageStatus: 'accept',
                ...(toState === 'resolved' ? { reason: 'Repair landed.' } : {}) });
        const list = async (filters: object = {}) => {
            const response = await app.inject({ method: 'POST', url: '/v1/reviews/list', headers, payload: { reviewIds: [reviewId], ...filters } });
            expect(response.statusCode, response.body).toBe(200);
            return ReviewListResponseV1Schema.parse(response.json()).items;
        };
        const standing = async (needsDecision: number) => {
            const [item] = await list();
            expect(item?.counts).toMatchObject({ total: 1, needsDecision, blockingCount: needsDecision });
            expect(item?.needsYou).toMatchObject({ pendingDecisions: needsDecision > 0, needsYou: needsDecision > 0 });
            expect((await list({ scope: 'needsYou' })).map(row => row.reviewId)).toEqual(needsDecision ? [reviewId] : []);
            expect((await list({ needsDecision: true })).map(row => row.reviewId)).toEqual(needsDecision ? [reviewId] : []);
            expect((await list({ needsDecision: false })).map(row => row.reviewId)).toEqual(needsDecision ? [] : [reviewId]);
        };

        try {
            await writeRound(1, Date.now());
            const fixed = await transition(await report(1), 'resolved');
            const startedAt = fixed.transitions.at(-1)!.transitionedAt;
            await writeRound(2, startedAt);
            await standing(0);

            const repeated = await report(2);
            expect(repeated).toMatchObject({ id: fixed.id, state: 'resolved' });
            expect(await createSqlReviewCommentStore().listAppearances({ reviewId })).toEqual(expect.arrayContaining([
                expect.objectContaining({ commentId: fixed.id, roundOrdinal: 1 }),
                expect.objectContaining({ commentId: fixed.id, roundOrdinal: 2 }),
            ]));
            await standing(1);

            const fixedAgain = await transition(await transition(repeated, 'open'), 'resolved');
            expect(fixedAgain.transitions.at(-1)!.transitionedAt).toBeGreaterThan(startedAt);
            await standing(0);
        } finally { await app.close(); }
    });

    it('pages admitted grants and earlier finding links without loading unrelated Reviews', async () => {
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Accessible Review candidates' } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Review group' } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
            teamMembershipId: member.id, nativeContribution: true } });
        const parent = await db.artifactSharedFolder.create({ data: { name: 'Shared', accountId: owner.id } });
        const folder = await db.artifactSharedFolder.create({ data: { name: 'Child', accountId: owner.id, parentId: parent.id } });
        await db.artifactSharedFolderGrant.create({ data: { folderId: parent.id, principalKind: 'account',
            accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id } });

        const projectSourceId = randomUUID();
        const findingIdentity = randomUUID();
        const kind = encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 });
        const make = async (second: number, options: { owned?: boolean; folderOnly?: boolean; unclassified?: boolean; deleted?: boolean } = {}) => {
            const time = new Date(second * 1000);
            const accountId = options.owned ? reader.id : owner.id;
            const review = await db.artifact.create({ data: {
                id: randomUUID(), accountId, kind: options.unclassified ? null : kind,
                sharedFolderId: options.folderOnly ? folder.id : null, deletedAt: options.deleted ? time : null,
                header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(), createdAt: time, updatedAt: time,
                reviewMetadata: { create: { projectSourceId, subjectKind: 'comparison', sourceKind: 'direct',
                    state: 'completed', currentRoundOrdinal: 1, startedAt: time } },
            } });
            const comment = await db.reviewComment.create({ data: {
                id: randomUUID(), accountId, reviewId: review.id, threadId: randomUUID(),
                anchorFilePath: 'src/app.ts', anchorJson: JSON.stringify({ kind: 'file', filePath: 'src/app.ts' }),
                flagsJson: '{}', snapshotEnvelopeJson: JSON.stringify({ t: 'plain', v: { kind: 'none' } }),
                bodyEnvelopeJson: JSON.stringify({ t: 'plain', v: 'finding' }), bodyVersion: 1,
                authorJson: JSON.stringify({ kind: 'agent', agentId: 'claude', sessionId: 's1' }),
                editsJson: '[]', dispositionsJson: '{}', transitionsJson: '[]', state: 'open', findingIdentity,
                serverRevision: 1, createdAt: BigInt(time.getTime()), updatedAt: BigInt(time.getTime()),
            } });
            return { reviewId: review.id, commentId: comment.id, createdAt: time.getTime() };
        };
        const owned = await make(1, { owned: true });
        const direct = await make(2);
        const teamOnly = await make(3);
        const groupOnly = await make(4);
        const inherited = await make(5, { folderOnly: true });
        const deleted = await make(7, { deleted: true });
        const hidden = await make(8);
        const selected = await make(9, { owned: true });
        await db.artifactGrant.createMany({ data: [
            { artifactId: direct.reviewId, principalKind: 'account', accountId: reader.id },
            { artifactId: direct.reviewId, principalKind: 'team', teamId: team.id },
            { artifactId: teamOnly.reviewId, principalKind: 'team', teamId: team.id },
            { artifactId: groupOnly.reviewId, principalKind: 'group', teamGroupId: group.id },
            { artifactId: deleted.reviewId, principalKind: 'account', accountId: reader.id },
        ].map(grant => ({ ...grant, accessLevel: 'view' as const, createdByAccountId: owner.id })) });

        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        registerReviewReadRoutes(app);
        try {
            const token = await auth.createToken(reader.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const read = async (url: string, payload: object) => {
                const candidateRequests: number[] = [];
                const exactIdReads: number[] = [];
                const stop = observePrismaRequests(db, { after: ({ model, action, args, rawSql }, result) => {
                    if (!Array.isArray(result)) return;
                    if ((model === 'Artifact' && action === 'findMany' && args && typeof args === 'object' && 'orderBy' in args)
                        || (rawSql && /FROM\s+["`]Artifact["`]\s+a\s+JOIN\s+["`]ReviewMetadata["`]\s+m\b/i.test(rawSql)
                            && /ORDER BY[\s\S]+LIMIT/i.test(rawSql))) candidateRequests.push(result.length);
                    if (rawSql && /SELECT\s+a\."id"\s+FROM\s+"Artifact"\s+a\s+WHERE\s+a\."id"\s+IN/i.test(rawSql)) exactIdReads.push(result.length);
                } });
                try {
                    const { result: response, summary } = await captureSqlTelemetry(() =>
                        app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload }));
                    expect(response.statusCode, response.body).toBe(200);
                    return { body: response.json(), candidateRequests, exactIdReads, sql: summary?.sqlCount, bytes: Buffer.byteLength(response.body) };
                } finally { stop(); }
            };
            const first = await read('/v1/reviews/list', { projectSourceId, limit: 3 });
            const firstPage = ReviewListResponseV1Schema.parse(first.body);
            expect(firstPage.items.map(item => item.reviewId)).toEqual([selected, inherited, groupOnly].map(item => item.reviewId));
            expect(firstPage.cursor).toBeTypeOf('string');
            const second = await read('/v1/reviews/list', { projectSourceId, limit: 3, cursor: firstPage.cursor });
            const secondPage = ReviewListResponseV1Schema.parse(second.body);
            expect(secondPage.items.map(item => item.reviewId)).toEqual([teamOnly, direct, owned].map(item => item.reviewId));
            expect(secondPage.cursor).toBeNull();
            const candidatePlans: Readonly<{ scale: number; filtered: boolean; rows: number; statements: number | undefined; bytes: number }>[] = [];
            if (process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                for (const [from, to] of [[0, 1000], [1000, 10000]] as const) {
                    for (let offset = from; offset < to; offset += 200) {
                        const inventory = Array.from({ length: Math.min(200, to - offset) }, (_, index) => {
                            const position = offset + index;
                            return { id: randomUUID(), at: new Date(30_000 + position), matchesProject: position % 2 === 0 };
                        });
                        await db.artifact.createMany({ data: inventory.map(row => ({ id: row.id, accountId: owner.id, kind,
                            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
                            createdAt: row.at, updatedAt: row.at })) });
                        await db.reviewMetadata.createMany({ data: inventory.map(row => ({ artifactId: row.id,
                            projectSourceId: row.matchesProject ? projectSourceId : 'other-project', subjectKind: 'comparison',
                            sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: row.at })) });
                    }
                    await db.$executeRawUnsafe('ANALYZE');
                    for (const filter of [{ projectSourceId }, {}]) {
                        const statements: DriverStatement[] = [];
                        candidateStatements = statements;
                        let page: Awaited<ReturnType<typeof read>>;
                        try { page = await read('/v1/reviews/list', { ...filter, limit: 3 }); }
                        finally { candidateStatements = undefined; }
                        expect(ReviewListResponseV1Schema.parse(page.body).items.map(row => row.reviewId))
                            .toEqual([selected, inherited, groupOnly].map(row => row.reviewId));
                        expect(statements).toHaveLength(page.candidateRequests.length);
                        let rows = 0;
                        for (const statement of statements) {
                            const [explain] = await db.$queryRawUnsafe<{ 'QUERY PLAN': [{ Plan: ExplainNode }] }[]>(
                                `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement.query}`, ...statement.params);
                            rows += artifactRowsVisited(explain!['QUERY PLAN'][0].Plan);
                        }
                        const costs = { scale: to, filtered: Boolean(filter.projectSourceId), rows, statements: page.sql, bytes: page.bytes };
                        candidatePlans.push(costs);
                        console.info('[review-access-plan-cost]', JSON.stringify(costs));
                    }
                }
            }
            await make(6, { folderOnly: true, unclassified: true });
            const path = '/v1/reviews/history/list';
            const earlier = await read(path, { reviewId: selected.reviewId, findingIdentity });
            expect(ReviewSeenBeforeResponseV1Schema.parse(earlier.body).matches).toEqual([inherited, groupOnly, teamOnly, direct, owned]);
            const refused = await read(path, { reviewId: hidden.reviewId, findingIdentity });
            expect(ReviewSeenBeforeResponseV1Schema.parse(refused.body).matches).toEqual([]);
            console.info('[review-access-cost]', JSON.stringify({ first: first.candidateRequests, second: second.candidateRequests,
                listSql: [first.sql, second.sql], listBytes: [first.bytes, second.bytes], historySql: earlier.sql, earlierIdReads: earlier.exactIdReads, seenBeforeBytes: earlier.bytes }));
            expect(earlier.exactIdReads, 'one admission for the addressed Review and its earlier matches').toHaveLength(1);
            expect(first.candidateRequests).toHaveLength(1);
            expect(second.candidateRequests).toHaveLength(1);
            expect(first.candidateRequests[0]).toBeLessThanOrEqual(firstPage.items.length + 1);
            expect(second.candidateRequests[0]).toBeLessThanOrEqual(secondPage.items.length);
            for (const filtered of [false, true]) {
                const [small, large] = candidatePlans.filter(row => row.filtered === filtered);
                if (!small || !large) continue;
                expect(large.bytes).toBe(small.bytes);
                expect(large.statements).toBe(small.statements);
                expect(large.rows).toBeLessThanOrEqual(small.rows);
            }
        } finally { await app.close(); }
    });

    it('pages My work across owned Reviews and open requests after collective settlement', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const peer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const projectSourceId = randomUUID();
        const make = async (second: number, accountId = owner.id, source = projectSourceId) => {
            const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId,
                header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(), updatedAt: new Date(second * 1000),
                reviewMetadata: { create: { projectSourceId: source, subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
                    currentRoundOrdinal: 2, startedAt: new Date(second * 1000) } },
            } });
            if (accountId !== reader.id) await db.artifactGrant.create({ data: {
                artifactId: artifact.id, principalKind: 'account', accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id,
            } });
            return artifact.id;
        };
        const request = (reviewId: string, accounts: string[], roundOrdinal = 2) => db.reviewRequestedReviewer.create({ data: {
            reviewId, roundOrdinal, required: true, principalKey: randomUUID(), principal: { kind: 'account', accountId: accounts[0]! },
            eligibleAccounts: { create: accounts.map(accountId => ({ accountId })) },
        } });
        const submit = (reviewId: string, roundOrdinal = 2) => db.reviewVerdict.create({ data: {
            reviewId, roundOrdinal, accountId: peer.id, verdict: 'approve',
        } });
        const owned = await make(1, reader.id);
        const separate = await make(2);
        await request(separate, [reader.id, peer.id]);
        await submit(separate);
        await request(separate, [reader.id]);
        await db.artifactGrant.create({ data: { artifactId: separate, principalKind: 'account', accountId: peer.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const settled = await make(3);
        await request(settled, [reader.id, peer.id]);
        await submit(settled);
        const current = await make(7);
        await request(current, [reader.id, peer.id]);
        await submit(current, 1);
        const stale = await make(4);
        await request(stale, [reader.id], 1);
        const passive = await make(5);
        await request(passive, [peer.id]);
        const unavailable = await make(6);
        await request(unavailable, [reader.id]);
        await db.artifactGrant.deleteMany({ where: { artifactId: unavailable } });

        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        registerReviewReadRoutes(app);
        try {
            const token = await auth.createToken(reader.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const peerToken = await auth.createToken(peer.id, undefined,
                { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const inject = (payload: object, bearer = token) => app.inject({ method: 'POST', url: '/v1/reviews/list',
                headers: { authorization: `Bearer ${bearer}` }, payload });
            const read = async (payload: object, bearer = token) => {
                const response = await inject(payload, bearer);
                expect(response.statusCode, response.body).toBe(200);
                return ReviewListResponseV1Schema.parse(response.json());
            };
            const ordinary = await read({ limit: 10, projectSourceId });
            expect(ordinary.items.map(row => row.reviewId)).toEqual([current, passive, stale, settled, separate, owned]);
            expect(ordinary.items.find(row => row.reviewId === settled)?.needsYou.requestedVerdict).toBe(false);

            const attention = { scope: 'needsYou', limit: 1, projectSourceId };
            const firstDebt = await read(attention);
            expect(firstDebt.items.map(row => row.reviewId)).toEqual([current]);
            expect(firstDebt.cursor).toEqual(expect.any(String));
            const nextDebt = await read({ ...attention, cursor: firstDebt.cursor });
            expect(nextDebt.items.map(row => row.reviewId)).toEqual([separate]);
            expect(nextDebt.cursor).toBeNull();

            const input = { scope: 'myWork', limit: 1, projectSourceId };
            const captureFirst = async () => {
                const joins: { rows: number; bytes: number }[] = [];
                const stop = observePrismaRequests(db, { after: ({ rawSql }, result) => {
                    if (rawSql?.includes('ReviewRequestedReviewerAccount') && rawSql.includes('caller') && Array.isArray(result)) {
                        joins.push({ rows: result.length, bytes: Buffer.byteLength(JSON.stringify(result)) });
                    }
                } });
                try { return { page: await read(input), joins }; }
                finally { stop(); }
            };
            const baseline = await captureFirst();
            const otherSource = randomUUID();
            for (let second = 20; second < 28; second++) {
                await request(await make(second, owner.id, otherSource), [reader.id, peer.id]);
            }
            const measured = await captureFirst();
            expect(baseline.joins.length).toBeGreaterThan(0);
            expect(measured).toEqual(baseline);
            const first = measured.page;
            expect(first.items.map(row => row.reviewId)).toEqual([current]);
            expect(first.items[0]?.needsYou).toEqual(ordinary.items[0]?.needsYou);
            expect((await inject({ limit: 1, cursor: first.cursor })).statusCode).toBe(400);
            const second = await read({ ...input, cursor: first.cursor });
            expect(second.items.map(row => row.reviewId)).toEqual([separate]);
            expect(second.items[0]?.needsYou.requestedVerdict).toBe(true);
            const third = await read({ ...input, cursor: second.cursor });
            expect(third.items.map(row => row.reviewId)).toEqual([owned]);
            expect(third.cursor).toBeNull();

            const attentionReads: string[] = [];
            const stop = observePrismaRequests(db, { before: ({ model, action, rawSql }) => {
                if (action === 'findMany' && (model === 'ReviewRequestedReviewer' || model === 'ReviewVerdict')) {
                    attentionReads.push(model);
                } else if (rawSql?.includes('ReviewRequestedReviewerAccount') && rawSql.includes('caller')) {
                    attentionReads.push('request-state');
                }
            } });
            let peerPage: Awaited<ReturnType<typeof read>>;
            try { peerPage = await read({ projectSourceId, limit: 10 }, peerToken); }
            finally { stop(); }
            expect(peerPage.items.map(item => item.reviewId)).toEqual([separate]);
            expect(peerPage.items[0]?.needsYou).toMatchObject({ requestedVerdict: false, needsYou: false });
            expect(ordinary.items.find(row => row.reviewId === separate)?.needsYou).toEqual(second.items[0]?.needsYou);
            expect((await read({ ...input, limit: 10 }, peerToken)).items).toEqual([]);
            console.info('[review-collective-attention-cost]', { reads: attentionReads });
            expect(attentionReads).toEqual(['request-state']);
        } finally {
            await app.close();
        }
    });

    it.each(['direct share', 'Team access', 'shared folder'] as const)('pages actionable Reviews ahead of newer View findings for %s', async mode => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = mode === 'Team access' ? await db.team.create({ data: { name: 'Attention paging' } }) : undefined;
        if (team) await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });
        const projectSourceId = randomUUID();
        const make = async (second: number, accessLevel: 'view' | 'edit' | 'admin') => {
            const at = new Date(second * 1000);
            const folder = mode === 'shared folder' ? await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Attention paging' } }) : undefined;
            const { id } = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id, sharedFolderId: folder?.id,
                kind: encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 }),
                header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(), updatedAt: at,
                reviewMetadata: { create: { projectSourceId, subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
                    currentRoundOrdinal: 1, startedAt: at } },
            } });
            if (folder) {
                await db.artifactSharedFolderGrant.create({ data: { folderId: folder.id, createdByAccountId: owner.id,
                    principalKind: 'account', accountId: reader.id, accessLevel: accessLevel === 'view' ? 'comment' : accessLevel } });
            } else {
                await db.artifactGrant.create({ data: { artifactId: id, accessLevel, createdByAccountId: owner.id,
                    ...(team ? { principalKind: 'team', teamId: team.id } : { principalKind: 'account', accountId: reader.id }),
                } });
            }
            const commentId = randomUUID();
            await db.$executeRaw`INSERT INTO review_comments (id, account_id, review_id, finding_identity,
                thread_id, state, flags_json, anchor_json, snapshot_envelope_json, body_envelope_json, body_version,
                author_json, edits_json, dispositions_json, transitions_json, server_revision, created_at, updated_at)
                VALUES (${commentId}, ${owner.id}, ${id}, ${commentId}, ${commentId}, 'open', '{}', '{}', '{}', '{}', 1, '{}', '[]', '{}', '[]', 1, 1000, 1000)`;
            return id;
        };
        const older = await make(1, 'admin');
        const requested = await make(2, 'view');
        await db.reviewRequestedReviewer.create({ data: {
            reviewId: requested, roundOrdinal: 1, required: true, principalKey: randomUUID(),
            principal: { kind: 'account', accountId: reader.id },
            eligibleAccounts: { create: { accountId: reader.id } },
        } });
        const actionable = await make(3, 'edit');
        await make(4, 'view');
        await make(5, 'view');
        await make(6, 'view');
        if (team) await db.artifactGrant.create({ data: { artifactId: actionable, principalKind: 'account',
            accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id } });

        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        registerReviewReadRoutes(app);
        try {
            const token = await auth.createToken(reader.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const read = async (payload: object) => {
                const response = await app.inject({ method: 'POST', url: '/v1/reviews/list', headers: { authorization: `Bearer ${token}` }, payload });
                expect(response.statusCode, response.body).toBe(200);
                return ReviewListResponseV1Schema.parse(response.json());
            };
            for (const selector of team ? [{}, { sharedWithTeamId: team.id }] : [{}]) {
                const input = { ...selector, projectSourceId, scope: 'needsYou', limit: 2 };
                const exact = await read({ ...selector, reviewIds: [actionable], limit: 1 });
                expect(exact.items.map(row => row.reviewId)).toEqual([actionable]);
                expect(exact.cursor).toBeNull();
                const first = await read(input);
                expect(first.items.map(row => row.reviewId)).toEqual([actionable, requested]);
                expect(first.items[1]?.needsYou).toMatchObject({ requestedVerdict: true, pendingDecisions: false });
                expect(first.cursor).toEqual(expect.any(String));
                const next = await read({ ...input, cursor: first.cursor });
                expect(next.items.map(row => row.reviewId)).toEqual([older]);
                expect(next.cursor).toBeNull();
            }
        } finally { await app.close(); }
    });

    it('discovers a Review owned by a Team without a grant and respects who may decide', async () => {
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Team Review owners' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: manager.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' },
        ] });
        const projectSourceId = randomUUID();
        const createReview = async (owner: { accountId: string } | { ownerTeamId: string; teamEncryptionMode: 'plain' }, at: number) => (await db.artifact.create({ data: {
            id: randomUUID(), ...owner, createdAt: new Date(at), updatedAt: new Date(at),
            kind: encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 }),
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
            reviewMetadata: { create: { projectSourceId, subjectKind: 'comparison', sourceKind: 'direct',
                state: 'completed', currentRoundOrdinal: 1, startedAt: new Date(1) } },
        } })).id;
        const teamOwner = { ownerTeamId: team.id, teamEncryptionMode: 'plain' } as const;
        // The member's own Review waits for them behind a page of newer ones that only the manager decides.
        const own = await createReview({ accountId: member.id }, 1000);
        await createReview(teamOwner, 2000);
        const id = await createReview(teamOwner, 3000);
        const addFinding = async (reviewId: string) => {
            const findingId = randomUUID();
            await db.$executeRaw`INSERT INTO review_comments (id, account_id, review_id, finding_identity,
                thread_id, state, flags_json, anchor_json, snapshot_envelope_json, body_envelope_json, body_version,
                author_json, edits_json, dispositions_json, transitions_json, server_revision, created_at, updated_at)
                VALUES (${findingId}, ${manager.id}, ${reviewId}, ${findingId}, ${findingId}, 'open', '{}', '{}', '{}', '{}', 1, '{}', '[]', '{}', '[]', 1, 1000, 1000)`;
        };
        for (const review of await db.artifact.findMany({ where: { reviewMetadata: { is: { projectSourceId } } }, select: { id: true } })) await addFinding(review.id);

        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        registerReviewReadRoutes(app);
        try {
            for (const [account, canOpen, canDecide] of [[manager, true, true], [member, true, false], [outsider, false, false]] as const) {
                const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                const post = (url: string, payload: object) => app.inject({ method: 'POST', url,
                    headers: { authorization: `Bearer ${token}` }, payload });
                const detail = await post('/v1/reviews/get', { reviewId: id });
                expect(detail.statusCode, detail.body).toBe(canOpen ? 200 : 404);
                if (canOpen) {
                    const opened = ReviewGetHttpResponseV1Schema.parse(detail.json());
                    expect(opened.review.counts.needsDecision).toBe(1);
                }

                const read = async (filters: object) => {
                    const result = await post('/v1/reviews/list', { projectSourceId, limit: 1, ...filters });
                    expect(result.statusCode, result.body).toBe(200);
                    return ReviewListResponseV1Schema.parse(result.json()).items;
                };
                expect.soft((await read({})).map(row => row.reviewId)).toEqual(canOpen ? [id] : []);
                expect.soft((await read({ scope: 'needsYou' })).map(row => row.reviewId)).toEqual(canDecide ? [id] : canOpen ? [own] : []);
            }
        } finally { await app.close(); }
    });

    it('includes my own Team Reviews in My work while keeping the ordinary Team access scope', async () => {
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Team My work' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const projectSourceId = randomUUID();
        const make = async (accountId: string, shared: boolean) => {
            const { id } = await db.artifact.create({ data: {
                id: randomUUID(), accountId, kind: encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 }),
                header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
                reviewMetadata: { create: { projectSourceId, subjectKind: 'comparison', sourceKind: 'direct',
                    state: 'completed', currentRoundOrdinal: 1, startedAt: new Date(1) } },
            } });
            if (shared) await db.artifactGrant.create({ data: {
                artifactId: id, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: accountId,
            } });
            return id;
        };
        const mine = await make(reader.id, true);
        const passive = await make(owner.id, true);
        await make(reader.id, false);
        const filters = { actorAccountId: reader.id, sharedWithTeamId: team.id, projectSourceId, limit: 10 };
        const ordinary = await inTx(tx => listReviewsInTx(tx, filters));
        const myWork = await inTx(tx => listReviewsInTx(tx, { ...filters, scope: 'myWork' }));
        expect(new Set(ordinary.items.map(row => row.reviewId))).toEqual(new Set([mine, passive]));
        expect(myWork.items.map(row => row.reviewId)).toEqual([mine]);
        expect(myWork.cursor).toBeNull();
    });

    it('finds sparse matches before LIMIT, includes clean Reviews and binds tied continuation to its filter', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const older = new Date('2026-01-01');
        const make = async (projectSourceId: string, at: Date) => {
            const artifactId = randomUUID();
            await db.artifact.create({ data: { id: artifactId, accountId: owner.id, header: new Uint8Array(), body: new Uint8Array(),
                dataEncryptionKey: new Uint8Array(), updatedAt: at } });
            await db.$executeRaw`INSERT INTO "ReviewMetadata" ("artifactId", "projectSourceId", "subjectKind", "sourceKind", "state", "currentRoundOrdinal", "startedAt")
                VALUES (${artifactId}, ${projectSourceId}, 'comparison', 'direct', 'completed', 1, ${at})`;
            return artifactId;
        };
        const matches = [await make('selected', older), await make('selected', older)].sort().reverse();
        for (let i = 0; i < 12; i++) await make('other', new Date());
        const input = { actorAccountId: owner.id, projectSourceId: 'selected', limit: 1 };
        const first = await inTx(tx => listReviewsInTx(tx, input));
        expect(first.items.map(row => row.reviewId)).toEqual(matches.slice(0, 1));
        expect(first.items[0]?.counts).toEqual({ total: 0, needsDecision: 0, findingsBySeverity: {}, blockingCount: 0 });
        expect(first.cursor).toBeTypeOf('string');
        const second = await inTx(tx => listReviewsInTx(tx, { ...input, cursor: first.cursor! }));
        expect(second.items.map(row => row.reviewId)).toEqual(matches.slice(1));
        await expect(inTx(tx => listReviewsInTx(tx, { ...input, projectSourceId: 'other', cursor: first.cursor! })))
            .rejects.toMatchObject({ code: 'review_comment_invalid_filter' });
        for (const cursor of ['not-json', Buffer.from(JSON.stringify({ id: matches[0], updatedAt: Number.MAX_VALUE, filters: { projectSourceId: 'selected' } })).toString('base64url')]) {
            await expect(inTx(tx => listReviewsInTx(tx, { ...input, cursor })))
                .rejects.toMatchObject({ code: 'review_comment_invalid_filter' });
        }
        const spaceId = randomUUID();
        const manual = await make('other', new Date(older.getTime() - 1000));
        await db.resourceSpaceMembership.create({ data: { accountId: owner.id, spaceId, resourceKind: 'artifact', resourceId: manual } });
        const manualPage = await inTx(tx => listReviewsInTx(tx, { ...input, spaceId, spaceMembershipMode: 'manual_only' }));
        expect(manualPage.items.map(row => row.reviewId)).toEqual([manual]);
        expect(manualPage.cursor).toBeNull();
        const combined = await inTx(tx => listReviewsInTx(tx, { ...input, spaceId, spaceMembershipMode: 'filter_or_manual', limit: 3 }));
        expect(combined.items.map(row => row.reviewId)).toEqual([...matches, manual]);
        const otherOrganizer = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.resourceSpaceMembership.create({ data: { accountId: otherOrganizer.id, spaceId, resourceKind: 'artifact', resourceId: matches[0]! } });
        const personal = await inTx(tx => listReviewsInTx(tx, { ...input, spaceId, spaceMembershipMode: 'manual_only' }));
        expect(personal.items.map(row => row.reviewId)).toEqual([manual]);
        expect(await inTx(tx => readReviewHistoryInTx(tx, { actorAccountId: owner.id, workflowId: 'absent', reviewId: matches[0]! })))
            .toEqual({ previousReviewId: null, items: [] });
    });

    it('pages sparse project findings needing decisions without counting replies or repeated reviewer appearances', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const projectSourceId = randomUUID();
        const tiedAt = new Date('2026-01-01');
        const operations = createReviewCommentOperations(createSqlReviewCommentStore(), {
            now: () => 1, createId: () => randomUUID(),
        });
        const make = async (project: string, pending: boolean, at: Date) => {
            const reviewId = randomUUID();
            await db.artifact.create({ data: { id: reviewId, accountId: owner.id,
                header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(), updatedAt: at } });
            await db.reviewMetadata.create({ data: { artifactId: reviewId, projectSourceId: project,
                subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: at } });
            if (pending) {
                const access = await inTx(tx => resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId }));
                if (!access) throw new Error('Owner Review fixture was not admitted');
                const principal = { accountId: owner.id, storageMode: 'plain' as const,
                    actor: { kind: 'user' as const, userId: owner.id }, reviewAccess: access };
                const input = { reviewId, findingIdentity: randomUUID().replaceAll('-', '').repeat(2),
                    anchor: { kind: 'file' as const, filePath: 'src/input.ts' }, snapshot: { kind: 'none' as const, capturedAt: 1 },
                    body: 'Validate the input before using it.', authorIntent: 'open' as const };
                const first = await operations.create({ ...principal, input: { ...input, clientMutationId: randomUUID(),
                    appearance: { roundOrdinal: 1, runId: `${reviewId}-run`, reviewerId: 'reviewer-a' } } });
                const repeated = await operations.create({ ...principal, input: { ...input, clientMutationId: randomUUID(),
                    appearance: { roundOrdinal: 1, runId: `${reviewId}-run`, reviewerId: 'reviewer-b' } } });
                expect(repeated.comment.id).toBe(first.comment.id);
                await operations.reply({ ...principal, input: { reviewId, parentCommentId: repeated.comment.id,
                    expectedParentServerRevision: repeated.comment.serverRevision, body: 'Investigating this finding.', clientMutationId: randomUUID() } });
                await db.artifact.update({ where: { id: reviewId }, data: { updatedAt: at } });
            }
            return reviewId;
        };
        const matches = [await make(projectSourceId, true, tiedAt), await make(projectSourceId, true, tiedAt)].sort().reverse();
        for (let index = 0; index < 12; index++) await make(projectSourceId, false, new Date());
        await make(randomUUID(), true, new Date());

        const input = { actorAccountId: owner.id, projectSourceId, needsDecision: true, limit: 1 };
        const first = await inTx(tx => listReviewsInTx(tx, input));
        expect(first.items.map(row => ({ id: row.reviewId, counts: row.counts })))
            .toEqual([{ id: matches[0], counts: { total: 1, needsDecision: 1, findingsBySeverity: {}, blockingCount: 0 } }]);
        expect(first.cursor).toEqual(expect.any(String));
        const second = await inTx(tx => listReviewsInTx(tx, { ...input, cursor: first.cursor! }));
        expect(second.items.map(row => ({ id: row.reviewId, counts: row.counts })))
            .toEqual([{ id: matches[1], counts: { total: 1, needsDecision: 1, findingsBySeverity: {}, blockingCount: 0 } }]);
        expect(second.cursor).toBeNull();
        const debt = await inTx(tx => listReviewsInTx(tx, {
            actorAccountId: owner.id, projectSourceId, scope: 'needsYou', limit: 10,
        }));
        expect(debt.items.map(row => row.reviewId)).toEqual(matches);
        expect(debt.cursor).toBeNull();
    });

    it('groups only authorized workflow history and never imports a decision from another Review', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const workflowId = randomUUID();
        const make = async (accountId: string, sequence: number, workflow = workflowId) => {
            const id = randomUUID();
            const at = new Date(sequence * 1000);
            await db.artifact.create({ data: { id, accountId, header: new Uint8Array(), body: new Uint8Array(),
                dataEncryptionKey: new Uint8Array(), createdAt: at, updatedAt: at } });
            await db.$executeRaw`INSERT INTO "ReviewMetadata" ("artifactId", "projectSourceId", "workflowId", "subjectKind", "sourceKind", "state", "currentRoundOrdinal", "startedAt")
                VALUES (${id}, NULL, ${workflow}, 'repository', 'workflow', 'completed', 1, ${at})`;
            return id;
        };
        const earlier = await make(owner.id, 1);
        const previous = await make(owner.id, 2);
        const current = await make(owner.id, 3);
        const privateReview = await make(outsider.id, 0);
        const unrelated = await make(owner.id, 0, randomUUID());
        const root = async (reviewId: string, accountId: string, decision: string | null) => {
            const id = randomUUID();
            await db.$executeRaw`INSERT INTO review_comments (id, account_id, review_id, finding_identity, review_triage_status,
                thread_id, state, flags_json, anchor_json, snapshot_envelope_json, body_envelope_json, body_version,
                author_json, edits_json, dispositions_json, transitions_json, server_revision, created_at, updated_at)
                VALUES (${id}, ${accountId}, ${reviewId}, 'same-identity', ${decision}, ${id}, 'open', '{}', '{}', '{}', '{}', 1, '{}', '[]', '{}', '[]', 1, 1000, 1000)`;
            return id;
        };
        const firstRoot = await root(earlier, owner.id, 'reject');
        const priorRoot = await root(previous, owner.id, 'accept');
        const currentRoot = await root(current, owner.id, null);
        await root(privateReview, outsider.id, null);
        await root(unrelated, owner.id, null);
        for (const [reviewId, commentId, roundOrdinal, runId, reviewerId] of [
            [earlier, firstRoot, 1, 'early-run', 'engine-a'],
            [previous, priorRoot, 1, 'prior-run', 'engine-a'],
            [previous, priorRoot, 1, 'prior-run', 'engine-b'],
            [previous, priorRoot, 2, 'second-round-run', 'engine-a'],
            [current, currentRoot, 1, 'current-run', 'engine-a'],
        ] as const) {
            await db.reviewCommentAppearance.create({ data: { reviewId, commentId, roundOrdinal, runId, reviewerId,
                sourceKey: `${runId}-${reviewerId}`, machineId: 'machine-one', sessionId: 'session-one' } });
        }
        const history = await inTx(tx => readReviewHistoryInTx(tx, { actorAccountId: owner.id, workflowId, reviewId: current }));
        expect(history).toMatchObject({ previousReviewId: previous, items: [{ findingIdentity: 'same-identity', priorReviewCount: 2,
            firstObservedAt: 1000, inCurrentReview: true, inPreviousReview: true, newSincePrevious: false, openReviewCount: 0 }] });
        expect(history.items[0]).toHaveProperty('priorRunCount', 3);
        expect(history.items[0]).toHaveProperty('currentAppearances', [{ roundOrdinal: 1, runId: 'current-run', reviewerId: 'engine-a', machineId: 'machine-one', sessionId: 'session-one' }]);
        expect(history.items[0]).toHaveProperty('previousAppearances', expect.arrayContaining([
            expect.objectContaining({ roundOrdinal: 1, runId: 'prior-run', reviewerId: 'engine-a' }),
            expect.objectContaining({ roundOrdinal: 1, runId: 'prior-run', reviewerId: 'engine-b' }),
            expect.objectContaining({ roundOrdinal: 2, runId: 'second-round-run', reviewerId: 'engine-a' }),
        ]));
        const measures: Readonly<{ inventory: number; rows: number; bytes: number }>[] = [];
        let inventory = 0;
        for (const size of [1000, 10000]) {
            while (inventory < size) {
                const ids = Array.from({ length: Math.min(500, size - inventory) }, () => randomUUID());
                await db.artifact.createMany({ data: ids.map(id => ({ id, accountId: owner.id,
                    header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() })) });
                await db.reviewMetadata.createMany({ data: ids.map(artifactId => ({ artifactId,
                    workflowId: `unrelated-${workflowId}`, subjectKind: 'repository', sourceKind: 'workflow',
                    state: 'completed', currentRoundOrdinal: 1, startedAt: new Date(0) })) });
                inventory += ids.length;
            }
            const reads: Readonly<{ rows: number; bytes: number }>[] = [];
            const measured = await inTx(async tx => {
                const raw = tx.$queryRaw;
                // Observe the genuine database boundary, preserving the real grouping and authorization query.
                tx.$queryRaw = new Proxy(raw, { apply: async (target, thisArg, args) => {
                    const rows: unknown = await Reflect.apply(target, thisArg, args);
                    if (Array.isArray(rows)) reads.push({ rows: rows.length,
                        bytes: Buffer.byteLength(JSON.stringify(rows, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value)) });
                    return rows;
                } });
                try { return await readReviewHistoryInTx(tx, { actorAccountId: owner.id, workflowId, reviewId: current }); }
                finally { tx.$queryRaw = raw; }
            });
            expect(measured).toEqual(history);
            // One current and three predecessor appearances; older runs remain grouped counts.
            expect(reads.map(read => read.rows)).toEqual([4]);
            measures.push({ inventory, ...reads[0]! });
            console.info(`[review-workflow-history] provider=${process.env.HAPPIER_DB_PROVIDER ?? 'sqlite'} unrelatedReviews=${inventory} queries=${reads.length} rows=${reads[0]!.rows} bytes=${reads[0]!.bytes}`);
        }
        expect(measures[1]!.bytes).toBe(measures[0]!.bytes);
        const firstHistory = await inTx(tx => readReviewHistoryInTx(tx, { actorAccountId: owner.id, workflowId, reviewId: earlier }));
        expect(firstHistory).toMatchObject({ previousReviewId: null, items: [{ priorReviewCount: 0, priorRunCount: 0, newSincePrevious: null }] });
        const page = await inTx(tx => listReviewsInTx(tx, { actorAccountId: owner.id, workflowId, needsDecision: true, limit: 1 }));
        expect(page.items.map(row => row.reviewId)).toEqual([current]);
        expect(page.items[0]?.counts).toEqual({ total: 1, needsDecision: 1, findingsBySeverity: {}, blockingCount: 0 });
        const detail = await inTx(async tx => {
            const access = await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId: current, includeDetail: true });
            return access && readAdmittedReviewDetailInTx(tx, access);
        });
        expect(detail).toMatchObject({
            reviewId: current, state: 'completed', currentRoundOrdinal: 1, workflowId,
            counts: { total: 1, needsDecision: 1 },
        });
        expect(await inTx(tx => resolveReviewAccessInTx(tx, { actorAccountId: owner.id,
            reviewId: 'absent-admitted-review', includeDetail: true }))).toBeNull();
        const countOpenElsewhere = async () => (await inTx(tx => readReviewHistoryInTx(tx,
            { actorAccountId: owner.id, workflowId, reviewId: current }))).items[0]?.openReviewCount;
        await db.reviewComment.update({ where: { id: priorRoot }, data: { reviewTriageStatus: null } });
        expect(await countOpenElsewhere()).toBe(1);
        await db.reviewComment.update({ where: { id: currentRoot }, data: { reviewTriageStatus: 'accept' } });
        expect(await countOpenElsewhere()).toBe(1);

        // A finding this Review did not find again names the latest earlier Review where it still waits for a decision.
        await db.reviewComment.update({ where: { id: firstRoot }, data: { reviewTriageStatus: null } });
        await db.reviewComment.delete({ where: { id: currentRoot } });
        const earlierOnly = async () => (await inTx(tx => readReviewHistoryInTx(tx,
            { actorAccountId: owner.id, workflowId, reviewId: current }))).items;
        expect(await earlierOnly()).toMatchObject([{ inCurrentReview: false, openReviewCount: 2,
            latestOpen: { reviewId: previous, commentId: priorRoot, createdAt: 2000 } }]);
        await db.reviewComment.update({ where: { id: priorRoot }, data: { reviewTriageStatus: 'accept' } });
        expect(await earlierOnly()).toMatchObject([{ openReviewCount: 1, latestOpen: { reviewId: earlier, commentId: firstRoot, createdAt: 1000 } }]);
        await db.reviewComment.update({ where: { id: firstRoot }, data: { reviewTriageStatus: 'reject' } });
        expect((await earlierOnly())[0]).not.toHaveProperty('latestOpen');
    });

    it('selects received Account, Team and Group Review candidates before paging', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Review audience' } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Reviewers' } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: member.id } });
        const expected: string[] = [];
        for (const principalKind of ['account', 'team', 'group'] as const) {
            const reviewId = randomUUID();
            expected.push(reviewId);
            await db.artifact.create({ data: { id: reviewId, accountId: owner.id, kind: encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 }), header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
            await db.$executeRaw`INSERT INTO "ReviewMetadata" ("artifactId", "projectSourceId", "subjectKind", "sourceKind", "state", "currentRoundOrdinal", "startedAt")
                VALUES (${reviewId}, ${team.id}, 'comparison', 'direct', 'completed', 1, ${new Date()})`;
            await db.artifactGrant.create({ data: { artifactId: reviewId, principalKind, accessLevel: 'view', createdByAccountId: owner.id,
                ...(principalKind === 'account' ? { accountId: reader.id } : principalKind === 'team' ? { teamId: team.id } : { teamGroupId: group.id }) } });
        }
        const seen: string[] = [];
        let cursor: string | undefined;
        do {
            const page = await inTx(tx => listReviewsInTx(tx, { actorAccountId: reader.id, projectSourceId: team.id, limit: 1, cursor }));
            seen.push(...page.items.map(row => row.reviewId));
            cursor = page.cursor ?? undefined;
        } while (cursor);
        expect(new Set(seen)).toEqual(new Set(expected));
        expect(seen).toHaveLength(3);
        const exact = await inTx(tx => listReviewsInTx(tx, { actorAccountId: reader.id, reviewIds: [expected[2]!], limit: 1 }));
        expect(exact.items.map(row => row.reviewId)).toEqual([expected[2]]);
        expect(exact.cursor).toBeNull();
        const scoped = { actorAccountId: reader.id, sharedWithTeamId: team.id, projectSourceId: team.id };
        const firstTeam = await inTx(tx => listReviewsInTx(tx, { ...scoped, limit: 1 }));
        expect(firstTeam.cursor).toBeTruthy();
        const secondTeam = await inTx(tx => listReviewsInTx(tx, { ...scoped, limit: 1, cursor: firstTeam.cursor! }));
        expect(new Set([...firstTeam.items, ...secondTeam.items].map(row => row.reviewId))).toEqual(new Set(expected.slice(1)));
        expect(secondTeam.cursor).toBeNull();
        const selectedTeam = await inTx(tx => listReviewsInTx(tx, { ...scoped, reviewIds: [expected[0]!, expected[2]!], limit: 1 }));
        expect(selectedTeam.items.map(row => row.reviewId)).toEqual([expected[2]]);
        const admitDetail = (reviewId: string) => inTx(tx => resolveReviewAccessInTx(tx, {
            actorAccountId: reader.id, reviewId, includeDetail: true,
        }));
        for (const reviewId of expected) expect(await admitDetail(reviewId)).toMatchObject({ reviewId, level: 'view' });
        await db.teamMembership.update({ where: { id: member.id }, data: { status: 'suspended' } });
        const after = await inTx(tx => listReviewsInTx(tx, { actorAccountId: reader.id, projectSourceId: team.id, limit: 10 }));
        expect(after.items.map(row => row.reviewId)).toEqual([expected[0]]);
        expect(await inTx(tx => listReviewsInTx(tx, { actorAccountId: reader.id, reviewIds: [expected[2]!], limit: 1 })))
            .toEqual({ items: [], cursor: null });
        const [accountReview, ...memberReviews] = expected;
        expect(await admitDetail(accountReview!)).toMatchObject({ level: 'view' });
        for (const reviewId of memberReviews) expect(await admitDetail(reviewId)).toBeNull();
    });

    it('pages Reviews from a set of source Sessions with the same access, space and Workflow rules', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Source Session Review readers' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });

        const sourceSessionIds = Array.from({ length: 20 }, () => randomUUID());
        const outsideSourceSessionId = randomUUID();
        await db.session.createMany({ data: [...sourceSessionIds, outsideSourceSessionId].map(id => ({
            id, accountId: owner.id, tag: id, metadata: '{}', encryptionMode: 'plain',
        })) });
        await db.sessionGrant.create({ data: { sessionId: sourceSessionIds[0]!, principalKind: 'account',
            accountId: outsider.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const kind = encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 });
        const storedReview = async (sourceSessionId: string, index: number, accountId: string, currentRoundOrdinal = 1) => {
            const at = new Date(1_750_000_000_000 - index * 1000);
            const { id } = await db.artifact.create({ data: {
                id: randomUUID(), accountId, kind, updatedAt: at,
                header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
                reviewMetadata: { create: { sourceSessionId, sourceSessionSeq: index + 10, subjectKind: 'comparison',
                    sourceKind: 'direct', state: 'completed', currentRoundOrdinal, startedAt: at } },
            } });
            return id;
        };
        const first = await storedReview(sourceSessionIds[0]!, 0, owner.id, 2);
        await db.artifactGrant.create({ data: { artifactId: first, principalKind: 'team', teamId: team.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const firstRun = randomUUID();
        const laterRun = randomUUID();
        await db.reviewWorkflowRun.createMany({ data: [
            { reviewId: first, roundOrdinal: 1, runId: firstRun },
            { reviewId: first, roundOrdinal: 2, runId: laterRun },
        ] });
        const expected = [first];
        for (const [index, sourceSessionId] of sourceSessionIds.entries()) {
            if (index > 0) expected.push(await storedReview(sourceSessionId, index, reader.id));
        }
        await storedReview(sourceSessionIds[0]!, -2, owner.id);
        const manual = await storedReview(outsideSourceSessionId, -1, reader.id);
        const spaceId = randomUUID();
        await db.resourceSpaceMembership.create({ data: { accountId: reader.id, spaceId, resourceKind: 'artifact', resourceId: manual } });

        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        registerReviewReadRoutes(app);
        try {
            const tokenFor = (accountId: string) => auth.createToken(accountId, undefined,
                { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const token = await tokenFor(reader.id);
            const inject = (payload: object, bearer = token) => app.inject({ method: 'POST', url: '/v1/reviews/list',
                headers: { authorization: `Bearer ${bearer}` }, payload });
            const read = async (payload: object, bearer = token) => {
                const { result: response, summary } = await captureSqlTelemetry(() => inject(payload, bearer));
                expect(response.statusCode, response.body).toBe(200);
                const page = ReviewListResponseV1Schema.parse(response.json());
                return { ...page, ids: page.items.map(item => item.reviewId), sqlCount: summary?.sqlCount };
            };
            const firstTwo = sourceSessionIds.slice(0, 2);
            // Warm the same authenticated route so initialization does not count toward selector scaling.
            await read({ sourceSessionIds: firstTwo });
            const small = await read({ sourceSessionIds: firstTwo });
            const large = await read({ sourceSessionIds });
            expect(small.ids).toEqual(expected.slice(0, 2));
            expect(large.ids).toEqual(expected);
            expect(small.sqlCount).toBeGreaterThan(0);
            expect(large.sqlCount).toBe(small.sqlCount);
            expect(small.items[0]).toMatchObject({ workflowRunId: firstRun, currentRoundWorkflowRunId: laterRun,
                sourceSessionId: firstTwo[0], sourceSessionSeq: 10 });
            expect((await read({ sourceSessionId: firstTwo[0] })).items).toEqual(small.items.slice(0, 1));
            expect((await read({ sourceSessionIds: firstTwo, sourceSessionId: firstTwo[0] })).ids).toEqual([first]);
            expect((await read({ sourceSessionIds: firstTwo, sourceSessionId: outsideSourceSessionId })).ids).toEqual([]);
            expect((await read({ sourceSessionIds: firstTwo }, await tokenFor(outsider.id))).ids).toEqual([]);
            expect((await read({ sourceSessionIds: firstTwo, sharedWithTeamId: team.id })).ids).toEqual([first]);
            expect((await read({ sourceSessionIds: firstTwo, workflowRunId: laterRun })).items).toEqual(small.items.slice(0, 1));
            expect((await read({ sourceSessionIds: firstTwo, spaceId, spaceMembershipMode: 'manual_only' })).ids).toEqual([manual]);
            expect((await read({ sourceSessionIds: firstTwo, spaceId, spaceMembershipMode: 'filter_or_manual' })).ids)
                .toEqual([manual, ...small.ids]);

            const beyondBindEdge = [...Array.from({ length: 1000 }, () => randomUUID()), ...firstTwo, firstTwo[0]!];
            const selector = { sourceSessionIds: beyondBindEdge, limit: 1 };
            const page = await read(selector);
            expect(page.ids).toEqual([first]);
            expect(page.cursor).toBeTypeOf('string');
            expect((await inject({ sourceSessionIds: firstTwo, cursor: page.cursor })).statusCode).toBe(400);
            const next = await read({ ...selector, cursor: page.cursor });
            expect(next.ids).toEqual(expected.slice(1, 2));
            expect(next.cursor).toBeNull();
        } finally {
            await app.close();
        }
    });

    it('projects Artifact and ReviewMetadata columns in one candidate query without a second findMany round-trip', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const projectSourceId = randomUUID();
        const kind = encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 });
        const startedAt = new Date(1_700_000_000_000);
        const createdIds: string[] = [];
        for (let index = 0; index < 3; index += 1) {
            const id = randomUUID();
            createdIds.push(id);
            const at = new Date(1_700_000_000_000 + index * 1000);
            await db.artifact.create({ data: {
                id, accountId: owner.id, kind, header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
                createdAt: at, updatedAt: at,
                reviewMetadata: { create: {
                    projectSourceId, subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
                    currentRoundOrdinal: index + 1, startedAt, finishedAt: at, sourceSessionId: `sess-${index}`, sourceSessionSeq: index + 10,
                } },
            } });
        }
        let artifactFindManyCalls = 0;
        const stop = observePrismaRequests(db, { before: ({ model, action }) => {
            if (model === 'Artifact' && action === 'findMany') artifactFindManyCalls += 1;
        } });
        let page;
        try {
            page = await inTx(tx => listReviewsInTx(tx, { actorAccountId: owner.id, projectSourceId, limit: 2 }));
        } finally {
            stop();
        }
        expect(page.items.map(item => item.reviewId)).toEqual([createdIds[2], createdIds[1]]);
        expect(page.items[0]).toMatchObject({
            projectSourceId, subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
            currentRoundOrdinal: 3, sourceSessionId: 'sess-2', sourceSessionSeq: 12,
        });
        expect(page.cursor).toBeTruthy();
        expect(artifactFindManyCalls).toBe(0);
    });
});
