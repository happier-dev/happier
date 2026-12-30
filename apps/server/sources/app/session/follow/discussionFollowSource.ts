import { isDeepStrictEqual } from 'node:util';
import { DISCUSSION_DEFAULT_PAGE_SIZE_V1 } from '@happier-dev/protocol/discussions/api';
import type { DiscussionAddressingV1 } from '@happier-dev/protocol/discussions/references';
import { StoredDiscussionMessageAddressingSchema } from '@/app/discussions/discussionMessageAddressingStorage';
import { DiscussionProducerV1Schema } from '@happier-dev/protocol/discussions/content';
import { deriveDiscussionFollowInputLocalIdV1, type SessionFollowDiscussionPendingObservationV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import {
    createPreparedDiscussionInputReplyProgress,
    hasDiscussionInputAdmissionReceipt,
    prepareDiscussionReplyDestinationsInTx,
    type PreparedDiscussionReplyDestinations,
} from '@/app/session/messages/sessionMessageReply';
import { invalidateSessionRelationProjectionsInTx } from '@/app/session/relations/sessionRelationChanges';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { createDeliveryMuteReaderInTx } from './sessionDeliveryMuteService';
import { sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';
import { FollowPolicyV1Schema, resolveFollowDeliveryV1, serializeFollowPolicyV1, type FollowEventV1, type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { readAccountFollowCreationPreferencesInTx } from './accountFollowCreationPreferences';
import { readAccountOtherFollowInTx } from './accountFollowService';
import { resolveDiscussionContextInTx } from '@/app/discussions/access';
import { projectReadableMessagesInTx } from '@/app/discussions/queries';
import { DISCUSSION_MESSAGE_SELECT } from '@/app/discussions/projection';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { SessionFollowDiscussionOccurrenceRoutesRequestV1, SessionFollowDiscussionOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';

const STORED_FOLLOW_POLICY_SCHEMA = createStoredReadSchema(FollowPolicyV1Schema);
const STORED_DISCUSSION_PRODUCER_SCHEMA = createStoredReadSchema(DiscussionProducerV1Schema);

export type DiscussionFollowOccurrenceUnavailableCode = 'discussion_follow_unavailable' | 'discussion_unavailable'
    | 'discussion_message_absent' | 'discussion_message_unreadable' | 'discussion_message_invalid'
    | 'discussion_delivery_held' | 'discussion_occurrence_unavailable' | 'occurrence_absent';

/** Personal Follow reads original C3 messages, never executable participant addressing or an attention mirror. */
export async function observeAccountDiscussionFollowOccurrenceInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication; request: SessionFollowDiscussionOccurrenceRoutesRequestV1;
    onUnavailable?: (code: DiscussionFollowOccurrenceUnavailableCode) => void;
}>): Promise<SessionFollowDiscussionOccurrenceV1 | null> {
    const { source, messageId } = input.request;
    const unavailable = (code: DiscussionFollowOccurrenceUnavailableCode) => { input.onUnavailable?.(code); return null; };
    const follow = await readAccountOtherFollowInTx(tx, { ...input, source });
    // A missing seed is unavailable custody, never an implicit history replay.
    if (!follow || follow.deliveredDiscussionSeq === null) return unavailable('discussion_follow_unavailable');
    const deliveredSeq = follow.deliveredDiscussionSeq;
    const context = await resolveDiscussionContextInTx(tx, { discussionId: source.discussionId,
        accountId: input.accountId, authentication: input.authentication });
    const discussion = await tx.discussion.findUnique({ where: { id: source.discussionId }, select: { archivedAt: true, anchorV1: true, messageSeq: true } });
    if (!context?.keyReadiness || !discussion || discussion.archivedAt !== null) return unavailable('discussion_unavailable');
    if (!messageId && discussion.messageSeq <= deliveredSeq) return unavailable('occurrence_absent');
    const isMuted = createDeliveryMuteReaderInTx(tx, { accountId: input.accountId, receiver: { kind: 'account' } });
    let sourceMuted: boolean | null | undefined;
    let afterSeq = deliveredSeq;
    for (;;) {
        const rows = await tx.discussionMessage.findMany({ where: { discussionId: source.discussionId,
            ...(messageId ? { id: messageId } : { seq: { gt: afterSeq } }) },
            select: DISCUSSION_MESSAGE_SELECT, orderBy: { seq: 'asc' }, take: DISCUSSION_DEFAULT_PAGE_SIZE_V1 });
        if (!rows.length) return unavailable(messageId ? 'discussion_message_absent' : 'occurrence_absent');
        const readable = await projectReadableMessagesInTx(tx, { actorAccountId: input.accountId,
            authentication: input.authentication, discussionId: source.discussionId, context, rows, discussion });
        if (!readable.ok) return unavailable('discussion_message_unreadable');
        for (const message of readable.value.messages) {
            const producer = message.producerV1;
            // These are protected append-owner facts: an absent producer is
            // admitted only for present-user ingress, never authored metadata.
            if (!producer && message.authorAccountId === input.accountId
                || producer?.kind === 'agent' && producer.actionRequestAttributionV1?.requester?.accountId === input.accountId) continue;
            if (!producer && message.authorAccountId === null) return unavailable('discussion_message_invalid');
            const event = { kind: producer ? 'message' as const : 'person_wrote' as const };
            if (!resolveFollowDeliveryV1({ policies: [follow.policy], event }).selected) continue;
            sourceMuted ??= await isMuted({ source });
            if (sourceMuted !== false) return unavailable('discussion_delivery_held');
            if (producer?.kind === 'agent' && await isMuted({ source, senderSessionId: producer.sessionId })) {
                if (messageId) return unavailable('discussion_delivery_held');
                continue;
            }
            return { source, messageId: message.id, seq: message.seq, event,
                personal: { policy: follow.policy, alreadyRepresented: deliveredSeq >= message.seq } };
        }
        if (messageId || rows.length < DISCUSSION_DEFAULT_PAGE_SIZE_V1)
            return unavailable(messageId ? 'discussion_occurrence_unavailable' : 'occurrence_absent');
        afterSeq = rows[rows.length - 1]!.seq;
    }
}
/** Attachment and delivery progress belong to C1, never the policy-only participant row. */
export async function attachDiscussionFollowSourceInTx(tx: Tx, input: Readonly<{ discussionId: string; destinationSessionId: string }>): Promise<void> {
    const existing = await tx.sessionFollowEdge.findUnique({ where: { destinationSessionId_sourceDiscussionId_relation: {
        destinationSessionId: input.destinationSessionId, sourceDiscussionId: input.discussionId, relation: 'follower' } }, select: { sourceKey: true } });
    if (existing) return;
    const discussion = await tx.discussion.findUniqueOrThrow({ where: { id: input.discussionId }, select: { messageSeq: true } });
    const receiver = await tx.session.findUniqueOrThrow({ where: { id: input.destinationSessionId }, select: { accountId: true } });
    const defaults = await readAccountFollowCreationPreferencesInTx(tx, receiver.accountId);
    await tx.sessionFollowEdge.upsert({ where: { destinationSessionId_sourceDiscussionId_relation: {
        destinationSessionId: input.destinationSessionId, sourceDiscussionId: input.discussionId, relation: 'follower' } },
        create: { sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'discussion', discussionId: input.discussionId }),
            sourceDiscussionId: input.discussionId, destinationSessionId: input.destinationSessionId,
            relation: 'follower', policyJson: serializeFollowPolicyV1(defaults.discussionReceivePolicy), deliveredTranscriptSeq: discussion.messageSeq }, update: {}, select: { sourceKey: true } });
    await invalidateSessionRelationProjectionsInTx(tx, [input.destinationSessionId]);
}

