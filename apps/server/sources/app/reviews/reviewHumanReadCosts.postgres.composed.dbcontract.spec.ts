import { randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { Prisma } from '@prisma/client';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, ReviewListResponseV1Schema, ReviewSeenBeforeResponseV1Schema,
    ReviewWorkflowHistoryResponseV1Schema, type ReviewHistoryRequestV1, type ReviewListItemV1,
    type ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { sealReviewCommentSensitiveEnvelopeV1, splitReviewCommentV1, type ReviewCommentV1 } from '@happier-dev/protocol';
import { createAccountServerActionDeps } from '../../../../cli/src/api/accountServerActionDeps';
import { setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createDbMaintenanceClient, type PrismaClientType } from '@/storage/prisma';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { recordDriverStatements } from '@/testkit/driverStatements';
import { ReviewVerdictContentV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { listReviewsInTx, readAdmittedReviewCountsInTx } from './reviewListService';
import { readAdmittedReviewHumanStateInTx, readAdmittedReviewNeedsYouInTx } from './reviewHumanService';
import { registerReviewReadRoutes } from './readRoutes';
import { registerReviewHumanRoutes } from './reviewHumanRoutes';
import { reviewReviewerPrincipalKey } from './reviewReviewerAdmission';
import { ReviewHumanStateV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { buildReviewCommentCanonicalStorageValues } from './comments/accountEncryptionMigrationPersistence';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
let observedClient: PrismaClientType | undefined;
let originalTransaction: typeof db.$transaction | undefined;
const app = Fastify().withTypeProvider<ZodTypeProvider>();
let origin: string;
const statements: string[] = [];
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'review-human-read-cost-', initAuth: true });
    enableSchemaValidation(app);
    enableAuthentication(app);
    registerReviewReadRoutes(app);
    registerReviewHumanRoutes(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('Expected HTTP listener');
    origin = `http://127.0.0.1:${address.port}`;
    if (process.env.HAPPIER_DB_PROVIDER === 'postgres') {
        observedClient = await createDbMaintenanceClient('postgres', undefined, {
            onDriverStatement: recordDriverStatements(({ query }) => { statements.push(query); }),
        });
        await observedClient.$connect();
        const client = observedClient;
        originalTransaction = db.$transaction;
        // Observe the real driver while retaining the production transaction owner.
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(client.$transaction, client, args);
        } });
    }
}, 180_000);
afterAll(async () => {
    await app.close();
    if (originalTransaction) db.$transaction = originalTransaction;
    await observedClient?.$disconnect();
    await harness?.close();
});

