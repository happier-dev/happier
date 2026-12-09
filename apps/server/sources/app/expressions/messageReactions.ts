import type { MessageReactionMutationErrorCodeV1 } from '@happier-dev/protocol/discussions/errors';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import {
    ReactionFactV1Schema,
    type MessageReactionMutationResponseV1,
    type MessageReactionMutationV1,
    type ReactionFactV1,
    type ReactionTargetKindV1,
} from '@happier-dev/protocol/expressions/reactionsV1';
import type { PublicShareReviewCommentReactionV1, PublicShareReviewReactionMutationResponseV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { resolveStoredContentKindForSessionEncryptionMode, type SessionEncryptionMode } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { normalizeSessionStoredMessageContentForStorage } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import type { EnqueuePendingMessageResult } from '@/app/session/pending/pendingMessageService';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';

const reactionFactSelect = {
    targetKind: true, targetId: true, actorId: true, equalityToken: true, encryptedPayload: true,
} as const;

const REACTION_TARGET_IN_BUCKETS = [1, 4, 16, 64, 256] as const;

/**
 * Pad variable-length IN lists to fixed power-of-4 buckets (repeating the first ID)
 * within the portable bind limit so page reads collapse into <=5 stable SQL query shapes
 * across PostgreSQL, MySQL, and SQLite with identical set semantics.
 */
function padReactionTargetIdsForBucket(ids: readonly string[], maxChunkSize: number): string[] {
    const len = ids.length;
    if (len <= 1) return [...ids];
    let target = len;
    for (let i = 0; i < REACTION_TARGET_IN_BUCKETS.length; i += 1) {
        const bucket = REACTION_TARGET_IN_BUCKETS[i]!;
        if (bucket >= len && bucket <= maxChunkSize) {
            target = bucket;
            break;
        }
    }
    if (target === len) return [...ids];
    const padded = new Array<string>(target);
    for (let i = 0; i < len; i += 1) padded[i] = ids[i]!;
    const fill = ids[0]!;
    for (let i = len; i < target; i += 1) padded[i] = fill;
    return padded;
}

/** Batch against the admitted message IDs using the fact identity's target prefix. */
export async function readMessageReactionsForTargetsInTx(
    tx: Tx, targetKind: ReactionTargetKindV1, targetIds: readonly string[], options?: { failOnMalformed?: true },
) {
    const factsByTarget = new Map<string, ReactionFactV1[]>();
    if (targetIds.length === 0) return factsByTarget;
    const maxChunkSize = portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 1 });
    const chunks = targetIds.length === 1
        ? [targetIds]
        : portableQueryChunks({ values: [...new Set(targetIds)], bindingsPerValue: 1, fixedBindings: 1 });
    for (const ids of chunks) {
        const rows = await tx.messageReaction.findMany({
            where: { targetKind, targetId: { in: padReactionTargetIdsForBucket(ids, maxChunkSize) } },
            orderBy: [{ targetId: 'asc' }, { actorId: 'asc' }, { equalityToken: 'asc' }],
            select: reactionFactSelect,
        });
        for (const row of rows) {
            const parsed = ReactionFactV1Schema.safeParse(row);
            if (!parsed.success) {
                if (options?.failOnMalformed) throw new Error('Stored reaction fact unavailable');
                continue;
            }
            const existing = factsByTarget.get(row.targetId);
            if (existing) existing.push(parsed.data);
            else factsByTarget.set(row.targetId, [parsed.data]);
        }
    }
    return factsByTarget;
}

/** Match the mode already admitted for the returned target's content. */
export function projectMessageReactions(
    facts: readonly ReactionFactV1[] | undefined,
    contentKind: ReactionFactV1['encryptedPayload']['t'],
): { reactions?: ReactionFactV1[] } {
    const reactions = facts?.filter(fact => fact.encryptedPayload.t === contentKind);
    return reactions?.length ? { reactions } : {};
}