/** Removing a binding destroys its C1 attachment; a later invite seeds the then-current sequence. */
export async function detachDiscussionFollowSourceInTx(tx: Tx, input: Readonly<{ discussionId: string; destinationSessionId?: string }>): Promise<void> {
    const edges = await tx.sessionFollowEdge.findMany({ where: { sourceDiscussionId: input.discussionId,
        ...(input.destinationSessionId ? { destinationSessionId: input.destinationSessionId } : {}) }, select: { destinationSessionId: true } });
    await tx.sessionFollowEdge.deleteMany({ where: { sourceDiscussionId: input.discussionId,
        ...(input.destinationSessionId ? { destinationSessionId: input.destinationSessionId } : {}) } });
    if (edges.length) await invalidateSessionRelationProjectionsInTx(tx, edges.map(edge => edge.destinationSessionId));
}

/** Recovery only needs admitted original identity, so fetch just its receipt. */
async function readUnacceptedDiscussionInputsInTx(tx: Tx, addresses: readonly DiscussionAddressingV1[]): Promise<Set<string>> {
    const byLocalId = new Map(addresses.map(address => [deriveDiscussionFollowInputLocalIdV1(address), address]));
    if (!byLocalId.size) return new Set();
    const select = { localId: true, inputAdmissionReceipt: true } as const;
    // Each address contributes up to two identity bindings, in addition to Prisma's OFFSET bind.
    for (const chunk of portableQueryChunks({ values: [...byLocalId.values()], bindingsPerValue: 2, fixedBindings: 1 })) {
        const where = { sessionId: { in: [...new Set(chunk.map(address => address.participantSessionId))] },
            localId: { in: chunk.map(deriveDiscussionFollowInputLocalIdV1) } };
        const pendingOriginals = await tx.sessionPendingMessage.findMany({ where, select });
        const committedOriginals = await tx.sessionMessage.findMany({ where, select });
        for (const original of [...pendingOriginals, ...committedOriginals]) {
            const address = original.localId ? byLocalId.get(original.localId) : undefined;
            if (address && hasDiscussionInputAdmissionReceipt(original.inputAdmissionReceipt, address)) byLocalId.delete(original.localId!);
        }
    }
    return new Set(byLocalId.keys());
}

