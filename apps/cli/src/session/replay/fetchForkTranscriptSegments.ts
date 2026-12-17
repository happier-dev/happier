import { FIRST_PROMPT_FORK_STRATEGY } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';

import type { StoredCredentials } from '@/persistence';
import type { ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { fetchSessionByIdCompat, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { openSessionForRead, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';

export type ForkTranscriptSegment = Readonly<{
    sessionId: string;
    rawSession: RawSessionRecord;
    metadata: Readonly<Record<string, unknown>> | null;
    /** The key this acquisition opened for the segment's rows (null: it could not); absent when it opened none. */
    crypto?: SessionStoredContentCryptoContext | null;
    upToSeqInclusive?: number;
}>;

/** One lineage acquisition owner; dialog and visual readers retain their own content admission. */
export async function fetchForkTranscriptSegments(params: Readonly<{
    credentials: StoredCredentials;
    resolveAuthorizationHeaders?: Parameters<typeof fetchSessionByIdCompat>[0]['resolveAuthorizationHeaders'];
    accountEncryptionMode: 'plain' | 'e2ee';
    startingSessionId: string;
    upToSeqInclusive?: number;
    afterSeqExclusive?: number | null;
    /** The dialog reader's existing depth budget. Visual copying imposes no additional cutoff. */
    maxDepth?: number;
    startingRawSession?: RawSessionRecord;
    startingMetadata?: Readonly<Record<string, unknown>>;
    /** A fork's history lease, for lineage Sessions written before a recovery-key replacement. */
    history?: ResourceDataKeyHistory;
}>): Promise<Readonly<{ segments: readonly ForkTranscriptSegment[]; chainTerminatedNaturally: boolean; acquisitionError?: unknown }>> {
    const segments: ForkTranscriptSegment[] = [];
    const visited = new Set<string>();
    let currentSessionId = params.startingSessionId.trim();
    let currentCutoff = params.upToSeqInclusive;
    let chainTerminatedNaturally = false;
    let acquisitionError: unknown;
    for (let depth = 0; params.maxDepth === undefined || depth < params.maxDepth; depth += 1) {
        if (!currentSessionId) { chainTerminatedNaturally = true; break; }
        if (visited.has(currentSessionId)) break;
        visited.add(currentSessionId);
        const rawSession = depth === 0 && params.startingRawSession ? params.startingRawSession
            : await fetchSessionByIdCompat({ reason: 'session-replay', token: params.credentials.token, sessionId: currentSessionId,
                ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
            }).catch(error => {
                acquisitionError = error;
                return null;
            });
        if (!rawSession) break;
        const opened = depth === 0 && params.startingMetadata ? null
            : await openSessionForRead({ credentials: params.credentials, rawSession,
                accountEncryptionMode: params.accountEncryptionMode, ...(params.history ? { history: params.history } : {}) });
        const metadata = opened ? opened.ownerMetadata : params.startingMetadata ?? null;
        segments.push({ sessionId: currentSessionId, rawSession, metadata, ...(opened ? { crypto: opened.crypto } : {}),
            ...(typeof currentCutoff === 'number' && Number.isFinite(currentCutoff)
                ? { upToSeqInclusive: Math.max(0, Math.floor(currentCutoff)) } : {}) });
        if (params.afterSeqExclusive != null) { chainTerminatedNaturally = true; break; }
        if (!metadata) break;
        const fork = metadata.forkV1;
        if (!fork || typeof fork !== 'object' || Array.isArray(fork)) { chainTerminatedNaturally = true; break; }
        const value = fork as Readonly<Record<string, unknown>>;
        const parentSessionId = typeof value.parentSessionId === 'string' ? value.parentSessionId.trim() : '';
        const cutoff = typeof value.parentCutoffSeqInclusive === 'number' && Number.isFinite(value.parentCutoffSeqInclusive)
            ? Math.max(0, Math.floor(value.parentCutoffSeqInclusive)) : null;
        if (value.v !== 1 || value.strategy === FIRST_PROMPT_FORK_STRATEGY || !parentSessionId || cutoff === null) {
            chainTerminatedNaturally = true;
            break;
        }
        currentSessionId = parentSessionId;
        currentCutoff = cutoff;
    }
    return { segments, chainTerminatedNaturally, ...(acquisitionError !== undefined ? { acquisitionError } : {}) };
}
