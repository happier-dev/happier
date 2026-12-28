import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { ArtifactBodyEnvelopeV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { REVIEW_ARTIFACT_KIND_V1, ReviewArtifactHeaderV1Schema,
    openReviewArtifactV1, ReviewArtifactBodyV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { REVIEW_GET_CONTENT_ARTIFACT_QUERY_V1, ReviewGetHttpResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { materializeWorkflowAcceptedSnapshotV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';

import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { deleteArtifact } from '@/app/artifacts/artifactWriteService';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readHomeConfigEnv, setHomeSettings } from '@/app/home/settings/homeSettings';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { runRetentionDryRun } from '@/app/retention/runtime/runRetentionDryRun';
import { runRetentionSweep } from '@/app/retention/runtime/runRetentionSweep';
import { createRetentionRuleRegistry } from '@/app/retention/runtime/retentionRuleRegistry';
import { registerReviewReadRoutes } from '@/app/reviews/readRoutes';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

const now = new Date('2026-11-17T12:00:00Z');
const old = new Date('2026-01-01T00:00:00Z');
const cutoff = new Date('2026-11-10T12:00:00Z');
const env = {
    HAPPIER_SERVER_RETENTION__ENABLED: 'true',
    HAPPIER_SERVER_RETENTION__DRY_RUN: 'false',
    HAPPIER_SERVER_RETENTION__REVIEWS__MODE: 'delete_older_than',
    HAPPIER_SERVER_RETENTION__REVIEWS__DAYS: '7',
    HAPPIER_SERVER_RETENTION__BATCH_SIZE: '1',
};

async function seedReview(owner: string | { teamId: string }, finishedAt: Date | null, runId?: string) {
    const id = randomUUID();
    const state = finishedAt ? 'completed' : 'running';
    const header = ReviewArtifactHeaderV1Schema.parse({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: id,
        title: 'Retained Review' });
    const body = ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [{ ordinal: 1, state, startedAt: old.getTime(),
        finishedAt: finishedAt?.getTime() ?? null, reviewerIds: ['reviewer'],
        runs: runId ? [{ kind: 'workflow', runId }] : [],
    }] });
    return db.artifact.create({ data: {
        id, kind: deriveArtifactStoredKindV1(header),
        ...(typeof owner === 'string' ? { accountId: owner } : { ownerTeamId: owner.teamId, teamEncryptionMode: 'plain' }),
        header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
        body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(body) })),
        dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        headerVersion: 1, bodyVersion: 1, createdAt: old,
        reviewMetadata: { create: {
            subjectKind: 'comparison', sourceKind: runId ? 'workflow' : 'direct',
            state, currentRoundOrdinal: 1, startedAt: old, finishedAt,
        } },
    } });
}