it('batches human reviewer admission and writes while reusing mutation round facts', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const eligible = await db.account.create({ data: { encryptionMode: 'plain' } });
    const excluded = await db.account.create({ data: { encryptionMode: 'plain' } });
    const teams = [];
    for (let index = 0; index < 6; index++) {
        const team = await db.team.create({ data: { name: `Admission ${index}` } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: eligible.id, role: 'member' } });
        const guest = await db.teamMembership.create({ data: { teamId: team.id, accountId: excluded.id, role: 'guest' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Reviewers' } });
        await db.teamGroupMembership.createMany({ data: [member, guest].map(row => ({ teamId: team.id,
            teamGroupId: group.id, teamMembershipId: row.id, nativeContribution: true })) });
        teams.push({ teamId: team.id, groupId: group.id });
    }
    const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    for (const size of [2, 6]) {
        const reviewId = randomUUID();
        await db.artifact.create({ data: { id: reviewId, accountId: owner.id, header: new Uint8Array(), body: new Uint8Array(),
            dataEncryptionKey: new Uint8Array(), reviewMetadata: { create: { subjectKind: 'repository', sourceKind: 'direct',
                state: 'completed', currentRoundOrdinal: 1, startedAt: new Date(1) } } } });
        const reviewers = [{ principal: { kind: 'account' as const, accountId: owner.id }, required: true },
            ...teams.slice(0, size).flatMap(team => [
                { principal: { kind: 'team' as const, teamId: team.teamId }, required: true },
                { principal: { kind: 'group' as const, ...team }, required: false },
            ])];
        const queries: { model?: string; action: string }[] = [];
        const costs: Array<{ operation: string; artifactAdmissionReads: number; audienceReads: number; audienceRows: number; statements: number }> = [];
        const mutate = async (label: string, tail: 'reviewers' | 'verdicts', payload: unknown) => {
            statements.length = 0;
            queries.length = 0;
            const metadataReads: string[] = [];
            let artifactAdmissionReads = 0;
            let audienceReads = 0;
            let audienceRows = 0;
            const restore = observePrismaRequests(db, {
                before: query => {
                    queries.push({ model: query.model, action: query.action });
                    if (query.model === 'ReviewMetadata') metadataReads.push(query.action);
                },
                after: ({ model, action, args: rawArgs }, result) => {
                    if (model !== 'Artifact' || action !== 'findMany') return;
                    const args = rawArgs as Prisma.ArtifactFindManyArgs;
                    const id = args.where?.id;
                    if (!id || typeof id === 'string' || !Array.isArray(id.in) || !id.in.includes(reviewId)) return;
                    const grants = args.select?.grants;
                    if (!grants || typeof grants !== 'object') return;
                    if (grants.where) {
                        artifactAdmissionReads++;
                    } else {
                        audienceReads++;
                        audienceRows += Array.isArray(result) ? result.length : 0;
                    }
                },
            });
            try {
                const response = await fetch(`${origin}/v1/reviews/${reviewId}/${tail}`, { method: 'POST',
                    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
                const body: unknown = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(200);
                const result = ReviewHumanStateV1Schema.parse(body);
                // Admission reads existence + currentRoundOrdinal once; mutations reuse that admitted round.
                expect(metadataReads).toHaveLength(1);
                const reads = { artifactAdmissionReads, audienceReads, audienceRows };
                expect.soft(reads, label).toEqual({ artifactAdmissionReads: 1, audienceReads: 1, audienceRows: 1 });
                costs.push({ operation: label, ...reads, statements: statements.length });
                return result;
            } finally { restore(); }
        };
        const readCursor = async () => (await db.accountChange.findUniqueOrThrow({
            where: { accountId_kind_entityId: { accountId: owner.id, kind: 'artifact', entityId: reviewId } },
            select: { cursor: true },
        })).cursor;
        const admitted = await mutate('request reviewers', 'reviewers', { roundOrdinal: 1, reviewers });
        expect(admitted.requests).toHaveLength(1 + size * 2);
        const sqlFor = (verb: string, table: string) => statements.filter(query => new RegExp(`^\\s*(?:${verb}).*["\\x60]${table}["\\x60]`, 's').test(query));
        expect(queries.filter(query => query.model === 'TeamMembership' && query.action === 'findMany')).toHaveLength(1);
        expect(queries.filter(query => query.model === 'TeamGroupMembership' && query.action === 'findMany')).toHaveLength(1);
        expect(sqlFor('INSERT', 'ReviewRequestedReviewer')).toHaveLength(1);
        expect(sqlFor('INSERT', 'ReviewRequestedReviewerAccount')).toHaveLength(1);
        const stored = await db.reviewRequestedReviewer.findMany({ where: { reviewId }, include: { eligibleAccounts: true } });
        for (const row of stored) expect(row.eligibleAccounts.map(account => account.accountId)).toEqual([
            row.principalKey.startsWith('account:') ? owner.id : eligible.id,
        ]);
        const changedReviewers = reviewers.map(reviewer => ({ ...reviewer, required: !reviewer.required }));
        const cursorBeforeRosterChange = await readCursor();
        const changed = await mutate('change reviewer roster', 'reviewers', { roundOrdinal: 1, reviewers: changedReviewers });
        expect(changed.requests.every(row => row.required === !admitted.requests.find(previous => previous.id === row.id)!.required)).toBe(true);
        expect(sqlFor('UPDATE', 'ReviewRequestedReviewer')).toHaveLength(2);
        const cursorAfterRosterChange = await readCursor();
        expect(cursorAfterRosterChange).toBeGreaterThan(cursorBeforeRosterChange);
        expect((await mutate('retry identical roster', 'reviewers', { roundOrdinal: 1, reviewers: changedReviewers })).requests).toEqual(changed.requests);
        expect(sqlFor('INSERT|UPDATE', 'ReviewRequestedReviewer')).toHaveLength(0);
        expect(await readCursor()).toBe(cursorAfterRosterChange);

        const content = { t: 'plain', v: ReviewVerdictContentV1Schema.parse({
            reviewId, roundOrdinal: 1, accountId: owner.id, revision: 1, body: 'The current Review is ready.',
        }) };
        const verdict = await mutate('submit verdict', 'verdicts', { roundOrdinal: 1, verdict: 'approve', content });
        expect(verdict.requests).toEqual(changed.requests);
        expect(verdict.requests.every(row => row.needsAccess === (row.principal.kind !== 'account'))).toBe(true);
        expect(verdict.verdicts).toMatchObject([{ accountId: owner.id, revision: 1, verdict: 'approve', content }]);
        const cursorAfterVerdict = await readCursor();
        expect(cursorAfterVerdict).toBeGreaterThan(cursorAfterRosterChange);
        expect((await mutate('retry identical verdict', 'verdicts', { roundOrdinal: 1, verdict: 'approve' })).verdicts).toEqual(verdict.verdicts);
        expect(sqlFor('INSERT|UPDATE', 'ReviewVerdict')).toHaveLength(0);
        expect(await readCursor()).toBe(cursorAfterVerdict);

        const emptied = await mutate('remove last requested reviewers', 'reviewers', { roundOrdinal: 1, reviewers: [] });
        expect(emptied.requests).toEqual([]);
        expect(emptied.verdicts).toEqual(verdict.verdicts);
        expect(await readCursor()).toBeGreaterThan(cursorAfterVerdict);
        console.info('[review-human-pg-audience-cost]', JSON.stringify({ reviewers: reviewers.length, requests: costs }));
    }
});

it('refuses stale and unrequested verdicts before reading retained prose or finding counts', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
    await makeShareEligibleForTest(owner.id, [viewer.id]);
    const reviewId = randomUUID();
    const bytes = (value: unknown) => Buffer.from(encodePlainArtifactStoredContent(value), 'base64');
    await db.artifact.create({ data: {
        id: reviewId, accountId: owner.id, kind: encodeArtifactKindV1({ kind: 'other', kindHint: 'review.v1' }),
        header: bytes({ kind: 'review.v1', v: 1, reviewId, title: 'Review verdict read cost' }),
        body: bytes({ body: JSON.stringify({ v: 1, rounds: [] }) }),
        dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
        reviewMetadata: { create: { subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 2, startedAt: new Date(2) } },
    } });
    const grant = await inTx(tx => setArtifactAccessGrantInTx(tx, {
        actorAccountId: owner.id, artifactId: reviewId, principal: { kind: 'account', accountId: viewer.id }, accessLevel: 'view',
    }));
    expect(grant, JSON.stringify(grant)).toMatchObject({ ok: true });
    const token = (accountId: string) => auth.createToken(accountId, undefined, {
        signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
    });
    const [ownerToken, viewerToken] = await Promise.all([token(owner.id), token(viewer.id)]);
    const post = (bearer: string, operation: 'reviewers' | 'verdicts', payload: object) => app.inject({
        method: 'POST', url: `/v1/reviews/${reviewId}/${operation}`,
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, payload,
    });
    const historicalBody = 'Historical verdict from the earlier round.';
    await db.reviewVerdict.create({ data: { reviewId, roundOrdinal: 1, accountId: owner.id, verdict: 'request_changes',
        content: { t: 'plain', v: ReviewVerdictContentV1Schema.parse({ reviewId, roundOrdinal: 1,
            accountId: owner.id, revision: 1, body: historicalBody }) } } });
    const requested = await post(ownerToken, 'reviewers', { roundOrdinal: 2,
        reviewers: [{ principal: { kind: 'account', accountId: owner.id }, required: true }] });
    expect(requested.statusCode, requested.body).toBe(200);
    statements.length = 0;
    const relevantReads = () => statements.filter(query => /^\s*SELECT\b/i.test(query)
        && /"ReviewVerdict"|\breview_comments\b/i.test(query));
    const accepted = await post(ownerToken, 'verdicts', { roundOrdinal: 2, verdict: 'approve' });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(ReviewHumanStateV1Schema.parse(accepted.json()).verdicts).toMatchObject([
        { roundOrdinal: 1, verdict: 'request_changes', content: { t: 'plain', v: { body: historicalBody } } },
        { roundOrdinal: 2, verdict: 'approve', revision: 1 },
    ]);
    expect(relevantReads().some(query => query.includes('"ReviewVerdict"'))).toBe(true);
    expect(relevantReads().some(query => /\breview_comments\b/i.test(query))).toBe(true);
    for (const [bearer, roundOrdinal, status, code] of [
        [ownerToken, 1, 400, 'review_round_not_admitted'],
        [viewerToken, 2, 404, 'review_reviewer_not_requested'],
    ] as const) {
        statements.length = 0;
        const refused = await post(bearer, 'verdicts', { roundOrdinal, verdict: 'comment' });
        expect(refused.statusCode, refused.body).toBe(status);
        expect(refused.json()).toMatchObject({ error: code });
        expect.soft(relevantReads(), code).toEqual([]);
    }
});

it('bounds My work request-state reads by its admitted candidate page on PostgreSQL', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
    const peer = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'My work Review requests' } });
    await db.teamMembership.createMany({ data: [reader, peer].map(account => ({
        teamId: team.id, accountId: account.id, role: 'member',
    })) });
    const accountToken = (accountId: string) => auth.createToken(accountId, undefined, {
        signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
    });
    const [ownerToken, readerToken, peerToken] = await Promise.all([owner, reader, peer].map(account => accountToken(account.id)));
    const write = async (token: string, reviewId: string, resource: 'reviewers' | 'verdicts', payload: unknown) => {
        const response = await app.inject({ method: 'POST', url: `/v1/reviews/${reviewId}/${resource}`,
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            payload: JSON.stringify(payload) });
        expect(response.statusCode, response.body).toBe(200);
    };
    const projectSourceId = randomUUID();
    const otherProjectSourceId = randomUUID();
    const addRequestedReview = async (second: number, source: string, settled: boolean) => {
        const at = new Date(second * 1000);
        const artifact = await db.artifact.create({ data: {
            id: randomUUID(), accountId: owner.id, header: new Uint8Array(), body: new Uint8Array(),
            dataEncryptionKey: new Uint8Array(), updatedAt: at,
            reviewMetadata: { create: { projectSourceId: source, subjectKind: 'comparison', sourceKind: 'direct',
                state: 'completed', currentRoundOrdinal: 1, startedAt: at } },
        } });
        await db.artifactGrant.createMany({ data: [reader.id, peer.id].map(accountId => ({
            artifactId: artifact.id, principalKind: 'account', accountId, accessLevel: 'view', createdByAccountId: owner.id,
        })) });
        await write(ownerToken, artifact.id, 'reviewers', { roundOrdinal: 1,
            reviewers: [{ principal: { kind: 'team', teamId: team.id }, required: true }],
        });
        if (settled) await write(peerToken, artifact.id, 'verdicts', { roundOrdinal: 1, verdict: 'approve' });
        return artifact.id;
    };
    const olderOpen = await addRequestedReview(1, projectSourceId, false);
    await addRequestedReview(2, projectSourceId, true);
    const newerOpen = await addRequestedReview(3, projectSourceId, false);
    await addRequestedReview(4, projectSourceId, true);

    const readMeasured = async (cursor?: string, token = readerToken) => {
        statements.length = 0;
        const joins: { rows: number; bytes: number }[] = [];
        const requestJoin = (sql: string) => sql.includes('ReviewRequestedReviewerAccount') && sql.includes('caller');
        const restore = observePrismaRequests(observedClient ?? db, { after: ({ rawSql }, result) => {
            if (rawSql && requestJoin(rawSql) && Array.isArray(result)) {
                joins.push({ rows: result.length, bytes: Buffer.byteLength(JSON.stringify(result)) });
            }
        } });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/reviews/list',
                headers: { authorization: `Bearer ${token}` }, payload: { scope: 'myWork', limit: 1, projectSourceId, ...(cursor ? { cursor } : {}) } });
            expect(response.statusCode, response.body).toBe(200);
            return { page: ReviewListResponseV1Schema.parse(response.json()), joins, statements: statements.filter(requestJoin).length };
        } finally { restore(); }
    };
    const baseline = await readMeasured();
    for (let second = 20; second < 28; second++) await addRequestedReview(second, otherProjectSourceId, false);
    const measured = await readMeasured();
    console.info('[review-my-work-page]', { baseline: baseline.joins, measured: measured.joins, statements: measured.statements });
    expect(measured).toEqual(baseline);
    expect(measured.joins).toHaveLength(1);
    expect(measured.statements).toBe(measured.joins.length);
    expect(measured.joins[0]?.rows).toBe(2);
    expect(measured.page.items.map(item => item.reviewId)).toEqual([newerOpen]);
    expect(measured.page.items[0]?.needsYou.requestedVerdict).toBe(true);
    expect(measured.page.cursor).not.toBeNull();
    const next = await readMeasured(measured.page.cursor!);
    expect(next.page.items.map(item => item.reviewId)).toEqual([olderOpen]);
    expect(next.page.cursor).toBeNull();

    // The peer settles their Team request. The reader still owes a separate personal verdict.
    await write(ownerToken, newerOpen, 'reviewers', { roundOrdinal: 1, reviewers: [
        { principal: { kind: 'team', teamId: team.id }, required: true },
        { principal: { kind: 'account', accountId: reader.id }, required: true },
    ] });
    await write(peerToken, newerOpen, 'verdicts', { roundOrdinal: 1, verdict: 'approve' });
    const readerPage = await readMeasured();
    const peerPage = await readMeasured(undefined, peerToken);
    expect(readerPage.page.items.map(item => item.reviewId)).toEqual([newerOpen]);
    expect(peerPage.page.items.map(item => item.reviewId)).toEqual([olderOpen]);
    expect(peerPage.page.cursor).toBeNull();
});

