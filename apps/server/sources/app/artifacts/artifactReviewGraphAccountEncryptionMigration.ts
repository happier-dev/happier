import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { Prisma as PrismaTypes } from '@prisma/client';
import { ArtifactReviewGraphAccountEncryptionMigrationV1Schema, type ArtifactReviewGraphAccountEncryptionMigrationV1 } from '@happier-dev/protocol/artifacts/artifactAccountEncryptionMigrationV1';
import { openReviewCommentSensitiveEnvelopeV1, openReviewCommentEventSensitiveEnvelopeV1 } from '@happier-dev/protocol/reviews/comments/content';
import { openReviewVerdictContentV1, openReviewHandoverNoteContentV1, ReviewHandoverStoredV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import type { StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import type { Tx } from '@/storage/inTx';
import { prismaRuntime as Prisma } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { buildStoredReviewCommentFromStorageRow, buildReviewCommentStoredEventFromStorageRow,
    type ReviewCommentMigrationStorageCommentRow, type ReviewCommentMigrationStorageEventRow } from '@/app/reviews/comments/accountEncryptionMigrationPersistence';

type Graph = ArtifactReviewGraphAccountEncryptionMigrationV1;
export type ArtifactReviewGraphCensusRow = Readonly<{
    id: string;
    reviewComments?: readonly Readonly<{ id: string }>[];
    reviewVerdicts?: readonly Readonly<{ reviewId: string; roundOrdinal: number; accountId: string; revision: number; content: unknown }>[];
    reviewMetadata?: Readonly<{ handoverRecipientAccountId: string | null; handover: unknown }> | null;
}>;

/** One batched resource census; attribution never determines graph ownership. */
export async function readArtifactReviewGraphsInTx(tx: Tx, rows: readonly ArtifactReviewGraphCensusRow[]): Promise<ReadonlyMap<string, Graph>> {
    const ids = rows.filter(row => row.reviewComments?.length).map(row => row.id);
    const comments: ReviewCommentMigrationStorageCommentRow[] = [];
    const events: ReviewCommentMigrationStorageEventRow[] = [];
    for (const page of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 0 })) {
        comments.push(...await tx.$queryRaw<ReviewCommentMigrationStorageCommentRow[]>(Prisma.sql`
            SELECT * FROM review_comments WHERE review_id IN (${Prisma.join([...page])}) ORDER BY id ASC`));
        events.push(...await tx.$queryRaw<ReviewCommentMigrationStorageEventRow[]>(Prisma.sql`
            SELECT e.*, c.review_id FROM review_comment_events e JOIN review_comments c ON c.id = e.comment_id
            WHERE c.review_id IN (${Prisma.join([...page])}) ORDER BY e.comment_id ASC, e.server_revision ASC, e.event_id ASC`));
    }
    const eventsByComment = new Map<string, Graph['comments'][number]['events']>();
    for (const row of events) {
        const item = buildReviewCommentStoredEventFromStorageRow(row, { requireBoundEnvelope: true });
        const list = eventsByComment.get(row.comment_id) ?? [];
        list.push({ event: item.event, sensitiveEnvelope: item.sensitiveEnvelope });
        eventsByComment.set(row.comment_id, list);
    }
    const rawGraphs = new Map<string, { comments: Graph['comments']; verdicts: readonly unknown[]; handovers?: Graph['handovers'] }>();
    for (const row of rows) {
        if (!row.reviewComments?.length && !row.reviewVerdicts?.length && !row.reviewMetadata?.handover) continue;
        const handover = row.reviewMetadata?.handoverRecipientAccountId && row.reviewMetadata.handover
            ? ReviewHandoverStoredV1Schema.parse(row.reviewMetadata.handover)
            : null;
        rawGraphs.set(row.id, {
            comments: [],
            verdicts: [...row.reviewVerdicts ?? []],
            ...(handover && row.reviewMetadata?.handoverRecipientAccountId ? { handovers: [{
                reviewId: row.id,
                roundOrdinal: handover.roundOrdinal,
                fromAccountId: handover.giverAccountId,
                toAccountId: row.reviewMetadata.handoverRecipientAccountId,
                content: handover.note,
            }] } : {}),
        });
    }
    for (const row of comments) {
        const graph = row.review_id ? rawGraphs.get(row.review_id) : undefined;
        if (!graph) throw new Error('review_comment_migration_inventory_mismatch');
        graph.comments.push({ stored: buildStoredReviewCommentFromStorageRow(row), events: eventsByComment.get(row.id) ?? [] });
    }
    const graphs = new Map<string, Graph>();
    for (const [id, graph] of rawGraphs) {
        graphs.set(id, ArtifactReviewGraphAccountEncryptionMigrationV1Schema.parse(graph));
    }
    return graphs;
}