describe('Review retention through the shared sweep and Artifact deletion', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-review-retention-', initAuth: true, initEncrypt: true });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });
    afterEach(async () => {
        await harness.resetDbTables([
            () => db.artifact.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.homeSettings.deleteMany(),
            () => db.team.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('reports eligible terminal Reviews in dry run, then deletes their graph and publishes to the shared audience', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', automationRunRetention: 'keepForever' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const expired = await seedReview(owner.id, old);
        const secondExpired = await seedReview(owner.id, old);
        const active = await seedReview(owner.id, null);
        const boundary = await seedReview(owner.id, cutoff);
        const fresh = await seedReview(owner.id, now);
        await db.artifactGrant.create({ data: {
            artifactId: expired.id, principalKind: 'account', accountId: viewer.id,
            accessLevel: 'view', createdByAccountId: owner.id,
        } });
        const commentId = randomUUID();
        // Opaque content is irrelevant to deletion; the real FK graph is the boundary under test.
        await db.reviewComment.create({ data: {
            id: commentId, accountId: viewer.id, reviewId: expired.id, threadId: commentId, state: 'open',
            flagsJson: '{}', anchorJson: '{}', snapshotEnvelopeJson: '{}', bodyEnvelopeJson: '{}', bodyVersion: 1,
            authorJson: '{}', editsJson: '[]', dispositionsJson: '{}', transitionsJson: '[]',
            serverRevision: 1, createdAt: 1n, updatedAt: 1n,
            appearances: { create: { reviewId: expired.id, roundOrdinal: 1, sourceKey: 'reviewer', runId: 'run', reviewerId: 'reviewer' } },
            events: { create: { eventId: randomUUID(), accountId: viewer.id, eventKind: 'created', eventEnvelopeJson: '{}',
                actorJson: '{}', serverRevision: 1, createdAt: 1n } },
        } });
        const request = await db.reviewRequestedReviewer.create({ data: {
            reviewId: expired.id, roundOrdinal: 1, principalKey: `account:${viewer.id}`,
            principal: { kind: 'account', accountId: viewer.id }, required: true,
            eligibleAccounts: { create: { accountId: viewer.id } },
        } });
        await db.reviewVerdict.create({ data: { reviewId: expired.id, roundOrdinal: 1, accountId: viewer.id, verdict: 'approve' } });

        const dryRun = await runRetentionDryRun({ env, now });
        expect(dryRun).toMatchObject({ status: 'ok', result: { byDomain: { reviews: { wouldDelete: 2 } } } });
        expect(await db.artifact.findUnique({ where: { id: expired.id } })).not.toBeNull();
        expect(await db.accountChange.count({ where: { entityId: expired.id } })).toBe(0);

        const sweep = await runRetentionSweep({ policy: readRetentionPolicyFromEnv(env), now });
        expect(sweep.byRule.reviews).toBe(2);
        expect(await db.artifact.findUnique({ where: { id: expired.id } })).toBeNull();
        expect(await db.artifact.findUnique({ where: { id: secondExpired.id } })).toBeNull();
        expect(await db.reviewMetadata.count({ where: { artifactId: expired.id } })).toBe(0);
        expect(await db.reviewComment.count({ where: { reviewId: expired.id } })).toBe(0);
        expect(await db.reviewCommentAppearance.count({ where: { commentId } })).toBe(0);
        expect(await db.reviewCommentEvent.count({ where: { commentId } })).toBe(0);
        expect(await db.reviewRequestedReviewer.count({ where: { reviewId: expired.id } })).toBe(0);
        expect(await db.reviewRequestedReviewerAccount.count({ where: { requestId: request.id } })).toBe(0);
        expect(await db.reviewVerdict.count({ where: { reviewId: expired.id } })).toBe(0);
        expect((await db.artifact.findMany({ where: { id: { in: [active.id, boundary.id, fresh.id] } }, select: { id: true } })))
            .toHaveLength(3);
        expect((await db.accountChange.findMany({ where: { kind: 'artifact', entityId: expired.id }, select: { accountId: true } }))
            .map(row => row.accountId).sort()).toEqual([owner.id, viewer.id].sort());
    });

    it('expires Team-owned Reviews at the same cutoff and notifies all readers without admitting a member delete', async () => {
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Review owners' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: manager.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' },
        ] });
        const ownership = { teamId: team.id };
        const expired = await seedReview(ownership, old);
        const active = await seedReview(ownership, null);
        const fresh = await seedReview(ownership, now);
        await db.artifactGrant.create({ data: { artifactId: expired.id, principalKind: 'account',
            accountId: viewer.id, accessLevel: 'view', createdByAccountId: manager.id } });
        await expect(deleteArtifact({ actorUserId: member.id, artifactId: expired.id }))
            .resolves.toEqual({ ok: false, error: 'artifact_access_forbidden' });
        const dryRun = await runRetentionDryRun({ env, now });
        expect(dryRun).toMatchObject({ status: 'ok', result: { byDomain: { reviews: { wouldDelete: 1 } } } });
        expect(await db.artifact.findUnique({ where: { id: expired.id } })).not.toBeNull();
        expect(await db.accountChange.count({ where: { entityId: expired.id } })).toBe(0);

        const sweep = await runRetentionSweep({ policy: readRetentionPolicyFromEnv(env), now });
        expect(sweep.byRule.reviews).toBe(1);
        expect(await db.artifact.findUnique({ where: { id: expired.id } })).toBeNull();
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: expired.id } })).toBeNull();
        expect(await db.artifact.count({ where: { id: { in: [active.id, fresh.id] } } })).toBe(2);
        expect((await db.accountChange.findMany({ where: { kind: 'artifact', entityId: expired.id }, select: { accountId: true } }))
            .map(row => row.accountId).sort()).toEqual([manager.id, member.id, viewer.id].sort());
    });

    it('cold-opens retained Review history after Run expiry until the Home owner chooses its retention boundary', async () => {
        const owner = await db.account.create({ data: {
            encryptionMode: 'plain', automationRunRetention: 'thirtyDays', homeRole: 'owner', status: 'active',
        } });
        const runId = randomUUID();
        const machineId = randomUUID();
        const materialized = await materializeWorkflowAcceptedSnapshotV1({
            definition: { version: 1, inputs: [], defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            }, blocks: [{ kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] },
                input: [], result: { kind: 'text' } }] },
            context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
            admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
        });
        if (!materialized.ok) throw new Error(materialized.error.code);
        const accepted = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: owner.id, runId },
            acceptedSnapshot: materialized.snapshot,
        }));
        const run = await db.automationRun.create({ data: {
            id: runId, accountId: owner.id, linkedAccountId: owner.id, originKind: 'direct', causeKind: null, state: 'succeeded',
            workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: accepted, executionInputEnvelope: accepted,
            scheduledAt: old, dueAt: old, finishedAt: old,
        } });
        const review = await seedReview(owner.id, old, run.id);
        await runRetentionSweep({ policy: readRetentionPolicyFromEnv(await readHomeConfigEnv({
            HAPPIER_SERVER_RETENTION__DRY_RUN: 'false',
        })), now });
        expect(await db.automationRun.findUnique({ where: { id: run.id } })).toBeNull();
        expect(await db.artifact.findUnique({ where: { id: review.id } })).toEqual(review);
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: review.id } })).not.toBeNull();

        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const read = {
            method: 'POST' as const,
            url: `${homeDomainActionPathForMethod('review.get', 'POST')}?${REVIEW_GET_CONTENT_ARTIFACT_QUERY_V1}=true`,
            headers: { authorization: `Bearer ${token}` },
            payload: { reviewId: review.id },
        };
        await withAuthenticatedTestApp(registerReviewReadRoutes, async app => {
            const response = await app.inject(read);
            expect(response.statusCode).toBe(200);
            const { contentArtifact } = ReviewGetHttpResponseV1Schema.parse(response.json());
            if (!contentArtifact) throw new Error('Review get omitted its retained body');
            expect(contentArtifact.encryptionMode).toBe('plain');
            const artifact = openReviewArtifactV1({
                artifactId: contentArtifact.id,
                header: ReviewArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(contentArtifact.header)),
                body: ArtifactBodyEnvelopeV1Schema.parse(decodePlainArtifactStoredContent(contentArtifact.body)).body,
            });
            expect(artifact).toMatchObject({ reviewId: review.id, title: 'Retained Review', rounds: [{
                ordinal: 1, state: 'completed', runs: [{ kind: 'workflow', runId: run.id }],
            }] });
        }, { authentication: 'real' });

        const selected = await setHomeSettings({
            actorAccountId: owner.id,
            write: { expectedRevision: 0, values: {
                HAPPIER_SERVER_RETENTION__ENABLED: true,
                HAPPIER_SERVER_RETENTION__DRY_RUN: false,
                HAPPIER_SERVER_RETENTION__REVIEWS__MODE: 'delete_older_than',
                HAPPIER_SERVER_RETENTION__REVIEWS__DAYS: 7,
            } },
        });
        expect(selected).toMatchObject({ status: 'applied', projection: { revision: 1 } });
        const dryRun = await runRetentionDryRun({ env: await readHomeConfigEnv({}), now });
        expect(dryRun).toMatchObject({ status: 'ok', result: { byDomain: { reviews: { wouldDelete: 1 } } } });
        expect(await db.artifact.findUnique({ where: { id: review.id } })).toEqual(review);

        const swept = await runRetentionSweep({
            policy: readRetentionPolicyFromEnv(await readHomeConfigEnv({})), now,
        });
        expect(swept.byRule.reviews).toBe(1);
        expect(await db.artifact.findUnique({ where: { id: review.id } })).toBeNull();
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: review.id } })).toBeNull();
        await withAuthenticatedTestApp(registerReviewReadRoutes, async app => {
            const response = await app.inject(read);
            expect(response.statusCode).toBe(404);
            expect(response.json()).toEqual({ error: 'review_not_found' });
        }, { authentication: 'real' });
    });

    it('preserves a Review whose new round starts after candidate selection and before retirement', async () => {
        const team = await db.team.create({ data: { name: 'Reopened Review owners' } });
        const review = await seedReview({ teamId: team.id }, old);
        const originalTransaction = db.$transaction;
        let restarted = false;
        // Instrument only the DB transaction boundary: commit the new round after the real
        // candidate query and before Artifact deletion begins, leaving its content revisions unchanged.
        const restartBeforeTransaction = async (...args: unknown[]) => {
            if (!restarted) {
                restarted = true;
                await db.reviewMetadata.update({ where: { artifactId: review.id }, data: {
                    state: 'running', currentRoundOrdinal: 2, startedAt: now, finishedAt: null,
                } });
            }
            return Reflect.apply(originalTransaction, db, args);
        };
        db.$transaction = restartBeforeTransaction as typeof db.$transaction;
        try {
            const rule = createRetentionRuleRegistry().find(item => item.id === 'reviews');
            expect(rule).toBeDefined();
            const result = await rule!.run({ policy: readRetentionPolicyFromEnv(env), now, dryRun: false,
                batchSize: 1, maxDeletesPerRulePerRun: 1 });
            expect(restarted).toBe(true);
            expect(result.deleted).toBe(0);
            expect(await db.artifact.findUnique({ where: { id: review.id } })).toEqual(review);
            expect(await db.reviewMetadata.findUnique({ where: { artifactId: review.id } }))
                .toMatchObject({ state: 'running', currentRoundOrdinal: 2, finishedAt: null });
            expect(await db.accountChange.count({ where: { entityId: review.id } })).toBe(0);
        } finally {
            db.$transaction = originalTransaction;
        }
    });
});