/** Match outstanding asks against their exact attachment's delivered frontier. */
export async function readDiscussionFollowFrontierPendingInTx(tx: Tx, addresses: readonly DiscussionAddressingV1[]): Promise<Set<string>> {
    if (!addresses.length) return new Set();
    const frontier = new Map<string, number>();
    // Two identity bindings per address, plus relation and Prisma's OFFSET.
    for (const chunk of portableQueryChunks({ values: addresses, bindingsPerValue: 2, fixedBindings: 2 })) {
        const edges = await tx.sessionFollowEdge.findMany({ where: {
            destinationSessionId: { in: [...new Set(chunk.map(address => address.participantSessionId))] },
            sourceDiscussionId: { in: [...new Set(chunk.map(address => address.discussionId))] }, relation: 'follower',
        }, select: { destinationSessionId: true, sourceDiscussionId: true, deliveredTranscriptSeq: true } });
        for (const edge of edges) frontier.set(JSON.stringify([edge.sourceDiscussionId, edge.destinationSessionId]), edge.deliveredTranscriptSeq);
    }
    return new Set(addresses.flatMap(address => {
        const delivered = frontier.get(JSON.stringify([address.discussionId, address.participantSessionId]));
        return delivered !== undefined && delivered < address.throughSeq ? [deriveDiscussionFollowInputLocalIdV1(address)] : [];
    }));
}

/**
 * One oldest selected unsettled original per attachment. Pages use the
 * Discussion owner's indexed (discussionId, seq) traversal; settled originals
 * are batch-read by their existing exact Pending/materialized identity, including
 * rejected muted custody that never became executable input. The
 * delivered frontier normally excludes all prior accepted history. Unaddressed
 * rows since that frontier are revisited, not hidden behind an invented cap.
 * Receiver Pending owns check-in admission for its Account, including questions
 * authored by another Account. This source projection never skips an original
 * because its author and receiver belong to different Accounts.
 * Routing carries the persisted relation policy and committed addressing/author
 * classification; current creation defaults never reinterpret an attachment.
 */
const DISCUSSION_FOLLOW_BATCH_MAX_EXPECTED_ROWS = 600;

type DiscussionMessageObservationRow = Readonly<{
    id: string;
    discussionId: string;
    seq: number;
    addressingV1: unknown;
    producerV1: unknown;
}>;

