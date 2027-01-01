import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { createExternalActionHeaderRefusalError } from '@/api/externalActionHeaderRefusal';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { createHash } from 'node:crypto';
import axios from '@/api/client/credentialAxios';

import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { createAuthenticationHttpStatusError, createHttpStatusError, isAuthenticationStatus, readServerRefusalCode } from '@/api/client/httpStatusError';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildSessionMessagesPath, SessionExternalShareableMessagesPageV1Schema, type SessionMessagePageRowV1, type SessionMessagePageActivityV1, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { isExternalShareableTranscriptWirePayloadWithinLimitV1 } from '@happier-dev/protocol/sessions/messages/sessionExternalShareableTranscriptV1';
import type { ExternalShareableTranscriptSnapshotV1 } from '@happier-dev/protocol';
import {
  createSessionTranscriptStoredContentUnavailableError,
  throwIfSessionTranscriptStoredContentUnavailableResponse,
} from '@/api/session/sessionTranscriptStoredContentUnavailable';

const sessionMessagesPageAnswer = answerReader(SessionMessagesPageV1Schema);

export const DEFAULT_TRANSCRIPT_FETCH_TIMEOUT_MS = 10_000;
// Released server-v0.2.1 caps each messages page at 500 rows.
export const MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE = 500;
const MAX_NATIVE_TIMER_DELAY_MS = 2_147_483_647;

export function resolveTranscriptFetchTimeoutMs(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.max(1, Math.trunc(value))
    : DEFAULT_TRANSCRIPT_FETCH_TIMEOUT_MS;
}

export async function withTranscriptReadDeadline<T>(
  params: Readonly<{ deadlineAtMs: number; signal?: AbortSignal }>,
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abortFromCaller = () => controller.abort(params.signal?.reason);
  const checkDeadline = () => {
    const remainingMs = params.deadlineAtMs - Date.now();
    if (remainingMs <= 0) {
      controller.abort(new Error('Transcript read deadline exceeded'));
      return;
    }
    // Chunk only the native timer range; the caller's deadline stays intact.
    timer = setTimeout(checkDeadline, Math.min(remainingMs, MAX_NATIVE_TIMER_DELAY_MS));
    timer.unref?.();
  };
  if (params.signal?.aborted) abortFromCaller();
  else params.signal?.addEventListener('abort', abortFromCaller, { once: true });
  try {
    controller.signal.throwIfAborted();
    checkDeadline();
    controller.signal.throwIfAborted();
    const result = await read(controller.signal);
    if (Date.now() >= params.deadlineAtMs) controller.abort(new Error('Transcript read deadline exceeded'));
    controller.signal.throwIfAborted();
    return result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    params.signal?.removeEventListener('abort', abortFromCaller);
  }
}

export type RawTranscriptRow = Readonly<{
  id?: unknown;
  seq?: unknown;
  localId?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  content?: unknown;
  messageRole?: unknown;
  sidechainId?: unknown;
  surfaceItemReference?: unknown;
  externalShareableActor?: unknown;
  accountActor?: unknown;
  inputAdmissionReceipt?: unknown;
}>;

export type FetchEncryptedTranscriptMessagesPageResult = Readonly<{
  messages: readonly RawTranscriptRow[];
  hasMore: boolean;
  nextBeforeSeq: number | null;
  nextAfterSeq: number | null;
  activity?: SessionMessagePageActivityV1;
  publicationBlocked?: boolean;
  externalShareableSnapshot?: ExternalShareableTranscriptSnapshotV1;
}>;

type FetchEncryptedTranscriptMessagesPageParams = Readonly<{
  token: string;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET'; path: string;
  }>) => Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
  sessionId: string;
  limit: number;
  messageId?: string;
  beforeSeq?: number;
  afterSeq?: number;
  scope?: 'main' | 'sidechain' | 'all';
  sidechainId?: string | null;
  role?: 'user' | 'agent' | 'event' | 'unknown';
  roles?: readonly ('user' | 'agent' | 'event' | 'unknown')[];
  projection?: 'externalShareableV1' | 'activity';
  includeToolOutput?: true;
  signal?: AbortSignal;
  deadlineAtMs?: number;
  timeoutMs?: number;
}>;

type ConditionalTranscriptPageEntry = Readonly<{
  etag: string;
  result: FetchEncryptedTranscriptMessagesPageResult;
}>;
const conditionalTranscriptPageCache = new Map<string, ConditionalTranscriptPageEntry>();

