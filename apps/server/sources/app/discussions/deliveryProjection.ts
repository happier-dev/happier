import type { DiscussionMessageV1, DiscussionParticipantDeliveryV1 } from '@happier-dev/protocol/discussions/models';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { readDiscussionFollowFrontierPendingInTx } from '@/app/session/follow/discussionFollowSource';
import { readDiscussionOriginalCustodyInTx } from '@/app/session/messages/sessionMessageReply';
import { hasFailedSessionStartupV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { parseStoredSessionRuntimeIssue, readStoredSessionTurnAuthorityInput } from '@/app/session/turns/parseSessionTurnState';
import { sqlTextSetSubquery, storageSql } from '@/storage/storageSql';
import type { Tx } from '@/storage/inTx';

type DeliveryMessageInput = Readonly<{
    discussionId: string;
    id: string;
    seq: number;
    addressingV1?: DiscussionMessageV1['addressingV1'];
}>;

/** Read durable receiver-custody state directly from admitted message addressing facts. */
export async function readDiscussionMessageDeliveriesByMessageIdInTx(
    tx: Tx,
    messages: readonly DeliveryMessageInput[],
): Promise<ReadonlyMap<string, DiscussionParticipantDeliveryV1[]>> {
    const addresses = messages.flatMap(message => (message.addressingV1?.participantSessionIds ?? []).map(participantSessionId => ({
        discussionId: message.discussionId, messageId: message.id, throughSeq: message.seq, participantSessionId,
    })));
    if (addresses.length === 0) return new Map();
    const byId = new Map(messages.map(message => [message.id, message]));
    const { held, failures, accepted } = await readDiscussionOriginalCustodyInTx(tx, addresses);
    const pending = await readDiscussionFollowFrontierPendingInTx(tx, addresses.filter(address => {
        const localId = deriveDiscussionFollowInputLocalIdV1(address);
        // Watcher delivery is informational; an explicit ask carries the answer obligation.
        return !accepted.has(localId) && !failures.has(localId) && !held.has(localId)
            && !byId.get(address.messageId)?.addressingV1?.watcherSessionIds?.includes(address.participantSessionId);
    }));
    const pendingSessionIds = [...new Set(addresses.flatMap(address =>
        pending.has(deriveDiscussionFollowInputLocalIdV1(address)) ? [address.participantSessionId] : []))];
    const startupFailures = new Set<string>();
    if (pendingSessionIds.length > 0) {
        const { sql, identifier, dialect } = storageSql();
        const sessions = await tx.$queryRaw<{
            id: string; active: boolean | number | bigint; latestTurnStatus: string | null;
            latestReadyEventSeq: number | bigint | null; pendingCount: number | bigint; lastRuntimeIssue: string | null;
            transcriptAnchorsJson: string | null;
        }[]>(sql.sql`SELECT s.id, s.active, s.${identifier('latestTurnStatus')}, s.${identifier('latestReadyEventSeq')},
                s.${identifier('pendingCount')}, s.${identifier('lastRuntimeIssue')}, t.${identifier('transcriptAnchorsJson')}
            FROM ${identifier('Session')} s
            LEFT JOIN ${identifier('SessionTurn')} t ON t.${identifier('sessionId')} = s.id
                AND t.${identifier('turnId')} = s.${identifier('latestTurnId')}
            WHERE s.id IN (${sqlTextSetSubquery(dialect, pendingSessionIds, 'utf8mb4_unicode_ci')})
                AND s.${identifier('lastRuntimeIssue')} IS NOT NULL`);
        for (const row of sessions) {
            if (hasFailedSessionStartupV1({ ...row, active: Boolean(row.active),
                latestReadyEventSeq: row.latestReadyEventSeq == null ? null : Number(row.latestReadyEventSeq),
                pendingCount: Number(row.pendingCount), lastRuntimeIssue: parseStoredSessionRuntimeIssue(row.lastRuntimeIssue),
                latestTurnAuthorityInput: readStoredSessionTurnAuthorityInput(row.transcriptAnchorsJson) })) {
                startupFailures.add(row.id);
            }
        }
    }
    const byMessageId = new Map<string, DiscussionParticipantDeliveryV1[]>();
    for (const message of messages) {
        const deliveries = (message.addressingV1?.participantSessionIds ?? []).flatMap((participantSessionId): DiscussionParticipantDeliveryV1[] => {
            const localId = deriveDiscussionFollowInputLocalIdV1({ discussionId: message.discussionId,
                messageId: message.id, throughSeq: message.seq, participantSessionId });
            const failure = failures.get(localId);
            if (failure) return [{ participantSessionId, disposition: 'failed', failure }];
            if (held.has(localId) || (pending.has(localId) && startupFailures.has(participantSessionId))) {
                return [{ participantSessionId, disposition: 'held', code: 'session_input_target_unavailable' }];
            }
            return pending.has(localId) ? [{ participantSessionId, disposition: 'pending' }] : [];
        });
        if (deliveries.length) byMessageId.set(message.id, deliveries);
    }
    return byMessageId;
}

/** Read and mutation responses share the same durable receiver-custody projection. */
export async function projectDiscussionMessageDeliveriesInTx(tx: Tx, messages: readonly DiscussionMessageV1[]): Promise<DiscussionMessageV1[]> {
    const deliveriesByMessageId = await readDiscussionMessageDeliveriesByMessageIdInTx(tx, messages);
    if (deliveriesByMessageId.size === 0) return [...messages];
    return messages.map(message => {
        const deliveries = deliveriesByMessageId.get(message.id);
        return deliveries?.length ? { ...message, participantDeliveryV1: deliveries } : message;
    });
}
