import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import * as storedReadSchemaMod from '@happier-dev/protocol/json/storedReadSchema';
import {
    bindReviewCommentEventSensitiveEnvelopeV1,
    buildReviewCommentEventRequestBindingV1,
    sealReviewCommentEventSensitiveEnvelopeV1,
    sealReviewCommentSensitiveEnvelopeV1,
    splitReviewCommentV1,
    type ReviewCommentEventV1,
    type ReviewCommentV1,
} from '@happier-dev/protocol';
import { buildReviewCommentEventSensitivePayloadV1 } from '@happier-dev/protocol/reviews/comments/content';
import { createReviewCommentOperations } from '@/app/reviews/comments/operations';
import { createSqlReviewCommentStore } from '@/app/reviews/comments/store';
import { resolveReviewAccessInTx } from '@/app/reviews/reviewAccess';
import {
    readArtifactReviewGraphsInTx,
    writeArtifactReviewGraphInTx,
} from '@/app/artifacts/artifactReviewGraphAccountEncryptionMigration';
import {
    REVIEW_COMMENT_CANONICAL_SENSITIVE_LAYOUT_MARKER_JSON,
    buildReviewCommentCanonicalStorageValues,
    buildReviewCommentStructuralFromStorageRow,
    buildReviewCommentStoredEventFromStorageRow,
    createReviewCommentAccountEncryptionMigrationPersistenceInTx,
    readReviewCommentMigrationSourceFromStorageRow,
    type ReviewCommentMigrationStorageCommentRow,
    type ReviewCommentMigrationStorageEventRow,
} from '@/app/reviews/comments/accountEncryptionMigrationPersistence';
import { deleteTaskDiscussionInTx } from '@/app/discussions/deleteTaskDiscussionInTx';
import { taskDiscussionId } from '@/app/discussions/taskDiscussionIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table?.toLowerCase() === table.toLowerCase())
        .reduce((total, fp) => total + fp.count, 0);
}

function makeCanonicalStorageRow(index: number): {
    commentRow: ReviewCommentMigrationStorageCommentRow;
    eventRow: ReviewCommentMigrationStorageEventRow;
} {
    const comment: ReviewCommentV1 & { projectId: string } = {
        v: 1,
        id: `comment-${index}`,
        accountId: 'account-1',
        projectId: 'project-1',
        workspaceId: 'workspace-1',
        anchor: { kind: 'line', filePath: `src/file-${index}.ts`, line: index + 1, side: 'after' },
        snapshot: { kind: 'none', capturedAt: 1_000 + index },
        body: `Finding body ${index}`,
        bodyVersion: 1,
        edits: [],
        author: { kind: 'user', userId: 'user-1' },
        state: 'open',
        flags: {},
        dispositions: {},
        threadId: `comment-${index}`,
        transitions: [],
        createdAt: 1_000 + index,
        updatedAt: 1_000 + index,
        serverRevision: 1,
    };
    const split = splitReviewCommentV1(comment);
    const envelope = sealReviewCommentSensitiveEnvelopeV1({
        mode: 'plain',
        structural: split.structural,
        sensitive: split.sensitive,
    });
    const canonical = buildReviewCommentCanonicalStorageValues({
        structural: split.structural,
        targetSensitiveEnvelope: envelope,
    });
    const event: ReviewCommentEventV1 & { projectId: string } = {
        eventId: `event-${index}`,
        commentId: comment.id,
        accountId: comment.accountId,
        projectId: comment.projectId,
        eventKind: 'created',
        actor: comment.author,
        serverRevision: 1,
        createdAt: 1_000 + index,
        event: { clientMutationId: `mut-${index}` },
    };
    const reqBinding = buildReviewCommentEventRequestBindingV1({
        accountId: event.accountId,
        projectId: event.projectId,
        actor: event.actor,
        actionId: 'reviews.comments.create',
        input: {
            projectId: event.projectId,
            clientMutationId: `mut-${index}`,
        },
    });
    const bound = bindReviewCommentEventSensitiveEnvelopeV1({
        event,
        requestBinding: reqBinding,
        sensitive: sealReviewCommentEventSensitiveEnvelopeV1({
            mode: 'plain',
            payload: buildReviewCommentEventSensitivePayloadV1({
                event,
                requestBinding: reqBinding,
                details: event.event,
            }),
        }),
    });
    return {
        commentRow: {
            id: comment.id,
            account_id: comment.accountId,
            project_id: comment.projectId,
            workspace_id: comment.workspaceId ?? null,
            session_id: null,
            run_id: null,
            engine_id: null,
            finding_id: null,
            thread_id: comment.threadId,
            parent_comment_id: null,
            state: comment.state,
            flags_json: JSON.stringify(comment.flags),
            anchor_json: canonical.anchorJson,
            snapshot_envelope_json: REVIEW_COMMENT_CANONICAL_SENSITIVE_LAYOUT_MARKER_JSON,
            body_envelope_json: canonical.bodyEnvelopeJson,
            body_version: comment.bodyVersion,
            author_json: JSON.stringify(comment.author),
            edits_json: canonical.editsJson,
            dispositions_json: JSON.stringify(comment.dispositions),
            evidence_json: null,
            transitions_json: canonical.transitionsJson,
            fingerprint_json: null,
            linked_refs_json: null,
            suggested_fix_json: null,
            metadata_json: null,
            tombstone_json: null,
            server_revision: comment.serverRevision,
            created_at: comment.createdAt,
            updated_at: comment.updatedAt,
        },
        eventRow: {
            event_id: event.eventId,
            comment_id: event.commentId,
            account_id: event.accountId,
            project_id: event.projectId,
            event_kind: event.eventKind,
            event_envelope_json: JSON.stringify(bound),
            bulk_action_id: null,
            client_mutation_id: `mut-${index}`,
            actor_json: JSON.stringify(event.actor),
            author_device_id: null,
            client_lamport: null,
            server_revision: event.serverRevision,
            created_at: event.createdAt,
        },
    };
}

