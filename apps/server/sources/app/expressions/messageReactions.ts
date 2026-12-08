import type { MessageReactionMutationErrorCodeV1 } from '@happier-dev/protocol/discussions/errors';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import {
    ReactionFactV1Schema,
    type MessageReactionMutationResponseV1,
    type MessageReactionMutationV1,
    type ReactionFactV1,
    type ReactionTargetKindV1,
} from '@happier-dev/protocol/expressions/reactionsV1';
import { resolveStoredContentKindForSessionEncryptionMode, type SessionEncryptionMode } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { normalizeSessionStoredMessageContentForStorage } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import type { EnqueuePendingMessageResult } from '@/app/session/pending/pendingMessageService';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

const reactionFactSelect = {
    targetKind: true, targetId: true, actorId: true, equalityToken: true, encryptedPayload: true,
} as const;

/** Batch against the admitted message IDs using the fact identity's target prefix. */
export async function readMessageReactionsForTargetsInTx(
    tx: Tx, targetKind: ReactionTargetKindV1, targetIds: readonly string[], options?: { failOnMalformed?: true },
) {
    const factsByTarget = new Map<string, ReactionFactV1[]>();
    for (const ids of portableQueryChunks({ values: [...new Set(targetIds)], bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.messageReaction.findMany({
            where: { targetKind, targetId: { in: [...ids] } },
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