function identities(graph: Graph) {
    return { comments: graph.comments.map(item => ({ structural: item.stored.structural,
        events: item.events.map(event => ({ event: event.event, binding: event.sensitiveEnvelope.binding })) })),
        verdicts: graph.verdicts.map(({ content, ...binding }) => ({ ...binding, hasContent: content !== null })),
        handovers: (graph.handovers ?? []).map(({ content, ...binding }) => ({ ...binding, hasContent: content !== null })), };
}

export function artifactReviewGraphMatches(actual: Graph | undefined, expected: Graph | undefined): boolean {
    return sameStrictJsonValue(normalizeGraph(actual), normalizeGraph(expected),
        { omitUndefinedObjectMembers: true });
}

function normalizeGraph(graph: Graph | undefined): Graph {
    return { comments: graph?.comments ?? [], verdicts: graph?.verdicts ?? [], handovers: graph?.handovers ?? [] };
}

/** Validate target envelopes at the migration boundary; client E2EE stays opaque. */
export async function artifactReviewGraphReplacementValid(reviewId: string, source: Graph | undefined, target: Graph | undefined, mode: 'plain' | 'e2ee'): Promise<boolean> {
    if (!source || !target) return source === target;
    if (!sameStrictJsonValue(identities(source), identities(target), { omitUndefinedObjectMembers: true })) return false;
    const matchesMode = (value: StoredJsonContentEnvelope) => value.t === (mode === 'plain' ? 'plain' : 'encrypted');
    for (const item of target.comments) {
        const { structural, sensitiveEnvelope } = item.stored;
        if (structural.reviewId !== reviewId || !matchesMode(sensitiveEnvelope)
            || (mode === 'plain' && openReviewCommentSensitiveEnvelopeV1({ structural, envelope: sensitiveEnvelope, mode }).status !== 'available')) return false;
        for (const entry of item.events) {
            if (entry.event.reviewId !== reviewId || entry.event.commentId !== structural.id || !matchesMode(entry.sensitiveEnvelope.sensitive)
                || (mode === 'plain' && openReviewCommentEventSensitiveEnvelopeV1({ event: entry.event, bound: entry.sensitiveEnvelope, mode }).status !== 'available')) return false;
        }
    }
    for (const item of target.verdicts) {
        if (item.reviewId !== reviewId || (item.content && !matchesMode(item.content))) return false;
        if (mode === 'plain' && item.content) {
            try { await openReviewVerdictContentV1({ content: item.content, expected: item,
                open: async content => content.t === 'plain' ? content.v : null }); } catch { return false; }
        }
    }
    for (const item of target.handovers ?? []) {
        if (item.reviewId !== reviewId || item.content.t !== (mode === 'plain' ? 'plain' : 'encrypted')) return false;
        if (mode === 'plain') {
            try {
                await openReviewHandoverNoteContentV1({
                    content: item.content,
                    expected: { reviewId, roundOrdinal: item.roundOrdinal, fromAccountId: item.fromAccountId, toAccountId: item.toAccountId },
                    open: async content => content.t === 'plain' ? content.v : null,
                });
            } catch { return false; }
        }
    }
    return true;
}