type WakeWithdrawal = 'removed' | 'already_delivered' | 'delivery_unknown';
type WakeFailure = Extract<EnqueuePendingMessageResult, { ok: false }>;
export type MessageReactionMutationError = MessageReactionMutationErrorCodeV1;

/** Enforce the persisted target representation and independently verifiable Plain equality. */
export function classifyReactionRepresentation(fact: ReactionFactV1, mode: SessionEncryptionMode) {
    const { encryptedPayload } = fact;
    if (encryptedPayload.t !== resolveStoredContentKindForSessionEncryptionMode(mode)) return 'reaction_content_mode_mismatch';
    if (encryptedPayload.t === 'encrypted' && !normalizeSessionStoredMessageContentForStorage(encryptedPayload)) return 'reaction_invalid_content';
    if (encryptedPayload.t === 'plain' && fact.equalityToken !== deriveMessageReactionEqualityTokenV1(fact, encryptedPayload.v, null)) {
        return 'reaction_equality_token_mismatch';
    }
    return null;
}

type ReactionWakeMutation = Readonly<{
    add(reaction: ReactionFactV1, replacement: ReactionFactV1 | undefined): Promise<
        | { status: 'fact_only' }
        | { status: 'queued'; localId: string }
        | { status: 'rejected'; failure: WakeFailure }
    >;
    withdraw(localId: string): Promise<WakeWithdrawal>;
}>;

export class MessageReactionWakeAdmissionError extends Error {
    constructor(readonly failure: WakeFailure) {
        super(failure.error);
        this.name = 'MessageReactionWakeAdmissionError';
    }
}

/** Apply one admitted actor's edit. Its target owner holds the resource fence and publishes only changes. */
export async function mutateMessageReactionInTx(tx: Tx, input: Readonly<{
    identity: Pick<ReactionFactV1, 'targetKind' | 'targetId' | 'actorId'>;
    mode: SessionEncryptionMode;
    request: MessageReactionMutationV1;
    wake?: ReactionWakeMutation;
}>): Promise<Readonly<{
    ok: false; error: MessageReactionMutationError;
}> | Readonly<{
    ok: true; changed: boolean; value: MessageReactionMutationResponseV1;
}>> {
    const { identity, request, wake } = input;
    const { targetKind, targetId, actorId } = identity;
    const expectedContent = resolveStoredContentKindForSessionEncryptionMode(input.mode);
    const rows = await tx.messageReaction.findMany({
        where: { targetKind, targetId },
        orderBy: [{ actorId: 'asc' }, { equalityToken: 'asc' }],
        select: { ...reactionFactSelect, wakeLocalId: true },
    });
    const admittedRows = rows.flatMap(({ wakeLocalId, ...rawFact }) => {
        const parsed = ReactionFactV1Schema.safeParse(rawFact);
        return parsed.success && parsed.data.encryptedPayload.t === expectedContent ? [{ fact: parsed.data, wakeLocalId }] : [];
    });
    const facts = admittedRows.map(row => row.fact);
    const owned = (token: string) => admittedRows.find(row => row.fact.actorId === actorId && row.fact.equalityToken === token);
    const existing = owned(request.equalityToken);

    const remove = async (row: typeof admittedRows[number]) => {
        const { equalityToken } = row.fact;
        const wakeStatus = wake && row.wakeLocalId ? await wake.withdraw(row.wakeLocalId) : undefined;
        await tx.messageReaction.delete({ where: { targetKind_targetId_actorId_equalityToken: { ...identity, equalityToken } } });
        return wakeStatus;
    };

    if (request.operation === 'remove') {
        if (!existing) return { ok: true, changed: false, value: { facts } };
        const wakeStatus = await remove(existing);
        return { ok: true, changed: true, value: {
            facts: facts.filter(fact => fact !== existing.fact),
            ...(wakeStatus ? { wakeStatus } : {}),
        } };
    }

    const fact: ReactionFactV1 = { ...identity, equalityToken: request.equalityToken, encryptedPayload: request.encryptedPayload };
    const invalid = classifyReactionRepresentation(fact, input.mode);
    if (invalid) return { ok: false, error: invalid };
    const replaced = request.replacesEqualityToken !== undefined && request.replacesEqualityToken !== request.equalityToken
        ? owned(request.replacesEqualityToken) : undefined;
    if (existing) {
        if (replaced) return { ok: false, error: 'reaction_replacement_target_exists' };
        return { ok: true, changed: false, value: {
            facts, ...(wake ? { wakeStatus: existing.wakeLocalId ? 'queued' : 'fact_only' } : {}),
        } };
    }
    if (request.replacesEqualityToken !== undefined && !replaced) {
        return { ok: false, error: 'reaction_replacement_source_missing' };
    }
    const withdrawal = replaced ? await remove(replaced) : undefined;
    const admission = await wake?.add(fact, replaced?.fact);
    if (admission?.status === 'rejected') throw new MessageReactionWakeAdmissionError(admission.failure);
    await tx.messageReaction.create({ data: {
        ...fact,
        ...(admission?.status === 'queued' ? { wakeLocalId: admission.localId } : {}),
    } });
    const wakeStatus = withdrawal === 'delivery_unknown' ? withdrawal : admission?.status;
    return { ok: true, changed: true, value: {
        facts: [...facts.filter(value => value !== replaced?.fact), fact],
        ...(wakeStatus ? { wakeStatus } : {}),
    } };
}

