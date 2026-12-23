import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { SESSION_TRANSCRIPT_GET_MAX_LIMIT } from '@happier-dev/protocol/actions/specs/session/transcript';
import type { StoredCredentials } from '@/persistence';

import type { TurnChangeSet } from '@happier-dev/protocol';

export type RepositoryCheckpointTranscriptEvidence = Readonly<{
    earliestUserPrompt?: Readonly<{ seq: number; localId?: string | null }>;
    turns: readonly TurnChangeSet[];
}>;
type TranscriptPagePosition = Readonly<{ hasMore: boolean; nextAfterSeq: number | null }>;
export type RepositoryCheckpointTranscriptMessagesPage = TranscriptPagePosition & Readonly<{
    messages: readonly Readonly<{ content: unknown; seq: number; createdAt: number; localId?: string | null }>[];
}>;
export type RepositoryCheckpointTranscriptPage = RepositoryCheckpointTranscriptMessagesPage
    | (TranscriptPagePosition & Readonly<{ evidence: RepositoryCheckpointTranscriptEvidence }>);

type TranscriptPageRequest = Readonly<{ sessionId: string; scopeId?: string; afterSeq?: number }>;
export type ReadRepositoryCheckpointTranscriptPage = (input: TranscriptPageRequest) => Promise<RepositoryCheckpointTranscriptPage>;
/** Opened rows, for a caller that reads the messages themselves. */
export type ReadRepositoryCheckpointTranscriptMessagesPage = (input: TranscriptPageRequest) => Promise<RepositoryCheckpointTranscriptMessagesPage>;

/** Transport adapter: reuse currentness, authorization and the one mode-aware content opener. */
export function createRepositoryCheckpointTranscriptPageReader(input: Readonly<{
    credentials: StoredCredentials;
    resolveAuthorizationHeaders?: (request: Readonly<{ method: 'GET' | 'POST'; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
    signal?: AbortSignal;
}>): ReadRepositoryCheckpointTranscriptMessagesPage {
    return async ({ sessionId, afterSeq }) => {
        const [
            { resolveSessionTransportContext },
            { fetchEncryptedTranscriptMessagesPage },
            { openSessionMessageContent },
        ] = await Promise.all([
            import('@/session/services/resolveSessionTransportContext'),
            import('@/session/replay/fetchEncryptedTranscriptMessages'),
            import('@/session/transport/encryption/sessionEncryptionContext'),
        ]);
        const target = await resolveSessionTransportContext({ reason: 'session-content', ...input, idOrPrefix: sessionId });
        if (!target.ok || target.sessionId !== sessionId) throw new Error(target.ok ? 'Checkpoint transcript resolved a different session' : target.code);
        const page = await fetchEncryptedTranscriptMessagesPage({ token: input.credentials.token, sessionId,
            limit: SESSION_TRANSCRIPT_GET_MAX_LIMIT, afterSeq: afterSeq ?? 0, scope: 'main',
            ...(input.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: input.resolveAuthorizationHeaders } : {}),
            ...(input.signal ? { signal: input.signal } : {}) });
        return { messages: page.messages.map((row) => {
            const parsed = SessionMessageV1Schema.parse(row);
            return { content: openSessionMessageContent({ ...target, content: parsed.content }), seq: parsed.seq,
                createdAt: parsed.createdAt, localId: parsed.localId };
        }), hasMore: page.hasMore, nextAfterSeq: page.nextAfterSeq };
    };
}
