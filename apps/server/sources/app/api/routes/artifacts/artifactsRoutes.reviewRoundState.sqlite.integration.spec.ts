import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { REVIEW_ARTIFACT_KIND_V1, ReviewArtifactBodyV1Schema, ReviewArtifactHeaderV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { auth } from '@/app/auth/auth';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { artifactsRoutes } from './artifactsRoutes';

describe('Review Artifact round-state HTTP admission (real SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'review-round-http-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'server_sealed' },
        });
    }, 180_000);
    afterAll(async () => {
        if (harness) await harness.close();
    });

    function buildReviewPayload(id: string, subjectKind: 'pull_request' | 'comparison' | 'repository', currentRoundOrdinal: number) {
        const header = ReviewArtifactHeaderV1Schema.parse({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: id, title: `Review (${subjectKind})` });
        const body = ReviewArtifactBodyV1Schema.parse({
            v: 1,
            rounds: [{ ordinal: currentRoundOrdinal, state: 'completed', startedAt: 10, finishedAt: 20, reviewerIds: [], runs: [] }],
        });
        return {
            id,
            kind: 'v1:other:review.v1',
            header: encodePlainArtifactStoredContent(header),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            reviewMetadata: {
                projectSourceId: null,
                workflowId: null,
                subjectKind,
                sourceKind: 'direct' as const,
                state: 'completed' as const,
                currentRoundOrdinal,
                startedAt: 10,
                finishedAt: 20,
            },
        };
    }

    it('creates Review Artifacts for pull_request, comparison, and repository at round 1', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(actor.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(app => { artifactsRoutes(app); }, async app => {
            for (const subjectKind of ['pull_request', 'comparison', 'repository'] as const) {
                const id = randomUUID();
                const response = await app.inject({
                    method: 'POST',
                    url: '/v1/artifacts',
                    headers: {
                        authorization: `Bearer ${token}`,
                        'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
                    },
                    payload: buildReviewPayload(id, subjectKind, 1),
                });
                expect(response.statusCode, `${subjectKind}: ${response.body}`).toBe(200);
                expect(response.json()).toMatchObject({ id, created: true });
                expect(await db.reviewMetadata.findUnique({ where: { artifactId: id } })).toMatchObject({
                    subjectKind,
                    currentRoundOrdinal: 1,
                });
            }
        }, { authentication: 'real' });
    });

    it('returns HTTP 400 Invalid parameters (not 500) and rolls back when create has currentRoundOrdinal !== 1', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(actor.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(app => { artifactsRoutes(app); }, async app => {
            for (const [subjectKind, currentRoundOrdinal] of [['comparison', 2], ['repository', 3]] as const) {
                const id = randomUUID();
                const response = await app.inject({
                    method: 'POST',
                    url: '/v1/artifacts',
                    headers: {
                        authorization: `Bearer ${token}`,
                        'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
                    },
                    payload: buildReviewPayload(id, subjectKind, currentRoundOrdinal),
                });
                expect(response.statusCode, `${subjectKind} round ${currentRoundOrdinal}: ${response.body}`).toBe(400);
                expect(response.json()).toEqual({ error: 'Invalid parameters' });
                expect(await db.artifact.findUnique({ where: { id } })).toBeNull();
                expect(await db.reviewMetadata.findUnique({ where: { artifactId: id } })).toBeNull();
            }
        }, { authentication: 'real' });
    });

    it('returns the same Run refusal for inaccessible, missing and non-Workflow origins', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(requester.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const endedAt = new Date();
        const privateRun = await db.automationRun.create({ data: { accountId: owner.id, linkedAccountId: owner.id,
            originKind: 'direct', causeKind: null, state: 'succeeded', workflowCustodyState: 'settled',
            workflowAcceptedSnapshotEnvelope: JSON.stringify({ t: 'plain', v: {} }),
            scheduledAt: endedAt, dueAt: endedAt, finishedAt: endedAt } });
        const automation = await db.automation.create({ data: { accountId: requester.id, name: 'Unrelated automation',
            targetType: 'existing_session', templateCiphertext: '{}' } });
        const unrelatedRun = await db.automationRun.create({ data: { accountId: requester.id, linkedAccountId: requester.id,
            automationId: automation.id, originKind: 'automation', causeKind: 'manual', causeOccurredAt: endedAt,
            state: 'succeeded', scheduledAt: endedAt, dueAt: endedAt, finishedAt: endedAt } });
        await withAuthenticatedTestApp(app => { artifactsRoutes(app); }, async app => {
            for (const originRunId of [privateRun.id, unrelatedRun.id, randomUUID()]) {
                const id = randomUUID();
                const review = buildReviewPayload(id, 'comparison', 1);
                const response = await app.inject({
                    method: 'POST',
                    url: '/v1/artifacts',
                    headers: {
                        authorization: `Bearer ${token}`,
                        'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
                    },
                    payload: { ...review, reviewMetadata: { ...review.reviewMetadata, originRunId } },
                });
                expect(response.statusCode, response.body).toBe(404);
                expect(response.json()).toEqual({ error: 'run_not_found' });
                expect(await db.artifact.findUnique({ where: { id } })).toBeNull();
                expect(await db.reviewMetadata.findUnique({ where: { artifactId: id } })).toBeNull();
            }
        }, { authentication: 'real' });
    });

    it('rejects origin changes during a round update or a metadata-only Workflow link', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}`,
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) };
        const endedAt = new Date();
        const runForOwner = () => db.automationRun.create({ data: { accountId: owner.id, linkedAccountId: owner.id,
            originKind: 'direct', causeKind: null, state: 'succeeded', workflowCustodyState: 'settled',
            workflowAcceptedSnapshotEnvelope: JSON.stringify({ t: 'plain', v: {} }),
            scheduledAt: endedAt, dueAt: endedAt, finishedAt: endedAt } });
        const [origin, other] = await Promise.all([runForOwner(), runForOwner()]);
        await withAuthenticatedTestApp(app => { artifactsRoutes(app); }, async app => {
            const id = randomUUID();
            const first = buildReviewPayload(id, 'comparison', 1);
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers,
                payload: { ...first, reviewMetadata: { ...first.reviewMetadata, originRunId: origin.id } } });
            expect(created.statusCode, created.body).toBe(200);
            const next = buildReviewPayload(id, 'comparison', 2);
            const version = { expectedHeaderVersion: 1, expectedBodyVersion: 1 };
            for (const payload of [
                { ...version, header: next.header, body: next.body, reviewMetadata: { ...next.reviewMetadata, originRunId: other.id } },
                { ...version, reviewMetadata: { ...first.reviewMetadata, workflowRunId: other.id, originRunId: other.id } },
            ]) {
                const updated = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers, payload });
                expect.soft(updated.statusCode, updated.body).toBe(400);
            }
            expect(await db.reviewMetadata.findUnique({ where: { artifactId: id }, include: { workflowRuns: true } }))
                .toMatchObject({ originRunId: origin.id, currentRoundOrdinal: 1, workflowRuns: [] });
        }, { authentication: 'real' });
    });

    it('returns HTTP 400 Invalid parameters (not 500) and rolls back when update skips a round ordinal', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(actor.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(app => { artifactsRoutes(app); }, async app => {
            const id = randomUUID();
            const created = await app.inject({
                method: 'POST',
                url: '/v1/artifacts',
                headers: {
                    authorization: `Bearer ${token}`,
                    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
                },
                payload: buildReviewPayload(id, 'comparison', 1),
            });
            expect(created.statusCode, created.body).toBe(200);

            const skipped = buildReviewPayload(id, 'comparison', 3);
            const updated = await app.inject({
                method: 'POST',
                url: `/v1/artifacts/${id}`,
                headers: {
                    authorization: `Bearer ${token}`,
                    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
                },
                payload: {
                    header: skipped.header,
                    expectedHeaderVersion: 1,
                    body: skipped.body,
                    expectedBodyVersion: 1,
                    reviewMetadata: skipped.reviewMetadata,
                },
            });
            expect(updated.statusCode, updated.body).toBe(400);
            expect(updated.json()).toEqual({ error: 'Invalid parameters' });
            expect(await db.artifact.findUnique({ where: { id }, select: { headerVersion: true, bodyVersion: true } }))
                .toEqual({ headerVersion: 1, bodyVersion: 1 });
            expect(await db.reviewMetadata.findUnique({ where: { artifactId: id }, select: { currentRoundOrdinal: true } }))
                .toEqual({ currentRoundOrdinal: 1 });
        }, { authentication: 'real' });
    });
});