it('bounds sparse and empty My work reads across 1k and 10k tied settled requests', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
    const projectSourceId = randomUUID();
    const prefix = randomUUID();
    const at = new Date(1_000);
    const principal = { kind: 'account', accountId: reader.id } as const;
    const token = await auth.createToken(reader.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const idAt = (index: number) => `${prefix}-${String(index).padStart(5, '0')}`;
    const open = [idAt(1), idAt(0)];

    const seed = async (ids: string[], settled: boolean) => {
        await db.artifact.createMany({ data: ids.map(id => ({ id, accountId: owner.id, updatedAt: at,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() })) });
        await db.reviewMetadata.createMany({ data: ids.map(artifactId => ({ artifactId, projectSourceId,
            subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: at })) });
        await db.artifactGrant.createMany({ data: ids.map(artifactId => ({ artifactId, accessLevel: 'view',
            principalKind: 'account', accountId: reader.id, createdByAccountId: owner.id })) });
        const requests = ids.map(reviewId => ({ id: randomUUID(), reviewId, roundOrdinal: 1,
            principalKey: reviewReviewerPrincipalKey(principal), principal, required: true }));
        await db.reviewRequestedReviewer.createMany({ data: requests });
        await db.reviewRequestedReviewerAccount.createMany({ data: requests.map(({ id: requestId }) => ({ requestId, accountId: reader.id })) });
        if (settled) {
            await db.reviewVerdict.createMany({ data: ids.map(reviewId => ({ reviewId, roundOrdinal: 1,
                accountId: reader.id, verdict: 'approve' })) });
        }
    };
    await seed(open, false);
    const counts: Record<'sparse' | 'empty', { statements: number; requestStatements: number }[]> = { sparse: [], empty: [] };
    const readMeasured = async (settled: number, outcome: keyof typeof counts) => {
        statements.length = 0;
        const startedAt = performance.now();
        const response = await app.inject({ method: 'POST', url: '/v1/reviews/list',
            headers: { authorization: `Bearer ${token}` }, payload: { scope: 'myWork', limit: 50, projectSourceId } });
        const cost = {
            statements: statements.length,
            requestStatements: statements.filter(query => query.includes('"ReviewRequestedReviewerAccount"')).length,
        };
        counts[outcome].push(cost);
        console.info('[review-my-work-settled]', { settled, outcome, ...cost,
            elapsedMs: Math.round(performance.now() - startedAt), bytes: Buffer.byteLength(response.body), status: response.statusCode });
        expect(response.statusCode, response.body).toBe(200);
        return ReviewListResponseV1Schema.parse(response.json());
    };
    let settled = 0;
    for (const inventory of [1_000, 10_000]) {
        while (settled < inventory) {
            const ids = Array.from({ length: Math.min(500, inventory - settled) }, (_, index) => idAt(settled + index + open.length));
            await seed(ids, true);
            settled += ids.length;
        }
        // Every tied settled ID sorts before the two open IDs.
        const page = await readMeasured(settled, 'sparse');
        expect.soft(page.items.map(row => row.reviewId)).toEqual(open);
        expect.soft(page.items.every(row => row.updatedAt === at.getTime() && row.needsYou.requestedVerdict)).toBe(true);
        expect.soft(page.cursor).toBeNull();

        await db.reviewVerdict.createMany({ data: open.map(reviewId => ({ reviewId, roundOrdinal: 1,
            accountId: reader.id, verdict: 'approve' })) });
        try {
            expect.soft(await readMeasured(settled + open.length, 'empty')).toEqual({ items: [], cursor: null });
        } finally {
            await db.reviewVerdict.deleteMany({ where: { reviewId: { in: open }, roundOrdinal: 1, accountId: reader.id } });
        }
    }
    expect.soft(counts.sparse[1], 'settled inventory does not multiply reads for a sparse page').toEqual(counts.sparse[0]);
    expect.soft(counts.empty[1], 'settled inventory does not multiply reads for an empty page').toEqual(counts.empty[0]);
});