export function resetEncryptedTranscriptMessagesHttpCacheForTests(): number {
  const retainedPages = conditionalTranscriptPageCache.size;
  conditionalTranscriptPageCache.clear();
  return retainedPages;
}

function resolveTranscriptPageCacheKey(serverUrl: string, token: string, path: string): string {
  const tokenDigest = createHash('sha256').update(token).digest('hex');
  return `${serverUrl}|${tokenDigest}|${path}`;
}

function readTranscriptResponseEtag(headers: unknown): string | null {
  if (!headers || typeof headers !== 'object') return null;
  const record = headers as Record<string, unknown>;
  const raw = record.etag ?? record.ETag;
  if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === 'string' && raw[0].trim().length > 0) return raw[0].trim();
  return null;
}

export function fetchEncryptedTranscriptMessagesPage(
  params: FetchEncryptedTranscriptMessagesPageParams & Readonly<{ projection?: 'activity' | undefined }>,
): Promise<Omit<FetchEncryptedTranscriptMessagesPageResult, 'messages'> & Readonly<{ messages: readonly SessionMessagePageRowV1[] }>>;
export function fetchEncryptedTranscriptMessagesPage(
  params: FetchEncryptedTranscriptMessagesPageParams,
): Promise<FetchEncryptedTranscriptMessagesPageResult>;
export async function fetchEncryptedTranscriptMessagesPage(params: FetchEncryptedTranscriptMessagesPageParams): Promise<FetchEncryptedTranscriptMessagesPageResult> {
  params.signal?.throwIfAborted();
  const timeoutMs = params.deadlineAtMs === undefined
    ? resolveTranscriptFetchTimeoutMs(params.timeoutMs)
    : Math.floor(params.deadlineAtMs - Date.now());
  if (timeoutMs <= 0) throw new Error('Transcript read deadline exceeded');
  const deadlineAtMs = params.deadlineAtMs ?? Date.now() + timeoutMs;
  return await withTranscriptReadDeadline({ deadlineAtMs, signal: params.signal }, async (signal) => {
    const serverUrl = resolveServerHttpBaseUrl();
    const beforeSeq = typeof params.beforeSeq === 'number' && Number.isFinite(params.beforeSeq)
      ? Math.max(0, Math.floor(params.beforeSeq)) : undefined;
    const afterSeq = typeof params.afterSeq === 'number' && Number.isFinite(params.afterSeq)
      ? Math.max(0, Math.floor(params.afterSeq)) : undefined;
    const path = buildSessionMessagesPath({
      sessionId: params.sessionId,
      ...(params.messageId !== undefined ? { messageId: params.messageId } : {}),
      scope: params.scope ?? 'main',
      limit: params.limit,
      ...(beforeSeq !== undefined ? { beforeSeq } : {}),
      ...(afterSeq !== undefined ? { afterSeq } : {}),
      ...(params.sidechainId ? { sidechainId: params.sidechainId } : {}),
      ...(params.role ? { role: params.role } : {}),
      ...(params.roles?.length ? { roles: params.roles } : {}),
      ...(params.projection ? { projection: params.projection } : {}),
      ...(params.includeToolOutput ? { includeToolOutput: true } : {}),
    });
    const authorizationHeaders = await params.resolveAuthorizationHeaders?.({ method: 'GET', path })
      ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.token}` });
    if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
    const cacheKey = afterSeq === undefined && !params.resolveAuthorizationHeaders && !params.includeToolOutput
      ? resolveTranscriptPageCacheKey(serverUrl, params.token, path)
      : null;
    const cached = cacheKey ? conditionalTranscriptPageCache.get(cacheKey) : undefined;
    const response = await axios.get(`${serverUrl}${path}`, {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        ...authorizationHeaders,
        'Content-Type': 'application/json',
        ...(cached ? { 'If-None-Match': cached.etag } : {}),
      },
      // The signal owns deadlines beyond the native request timer range.
      timeout: timeoutMs <= MAX_NATIVE_TIMER_DELAY_MS ? timeoutMs : 0,
      signal,
      validateStatus: () => true,
    });

    if (response.status === 304 && cached) {
      return cached.result;
    }
    if (isAuthenticationStatus(response.status)) {
      if (cacheKey) conditionalTranscriptPageCache.delete(cacheKey);
      throw createAuthenticationHttpStatusError(response.status, 'Authentication failed while fetching transcript messages', response.data);
    }
    throwIfSessionTranscriptStoredContentUnavailableResponse(response.status, response.data);
    if (response.status !== 200) {
      if (cacheKey && response.status === 404) conditionalTranscriptPageCache.delete(cacheKey);
      const error = createHttpStatusError(response.status, `Unexpected status from /v1/sessions/:id/messages: ${response.status}`,
        readServerRefusalCode(response.data) ?? undefined);
      const { retryAfterMs } = classifyServerEndpointError({ response });
      if (retryAfterMs !== undefined) Object.assign(error, { retryAfterMs });
      throw error;
    }
    if (
      params.projection === 'externalShareableV1'
      && !isExternalShareableTranscriptWirePayloadWithinLimitV1(response.data)
    ) {
      throw createSessionTranscriptStoredContentUnavailableError();
    }

    if (params.projection === 'externalShareableV1') {
      const page = SessionExternalShareableMessagesPageV1Schema.safeParse(response.data);
      if (!page.success) throw createSessionTranscriptStoredContentUnavailableError();
      const result: FetchEncryptedTranscriptMessagesPageResult = {
        messages: page.data.messages,
        hasMore: page.data.hasMore ?? false,
        nextBeforeSeq: page.data.nextBeforeSeq ?? null,
        nextAfterSeq: page.data.nextAfterSeq ?? null,
        publicationBlocked: page.data.publicationBlocked === true,
        ...(page.data.externalShareableSnapshot ? { externalShareableSnapshot: page.data.externalShareableSnapshot } : {}),
      };
      if (cacheKey) {
        const etag = readTranscriptResponseEtag(response.headers);
        if (etag) conditionalTranscriptPageCache.set(cacheKey, { etag, result });
        else conditionalTranscriptPageCache.delete(cacheKey);
      }
      return result;
    }
    const page = sessionMessagesPageAnswer.safeParse(response.data);
    if (!page.success || typeof page.data.hasMore !== 'boolean') throw createSessionTranscriptStoredContentUnavailableError();
    const nextBeforeSeq = page.data.nextBeforeSeq ?? null;
    const nextAfterSeq = page.data.nextAfterSeq ?? null;
    if (params.messageId !== undefined && (page.data.messages.length > 1
      || page.data.messages.some(row => row.id !== params.messageId)
      || page.data.hasMore || nextBeforeSeq !== null || nextAfterSeq !== null)) {
      throw createSessionTranscriptStoredContentUnavailableError();
    }
    // Ordinary released pages prove completeness explicitly. Unlike the separate
    // external-shareable projection, they cannot carry a blocked continuation.
    if (page.data.hasMore && (page.data.messages.length === 0 || (afterSeq !== undefined
      ? nextAfterSeq === null || nextAfterSeq <= afterSeq
      : nextBeforeSeq === null || (beforeSeq !== undefined && nextBeforeSeq >= beforeSeq)))) {
      throw createSessionTranscriptStoredContentUnavailableError();
    }
    if (page.data.hasMore) {
      const boundarySeq = afterSeq !== undefined
        ? Math.max(...page.data.messages.map(row => row.seq))
        : Math.min(...page.data.messages.map(row => row.seq));
      if ((afterSeq !== undefined ? nextAfterSeq : nextBeforeSeq) !== boundarySeq) {
        throw createSessionTranscriptStoredContentUnavailableError();
      }
    }
    const result: FetchEncryptedTranscriptMessagesPageResult = {
      messages: page.data.messages,
      ...(page.data.activity ? { activity: page.data.activity } : {}),
      hasMore: page.data.hasMore,
      nextBeforeSeq,
      nextAfterSeq,
    };
    if (cacheKey) {
      const etag = readTranscriptResponseEtag(response.headers);
      if (etag) conditionalTranscriptPageCache.set(cacheKey, { etag, result });
      else conditionalTranscriptPageCache.delete(cacheKey);
    }
    return result;
  });
}

export async function fetchEncryptedTranscriptMessages(params: Readonly<{
  token: string;
  sessionId: string;
  limit: number;
  beforeSeq?: number;
  scope?: 'main' | 'sidechain' | 'all';
  sidechainId?: string | null;
  role?: 'user' | 'agent' | 'event' | 'unknown';
  roles?: readonly ('user' | 'agent' | 'event' | 'unknown')[];
}>): Promise<RawTranscriptRow[]> {
  return (await fetchEncryptedTranscriptMessagesPage(params)).messages as RawTranscriptRow[];
}