function extractDiscussionFollowCandidates(
    rows: readonly DiscussionMessageObservationRow[],
    discussionId: string,
    destinationSessionId: string,
) {
    return rows.flatMap(row => {
        const snapshot = StoredDiscussionMessageAddressingSchema.safeParse(row.addressingV1);
        if (!snapshot.success || snapshot.data.throughSeq !== row.seq
            || !snapshot.data.participantSessionIds.includes(destinationSessionId)) return [];
        const producer = row.producerV1 === null ? null : STORED_DISCUSSION_PRODUCER_SCHEMA.safeParse(row.producerV1);
        if (producer && !producer.success) return [];
        // An answer returned to the Session that asked is news it waits for, not ambient Agent chat, and claims no cause.
        const returnedAnswer = producer?.success === true && snapshot.data.informationalSessionIds?.includes(destinationSessionId) === true;
        const event: FollowEventV1 = snapshot.data.watcherSessionIds?.includes(destinationSessionId)
            ? { kind: returnedAnswer ? 'update_posted' : producer?.success ? 'message' : 'person_wrote' }
            : { kind: 'needs_you', type: 'decision', mode: 'wait' };
        const addressing = { discussionId, messageId: row.id, throughSeq: row.seq, participantSessionId: destinationSessionId };
        return [{
            addressing,
            localId: deriveDiscussionFollowInputLocalIdV1(addressing),
            event,
            original: { ...row, addressingV1: snapshot.data },
            sourceSession: producer?.success && producer.data.kind === 'agent' && !returnedAnswer ? producer.data.sourceSession : undefined,
            senderSessionId: producer?.success && producer.data.kind === 'agent' ? producer.data.sessionId : undefined,
        }];
    });
}