/** The Account transition fence holds the validated graph stable through the parent CAS and these writes. */
export async function writeArtifactReviewGraphInTx(tx: Tx, reviewId: string, source: Graph, target: Graph): Promise<void> {
    const conflict = () => { throw new Error('review_comment_migration_inventory_mismatch'); };
    if (source.comments.length !== target.comments.length || source.verdicts.length !== target.verdicts.length
        || (source.handovers ?? []).length !== (target.handovers ?? []).length) {
        conflict();
    }
    const commentUpdates = source.comments.map((item, index) => {
        const next = target.comments[index]!;
        const stored = item.stored;
        return {
            id: stored.structural.id,
            serverRevision: stored.structural.serverRevision,
            bodyVersion: stored.structural.bodyVersion,
            expectedBodyEnvelopeJson: JSON.stringify(stored.sensitiveEnvelope),
            nextBodyEnvelopeJson: JSON.stringify(next.stored.sensitiveEnvelope),
        };
    });
    // CASE uses 2 binds per row; the exact CAS predicate uses 4 binds per row; review_id is 1 fixed bind.
    for (const chunk of portableQueryChunks({ values: commentUpdates, bindingsPerValue: 6, fixedBindings: 1 })) {
        const affected = await tx.$executeRaw(Prisma.sql`
            UPDATE review_comments
            SET body_envelope_json = CASE id ${Prisma.join(chunk.map(entry =>
                Prisma.sql`WHEN ${entry.id} THEN ${entry.nextBodyEnvelopeJson}`), ' ')} END
            WHERE review_id = ${reviewId}
                AND (${Prisma.join(chunk.map(entry => Prisma.sql`
                    (id = ${entry.id} AND server_revision = ${entry.serverRevision}
                        AND body_version = ${entry.bodyVersion}
                        AND body_envelope_json = ${entry.expectedBodyEnvelopeJson})`), ' OR ')})
        `);
        if (affected !== chunk.length) conflict();
    }
    const eventUpdates: Array<Readonly<{
        eventId: string;
        commentId: string;
        expectedEventEnvelopeJson: string;
        nextEventEnvelopeJson: string;
    }>> = [];
    for (let index = 0; index < source.comments.length; index++) {
        const item = source.comments[index]!;
        const next = target.comments[index]!;
        if (item.events.length !== next.events.length) conflict();
        const commentId = item.stored.structural.id;
        for (let eventIndex = 0; eventIndex < item.events.length; eventIndex++) {
            const event = item.events[eventIndex]!;
            eventUpdates.push({
                eventId: event.event.eventId,
                commentId,
                expectedEventEnvelopeJson: JSON.stringify(event.sensitiveEnvelope),
                nextEventEnvelopeJson: JSON.stringify(next.events[eventIndex]!.sensitiveEnvelope),
            });
        }
    }
    // CASE uses 2 binds per event; the exact CAS predicate uses 3 binds per event.
    for (const chunk of portableQueryChunks({ values: eventUpdates, bindingsPerValue: 5, fixedBindings: 0 })) {
        const affected = await tx.$executeRaw(Prisma.sql`
            UPDATE review_comment_events
            SET event_envelope_json = CASE event_id ${Prisma.join(chunk.map(entry =>
                Prisma.sql`WHEN ${entry.eventId} THEN ${entry.nextEventEnvelopeJson}`), ' ')} END
            WHERE ${Prisma.join(chunk.map(entry => Prisma.sql`
                (event_id = ${entry.eventId} AND comment_id = ${entry.commentId}
                    AND event_envelope_json = ${entry.expectedEventEnvelopeJson})`), ' OR ')}
        `);
        if (affected !== chunk.length) conflict();
    }
    for (let index = 0; index < source.verdicts.length; index++) {
        const item = source.verdicts[index]!;
        if (item.content === null) continue;
        const updated = await tx.reviewVerdict.updateMany({ where: { reviewId, roundOrdinal: item.roundOrdinal, accountId: item.accountId,
            revision: item.revision, content: { equals: item.content as PrismaTypes.InputJsonObject } },
            // The boundary above validates plain verdicts; encrypted envelopes contain only their ciphertext string.
            data: { content: target.verdicts[index]!.content! as PrismaTypes.InputJsonObject } });
        if (updated.count !== 1) conflict();
    }
    for (let index = 0; index < (source.handovers ?? []).length; index++) {
        const item = source.handovers![index]!;
        const next = target.handovers![index]!;
        if (item.reviewId !== reviewId || next.reviewId !== reviewId || item.roundOrdinal !== next.roundOrdinal
            || item.fromAccountId !== next.fromAccountId || item.toAccountId !== next.toAccountId) conflict();
        const updated = await tx.reviewMetadata.updateMany({
            where: {
                artifactId: reviewId,
                handoverRecipientAccountId: item.toAccountId,
                handover: { equals: { roundOrdinal: item.roundOrdinal, giverAccountId: item.fromAccountId, note: item.content } as PrismaTypes.InputJsonObject },
            },
            data: { handover: { roundOrdinal: next.roundOrdinal, giverAccountId: next.fromAccountId, note: next.content } as PrismaTypes.InputJsonObject },
        });
        if (updated.count !== 1) conflict();
    }
}
