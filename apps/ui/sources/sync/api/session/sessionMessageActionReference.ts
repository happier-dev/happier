import { createReducer, normalizeRawMessage, reducer, type Message } from '@happier-dev/session-core';
import { resolveMessageActionSnapshotFromCurrentMessageV1 } from '@happier-dev/session-core/messages';
import type { SessionEncryptionMode } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { fetchSessionMessagesPage } from '@happier-dev/sync-client';
import { MessageActionDurableResolutionAnswerV1Schema, type MessageActionReferenceV1, type MessageActionResolutionV1 } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { runWithServerRequestAuthorityForServerAccountScope, type ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { readSessionSnapshotForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { openNamedSessionMessages } from '@/sync/runtime/readStoredSessionContent';
import { serverFetch } from '@/sync/http/client';

type ScopedMessageActionRead = Readonly<{
    scope: ServerAccountScope; reference: MessageActionReferenceV1; signal: AbortSignal; isCurrent: () => boolean;
}>;

export function matchesMessageActionReference(candidate: MessageActionReferenceV1 | undefined, reference: MessageActionReferenceV1): boolean {
    return candidate?.sessionId === reference.sessionId && candidate.messageId === reference.messageId
        && candidate.observedRevision === reference.observedRevision;
}

async function readMessageActionRow(authority: ServerAccountRequestAuthority, reference: MessageActionReferenceV1, signal: AbortSignal) {
    const page = await fetchSessionMessagesPage({ sessionId: reference.sessionId, messageId: reference.messageId, scope: 'all',
        signal, requestJson: async (path, signal) => {
            const reply = await authority.request(path, { signal }, { retry: 'none' });
            if (!reply.ok) throw new Error('Message Action row unavailable');
            return reply.json();
        } });
    const row = page.messages.length === 1 ? page.messages[0] : undefined;
    return row?.id === reference.messageId ? row : null;
}

function readMessageContentContext(authority: ServerAccountRequestAuthority, sessionId: string, mode: SessionEncryptionMode) {
    return mode === 'plain' ? { mode } : {
        mode, encryption: authority.context.encryption?.getSessionEncryption(sessionId) ?? null,
    };
}

/** One exact transcript read, opened with this App's Session context and kept out of the store. */
export async function readMessageActionTranscriptRow(input: ScopedMessageActionRead & Readonly<{
    mode: SessionEncryptionMode;
    agentId: string | null;
}>): Promise<readonly Message[]> {
    return runWithServerAccountScopeRequestGuard({ ...input, staleError: () => new Error('Message Action scope retired') },
        guard => runWithServerRequestAuthorityForServerAccountScope({ scope: input.scope, activeRequest: serverFetch }, async authority => {
            const row = await readMessageActionRow(authority, input.reference, guard.signal);
            guard.check();
            if (!row || !matchesMessageActionReference(row.messageActionReference, input.reference)) return [];
            const [opened] = await openNamedSessionMessages(readMessageContentContext(authority, input.reference.sessionId, input.mode), [row], guard.signal);
            guard.check();
            if (opened?.status !== 'ready') return [];
            const normalized = normalizeRawMessage(row.id, row.localId ?? null, row.createdAt, opened.value, {
                seq: row.seq, agentId: input.agentId, messageRole: row.messageRole ?? undefined, sidechainId: row.sidechainId ?? undefined,
            });
            return normalized ? reducer(createReducer(), [normalized]).messages : [];
        }));
}

/** Account placement uses the same server admission and pure snapshot resolver as Machine placement. */
export async function resolveAccountMessageActionReference(input: ScopedMessageActionRead): Promise<MessageActionResolutionV1> {
    const unavailable = { status: 'unavailable' } as const;
    try {
        return await runWithServerAccountScopeRequestGuard({ ...input,
            staleError: () => new Error('Message Action scope retired'),
        }, async guard => runWithServerRequestAuthorityForServerAccountScope({ scope: input.scope,
            activeRequest: serverFetch,
        }, async authority => {
            const { reference } = input;
            const response = await authority.request(`/v1/sessions/${encodeURIComponent(reference.sessionId)}/messages/action-reference/resolve`,
                { method: 'POST', body: JSON.stringify(reference), headers: { 'Content-Type': 'application/json' }, signal: guard.signal }, { retry: 'none' });
            guard.check();
            if (!response.ok) return unavailable;
            const durable = MessageActionDurableResolutionAnswerV1Schema.safeParse(await response.json());
            if (!durable.success) return unavailable;
            if (durable.data.status !== 'available') return durable.data;
            const { session } = await readSessionSnapshotForAuthority({ authority, sessionId: reference.sessionId,
                includeTurns: false, signal: guard.signal, isCurrent: guard.isCurrent });
            guard.check();
            const context = readMessageContentContext(authority, reference.sessionId, session.encryptionMode === 'plain' ? 'plain' : 'e2ee');
            const row = await readMessageActionRow(authority, reference, guard.signal);
            guard.check();
            if (!row?.messageActionReference) return unavailable;
            const [opened] = await openNamedSessionMessages(context, [row], guard.signal);
            guard.check();
            if (opened?.status !== 'ready') return unavailable;
            return resolveMessageActionSnapshotFromCurrentMessageV1({ reference, durableResolution: durable.data,
                currentMessage: { sessionId: row.messageActionReference.sessionId, messageId: row.id,
                    observedRevision: row.messageActionReference.observedRevision, seq: row.seq,
                    messageRole: row.messageRole ?? null, decryptedContent: opened.value } });
        }));
    } catch { return unavailable; }
}