describe('W34-F Discussions, Reviews & Review-Comment Migration Pass 4 SQL & Parse Cost Contracts', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w34f-reviews-disc-cost-',
            initAuth: false,
            initFiles: true,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            },
        });
    }, 120_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        await db.discussionAttachment.deleteMany();
        await db.discussionMessage.deleteMany();
        await db.discussion.deleteMany();
        await db.reviewCommentEvent.deleteMany();
        await db.reviewComment.deleteMany();
        await db.reviewVerdict.deleteMany();
        await db.reviewMetadata.deleteMany();
        await db.artifactGrant.deleteMany();
        await db.artifact.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches writeArtifactReviewGraphInTx updates into O(1) SQL UPDATEs per table (25 comments x 2 events = 75 rows -> <= 2 UPDATEs) and still rejects CAS mismatch', async () => {
        const owner = await db.account.create({ data: { publicKey: `pub-${randomUUID()}`, encryptionMode: 'plain' } });
        const reviewId = randomUUID();
        await db.artifact.create({
            data: {
                id: reviewId,
                accountId: owner.id,
                kind: deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 }),
                header: Buffer.from(encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, title: 'Review' }), 'base64'),
                body: Buffer.from(encodePlainArtifactStoredContent({ body: 'Review' }), 'base64'),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
                reviewMetadata: {
                    create: {
                        subjectKind: 'comparison',
                        sourceKind: 'direct',
                        state: 'completed',
                        currentRoundOrdinal: 1,
                        startedAt: new Date(1),
                    },
                },
            },
        });

        const operations = createReviewCommentOperations(createSqlReviewCommentStore(), {
            now: Date.now,
            createId: (prefix) => `${prefix}-${randomUUID()}`,
        });
        const actor = { kind: 'user' as const, userId: owner.id };
        const access = await resolveReviewAccessInTx(db, { actorAccountId: owner.id, reviewId });
        expect(access).not.toBeNull();

        const COMMENT_COUNT = 25;
        const createdIds: string[] = [];
        for (let i = 0; i < COMMENT_COUNT; i += 1) {
            const created = await operations.create({
                accountId: owner.id,
                actor,
                reviewAccess: access!,
                input: {
                    reviewId,
                    anchor: { kind: 'file', filePath: `src/f${i}.ts` },
                    snapshot: { kind: 'none', capturedAt: 1_000 + i },
                    body: `Initial finding ${i}`,
                    authorIntent: 'open',
                    clientMutationId: `create-${i}-${randomUUID()}`,
                },
            });
            createdIds.push(created.comment.id);
            await operations.edit({
                accountId: owner.id,
                actor,
                reviewAccess: access!,
                input: {
                    reviewId,
                    commentId: created.comment.id,
                    expectedServerRevision: created.comment.serverRevision,
                    expectedBodyVersion: created.comment.bodyVersion,
                    nextBody: `Edited finding ${i}`,
                    clientMutationId: `edit-${i}-${randomUUID()}`,
                },
            });
        }

        const graphs = await readArtifactReviewGraphsInTx(db, [{
            id: reviewId,
            reviewComments: createdIds.map((id) => ({ id })),
            reviewVerdicts: [],
        }]);
        const source = graphs.get(reviewId)!;
        expect(source.comments).toHaveLength(COMMENT_COUNT);
        expect(source.comments.reduce((acc, item) => acc + item.events.length, 0)).toBe(COMMENT_COUNT * 2);

        const target = {
            comments: source.comments.map((item, idx) => ({
                stored: {
                    ...item.stored,
                    sensitiveEnvelope: { t: 'encrypted' as const, c: `cipher-comment-${idx}` },
                },
                events: item.events.map((ev, eIdx) => ({
                    ...ev,
                    sensitiveEnvelope: {
                        ...ev.sensitiveEnvelope,
                        sensitive: { t: 'encrypted' as const, c: `cipher-event-${idx}-${eIdx}` },
                    },
                })),
            })),
            verdicts: [],
        };

        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) => writeArtifactReviewGraphInTx(tx, reviewId, source, target)),
        );
        expect(summary).not.toBeNull();
        const commentUpdates = countTableVerb(summary!, 'UPDATE', 'review_comments');
        const eventUpdates = countTableVerb(summary!, 'UPDATE', 'review_comment_events');
        // Cost contract: batched portableQueryChunks UPDATEs instead of 25 + 50 = 75 per-row UPDATEs
        expect(commentUpdates).toBeLessThanOrEqual(2);
        expect(eventUpdates).toBeLessThanOrEqual(2);

        // Functional verification: all 25 comments and 50 events were persisted with target ciphertexts
        const persistedComments = await db.reviewComment.findMany({
            where: { reviewId },
            orderBy: { id: 'asc' },
            select: { id: true, bodyEnvelopeJson: true },
        });
        expect(persistedComments).toHaveLength(COMMENT_COUNT);
        for (const row of persistedComments) {
            expect(row.bodyEnvelopeJson).toContain('"t":"encrypted"');
        }
        const persistedEvents = await db.reviewCommentEvent.findMany({
            where: { commentId: { in: createdIds } },
            select: { eventId: true, eventEnvelopeJson: true },
        });
        expect(persistedEvents).toHaveLength(COMMENT_COUNT * 2);
        for (const row of persistedEvents) {
            expect(row.eventEnvelopeJson).toContain('"t":"encrypted"');
        }

        // CAS safety: replaying the stale source graph must throw review_comment_migration_inventory_mismatch
        await expect(
            inTx((tx) => writeArtifactReviewGraphInTx(tx, reviewId, source, target)),
        ).rejects.toThrow('review_comment_migration_inventory_mismatch');
    });

    it('hoists stored-read schemas and skips redundant JSON.parse / empty event subquery in accountEncryptionMigrationPersistence', async () => {
        const rows = Array.from({ length: 40 }, (_, i) => makeCanonicalStorageRow(i));

        const schemaSpy = vi.spyOn(storedReadSchemaMod, 'createStoredReadSchema');
        const jsonParseSpy = vi.spyOn(JSON, 'parse');

        for (const { commentRow } of rows) {
            const structural = buildReviewCommentStructuralFromStorageRow(commentRow);
            const source = readReviewCommentMigrationSourceFromStorageRow(commentRow);
            expect(structural.id).toBe(commentRow.id);
            expect(source.layout).toBe('canonical_v1');
        }
        // Cost contract 1a: 0 per-row createStoredReadSchema compilations for comment reads (was 40 * 2 = 80)
        expect(schemaSpy).toHaveBeenCalledTimes(0);

        for (const { eventRow } of rows) {
            const event = buildReviewCommentStoredEventFromStorageRow(eventRow);
            expect(event.event.eventId).toBe(eventRow.event_id);
        }
        // Cost contract 1b: 0 server-side ReviewCommentEventV1Schema compilations (was 80 across event loop;
        // remaining 40 come from read-only packages/protocol classifyReviewCommentEventSensitiveMigrationLayoutV1)
        expect(schemaSpy.mock.calls.length).toBeLessThanOrEqual(40);

        // Cost contract 2: 0 JSON.parse calls on the canonical layout marker constant (was 40 * 4 = 160 extra parses)
        const markerParses = jsonParseSpy.mock.calls.filter(
            ([arg]) => arg === REVIEW_COMMENT_CANONICAL_SENSITIVE_LAYOUT_MARKER_JSON,
        );
        expect(markerParses).toHaveLength(0);

        // Cost contract 3: readInventory for an account with 0 standalone comments skips querying review_comment_events
        const emptyAccount = await db.account.create({ data: { publicKey: `pub-${randomUUID()}`, encryptionMode: 'plain' } });
        const { result: inventory, summary } = await captureSqlTelemetry(() =>
            createReviewCommentAccountEncryptionMigrationPersistenceInTx(db).readInventory(emptyAccount.id),
        );
        expect(inventory).toEqual([]);
        expect(summary).not.toBeNull();
        expect(countTableVerb(summary!, 'SELECT', 'review_comment_events')).toBe(0);
    });

    it('deletes a Task Discussion with 1,050 messages without unbounded IN(...) SQLite failure or fetching message rows', async () => {
        const owner = await db.account.create({ data: { publicKey: `pub-${randomUUID()}`, encryptionMode: 'plain' } });
        const taskRowId = `task-${randomUUID()}`;
        const discussionId = taskDiscussionId(taskRowId);

        await db.discussion.create({
            data: {
                id: discussionId,
                ownerAccountId: owner.id,
                createdByAccountId: owner.id,
                creationLocalId: `local-${randomUUID()}`,
                creationEqualityEvidenceV1: {},
                encryptionMode: 'plain',
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
                titleContent: { t: 'plain', v: 'Task discussion' },
                messageSeq: 1050,
                lastMessageAt: new Date(),
            },
        });

        const MESSAGE_COUNT = 1050;
        const messageRows = Array.from({ length: MESSAGE_COUNT }, (_, i) => ({
            id: `msg-${discussionId}-${i}`,
            discussionId,
            localId: `local-msg-${i}`,
            requestEqualityEvidenceV1: {},
            seq: i + 1,
            authorAccountId: owner.id,
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: `m${i}` }] } },
        }));
        // Seed in chunks so SQLite seed itself stays fast and under bind limits
        for (let offset = 0; offset < messageRows.length; offset += 200) {
            await db.discussionMessage.createMany({ data: messageRows.slice(offset, offset + 200) });
        }

        // Attach 2 active attachments and 1 already-removed attachment
        await db.discussionAttachment.createMany({
            data: [
                {
                    blobId: `blob-1-${randomUUID()}`,
                    messageId: messageRows[0]!.id,
                    storageKey: `disc/active-1-${randomUUID()}`,
                    encryptionMode: 'plain',
                    storedSizeBytes: BigInt(128),
                    removedByAccountId: null,
                },
                {
                    blobId: `blob-2-${randomUUID()}`,
                    messageId: messageRows[MESSAGE_COUNT - 1]!.id,
                    storageKey: `disc/active-2-${randomUUID()}`,
                    encryptionMode: 'plain',
                    storedSizeBytes: BigInt(256),
                    removedByAccountId: null,
                },
                {
                    blobId: `blob-3-${randomUUID()}`,
                    messageId: messageRows[500]!.id,
                    storageKey: `disc/removed-${randomUUID()}`,
                    encryptionMode: 'plain',
                    storedSizeBytes: BigInt(64),
                    removedByAccountId: owner.id,
                },
            ],
        });

        // Unauthorized caller must short-circuit without touching DiscussionAttachment or DiscussionMessage
        const { result: deniedResult, summary: deniedSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => deleteTaskDiscussionInTx(tx, {
                taskRowId,
                ownerAccountId: 'other-account',
                audienceAccountIds: [],
            })),
        );
        expect(deniedResult).toBe(false);
        expect(countTableVerb(deniedSummary!, 'SELECT', 'DiscussionAttachment')).toBe(0);
        expect(countTableVerb(deniedSummary!, 'SELECT', 'DiscussionMessage')).toBe(0);

        // Authorized delete on 1,050-message thread must succeed cleanly on SQLite without fetching DiscussionMessage rows
        const { result: deleted, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => deleteTaskDiscussionInTx(tx, {
                taskRowId,
                ownerAccountId: owner.id,
                audienceAccountIds: [owner.id],
            })),
        );
        expect(deleted).toBe(true);
        expect(summary).not.toBeNull();
        expect(countTableVerb(summary!, 'SELECT', 'DiscussionMessage')).toBe(0);
        expect(countTableVerb(summary!, 'INSERT', 'UploadedFile')).toBe(1);
        expect(await db.discussion.findUnique({ where: { id: discussionId } })).toBeNull();
        await vi.waitFor(async () => {
            expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
        });
    });
});