it.each(['plain', 'e2ee'] as const)('preserves the Review list cursor refusal through the %s Account Action', async encryptionMode => {
    const account = await db.account.create({ data: { encryptionMode } });
    const projectSourceId = randomUUID();
    for (let index = 0; index < 2; index++) {
        await db.artifact.create({ data: {
            id: randomUUID(), accountId: account.id, header: randomBytes(32), body: randomBytes(32),
            dataEncryptionKey: randomBytes(32), reviewMetadata: { create: {
                projectSourceId, subjectKind: 'comparison', sourceKind: 'direct',
                state: 'completed', currentRoundOrdinal: 1, startedAt: new Date(1),
            } },
        } });
    }
    const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const executor = createActionExecutor(createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }));
    const context = { surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true } as const;
    const selection = { limit: 1, projectSourceId, sourceKind: 'direct' } as const;
    const first = await executor.execute('reviews.list', selection, context);
    if (!first.ok) throw new Error(`Expected the first Review page, received ${first.errorCode}`);
    const { cursor } = ReviewListResponseV1Schema.parse(first.result);
    if (!cursor) throw new Error('Expected the Review list to issue a cursor');

    const refusal = await executor.execute('reviews.list', { ...selection, sourceKind: 'workflow', cursor }, context);
    expect(refusal).toMatchObject({
        ok: false,
        errorCode: 'review_comment_invalid_filter',
        details: { error: 'review_comment_invalid_filter', message: expect.any(String) },
    });
});

