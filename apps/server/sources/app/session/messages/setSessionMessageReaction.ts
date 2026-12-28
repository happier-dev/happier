import type { ReactionFactV1, SessionMessageReactionMutationV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { buildSessionReactionWakeMessageV1, formatMessageReactionV1, readSessionReactionWakeMetaV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { normalizeSessionStoredMessageContentForStorage } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';

import { MessageReactionWakeAdmissionError, mutateMessageReactionInTx } from '@/app/expressions/messageReactions';
import {
    buildSessionAccessProjectionSelect,
    readSessionAccessProjectionContextInTx,
    resolveSessionAccessForOperation,
} from '@/app/session/access/sessionAccess';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { markSessionProjectionRecipientsChanged } from '@/app/session/changeTracking/markSessionProjectionRecipientsChanged';
import { enqueueSessionReactionWakeInTx, withdrawSessionReactionWakeInTx } from '@/app/session/pending/pendingMessageService';
import { inPendingQueuePositionTx } from '@/app/session/pending/reserveNextPendingQueuePosition';
import { buildSessionMessagePublicationWhere } from '@/app/session/sessionTranscriptPublicationPolicy';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';

const targetUnavailable = { ok: false, error: 'session-not-found' } as const;

function admittedReactionWakeContent(
    request: SessionMessageReactionMutationV1,
    fact: ReactionFactV1,
    replaced: ReactionFactV1 | undefined,
    target: { createdAt: Date; seq: number },
): PrismaJson.SessionPendingMessageContent | undefined {
    if (request.operation !== 'add' || request.wake?.t !== fact.encryptedPayload.t) return undefined;
    if (request.wake.t === 'encrypted') return normalizeSessionStoredMessageContentForStorage(request.wake) ? request.wake : undefined;
    const body = request.wake.v;
    const metadata = readSessionReactionWakeMetaV1(body && typeof body === 'object' && 'meta' in body ? body.meta : undefined);
    if (!metadata || fact.encryptedPayload.t !== 'plain') return undefined;
    const emoji = formatMessageReactionV1(fact.encryptedPayload.v);
    const changedFrom = replaced?.encryptedPayload.t === 'plain' ? formatMessageReactionV1(replaced.encryptedPayload.v) : undefined;
    if (metadata.emoji !== emoji || metadata.changedFrom !== changedFrom) return undefined;
    return { t: 'plain', v: buildSessionReactionWakeMessageV1({
        ...metadata, emoji, changedFrom,
        target: { messageId: fact.targetId, equalityToken: fact.equalityToken, createdAt: target.createdAt.getTime(), seq: target.seq },
    }) };
}

/** Sidechain retention deletes the message directly, without taking the parent Session fence. */
async function lockSessionReactionTargetInTx(tx: Tx, sessionId: string, messageId: string): Promise<void> {
    const provider = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    if (provider === 'postgres') {
        await tx.$queryRawUnsafe('SELECT "id" FROM "SessionMessage" WHERE "id" = $1 AND "sessionId" = $2 FOR KEY SHARE', messageId, sessionId);
    } else if (provider === 'mysql') {
        await tx.$queryRawUnsafe('SELECT `id` FROM `SessionMessage` WHERE `id` = ? AND `sessionId` = ? FOR UPDATE', messageId, sessionId);
    }
}

/** Join the reactor's exact transcript admission, fact edit and optional Pending wake in one transaction. */
export async function setSessionMessageReaction(input: Readonly<{
    sessionId: string;
    messageId: string;
    actorAccountId: string;
    authentication: SessionAccessAuthentication;
    request: SessionMessageReactionMutationV1;
}>) {
    const { sessionId, messageId, actorAccountId, authentication, request } = input;
    try {
        return await inPendingQueuePositionTx(sessionId, async tx => {
            const row = await tx.session.findUnique({
                where: { id: sessionId },
                select: { ...buildSessionAccessProjectionSelect(actorAccountId,
                    await readSessionAccessProjectionContextInTx(tx, [actorAccountId])), encryptionMode: true },
            });
            if (!row) return targetUnavailable;
            const decision = await resolveSessionAccessForOperation(tx, {
                sessionId, accountId: actorAccountId, authentication, capability: 'readTranscript', row,
            });
            if (decision.status === 'authentication_required') return { ok: false as const, error: 'team_authentication_required' as const };
            if (decision.status === 'authentication_unavailable') return { ok: false as const, error: 'team_authentication_unavailable' as const };
            if (decision.status !== 'allowed') return targetUnavailable;
            await lockSessionReactionTargetInTx(tx, sessionId, messageId);
            const target = await tx.sessionMessage.findFirst({
                where: buildSessionMessagePublicationWhere({ where: { sessionId, id: messageId }, publication: row }),
                select: { id: true, seq: true, createdAt: true },
            });
            if (!target) return targetUnavailable;
            if (row.encryptionMode !== 'plain' && row.encryptionMode !== 'e2ee') {
                return { ok: false as const, error: 'reaction_content_mode_mismatch' as const };
            }
            const reactor = { sessionId, actorUserId: actorAccountId };
            const edited = await mutateMessageReactionInTx(tx, {
                identity: { targetKind: 'session_message', targetId: target.id, actorId: actorAccountId },
                mode: row.encryptionMode,
                request,
                wake: {
                    add: (fact, replaced) => enqueueSessionReactionWakeInTx(tx, {
                        ...reactor, authentication, access: decision.access,
                        content: admittedReactionWakeContent(request, fact, replaced, target),
                    }),
                    withdraw: localId => withdrawSessionReactionWakeInTx(tx, { ...reactor, localId }),
                },
            });
            if (edited.ok && edited.changed) {
                await markSessionProjectionRecipientsChanged({
                    tx, sessionId,
                    // This is a target-specific refetch: a reaction does not change the message's revision timestamp.
                    hint: { updatedMessageSeq: target.seq, updatedMessageId: target.id },
                    followSourceChanged: false, usageAccountingChanged: false, memoryInputsChanged: false,
                });
            }
            return edited;
        });
    } catch (error) {
        if (error instanceof MessageReactionWakeAdmissionError) return error.failure;
        throw error;
    }
}
