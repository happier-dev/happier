import type { MessageReactionMutationErrorCodeV1 } from '@happier-dev/protocol/discussions/errors';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import {
    ReactionFactV1Schema,
    type MessageReactionMutationResponseV1,
    type MessageReactionMutationV1,
    type SessionMessageReactionMutationV1,
    type ReactionFactV1,
    type ReactionTargetKindV1,
} from '@happier-dev/protocol/expressions/reactionsV1';
import type { PublicShareGuestReactionV1, PublicShareReviewCommentReactionV1, PublicShareReviewReactionMutationResponseV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { resolveStoredContentKindForSessionEncryptionMode, type SessionEncryptionMode } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { normalizeSessionStoredMessageContentForStorage } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import type { EnqueuePendingMessageResult } from '@/app/session/pending/pendingMessageService';
import { ownedArtifactReviewShareWhere } from '@/app/share/ownedArtifactReviewShare';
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
    if (targetIds.length === 0) return factsByTarget;
    const chunks = targetIds.length === 1
        ? [targetIds]
        : portableQueryChunks({ values: [...new Set(targetIds)], bindingsPerValue: 1, fixedBindings: 1 });
    for (const ids of chunks) {
        const rows = await tx.messageReaction.findMany({
            where: { targetKind, targetId: { in: [...ids] } },
            orderBy: [{ targetId: 'asc' }, { actorId: 'asc' }, { equalityToken: 'asc' }],
            select: reactionFactSelect,
        });
        for (const [id, facts] of groupStoredMessageReactionFacts(rows, options)) {
            factsByTarget.set(id, facts);
        }
    }
    return factsByTarget;
}