it.each(['plain', 'e2ee'] as const)('keeps public %s Review list pages bodyless at 1k/10k owned and shared Reviews', async encryptionMode => {
    const reader = await db.account.create({ data: { encryptionMode } });
    const owner = await db.account.create({ data: { encryptionMode } });
    const team = await db.team.create({ data: { name: 'Review list readers' } });
    const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
    const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Review list group' } });
    await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
        teamMembershipId: membership.id, nativeContribution: true } });
    const projectSourceId = randomUUID();
    const otherProjectSourceId = randomUUID();
    const at = new Date(1000);
    // Opaque stored payloads are deliberately unavailable to the metadata-only caller.
    const stored = { header: randomBytes(256), body: randomBytes(4096), dataEncryptionKey: randomBytes(32) };
    const wanted = Array.from({ length: 4 }, (_, index) => ({ id: randomUUID(),
        accountId: index === 0 ? reader.id : owner.id, ...stored, createdAt: at, updatedAt: at }));
    await db.artifact.createMany({ data: wanted });
    await db.reviewMetadata.createMany({ data: wanted.map(row => ({ artifactId: row.id, projectSourceId,
        subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: at })) });
    const grant = (artifactId: string, arm: number): Prisma.ArtifactGrantCreateManyInput => ({ artifactId, accessLevel: 'view', createdByAccountId: owner.id,
        ...(arm === 0 ? { principalKind: 'account', accountId: reader.id }
            : arm === 1 ? { principalKind: 'team', teamId: team.id } : { principalKind: 'group', teamGroupId: group.id }) });
    await db.artifactGrant.createMany({ data: wanted.slice(1).map((row, index) => grant(row.id, index)) });
    const workflowRunId = randomUUID();
    const workflowReviews = wanted.map((row, index) => ({
        artifact: { ...row, id: randomUUID() }, runId: index === 0 ? workflowRunId : randomUUID(),
    }));
    const privateWorkflowReview = { ...wanted[1]!, id: randomUUID(), updatedAt: new Date(2000) };
    await db.artifact.createMany({ data: [...workflowReviews.map(row => row.artifact), privateWorkflowReview] });
    await db.reviewMetadata.createMany({ data: [...workflowReviews.map(row => row.artifact), privateWorkflowReview].map(row => ({
        artifactId: row.id, projectSourceId, subjectKind: 'comparison', sourceKind: 'workflow',
        state: 'completed', currentRoundOrdinal: 1, startedAt: at,
    })) });
    await db.artifactGrant.createMany({ data: workflowReviews.slice(1).map(({ artifact }, index) => grant(artifact.id, index)) });
    await db.reviewWorkflowRun.createMany({ data: [
        ...workflowReviews.map(({ artifact, runId }) => ({ reviewId: artifact.id, roundOrdinal: 1, runId,
            composedWorkflowRunId: runId === workflowRunId ? null : workflowRunId })),
        { reviewId: workflowReviews[0]!.artifact.id, roundOrdinal: 2, runId: randomUUID(), composedWorkflowRunId: workflowRunId },
        { reviewId: privateWorkflowReview.id, roundOrdinal: 1, runId: randomUUID(), composedWorkflowRunId: workflowRunId },
    ] });
    const principal = { kind: 'account', accountId: reader.id } as const;
    for (const row of wanted.slice(1)) {
        await db.reviewRequestedReviewer.create({ data: { reviewId: row.id, roundOrdinal: 1, required: true,
            principalKey: reviewReviewerPrincipalKey(principal), principal,
            eligibleAccounts: { create: { accountId: reader.id } } } });
    }
    const material = { type: 'dataKey', machineKey: randomBytes(32) } as const;
    for (const row of wanted.slice(0, 3)) {
        const rootId = randomUUID();
        const resolvedId = randomUUID();
        const comments: ReviewCommentV1[] = ([
            { id: rootId, threadId: rootId, findingIdentity: randomUUID().replaceAll('-', '').repeat(2), state: 'open' },
            { id: randomUUID(), threadId: rootId, parentCommentId: rootId, state: 'open' },
            { id: resolvedId, threadId: resolvedId, findingIdentity: randomUUID().replaceAll('-', '').repeat(2), state: 'resolved' },
        ] as const).map(comment => ({ ...comment, v: 1, accountId: row.accountId, reviewId: row.id,
            body: 'Private finding prose must not be read by the list.', bodyVersion: 1, edits: [],
            anchor: { kind: 'file', filePath: 'src/private.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
            author: { kind: 'user', userId: row.accountId }, flags: {}, dispositions: {}, transitions: [],
            createdAt: 1, updatedAt: 1, serverRevision: 1 }));
        for (const comment of comments) {
            const split = splitReviewCommentV1(comment);
            const envelope = encryptionMode === 'plain'
                ? sealReviewCommentSensitiveEnvelopeV1({ ...split, mode: 'plain' })
                : sealReviewCommentSensitiveEnvelopeV1({ ...split, mode: 'e2ee', material,
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), randomBytes });
            await db.reviewComment.create({ data: { ...buildReviewCommentCanonicalStorageValues({
                structural: split.structural, targetSensitiveEnvelope: envelope }), id: comment.id,
                accountId: row.accountId, reviewId: row.id, threadId: comment.threadId, parentCommentId: comment.parentCommentId,
                state: comment.state, findingIdentity: comment.findingIdentity, flagsJson: '{}',
                authorJson: JSON.stringify(comment.author), dispositionsJson: '{}', bodyVersion: 1,
                serverRevision: 1, createdAt: BigInt(1), updatedAt: BigInt(1) } });
        }
        await db.reviewCommentAppearance.createMany({ data: ['first', 'second'].map(reviewerId => ({
            reviewId: row.id, commentId: rootId, roundOrdinal: 1, runId: 'same-run', reviewerId, sourceKey: reviewerId,
        })) });
    }
    const token = await auth.createToken(reader.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
    const executor = createActionExecutor(createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }));
    const context = { surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true } as const;
    const selection = { limit: 2, projectSourceId, subjectKind: 'comparison', sourceKind: 'direct' } as const;
    const expected = [...wanted].sort((left, right) => right.id.localeCompare(left.id));
    const workflowSelection = { ...selection, sourceKind: 'workflow', workflowRunId } as const;
    const expectedWorkflow = workflowReviews.map(({ artifact, runId }) => ({ reviewId: artifact.id, workflowRunId: runId }))
        .sort((left, right) => right.reviewId.localeCompare(left.reviewId));
    const measurements: Array<{ inventory: number; selection: string; candidateRows: number; candidateBytes: number;
        candidateQueries: number; countQueries: number; artifactQueries: number; requestQueries: number;
        directWorkflowSeeks: number; composedWorkflowSeeks: number; statements: number }> = [];
    let inventory = 0;
    for (const size of [1000, 10000]) {
        while (inventory < size) {
            const noise = Array.from({ length: Math.min(500, size - inventory) }, (_, index) => ({ id: randomUUID(),
                accountId: (inventory + index) % 2 === 0 ? reader.id : owner.id, ...stored,
                updatedAt: new Date(10_000 + inventory + index) }));
            await db.artifact.createMany({ data: noise });
            await db.reviewMetadata.createMany({ data: noise.map((row, index) => ({ artifactId: row.id,
                projectSourceId: (inventory + index) % 6 < 2 ? otherProjectSourceId : projectSourceId,
                subjectKind: (inventory + index) % 6 < 2 || (inventory + index) % 6 >= 4 ? 'comparison' : 'repository',
                sourceKind: (inventory + index) % 6 >= 4 ? 'workflow' : 'direct',
                state: 'completed', currentRoundOrdinal: 1, startedAt: at })) });
            await db.artifactGrant.createMany({ data: noise.filter(row => row.accountId === owner.id)
                .map((row, index) => grant(row.id, index % 3)) });
            await db.reviewWorkflowRun.createMany({ data: noise.filter((_row, index) => (inventory + index) % 6 >= 4)
                .map(row => ({ reviewId: row.id, roundOrdinal: 1, runId: randomUUID(), composedWorkflowRunId: randomUUID() })) });
            inventory += noise.length;
        }
        // Warm only transport/auth setup; every measured read below is one separately demanded page.
        expect((await executor.execute('reviews.list', selection, context)).ok).toBe(true);
        const read = async (request: ReviewListRequestV1, name: string) => {
            const measured = { inventory, selection: name, candidateRows: 0, candidateBytes: 0,
                candidateQueries: 0, countQueries: 0, artifactQueries: 0, requestQueries: 0,
                directWorkflowSeeks: 0, composedWorkflowSeeks: 0, statements: 0 };
            statements.length = 0;
            const restore = observePrismaRequests(observedClient ?? db, { after: (query, result) => {
                if (query.model === 'ReviewComment' || query.model === 'ReviewCommentAppearance') {
                    throw new Error('List must count in SQL rather than materializing comment bodies or appearances');
                }
                if (!Array.isArray(result)) return;
                if (query.model === 'ReviewWorkflowRun' && query.action === 'findMany' && query.args && typeof query.args === 'object'
                    && 'where' in query.args && query.args.where && typeof query.args.where === 'object') {
                    if ('runId' in query.args.where) measured.directWorkflowSeeks++;
                    if ('composedWorkflowRunId' in query.args.where) measured.composedWorkflowSeeks++;
                }
                const candidates = query.rawSql?.includes('ReviewMetadata') && /ORDER BY[\s\S]+LIMIT/i.test(query.rawSql);
                if (query.model !== 'Artifact' && !candidates) return;
                for (const row of result) {
                    expect(row).not.toHaveProperty('header');
                    expect(row).not.toHaveProperty('body');
                }
                if (candidates) {
                    measured.candidateQueries++;
                    measured.candidateRows += result.length;
                    measured.candidateBytes += result.reduce((bytes, row) => bytes + Buffer.byteLength(JSON.stringify(row)), 0);
                }
            } });
            try {
                const result = await executor.execute('reviews.list', request, context);
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
                if (!result.ok) throw new Error('Expected authorized metadata page');
                const page = ReviewListResponseV1Schema.parse(result.result);
                measured.countQueries = statements.filter(query => /GROUP BY c\."review_id"/.test(query)).length;
                measured.artifactQueries = statements.filter(query => /FROM (?:"public"\.)?"Artifact"/.test(query)
                    && /LIMIT/.test(query)).length;
                measured.requestQueries = statements.filter(query => query.includes('ReviewRequestedReviewerAccount') && query.includes('caller')).length;
                measured.statements = statements.length;
                expect(measured.candidateQueries).toBe(1);
                expect(measured.countQueries).toBe(1);
                const needsRequestState = request.scope !== 'myWork' || page.items.some(item => item.reviewId === wanted[0]!.id);
                expect(measured.requestQueries).toBe(Number(request.scope === 'myWork') + Number(needsRequestState));
                expect(measured.directWorkflowSeeks).toBe(Number(request.workflowRunId !== undefined));
                expect(measured.composedWorkflowSeeks).toBe(Number(request.workflowRunId !== undefined));
                expect(measured.candidateRows).toBeGreaterThan(0);
                expect(measured.candidateRows).toBeLessThanOrEqual(request.limit + 1);
                expect(statements.some(query => /^\s*(?:INSERT|UPDATE|DELETE)\b/.test(query))).toBe(false);
                measurements.push(measured);
                console.info(`[review-list-http] mode=${encryptionMode} ${JSON.stringify(measured)}`);
                return page;
            } finally { restore(); }
        };
        const first = await read(selection, 'first');
        expect(first.items.map(row => row.reviewId)).toEqual(expected.slice(0, 2).map(row => row.id));
        expect(first.cursor).toEqual(expect.any(String));
        const second = await read({ ...selection, cursor: first.cursor! }, 'continuation');
        expect(second.items.map(row => row.reviewId)).toEqual(expected.slice(2).map(row => row.id));
        expect(second.cursor).toBeNull();
        for (const row of [...first.items, ...second.items]) {
            // These roots have no severity and replies do not add findings.
            expect(row.counts).toEqual({
                ...(row.reviewId === wanted[3]!.id ? { total: 0, needsDecision: 0 } : { total: 2, needsDecision: 1 }),
                blockingCount: 0,
                findingsBySeverity: {},
            } satisfies Required<ReviewListItemV1['counts']>);
        }
        const pending = await read({ ...selection, needsDecision: true }, 'needs-decision');
        expect(pending.items.map(row => row.reviewId)).toEqual(expected.filter(row => row.id !== wanted[3]!.id).slice(0, 2).map(row => row.id));
        expect(pending.cursor).toEqual(expect.any(String));
        const pendingLast = await read({ ...selection, needsDecision: true, cursor: pending.cursor! }, 'needs-decision-continuation');
        expect(pendingLast.items.map(row => row.reviewId)).toEqual(expected.filter(row => row.id !== wanted[3]!.id).slice(2).map(row => row.id));
        expect(pendingLast.cursor).toBeNull();
        const myWork = { ...selection, scope: 'myWork' as const };
        const myWorkFirst = await read(myWork, 'my-work-first');
        expect(myWorkFirst.items.map(row => row.reviewId)).toEqual(expected.slice(0, 2).map(row => row.id));
        expect(myWorkFirst.cursor).toEqual(expect.any(String));
        const myWorkLast = await read({ ...myWork, cursor: myWorkFirst.cursor! }, 'my-work-continuation');
        expect(myWorkLast.items.map(row => row.reviewId)).toEqual(expected.slice(2).map(row => row.id));
        expect(myWorkLast.cursor).toBeNull();
        const workflowFirst = await read(workflowSelection, 'workflow-first');
        const workflowRows = (page: typeof workflowFirst) => page.items.map(({ reviewId, workflowRunId }) => ({ reviewId, workflowRunId }));
        expect(workflowRows(workflowFirst)).toEqual(expectedWorkflow.slice(0, 2));
        expect(workflowFirst.cursor).toEqual(expect.any(String));
        const workflowLast = await read({ ...workflowSelection, cursor: workflowFirst.cursor! }, 'workflow-continuation');
        expect(workflowRows(workflowLast)).toEqual(expectedWorkflow.slice(2));
        expect(workflowLast.cursor).toBeNull();
        const changed = await executor.execute('reviews.list', { ...selection, sourceKind: 'workflow', cursor: first.cursor! }, context);
        expect(changed).toMatchObject({ ok: false, errorCode: 'review_comment_invalid_filter' });
    }
    for (const name of new Set(measurements.map(row => row.selection))) {
        const [small, large] = measurements.filter(row => row.selection === name);
        expect(large).toEqual({ ...small!, inventory: 10000 });
    }
});

