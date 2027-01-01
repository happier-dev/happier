import type { SessionMessagesPageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { mergeAbortSignals, throwIfAborted } from '@/utils/runtime/abortSignals';
import { readSessionParts, SessionPartsHttpError, resetSessionPartsReadsForTests } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionBatchForAuthority';
import { readCredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import type { ScopedBatchResolutionContext } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';

type SessionByIdRequest = (path: string, init: RequestInit) => Promise<Response>;
export type SessionByIdHttpRead = Readonly<{ ok: boolean; status: number; body: unknown;
  turns?: Readonly<{ status: number; body: unknown }>;
  initialMessagesPage?: SessionMessagesPageV1 }>;

export type SessionTurnsQueryParams = Readonly<{
  updatedAfter?: number;
  minSeq?: number;
  maxSeq?: number;
  turnIds?: readonly string[];
}>;

export type SessionByIdHttpReadParams = Readonly<{
  sessionId: string;
  serverId?: string | null;
  token: string;
  request: SessionByIdRequest;
  readTransport?: CapturedServerReadTransport;
  timeoutMs?: number;
  accessProjectionVersion?: 1;
  /** Asks this one Session's detail what a message to it will do; the shared batch read carries no such question. */
  peerWake?: 1;
  includeHelpersOut?: true;
  projection?: 'detail' | 'turns' | 'snapshot';
  turnsQuery?: SessionTurnsQueryParams;
  initialTranscript?: 'main';
  signal?: AbortSignal;
  retry?: 'none';
  fresh?: boolean;
  onBatch?: (chunk: ScopedBatchResolutionContext) => void;
}>;

/** Parsed transport observations only; callers retain access, crypto and publication admission. */
export async function readSessionByIdHttp(params: SessionByIdHttpReadParams): Promise<SessionByIdHttpRead> {
  const projection = params.projection ?? 'detail';
  const timeoutMs = typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs) && params.timeoutMs > 0
    ? params.timeoutMs : null;
  const deadline = timeoutMs === null ? null : new AbortController();
  const timeoutId = deadline && timeoutMs !== null ? setTimeout(() => deadline.abort(), timeoutMs) : null;
  const cancellation = mergeAbortSignals([deadline?.signal, params.signal]);
  try {
    if (params.readTransport && !params.peerWake && !params.includeHelpersOut
      && !(projection === 'turns' && params.turnsQuery !== undefined)
      && readCredentialAuthorityKind(params.token) !== 'api_token') {
      try {
        const row = (await readSessionParts({ request: params.request, readTransport: params.readTransport,
          sessionIds: [params.sessionId], includeSnapshot: true, includeTurns: projection !== 'detail',
          ...(projection === 'snapshot' && params.turnsQuery?.turnIds?.length ? { turnIds: params.turnsQuery.turnIds } : {}),
          includeMessages: false, initialTranscript: projection === 'snapshot' ? params.initialTranscript : undefined, accessProjectionVersion: params.accessProjectionVersion,
          signal: cancellation.signal, fresh: params.fresh, retry: params.retry, assertCurrent: () => {},
          onResult: (_id, _part, chunk) => params.onBatch?.(chunk) })).get(params.sessionId);
        const part = projection === 'turns' ? row?.turns ?? (row?.detail?.status !== 200 ? row?.detail : undefined) : row?.detail;
        if (!part) throw new Error('Incomplete Session parts response');
        return { ok: part.status === 200, status: part.status, body: part.body,
          ...(projection === 'snapshot' && row?.turns ? { turns: row.turns } : {}),
          ...(params.initialTranscript === 'main' && projection === 'snapshot' && row?.messages?.status === 200
            ? { initialMessagesPage: row.messages.body } : {}) };
      } catch (error) {
        if (error instanceof SessionPartsHttpError) return { ok: false, status: error.httpStatus, body: error.body };
        throw error;
      }
    }
    // Restricted/opaque requests do not establish a neutral Account carrier.
    // Their request owner already propagates cancellation to the physical carrier.
    throwIfAborted(cancellation.signal);
    const query = [
      params.accessProjectionVersion === 1 ? 'accessProjectionVersion=1' : '',
      params.peerWake === 1 ? 'peerWake=1' : '',
      params.includeHelpersOut ? 'includeHelpersOut=1' : '',
    ]
      .filter(Boolean).join('&');
    const turnsSearch = (() => {
      if (projection !== 'turns' || !params.turnsQuery) return '';
      const search = new URLSearchParams();
      if (params.turnsQuery.updatedAfter !== undefined) search.set('updatedAfter', String(params.turnsQuery.updatedAfter));
      if (params.turnsQuery.minSeq !== undefined) search.set('minSeq', String(params.turnsQuery.minSeq));
      if (params.turnsQuery.maxSeq !== undefined) search.set('maxSeq', String(params.turnsQuery.maxSeq));
      for (const turnId of params.turnsQuery.turnIds ?? []) {
        const trimmed = turnId.trim();
        if (trimmed) search.append('turnIds', trimmed);
      }
      return search.toString();
    })();
    const path = projection === 'turns'
      ? `/v1/sessions/${encodeURIComponent(params.sessionId)}/turns${turnsSearch ? `?${turnsSearch}` : ''}`
      : `/v2/sessions/${encodeURIComponent(params.sessionId)}${query ? `?${query}` : ''}`;
    const response = await params.request(path, { method: 'GET',
      headers: { Authorization: `Bearer ${params.token}`, 'Content-Type': 'application/json' }, signal: cancellation.signal });
    const body = await response.json().catch(() => null);
    throwIfAborted(cancellation.signal);
    return { ok: response.ok, status: response.status, body };
  } finally {
    cancellation.dispose();
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}

export function resetSessionByIdHttpReadsForTests(): void { resetSessionPartsReadsForTests(); }