/** Admit stored reaction rows shared by the standalone query and transcript SQL projections. */
export function groupStoredMessageReactionFacts(rows: readonly unknown[], options?: { failOnMalformed?: true }) {
    const factsByTarget = new Map<string, ReactionFactV1[]>();
    for (const row of rows) {
        const parsed = ReactionFactV1Schema.safeParse(row);
        if (!parsed.success) {
            if (options?.failOnMalformed) throw new Error('Stored reaction fact unavailable');
            continue;
        }
        const fact = parsed.data;
        const existing = factsByTarget.get(fact.targetId);
        if (existing) existing.push(fact);
        else factsByTarget.set(fact.targetId, [fact]);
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

type ReactionIdentity = Pick<ReactionFactV1, 'targetKind' | 'targetId' | 'actorId'>;
type ReactionEdit = Readonly<{
    identity: ReactionIdentity;
    mode: SessionEncryptionMode;
    request: SessionMessageReactionMutationV1;
    wake?: ReactionWakeMutation;
}>;
type StoredReaction = Readonly<{ fact: ReactionFactV1; wakeLocalId?: string | null }>;
type ReactionRows = Readonly<{
    list(): Promise<readonly StoredReaction[]>;
    create(fact: ReactionFactV1, wakeLocalId: string | undefined): Promise<unknown>;
    remove(equalityToken: string): Promise<unknown>;
}>;
type ReactionEditResult<T> =
    | Readonly<{ ok: false; error: MessageReactionMutationError }>
    | Readonly<{ ok: true; changed: boolean; value: T }>;

/** Apply one admitted actor's edit. Its target owner holds the resource fence and publishes only changes. */
async function editMessageReactionInTx(input: ReactionEdit, rows: ReactionRows): Promise<ReactionEditResult<MessageReactionMutationResponseV1>> {
    const { identity, request, wake } = input;
    const expectedContent = resolveStoredContentKindForSessionEncryptionMode(input.mode);
    const admittedRows = (await rows.list()).filter(({ fact }) => fact.encryptedPayload.t === expectedContent);
    const facts = admittedRows.map(row => row.fact);
    const owned = (token: string) => admittedRows.find(row => row.fact.actorId === identity.actorId && row.fact.equalityToken === token);
    const existing = owned(request.equalityToken);

    const remove = async (row: typeof admittedRows[number]) => {
        const { equalityToken } = row.fact;
        const wakeStatus = wake && row.wakeLocalId ? await wake.withdraw(row.wakeLocalId) : undefined;
        await rows.remove(equalityToken);
        return wakeStatus;
    };

    if (request.operation === 'remove') {
        if (!existing || (request.wakeLocalId !== undefined && existing.wakeLocalId !== request.wakeLocalId)) {
            return { ok: true, changed: false, value: { facts } };
        }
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
    await rows.create(fact, admission?.status === 'queued' ? admission.localId : undefined);
    const wakeStatus = withdrawal === 'delivery_unknown' ? withdrawal : admission?.status;
    return { ok: true, changed: true, value: {
        facts: [...facts.filter(value => value !== replaced?.fact), fact],
        ...(wakeStatus ? { wakeStatus } : {}),
    } };
}

export function mutateMessageReactionInTx(tx: Tx, input: ReactionEdit) {
    const { identity } = input;
    const { targetKind, targetId } = identity;
    return editMessageReactionInTx(input, {
        async list() {
            const rows = await tx.messageReaction.findMany({
                where: { targetKind, targetId },
                orderBy: [{ actorId: 'asc' }, { equalityToken: 'asc' }],
                select: { ...reactionFactSelect, wakeLocalId: true },
            });
            return rows.flatMap(({ wakeLocalId, ...rawFact }) => {
                const parsed = ReactionFactV1Schema.safeParse(rawFact);
                return parsed.success ? [{ fact: parsed.data, wakeLocalId }] : [];
            });
        },
        create: (fact, wakeLocalId) => tx.messageReaction.create({
            data: { ...fact, ...(wakeLocalId === undefined ? {} : { wakeLocalId }) },
        }),
        remove: equalityToken => tx.messageReaction.delete({
            where: { targetKind_targetId_actorId_equalityToken: { ...identity, equalityToken } },
        }),
    });
}

/** Batch-read anonymous public-share guest reactions scoped to review Discussion messages. */
export async function readPublicShareGuestReactionsForTargetsInTx(
    tx: Tx, targetIds: readonly string[], options?: { failOnMalformed?: true; ownedArtifactReviewAccountId?: string },
): Promise<Map<string, ReactionFactV1[]>> {
    const factsByTarget = new Map<string, ReactionFactV1[]>();
    if (targetIds.length === 0) return factsByTarget;
    const accountId = options?.ownedArtifactReviewAccountId;
    const publicShare = accountId === undefined ? undefined : ownedArtifactReviewShareWhere(accountId);
    // The owner predicate binds the Account as both publisher and Artifact owner.
    const chunks = targetIds.length === 1
        ? [targetIds]
        : portableQueryChunks({ values: [...new Set(targetIds)], bindingsPerValue: 1, fixedBindings: publicShare ? 2 : 0 });
    for (const ids of chunks) {
        const rows = await tx.publicShareGuestReaction.findMany({
            where: { targetId: { in: [...ids] }, ...(publicShare ? { guestGrant: { publicShare } } : {}) },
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
        reactions.push({ ...fact, guest: true, mine: input.viewerGuestGrantId !== undefined && fact.actorId === input.viewerGuestGrantId });
    }
    return reactions.length ? { reactions } : {};
}

/** Anonymous review readers receive only role and payload for Account reactions. */
export function projectPublicShareGuestReviewReactions(input: Readonly<{
    accountFacts?: readonly ReactionFactV1[];
    guestFacts?: readonly ReactionFactV1[];
    contentKind: ReactionFactV1['encryptedPayload']['t'];
    ownerAccountId: string;
    viewerGuestGrantId: string;
}>): { reactions?: PublicShareGuestReactionV1[] } {
    const reactions: PublicShareGuestReactionV1[] = [];
    for (const fact of input.accountFacts ?? []) {
        if (fact.encryptedPayload.t !== input.contentKind) continue;
        const role = fact.actorId === input.ownerAccountId ? 'owner' : 'account';
        const payload = { targetKind: fact.targetKind, targetId: fact.targetId, encryptedPayload: fact.encryptedPayload, mine: false as const };
        reactions.push(role === 'owner' ? { ...payload, actorId: 'owner', author: 'owner' }
            : { ...payload, actorId: 'account', author: 'account' });
    }
    for (const fact of input.guestFacts ?? []) {
        if (fact.encryptedPayload.t !== input.contentKind) continue;
        reactions.push({ ...fact, author: 'guest', mine: fact.actorId === input.viewerGuestGrantId });
    }
    return reactions.length ? { reactions } : {};
}

/** Apply a guest edit through the same rules, then project both tables for this viewer. */
export async function mutatePublicShareGuestReactionInTx(tx: Tx, input: Readonly<{
    targetId: string;
    ownerAccountId: string;
    guestGrantId: string;
    mode: SessionEncryptionMode;
    request: MessageReactionMutationV1;
}>): Promise<ReactionEditResult<PublicShareReviewReactionMutationResponseV1>> {
    const { targetId, guestGrantId, mode, request } = input;
    if (request.operation === 'add' && request.wake !== undefined) {
        return { ok: false, error: 'reaction_invalid_content' };
    }
    const identity = { targetKind: 'discussion_message', targetId, actorId: guestGrantId } as const;
    const edited = await editMessageReactionInTx({ identity, mode, request }, {
        async list() {
            const byTarget = await readPublicShareGuestReactionsForTargetsInTx(tx, [targetId]);
            return (byTarget.get(targetId) ?? []).map(fact => ({ fact }));
        },
        create: ({ equalityToken, encryptedPayload }) => tx.publicShareGuestReaction.create({
            data: { targetId, guestGrantId, equalityToken, encryptedPayload },
        }),
        remove: equalityToken => tx.publicShareGuestReaction.delete({
            where: { targetId_guestGrantId_equalityToken: { targetId, guestGrantId, equalityToken } },
        }),
    });
    if (!edited.ok) return edited;

    const accountFactsByTarget = await readMessageReactionsForTargetsInTx(tx, identity.targetKind, [targetId]);
    return {
        ...edited,
        value: { facts: projectPublicShareGuestReviewReactions({
            ownerAccountId: input.ownerAccountId,
            accountFacts: accountFactsByTarget.get(targetId),
            guestFacts: edited.value.facts,
            contentKind: resolveStoredContentKindForSessionEncryptionMode(mode),
            viewerGuestGrantId: guestGrantId,
        }).reactions ?? [] },
    };
}