it('filters public Review pages by the shared Updated bounds before every grant-arm LIMIT', async () => {
    const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Updated Review readers' } });
    const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
    const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Updated Review group' } });
    await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
        teamMembershipId: membership.id, nativeContribution: true } });
    const projectSourceId = randomUUID();
    const make = (atMs: number, arm: number) => ({ id: randomUUID(), accountId: arm === 0 ? reader.id : owner.id,
        header: randomBytes(32), body: randomBytes(64), dataEncryptionKey: randomBytes(32), updatedAt: new Date(atMs) });
    const wanted = [make(999, 0), make(1000, 0), make(1000, 1), make(2000, 2), make(2000, 3), make(2001, 1)];
    const noise = Array.from({ length: 1000 }, (_, index) => make(10_000 + index, index % 4));
    const rows = [...wanted, ...noise];
    for (let offset = 0; offset < rows.length; offset += 500) {
        const chunk = rows.slice(offset, offset + 500);
        await db.artifact.createMany({ data: chunk });
        await db.reviewMetadata.createMany({ data: chunk.map(row => ({ artifactId: row.id, projectSourceId,
            subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1,
            // Updated means the Artifact list timestamp, not round start/finish metadata.
            startedAt: new Date(99_999), finishedAt: new Date(100_000) })) });
        await db.artifactGrant.createMany({ data: chunk.flatMap((row, index) => row.accountId === reader.id ? [] : [{
            artifactId: row.id, createdByAccountId: owner.id, accessLevel: 'view',
            ...((offset + index) % 3 === 0 ? { principalKind: 'account', accountId: reader.id }
                : (offset + index) % 3 === 1 ? { principalKind: 'team', teamId: team.id }
                    : { principalKind: 'group', teamGroupId: group.id }),
        }]) });
    }
    const token = await auth.createToken(reader.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
    const executor = createActionExecutor(createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }));
    const context = { surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true } as const;
    const base = { limit: 2, projectSourceId };
    const read = async (input: unknown) => {
        const result = await executor.execute('reviews.list', input, context);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        if (!result.ok) throw new Error('Expected authorized Updated Review page');
        return ReviewListResponseV1Schema.parse(result.result);
    };
    const sort = (items: typeof wanted) => [...items].sort((left, right) =>
        right.updatedAt.getTime() - left.updatedAt.getTime() || right.id.localeCompare(left.id));
    expect((await read(base)).items.map(row => row.reviewId)).toEqual(sort(noise).slice(0, 2).map(row => row.id));
    const range = { ...base, updated: { op: 'between', fromMs: 1000, toMs: 2000 } };
    const expected = sort(wanted.filter(row => row.updatedAt.getTime() >= 1000 && row.updatedAt.getTime() <= 2000));
    const first = await read(range);
    expect(first.items.map(row => row.reviewId)).toEqual(expected.slice(0, 2).map(row => row.id));
    expect(first.cursor).toEqual(expect.any(String));
    const second = await read({ ...range, cursor: first.cursor });
    expect(second.items.map(row => row.reviewId)).toEqual(expected.slice(2).map(row => row.id));
    expect(second.cursor).toBeNull();
    const counts = await inTx(tx => readAdmittedReviewCountsInTx(tx, expected.map(row => row.id)));
    for (const row of [...first.items, ...second.items]) {
        expect(row.counts).toEqual(counts.get(row.reviewId));
        expect(row.counts.total).toBe(0);
    }
    expect((await read({ ...base, updated: { op: 'before', atMs: 1000 } })).items.map(row => row.reviewId)).toEqual([wanted[0]!.id]);
    expect((await read({ ...base, reviewIds: wanted.map(row => row.id), updated: { op: 'after', atMs: 2000 } }))
        .items.map(row => row.reviewId)).toEqual([wanted[5]!.id]);
    expect(await executor.execute('reviews.list', { ...range, updated: { ...range.updated, fromMs: 1001 }, cursor: first.cursor }, context))
        .toMatchObject({ ok: false, errorCode: 'review_comment_invalid_filter' });
    expect(await executor.execute('reviews.list', { ...range, updated: { op: 'between', fromMs: 2000, toMs: 1000 } }, context))
        .toMatchObject({ ok: false });
});