export async function observeDiscussionFollowSourcesInTx(tx: Tx, input: Readonly<{
    destinationSessionId: string; destinationRuntimeAccountId: string; sourceDiscussionId?: string;
}>, readDeliveryMuted = createDeliveryMuteReaderInTx(tx, {
    accountId: input.destinationRuntimeAccountId,
    receiver: { kind: 'session', sessionId: input.destinationSessionId },
})): Promise<SessionFollowDiscussionPendingObservationV1[]> {
    const edges = await tx.sessionFollowEdge.findMany({ where: { destinationSessionId: input.destinationSessionId,
        sourceDiscussionId: input.sourceDiscussionId ?? { not: null }, relation: 'follower' },
        select: { sourceDiscussionId: true, deliveredTranscriptSeq: true, policyJson: true,
            sourceDiscussion: { select: { messageSeq: true, archivedAt: true } } }, orderBy: { sourceDiscussionId: 'asc' } });

    type ParsedAheadEdge = Readonly<{
        discussionId: string;
        deliveredTranscriptSeq: number;
        unreadDelta: number | null;
        policy: FollowPolicyV1;
    }>;
    const aheadEdges: ParsedAheadEdge[] = [];
    for (const edge of edges) {
        const discussionId = edge.sourceDiscussionId;
        if (!discussionId) continue;
        if (edge.sourceDiscussion?.archivedAt != null) continue;
        if (edge.sourceDiscussion && edge.sourceDiscussion.messageSeq <= edge.deliveredTranscriptSeq) continue;
        let policy: FollowPolicyV1;
        try {
            policy = STORED_FOLLOW_POLICY_SCHEMA.parse(JSON.parse(edge.policyJson));
        } catch {
            continue;
        }
        aheadEdges.push({
            discussionId,
            deliveredTranscriptSeq: edge.deliveredTranscriptSeq,
            unreadDelta: edge.sourceDiscussion ? edge.sourceDiscussion.messageSeq - edge.deliveredTranscriptSeq : null,
            policy,
        });
    }
    if (aheadEdges.length === 0) return [];

    // Discussions whose entire unread suffix fits in one page are batch-fetched
    // in bounded chunks so N followed discussions share O(1) message, custody,
    // and reply-destination admission reads instead of per-message N+1 lookups.
    const smallUnreadEdges = aheadEdges.filter(
        edge => edge.unreadDelta !== null && edge.unreadDelta <= DISCUSSION_DEFAULT_PAGE_SIZE_V1,
    );
    const largeUnreadEdges = aheadEdges.filter(
        edge => edge.unreadDelta === null || edge.unreadDelta > DISCUSSION_DEFAULT_PAGE_SIZE_V1,
    );

    const smallCandidatesByDiscussionId = new Map<string, ReturnType<typeof extractDiscussionFollowCandidates>>();
    if (smallUnreadEdges.length > 0) {
        const rowsByDiscussionId = new Map<string, DiscussionMessageObservationRow[]>();
        for (const bindChunk of portableQueryChunks({ values: smallUnreadEdges, bindingsPerValue: 2, fixedBindings: 1 })) {
            let batch: ParsedAheadEdge[] = [];
            let expectedRows = 0;
            const flushBatch = async (currentBatch: readonly ParsedAheadEdge[]) => {
                if (currentBatch.length === 0) return;
                const rows = await tx.discussionMessage.findMany({
                    where: currentBatch.length === 1
                        ? { discussionId: currentBatch[0]!.discussionId, seq: { gt: currentBatch[0]!.deliveredTranscriptSeq } }
                        : { OR: currentBatch.map(edge => ({ discussionId: edge.discussionId, seq: { gt: edge.deliveredTranscriptSeq } })) },
                    select: { id: true, discussionId: true, seq: true, addressingV1: true, producerV1: true },
                    orderBy: [{ discussionId: 'asc' }, { seq: 'asc' }],
                });
                for (const row of rows) {
                    const list = rowsByDiscussionId.get(row.discussionId);
                    if (list) list.push(row);
                    else rowsByDiscussionId.set(row.discussionId, [row]);
                }
            };
            for (const edge of bindChunk) {
                const edgeRows = Math.max(1, edge.unreadDelta ?? DISCUSSION_DEFAULT_PAGE_SIZE_V1);
                if (batch.length > 0 && expectedRows + edgeRows > DISCUSSION_FOLLOW_BATCH_MAX_EXPECTED_ROWS) {
                    await flushBatch(batch);
                    batch = [];
                    expectedRows = 0;
                }
                batch.push(edge);
                expectedRows += edgeRows;
            }
            await flushBatch(batch);
        }
        for (const edge of smallUnreadEdges) {
            const rows = rowsByDiscussionId.get(edge.discussionId);
            if (!rows?.length) continue;
            const candidates = extractDiscussionFollowCandidates(rows, edge.discussionId, input.destinationSessionId);
            if (candidates.length > 0) smallCandidatesByDiscussionId.set(edge.discussionId, candidates);
        }
    }

    const allSmallCandidates = [...smallCandidatesByDiscussionId.values()].flat();
    const unacceptedSmall = allSmallCandidates.length > 0
        ? await readUnacceptedDiscussionInputsInTx(tx, allSmallCandidates.map(candidate => candidate.addressing))
        : new Set<string>();
    const smallUnacceptedDiscussionIds = new Set<string>();
    for (const [discussionId, candidates] of smallCandidatesByDiscussionId) {
        if (candidates.some(candidate => unacceptedSmall.has(candidate.localId))) {
            smallUnacceptedDiscussionIds.add(discussionId);
        }
    }

    let preparedSmall: PreparedDiscussionReplyDestinations | null = null;
    if (smallUnacceptedDiscussionIds.size > 0) {
        preparedSmall = await prepareDiscussionReplyDestinationsInTx(tx, {
            accountId: input.destinationRuntimeAccountId,
            destinationSessionId: input.destinationSessionId,
            discussionIds: [...smallUnacceptedDiscussionIds],
        });
    }

    let preparedLarge: PreparedDiscussionReplyDestinations | null = null;
    const ensurePreparedLarge = async () => {
        if (preparedLarge === null) {
            preparedLarge = await prepareDiscussionReplyDestinationsInTx(tx, {
                accountId: input.destinationRuntimeAccountId,
                destinationSessionId: input.destinationSessionId,
                discussionIds: largeUnreadEdges.map(edge => edge.discussionId),
            });
        }
        return preparedLarge;
    };

    const observations: SessionFollowDiscussionPendingObservationV1[] = [];
    for (const edge of aheadEdges) {
        const { discussionId, policy } = edge;
        if (edge.unreadDelta !== null && edge.unreadDelta <= DISCUSSION_DEFAULT_PAGE_SIZE_V1) {
            if (!preparedSmall || !smallUnacceptedDiscussionIds.has(discussionId)) continue;
            const candidates = smallCandidatesByDiscussionId.get(discussionId) ?? [];
            for (const candidate of candidates) {
                if (!unacceptedSmall.has(candidate.localId)) continue;
                const reply = createPreparedDiscussionInputReplyProgress(preparedSmall, {
                    reply: { mode: 'return', discussion: candidate.addressing,
                        ...(candidate.sourceSession ? { sourceSession: candidate.sourceSession } : {}) },
                    question: candidate.original,
                });
                if (!reply) continue;
                // Confirmed mute still needs final Pending admission to retain
                // discarded original custody. Unknown policy is a retryable
                // hold; observation itself never claims an accepted effect.
                if (await readDeliveryMuted({ source: { kind: 'discussion', discussionId },
                    ...(candidate.senderSessionId ? { senderSessionId: candidate.senderSessionId } : {}),
                }) === null) continue;
                if (!resolveFollowDeliveryV1({ policies: [policy], event: candidate.event,
                    discussionInput: { addressing: candidate.addressing, original: candidate.original, reply } }).selected) continue;
                observations.push({ source: { kind: 'discussion', discussionId }, destinationSessionId: input.destinationSessionId,
                    addressing: candidate.addressing, policy, event: candidate.event });
                break;
            }
            continue;
        }
        let afterSeq = edge.deliveredTranscriptSeq;
        let matched = false;
        for (;;) {
            const rows = await tx.discussionMessage.findMany({ where: { discussionId, seq: { gt: afterSeq } },
                select: { id: true, discussionId: true, seq: true, addressingV1: true, producerV1: true }, orderBy: { seq: 'asc' }, take: DISCUSSION_DEFAULT_PAGE_SIZE_V1 });
            if (!rows.length) break;
            const candidates = extractDiscussionFollowCandidates(rows, discussionId, input.destinationSessionId);
            const unaccepted = await readUnacceptedDiscussionInputsInTx(tx, candidates.map(candidate => candidate.addressing));
            if (unaccepted.size > 0) {
                const prepared = await ensurePreparedLarge();
                for (const candidate of candidates) {
                    if (!unaccepted.has(candidate.localId)) continue;
                    const reply = createPreparedDiscussionInputReplyProgress(prepared, {
                        reply: { mode: 'return', discussion: candidate.addressing,
                            ...(candidate.sourceSession ? { sourceSession: candidate.sourceSession } : {}) },
                        question: candidate.original,
                    });
                    if (!reply) continue;
                    if (await readDeliveryMuted({ source: { kind: 'discussion', discussionId },
                        ...(candidate.senderSessionId ? { senderSessionId: candidate.senderSessionId } : {}),
                    }) === null) continue;
                    if (!resolveFollowDeliveryV1({ policies: [policy], event: candidate.event,
                        discussionInput: { addressing: candidate.addressing, original: candidate.original, reply } }).selected) continue;
                    observations.push({ source: { kind: 'discussion', discussionId }, destinationSessionId: input.destinationSessionId,
                        addressing: candidate.addressing, policy, event: candidate.event });
                    matched = true;
                    break;
                }
            }
            if (matched || rows.length < DISCUSSION_DEFAULT_PAGE_SIZE_V1) break;
            afterSeq = rows[rows.length - 1]!.seq;
        }
    }
    return observations;
}

