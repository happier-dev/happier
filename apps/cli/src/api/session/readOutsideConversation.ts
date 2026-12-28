import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ConnectedServiceMaterializationIdentityV1 } from '@happier-dev/protocol';
import type { ExternalSessionsAgentId, ExternalSessionsSource } from '@happier-dev/protocol/sessions/external/sourceCatalog';

import { readCurrentRunnerOwnConversation } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import type { FileBackedTranscriptSessionStore } from './fileBackedTranscripts/store';
import { readOptionalString, readRecord, type SessionTranscriptActionItem } from './sessionTranscriptActionInput';

const unavailable = () => createActionExecuteFailureError({ ok: false, errorCode: 'agent_unavailable', error: 'transcript_source_unavailable' });

/** Where the running Agent keeps this Session's own conversation. */
export type OwnConversationAddress = Readonly<{
    agentId: ExternalSessionsAgentId;
    remoteSessionId: string;
    source: ExternalSessionsSource;
    /** How this Session's Agent was started; a later change of the computer's setting doesn't move it. */
    agentRunsAsAnotherUser?: true;
}>;

/**
 * The conversation of a Session whose messages the Home does not keep, read from its Agent's own files by the daemon.
 * The running Agent names the conversation; nothing in a reader's request can name another one.
 */
export function readOutsideConversation(params: Readonly<{
    sessionId: string;
    machineId: string;
    readAddress: () => OwnConversationAddress | null;
    readMaterialization: () => ConnectedServiceMaterializationIdentityV1 | null | undefined;
}> | null, homeStore: FileBackedTranscriptSessionStore<SessionTranscriptActionItem>): FileBackedTranscriptSessionStore<SessionTranscriptActionItem> {
    if (!params) return homeStore;
    const prepare = (rawInput: unknown) => {
        const named = params.readAddress();
        if (!named) throw unavailable();
        const { agentRunsAsAnotherUser, ...address } = named;
        const input = readRecord(rawInput);
        const materialization = params.readMaterialization();
        return {
            request: { machineId: params.machineId, ...address,
                ...(typeof input.maxBytes === 'number' ? { maxBytes: input.maxBytes } : {}),
                ...(typeof input.maxItems === 'number' ? { maxItems: input.maxItems } : {}) },
            cursor: readOptionalString(input, 'cursor'),
            recorded: { ...(materialization ? { materialization } : {}), ...(agentRunsAsAnotherUser ? { agentRunsAsAnotherUser } : {}) },
            signal: input.signal instanceof AbortSignal ? { signal: input.signal } : {},
        };
    };
    const answered = <T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> => {
        if (result.ok) return result as Extract<T, { ok: true }>;
        const refusal = result as T & { errorCode?: string; error?: string };
        throw createActionExecuteFailureError({ ok: false, errorCode: refusal.errorCode ?? 'agent_error', error: refusal.error ?? 'transcript_read_failed' });
    };
    let tailCursor: string | null = null;
    return {
        ...homeStore,
        async pageOlder(rawInput, lifetime) {
            const { request, cursor, recorded, signal } = prepare(rawInput);
            const result = await readCurrentRunnerOwnConversation(params.sessionId, { kind: 'own_conversation.page', ...recorded,
                deadlineAtMs: lifetime?.deadlineAtMs,
                request: { ...request, direction: 'older', ...(cursor ? { cursor } : {}) } }, signal);
            if (result?.kind !== 'own_conversation.page') throw unavailable();
            const page = answered(result.answer);
            tailCursor = page.tailCursor ?? tailCursor;
            return { items: page.items, nextCursor: page.nextCursor ?? null, hasMore: page.hasMore === true,
                tailCursor: page.tailCursor ?? null, truncated: page.truncated === true };
        },
        async readAfter(rawInput, lifetime) {
            const input = readRecord(rawInput);
            if (readOptionalString(input, 'cursor') === 'tail') {
                // The native page reader owns the concrete position at the end of the conversation.
                if (!params.readAddress()) return { items: [], nextCursor: null, truncated: false };
                const page = await this.pageOlder({ maxBytes: input.maxBytes, signal: input.signal }, lifetime);
                return { items: [], nextCursor: page.tailCursor, truncated: false };
            }
            const { request, cursor, recorded, signal } = prepare(rawInput);
            const result = await readCurrentRunnerOwnConversation(params.sessionId, { kind: 'own_conversation.read_after', ...recorded,
                deadlineAtMs: lifetime?.deadlineAtMs,
                request: { ...request, cursor: cursor ?? 'tail' } }, signal);
            if (result?.kind !== 'own_conversation.read_after') throw unavailable();
            const read = answered(result.answer);
            tailCursor = read.nextCursor ?? tailCursor;
            return { items: read.items, nextCursor: read.nextCursor ?? null, truncated: read.hasMore === true || read.truncated === true };
        },
        getTailCursor: () => tailCursor,
    };
}