/** Batch-read anonymous public-share guest reactions scoped to review Discussion messages. */
export async function readPublicShareGuestReactionsForTargetsInTx(
    tx: Tx, targetIds: readonly string[], options?: { failOnMalformed?: true },
): Promise<Map<string, ReactionFactV1[]>> {
    const factsByTarget = new Map<string, ReactionFactV1[]>();
    if (targetIds.length === 0) return factsByTarget;
    const maxChunkSize = portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 0 });
    const chunks = targetIds.length === 1
        ? [targetIds]
        : portableQueryChunks({ values: [...new Set(targetIds)], bindingsPerValue: 1, fixedBindings: 0 });
    for (const ids of chunks) {
        const rows = await tx.publicShareGuestReaction.findMany({
            where: { targetId: { in: padReactionTargetIdsForBucket(ids, maxChunkSize) } },
            orderBy: [{ targetId: 'asc' }, { guestGrantId: 'asc' }, { equalityToken: 'asc' }],
            select: { targetId: true, guestGrantId: true, equalityToken: true, encryptedPayload: true },
        });
        for (const row of rows) {
            const parsed = ReactionFactV1Schema.safeParse({
                targetKind: 'discussion_message',
                targetId: row.targetId,
                actorId: row.guestGrantId,
                equalityToken: row.equalityToken,
                encryptedPayload: row.encryptedPayload,
            });
            if (!parsed.success) {
                if (options?.failOnMalformed) throw new Error('Stored guest reaction fact unavailable');
                continue;
            }
            const existing = factsByTarget.get(row.targetId);
            if (existing) existing.push(parsed.data);
            else factsByTarget.set(row.targetId, [parsed.data]);
        }
    }
    return factsByTarget;
}

/** Project authenticated Account reactions alongside public-share guest reactions with caller-relative ownership. */
export function projectPublicShareReviewReactions(input: Readonly<{
    accountFacts?: readonly ReactionFactV1[];
    guestFacts?: readonly ReactionFactV1[];
    contentKind: ReactionFactV1['encryptedPayload']['t'];
    viewerAccountId?: string;
    viewerGuestGrantId?: string;
}>): { reactions?: PublicShareReviewCommentReactionV1[] } {
    const reactions: PublicShareReviewCommentReactionV1[] = [];
    for (const fact of input.accountFacts ?? []) {
        if (fact.encryptedPayload.t !== input.contentKind) continue;
        reactions.push({ ...fact, mine: input.viewerAccountId !== undefined && fact.actorId === input.viewerAccountId });
    }
    for (const fact of input.guestFacts ?? []) {
        if (fact.encryptedPayload.t !== input.contentKind) continue;
        reactions.push({ ...fact, mine: input.viewerGuestGrantId !== undefined && fact.actorId === input.viewerGuestGrantId });
    }
    return reactions.length ? { reactions } : {};
}