/** Pending admission re-enters C1's exact current occurrence, not caller-authored routing. */
export async function admitDiscussionFollowAddressingInTx(tx: Tx, input: Readonly<{ accountId: string; discussion: DiscussionAddressingV1 }>): Promise<boolean> {
    const current = await observeDiscussionFollowSourcesInTx(tx, { destinationSessionId: input.discussion.participantSessionId,
        destinationRuntimeAccountId: input.accountId, sourceDiscussionId: input.discussion.discussionId });
    return current.some(observation => isDeepStrictEqual(observation.addressing, input.discussion));
}

/** Accepted existing Pending custody is the effect: commit its ACK atomically, not at a second queue. */
export async function acknowledgeDiscussionFollowInputInTx(tx: Tx, input: Readonly<{ addressing: DiscussionAddressingV1; localInputId: string }>): Promise<void> {
    if (deriveDiscussionFollowInputLocalIdV1(input.addressing) !== input.localInputId) throw new Error('Discussion Follow input identity mismatch');
    const original = await tx.sessionPendingMessage.findUnique({ where: { sessionId_localId: {
        sessionId: input.addressing.participantSessionId, localId: input.localInputId } }, select: { status: true, inputAdmissionReceipt: true } });
    if (!original || original.status !== 'queued' || !hasDiscussionInputAdmissionReceipt(original.inputAdmissionReceipt, input.addressing)) throw new Error('Discussion Follow Pending acceptance is unavailable');
    // Advance only through this exact accepted original; receiver admission
    // retains unaccepted questions before any Pending receipt or source ACK.
    const changed = await tx.sessionFollowEdge.updateMany({ where: { destinationSessionId: input.addressing.participantSessionId,
        sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'discussion', discussionId: input.addressing.discussionId }),
        relation: 'follower', deliveredTranscriptSeq: { lt: input.addressing.throughSeq } }, data: { deliveredTranscriptSeq: input.addressing.throughSeq } });
    if (changed.count !== 1) throw new Error('Discussion Follow attachment changed before Pending acceptance');
}