it('keeps list and Inbox reads bodyless and proportional to current rounds while detail preserves verdict history', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const reviewId = randomUUID();
    const currentRoundOrdinal = 10_001;
    await db.artifact.create({ data: { id: reviewId, accountId: owner.id, header: new Uint8Array(), body: new Uint8Array(),
        dataEncryptionKey: new Uint8Array(), reviewMetadata: { create: { subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal, startedAt: new Date(1) } } } });
    const current = await db.reviewRequestedReviewer.create({ data: { reviewId, roundOrdinal: currentRoundOrdinal,
        principalKey: `account:${owner.id}`, principal: { kind: 'account', accountId: owner.id }, required: true,
        eligibleAccounts: { create: { accountId: owner.id } } } });
    const access = { reviewId, ownerAccountId: owner.id, level: 'owner', encryptionMode: 'plain' } as const;
    const measurements: { requests: number; verdicts: number; bytes: number; statements: number }[] = [];
    let history = 0;
    for (const size of [1000, 10000]) {
        if (size === 10000) {
            await db.session.createMany({ data: Array.from({ length: 1000 }, () => ({ accountId: owner.id,
                tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' })) });
            await db.machine.createMany({ data: Array.from({ length: 100 }, () => ({ id: randomUUID(),
                accountId: owner.id, metadata: '{}' })) });
        }
        while (history < size) {
            const rounds = Array.from({ length: Math.min(500, size - history) }, (_, index) => history + index + 1);
            await db.reviewRequestedReviewer.createMany({ data: rounds.map(roundOrdinal => ({ id: randomUUID(), reviewId,
                roundOrdinal, principalKey: `account:${owner.id}`, principal: { kind: 'account', accountId: owner.id }, required: true })) });
            await db.reviewVerdict.createMany({ data: rounds.map(roundOrdinal => ({ reviewId, roundOrdinal, accountId: owner.id,
                verdict: 'approve', content: { t: 'plain', v: ReviewVerdictContentV1Schema.parse({ reviewId, roundOrdinal,
                    accountId: owner.id, revision: 1, body: 'historical prose '.repeat(128) }) } })) });
            history += rounds.length;
        }
        for (const consumer of ['list', 'attention-reader'] as const) {
            const measured = { requestRows: 0, requestReads: 0, bytes: 0 };
            statements.length = 0;
            const restore = observePrismaRequests(db, { after: (request, rows) => {
                expect(request.model).not.toBe('ReviewRequestedReviewer');
                expect(request.model).not.toBe('ReviewVerdict');
                if (!request.rawSql?.includes('ReviewRequestedReviewerAccount') || !request.rawSql.includes('caller') || !Array.isArray(rows)) return;
                measured.requestReads += 1;
                measured.requestRows += rows.length;
                measured.bytes += Buffer.byteLength(JSON.stringify(rows, (_key, value: unknown) => typeof value === 'bigint' ? Number(value) : value));
                for (const row of rows) expect(row).not.toHaveProperty('content');
            } });
            try {
                await inTx(async tx => {
                    const needsYou = consumer === 'list'
                        ? (await listReviewsInTx(tx, { actorAccountId: owner.id, limit: 1 })).items[0]!.needsYou
                        : (await readAdmittedReviewNeedsYouInTx(tx, { actorAccountId: owner.id, reviews: [access] })).get(reviewId);
                    expect(needsYou).toMatchObject({ roundOrdinal: currentRoundOrdinal, requestedVerdict: true, needsYou: true });
                });
            } finally { restore(); }
            expect(measured).toMatchObject({ requestReads: 1, requestRows: 1 });
            expect(statements.some(query => /^\s*(?:INSERT|UPDATE|DELETE)\b|"(?:Session|Machine)"/.test(query))).toBe(false);
            const sqlStatements = statements.length;
            measurements.push({ ...measured, statements: sqlStatements });
            console.info(`[review-human-read] consumer=${consumer} history=${history} sessions=${size === 10000 ? 1000 : 0} machines=${size === 10000 ? 100 : 0} rows=${measured.requestRows} bytes=${measured.bytes} statements=${sqlStatements}`);
        }
    }
    expect(measurements.every(row => row.bytes === measurements[0]!.bytes)).toBe(true);
    // Inventory growth must add no statements; a first-read setup query may disappear.
    expect(measurements[2]!.statements).toBeLessThanOrEqual(measurements[0]!.statements);
    expect(measurements[3]!.statements).toBeLessThanOrEqual(measurements[1]!.statements);
    if (observedClient) expect(measurements.every(row => row.statements > 0)).toBe(true);
    await db.reviewVerdict.create({ data: { reviewId, roundOrdinal: currentRoundOrdinal, accountId: owner.id, verdict: 'comment' } });
    const settled = await inTx(tx => readAdmittedReviewNeedsYouInTx(tx, { actorAccountId: owner.id, reviews: [access] }));
    expect(settled.get(reviewId)).toMatchObject({ requestedVerdict: false, needsYou: false, canSubmitVerdict: true });
    const detail = await inTx(tx => readAdmittedReviewHumanStateInTx(tx, { actorAccountId: owner.id, access }));
    expect(detail.requests.map(row => row.id)).toEqual([current.id]);
    expect(detail.verdicts).toHaveLength(history + 1);
    expect(detail.verdicts[0]!.content).toMatchObject({ t: 'plain', v: { body: expect.stringContaining('historical prose') } });
});

it('returns every authorized Seen before link and Workflow finding', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const anotherOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const workflowId = randomUUID();
    const projectSourceId = randomUUID();
    const findingIdentity = randomBytes(32).toString('hex');
    const pageSize = REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1;
    const owned = Array.from({ length: pageSize + 3 }, (_, index) => ({ id: randomUUID(), accountId: account.id,
        // The three oldest Reviews share a timestamp, so their ids decide link order.
        createdAt: new Date(index <= 2 ? 1_000 : (index + 1) * 1_000),
        header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() }));
    const current = owned.at(-1)!;
    const shared = { ...owned[0]!, id: randomUUID(), accountId: anotherOwner.id };
    const hidden = { ...shared, id: randomUUID() };
    const visible = [...owned, shared];
    const reviews = [...visible, hidden];
    await db.artifact.createMany({ data: reviews });
    await db.artifactGrant.create({ data: { artifactId: shared.id, principalKind: 'account',
        accountId: account.id, accessLevel: 'view', createdByAccountId: anotherOwner.id } });
    await db.reviewMetadata.createMany({ data: reviews.map(review => ({ artifactId: review.id, projectSourceId, workflowId,
        subjectKind: 'repository', sourceKind: 'workflow', state: 'completed', currentRoundOrdinal: 1, startedAt: review.createdAt })) });
    const roots = reviews.flatMap(review => [{ review, findingIdentity, id: randomUUID() }, ...(review === current ? [] :
        [{ review, findingIdentity: randomBytes(32).toString('hex'), id: randomUUID() }])]);
    await db.reviewComment.createMany({ data: roots.map(({ review, findingIdentity: identity, id }) => {
        const comment: ReviewCommentV1 = { id, v: 1, accountId: review.accountId, reviewId: review.id, threadId: id,
            findingIdentity: identity, state: 'open', body: 'A prior finding', bodyVersion: 1, edits: [],
            anchor: { kind: 'file', filePath: 'src/findings.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
            author: { kind: 'user', userId: review.accountId }, flags: {}, dispositions: {}, transitions: [],
            createdAt: 1, updatedAt: 1, serverRevision: 1 };
        const parts = splitReviewCommentV1(comment);
        const envelope = sealReviewCommentSensitiveEnvelopeV1({ ...parts, mode: 'plain' });
        return { ...buildReviewCommentCanonicalStorageValues({ structural: parts.structural, targetSensitiveEnvelope: envelope }),
            id, accountId: review.accountId, reviewId: review.id, threadId: id, findingIdentity: identity, state: 'open',
            flagsJson: '{}', authorJson: JSON.stringify(comment.author), dispositionsJson: '{}',
            bodyVersion: 1, serverRevision: 1, createdAt: BigInt(1), updatedAt: BigInt(1) };
    }) });
    const previous = owned.at(-2)!;
    const repeatedAppearances = await Promise.all([current, previous].map(async review => {
        const root = roots.find(root => root.review === review && root.findingIdentity === findingIdentity)!;
        return db.reviewCommentAppearance.create({ data: { reviewId: review.id, commentId: root.id,
            sourceKey: randomUUID(), roundOrdinal: 1, runId: randomUUID(), reviewerId: 'reviewer' } });
    }));
    const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const executor = createActionExecutor(createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }));
    const context = { surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true } as const;
    const readHistory = async (input: ReviewHistoryRequestV1) => {
        const result = await executor.execute('review.history.list', input, context);
        if (!result.ok) throw new Error(`Expected review.history.list, received ${result.errorCode}`);
        return result.result;
    };

    const history = ReviewWorkflowHistoryResponseV1Schema.parse(await readHistory({ reviewId: current.id, workflowId }));
    expect(history.previousReviewId).toBe(previous.id);
    const visibleFindingIdentities = new Set(roots.filter(root => root.review !== hidden).map(root => root.findingIdentity));
    expect(history.items.map(item => item.findingIdentity).sort()).toEqual([...visibleFindingIdentities].sort());
    expect(history.items.find(item => item.findingIdentity === findingIdentity)).toMatchObject({
        priorReviewCount: visible.length - 1, priorRunCount: 1,
        currentAppearances: [{ runId: repeatedAppearances[0]!.runId }],
        previousAppearances: [{ runId: repeatedAppearances[1]!.runId }],
    });
    const previousOnly = roots.find(root => root.review === previous && root.findingIdentity !== findingIdentity)!;
    expect(history.items.find(item => item.findingIdentity === previousOnly.findingIdentity))
        .toMatchObject({ inCurrentReview: false, inPreviousReview: true, priorReviewCount: 1 });

    const matches = ReviewSeenBeforeResponseV1Schema.parse(await readHistory({ reviewId: current.id, findingIdentity })).matches;
    const expected = roots.filter(root => root.findingIdentity === findingIdentity && root.review !== current && root.review !== hidden)
        .sort((left, right) => right.review.createdAt.getTime() - left.review.createdAt.getTime()
            || right.review.id.localeCompare(left.review.id))
        .map(root => ({ reviewId: root.review.id, commentId: root.id, createdAt: root.review.createdAt.getTime() }));
    expect(matches).toEqual(expected);
    expect(ReviewSeenBeforeResponseV1Schema.parse(await readHistory({ reviewId: hidden.id, findingIdentity })))
        .toEqual({ matches: [] });
}, 90_000);