/** Apply one admitted public-share guest's reaction edit using the canonical reaction codec and equality rules. */
export async function mutatePublicShareGuestReactionInTx(tx: Tx, input: Readonly<{
    targetId: string;
    guestGrantId: string;
    mode: SessionEncryptionMode;
    request: MessageReactionMutationV1;
}>): Promise<Readonly<{
    ok: false; error: MessageReactionMutationError;
}> | Readonly<{
    ok: true; changed: boolean; value: PublicShareReviewReactionMutationResponseV1;
}>> {
    const { targetId, guestGrantId, request } = input;
    if (request.operation === 'add' && request.wake !== undefined) {
        return { ok: false, error: 'reaction_invalid_content' };
    }
    const expectedContent = resolveStoredContentKindForSessionEncryptionMode(input.mode);
    const accountFactsByTarget = await readMessageReactionsForTargetsInTx(tx, 'discussion_message', [targetId]);
    const guestFactsByTarget = await readPublicShareGuestReactionsForTargetsInTx(tx, [targetId]);
    const accountFacts = (accountFactsByTarget.get(targetId) ?? []).filter(fact => fact.encryptedPayload.t === expectedContent);
    const guestFacts = (guestFactsByTarget.get(targetId) ?? []).filter(fact => fact.encryptedPayload.t === expectedContent);
    const owned = (token: string) => guestFacts.find(fact => fact.actorId === guestGrantId && fact.equalityToken === token);
    const existing = owned(request.equalityToken);

    const projectFacts = (updatedGuestFacts: readonly ReactionFactV1[]): PublicShareReviewReactionMutationResponseV1 => ({
        facts: projectPublicShareReviewReactions({
            accountFacts,
            guestFacts: updatedGuestFacts,
            contentKind: expectedContent,
            viewerGuestGrantId: guestGrantId,
        }).reactions ?? [],
    });

    if (request.operation === 'remove') {
        if (!existing) return { ok: true, changed: false, value: projectFacts(guestFacts) };
        await tx.publicShareGuestReaction.delete({
            where: { targetId_guestGrantId_equalityToken: { targetId, guestGrantId, equalityToken: existing.equalityToken } },
        });
        return { ok: true, changed: true, value: projectFacts(guestFacts.filter(fact => fact !== existing)) };
    }

    const fact: ReactionFactV1 = {
        targetKind: 'discussion_message',
        targetId,
        actorId: guestGrantId,
        equalityToken: request.equalityToken,
        encryptedPayload: request.encryptedPayload,
    };
    const invalid = classifyReactionRepresentation(fact, input.mode);
    if (invalid) return { ok: false, error: invalid };
    const replaced = request.replacesEqualityToken !== undefined && request.replacesEqualityToken !== request.equalityToken
        ? owned(request.replacesEqualityToken) : undefined;
    if (existing) {
        if (replaced) return { ok: false, error: 'reaction_replacement_target_exists' };
        return { ok: true, changed: false, value: projectFacts(guestFacts) };
    }
    if (request.replacesEqualityToken !== undefined && !replaced) {
        return { ok: false, error: 'reaction_replacement_source_missing' };
    }
    if (replaced) {
        await tx.publicShareGuestReaction.delete({
            where: { targetId_guestGrantId_equalityToken: { targetId, guestGrantId, equalityToken: replaced.equalityToken } },
        });
    }
    await tx.publicShareGuestReaction.create({
        data: {
            targetId,
            guestGrantId,
            equalityToken: fact.equalityToken,
            encryptedPayload: fact.encryptedPayload,
        },
    });
    return {
        ok: true,
        changed: true,
        value: projectFacts([...guestFacts.filter(value => value !== replaced), fact]),
    };
}
