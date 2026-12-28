import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import axios from '@/api/client/credentialAxios';

import { resolveLatestPermissionIntent } from '@happier-dev/agents/permissions';
import { isAgentThreadTextConversationTurnMeta } from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';

import { logger } from '@/ui/logger';
import { resolveServerHttpBaseUrl } from '../client/serverHttpBaseUrl';
import { isAuthenticationError } from '../client/httpStatusError';
import { serializeAxiosErrorForLog } from '../client/serializeAxiosErrorForLog';

import { SessionMessageContentSchema, type PermissionMode, type SessionMessageContent } from '../types';
import { extractSemanticTranscriptItemFromDecryptedPayload } from '@/session/services/transcript/extractSemanticTranscriptItem';
import { openSessionMessageContent, SessionMessageContentError } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchEncryptedTranscriptMessagesPage, MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { loadCommittedTranscriptLocalIdBaseline, type CommittedTranscriptLocalIdBaseline, type ObserveCommittedTranscriptMeta } from '@happier-dev/agent-session-host/committedTranscriptLocalIdBaseline';
import { HOLDER_REPLAY_METADATA_KEY } from './streamedTranscriptWriter/holderReplayCoverage';
import { createReplayedAcpToolIdentity } from '@happier-dev/agent-session-host/acpToolIdentity';
import { readStoredStreamedTranscriptSegment, readStreamedTranscriptSourceMessageId } from '@happier-dev/agent-session-host/streamedTranscriptSourceMessageId';
import { isAsyncSubAgentLaunchToolResult } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import {
  createSessionTranscriptStoredContentUnavailableError,
  resolveSessionTranscriptStoredContentUnavailableError,
  throwIfSessionTranscriptStoredContentUnavailableResponse,
} from './sessionTranscriptStoredContentUnavailable';

export { pageSessionTranscript } from './pageSessionTranscript';
export { readSessionTranscriptAfter } from './readSessionTranscriptAfter';
export { searchSessionTranscript } from './searchSessionTranscript';
export { importSessionTranscript } from './importSessionTranscript';
export {
  DEFAULT_SESSION_TRANSCRIPT_FOLLOW_LEASE_IDLE_TTL_MS,
  createSessionTranscriptFollowLeaseRegistry,
  followSessionTranscript,
  type SessionTranscriptFollowLeaseRegistry,
} from './followSessionTranscript';

type EncryptionVariant = 'legacy' | 'dataKey';

export type CommittedTranscriptIdentitySnapshot = Readonly<{
  complete: boolean;
  rows: readonly Readonly<{ localId: string | null; role: 'user' | 'agent'; provider?: string; meta: Readonly<Record<string, unknown>> | null }>[];
}>;

type SessionTranscriptQueryParams = Readonly<{
  token: string;
  sessionId: string;
}> & (
  | Readonly<{
      encryptionMode: 'plain';
      encryptionKey?: never;
      encryptionVariant?: never;
    }>
  | Readonly<{
      encryptionMode: 'e2ee';
      encryptionKey: Uint8Array;
      encryptionVariant: EncryptionVariant;
    }>
);

function openTranscriptMessage(row: Readonly<{ content?: unknown }>, params: SessionTranscriptQueryParams): unknown {
  return openSessionMessageContent({ content: SessionMessageContentSchema.parse(row.content),
    ...(params.encryptionMode === 'plain' ? { mode: 'plain', ctx: null } as const
      : { mode: 'e2ee', ctx: { encryptionKey: params.encryptionKey, encryptionVariant: params.encryptionVariant } } as const),
  });
}

/** Home's user filter includes legacy rows with no indexed role. Open candidates before trusting their role. */
export async function fetchEarliestCommittedUserMessage(
  params: SessionTranscriptQueryParams & Readonly<{ signal?: AbortSignal }>,
): Promise<Readonly<{ id: string; seq: number; localId: string | null }> | null> {
  let afterSeq = 0;
  for (;;) {
    const page = await fetchEncryptedTranscriptMessagesPage({
      token: params.token, sessionId: params.sessionId, afterSeq, scope: 'main', role: 'user',
      limit: afterSeq === 0 ? 1 : MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE,
      ...(params.signal ? { signal: params.signal } : {}),
    });
    for (const row of page.messages) {
      if (row.sidechainId) continue;
      const payload = openTranscriptMessage(row, params);
      if (payload && typeof payload === 'object' && 'role' in payload && payload.role === 'user') {
        return { id: row.id, seq: row.seq, localId: row.localId || null };
      }
    }
    if (!page.hasMore || page.nextAfterSeq === null || page.nextAfterSeq <= afterSeq) return null;
    afterSeq = page.nextAfterSeq;
  }
}

export async function fetchEarliestCommittedUserMessageLocalId(
  params: Parameters<typeof fetchEarliestCommittedUserMessage>[0],
): Promise<string | null> {
  return (await fetchEarliestCommittedUserMessage(params))?.localId ?? null;
}

function readLaunchCreatedAtMs(payload: object, sourceCreatedAt: number | undefined): number | null {
  const content: unknown = Reflect.get(payload, 'content');
  const data: unknown = content && typeof content === 'object' ? Reflect.get(content, 'data') : null;
  return sourceCreatedAt !== undefined && data && typeof data === 'object' && Reflect.get(data, 'type') === 'tool-result'
    && isAsyncSubAgentLaunchToolResult(Reflect.get(data, 'output')) ? sourceCreatedAt : null;
}

function readReplayedToolLocalId(payload: object, sessionId: string, rowSidechainId: string | null | undefined): string | null {
  const content: unknown = Reflect.get(payload, 'content');
  const data: unknown = content && typeof content === 'object' ? Reflect.get(content, 'data') : null;
  if (!data || typeof data !== 'object') return null;
  const type: unknown = Reflect.get(data, 'type');
  const toolCallId: unknown = Reflect.get(data, 'callId');
  if ((type !== 'tool-call' && type !== 'tool-result') || typeof toolCallId !== 'string' || !toolCallId.trim()) return null;
  const replayed = createReplayedAcpToolIdentity({ sessionId, toolCallId, sidechainId: rowSidechainId?.trim() ? rowSidechainId : null });
  return type === 'tool-call' ? replayed.callLocalId : replayed.resultLocalId;
}

function readOpenHolderReplayStream(payload: object, row: Readonly<{
  localId?: string | null;
  sidechainId?: string | null;
  sourceCreatedAt?: number;
}>) {
  const meta: unknown = Reflect.get(payload, 'meta');
  if (row.sidechainId || !row.localId || row.sourceCreatedAt === undefined || !meta || typeof meta !== 'object'
    || Reflect.get(meta, 'runtimeTurnId') !== null || !Reflect.has(meta, HOLDER_REPLAY_METADATA_KEY)) return undefined;
  const segment = readStoredStreamedTranscriptSegment(meta);
  if (segment?.segmentKind !== 'assistant' || segment.segmentState !== 'streaming'
    || segment.segmentLocalId !== row.localId) return undefined;
  const content: unknown = Reflect.get(payload, 'content');
  if (Reflect.get(payload, 'role') !== 'agent' || !content || typeof content !== 'object' || Reflect.get(content, 'type') !== 'acp') return undefined;
  const data: unknown = Reflect.get(content, 'data');
  if (!data || typeof data !== 'object' || Reflect.get(data, 'type') !== 'message') return undefined;
  const text: unknown = Reflect.get(data, 'message');
  if (typeof text !== 'string') return undefined;
  return { localId: row.localId, startedAtMs: row.sourceCreatedAt, text, textGeneration: segment.textGeneration ?? 0 };
}

/** Source identity lives inside the Session's mode-protected message metadata. */
export async function fetchCommittedTranscriptLocalIdBaseline(
  params: SessionTranscriptQueryParams & Readonly<{
    signal?: AbortSignal;
    deadlineAtMs?: number;
    localIds?: Set<string>;
    observeCommittedMeta?: ObserveCommittedTranscriptMeta;
  }>,
): Promise<CommittedTranscriptLocalIdBaseline> {
  return await loadCommittedTranscriptLocalIdBaseline({
    ...(params.localIds ? { localIds: params.localIds } : {}),
    ...(params.observeCommittedMeta ? { observeCommittedMeta: params.observeCommittedMeta } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.deadlineAtMs === undefined ? {} : { deadlineAtMs: params.deadlineAtMs }),
    fetchPage: async (input) => {
      const page = await fetchEncryptedTranscriptMessagesPage({ ...input,
        // Identity custody includes hidden consumed-source markers (role unknown),
        // not only displayable conversation rows.
        token: params.token, sessionId: params.sessionId, scope: 'all',
      });
      return { ...page, messages: page.messages.map((row) => {
        const payload = openTranscriptMessage(row, params);
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw createSessionTranscriptStoredContentUnavailableError();
        }
        const replayLocalId = readReplayedToolLocalId(payload, params.sessionId, row.sidechainId);
        const launchCreatedAtMs = readLaunchCreatedAtMs(payload, row.sourceCreatedAt);
        const openStream = params.observeCommittedMeta ? readOpenHolderReplayStream(payload, row) : undefined;
        return { localId: row.localId, seq: row.seq, meta: Reflect.get(payload, 'meta'),
          ...(openStream ? { openStream } : {}),
          ...(replayLocalId ? { replayLocalId } : {}),
          ...(launchCreatedAtMs === null ? {} : { launchCreatedAtMs }) };
      }) };
    },
  });
}

/** Full committed conversation identity baseline, using the ordinary paged and encrypted reader. */
export async function fetchCommittedTranscriptIdentitySnapshot(
  params: SessionTranscriptQueryParams & Readonly<{ signal?: AbortSignal }>,
): Promise<CommittedTranscriptIdentitySnapshot> {
  const rows: CommittedTranscriptIdentitySnapshot['rows'][number][] = [];
  let beforeSeq: number | undefined;
  let complete = true;
  for (;;) {
    const page = await fetchEncryptedTranscriptMessagesPage({
      token: params.token, sessionId: params.sessionId, limit: 500, scope: 'main', roles: ['user', 'agent'],
      ...(beforeSeq === undefined ? {} : { beforeSeq }), ...(params.signal ? { signal: params.signal } : {}),
    });
    for (const row of page.messages) {
      if (row.sidechainId) continue;
      const decrypted = openTranscriptMessage(row, params);
      if (!decrypted || typeof decrypted !== 'object' || Array.isArray(decrypted)) { complete = false; continue; }
      const semantic = extractSemanticTranscriptItemFromDecryptedPayload({ decrypted, row, index: rows.length,
        options: { mode: 'transcript', transcriptRoles: ['user', 'assistant'], maxTextChars: null },
      }).item;
      if (!semantic || (semantic.role !== 'user' && semantic.role !== 'assistant')) continue;
      const payload = decrypted as Record<string, unknown>;
      const meta = payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)
        ? payload.meta as Record<string, unknown> : null;
      rows.push({ localId: readStreamedTranscriptSourceMessageId(row.localId, meta)
          ?? (typeof row.localId === 'string' && row.localId.length > 0 ? row.localId : null),
        role: semantic.role === 'user' ? 'user' : 'agent', ...(semantic.provider ? { provider: semantic.provider } : {}), meta });
    }
    if (!page.hasMore) return { complete, rows };
    if (page.nextBeforeSeq === null || (beforeSeq !== undefined && page.nextBeforeSeq >= beforeSeq) || page.messages.length === 0) {
      return { complete: false, rows };
    }
    beforeSeq = page.nextBeforeSeq;
  }
}

function normalizeTake(value: number | undefined, max: number): number {
  if (typeof value !== 'number' || value <= 0) return max;
  return Math.min(value, max);
}

function logTranscriptQueryFailure(message: string, error: unknown): void {
  logger.debug(message, { error: serializeAxiosErrorForLog(error) });
}

type AvailableTranscriptRow = Readonly<{
  row: Record<string, unknown>;
  content: SessionMessageContent;
}>;

function requireAvailableTranscriptRows(raw: unknown): AvailableTranscriptRow[] {
  if (!Array.isArray(raw)) {
    throw createSessionTranscriptStoredContentUnavailableError();
  }
  const available: AvailableTranscriptRow[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw createSessionTranscriptStoredContentUnavailableError();
    }
    const record = row as Record<string, unknown>;
    const content = SessionMessageContentSchema.safeParse(record.content);
    if (!content.success) throw createSessionTranscriptStoredContentUnavailableError();
    available.push({ row: record, content: content.data });
  }
  return available;
}

function rethrowUnavailableTranscriptQueryError(error: unknown): void {
  if (error instanceof SessionMessageContentError) {
    throw createSessionTranscriptStoredContentUnavailableError();
  }
  const unavailable = resolveSessionTranscriptStoredContentUnavailableError(error);
  if (unavailable) throw unavailable;
}


export async function fetchRecentTranscriptTextItemsForAcpImportFromServer(
  params: SessionTranscriptQueryParams & { take?: number },
): Promise<Array<{ role: 'user' | 'agent'; text: string }>> {
  const take = normalizeTake(params.take, 150);
  const serverUrl = resolveServerHttpBaseUrl();

  try {
    const response = await axios.get(`${serverUrl}/v1/sessions/${params.sessionId}/messages`, {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        Authorization: `Bearer ${params.token}`,
        'Content-Type': 'application/json',
      },
      params: { limit: take, roles: 'user,agent' },
      timeout: 10_000,
    });
    throwIfSessionTranscriptStoredContentUnavailableResponse(response.status, response.data);

    const data = response?.data as unknown;
    const raw = data && typeof data === 'object' ? (data as Record<string, unknown>).messages : null;
    const rows = requireAvailableTranscriptRows(raw);

    const items: Array<{ role: 'user' | 'agent'; text: string }> = [];

    for (let index = 0; index < rows.length && items.length < take; index += 1) {
      const msg = rows[index].row;
      const decrypted = openSessionMessageContent({
        content: rows[index].content,
        ...(params.encryptionMode === 'plain'
          ? { mode: 'plain', ctx: null } as const
          : { mode: 'e2ee', ctx: { encryptionKey: params.encryptionKey, encryptionVariant: params.encryptionVariant } } as const),
      });
      const extracted = extractSemanticTranscriptItemFromDecryptedPayload({
        decrypted,
        row: msg,
        index,
        options: {
          mode: 'transcript',
          transcriptRoles: ['user', 'assistant'],
          maxTextChars: null,
        },
      }).item;
      if (!extracted?.text || (extracted.role !== 'user' && extracted.role !== 'assistant')) continue;
      if (!isAgentThreadTextConversationTurnMeta({
        happier: {
          conversationTurnOriginV1: extracted.origin,
        },
      })) continue;
      items.push({
        role: extracted.role === 'user' ? 'user' : 'agent',
        text: extracted.text,
      });
    }

    // Home returns descending sequence order.
    return items.reverse();
  } catch (error) {
    if (isAuthenticationError(error)) throw error;
    rethrowUnavailableTranscriptQueryError(error);
    logTranscriptQueryFailure('[API] Failed to fetch transcript messages for ACP import', error);
    throw error;
  }
}

export async function fetchLatestUserPermissionIntentFromEncryptedTranscript(
  params: SessionTranscriptQueryParams & { take?: number },
): Promise<{ intent: PermissionMode; updatedAt: number } | null> {
  const take = normalizeTake(params.take, 200);
  const serverUrl = resolveServerHttpBaseUrl();

  try {
    const response = await axios.get(`${serverUrl}/v1/sessions/${params.sessionId}/messages`, {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        Authorization: `Bearer ${params.token}`,
        'Content-Type': 'application/json',
      },
      params: { limit: take, role: 'user' },
      timeout: 10_000,
    });
    throwIfSessionTranscriptStoredContentUnavailableResponse(response.status, response.data);

    const data = response?.data as unknown;
    const raw = data && typeof data === 'object' ? (data as Record<string, unknown>).messages : null;
    const rows = requireAvailableTranscriptRows(raw);

    const sliced = rows.slice(0, take);
    const candidates: Array<{ rawMode: unknown; updatedAt: unknown }> = [];

    for (const { row: msg, content } of sliced) {
      const decrypted = openSessionMessageContent({
        content,
        ...(params.encryptionMode === 'plain'
          ? { mode: 'plain', ctx: null } as const
          : { mode: 'e2ee', ctx: { encryptionKey: params.encryptionKey, encryptionVariant: params.encryptionVariant } } as const),
      });
      const createdAt = typeof msg?.createdAt === 'number' ? msg.createdAt : null;
      if (createdAt === null) continue;
      const decryptedObj = decrypted && typeof decrypted === 'object' ? (decrypted as Record<string, unknown>) : null;
      if (decryptedObj?.role !== 'user') continue;
      const body = decryptedObj.content;
      const bodyObj = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
      if (bodyObj?.type !== 'text' || typeof bodyObj.text !== 'string' || bodyObj.text.trim().length === 0) continue;

      const meta = decryptedObj?.meta;
      const rawMode = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).permissionMode : null;
      if (typeof rawMode !== 'string' || rawMode.trim().length === 0) continue;

      candidates.push({ rawMode, updatedAt: createdAt });
    }

    const resolved = resolveLatestPermissionIntent(candidates);
    if (!resolved) return null;
    return { intent: resolved.intent as PermissionMode, updatedAt: resolved.updatedAt };
  } catch (error) {
    if (isAuthenticationError(error)) throw error;
    rethrowUnavailableTranscriptQueryError(error);
    logTranscriptQueryFailure('[API] Failed to fetch transcript messages for permission intent resolution', error);
    return null;
  }
}

export async function hasCommittedUserMessageAfterMs(params: Readonly<{
  token: string;
  sessionId: string;
  failureAtMs: number;
  take?: number;
}>): Promise<boolean> {
  const take = normalizeTake(params.take, 25);
  const failureAtMs = Number.isFinite(params.failureAtMs)
    ? Math.max(0, Math.trunc(params.failureAtMs))
    : 0;
  const serverUrl = resolveServerHttpBaseUrl();

  try {
    const response = await axios.get(`${serverUrl}/v1/sessions/${params.sessionId}/messages`, {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        Authorization: `Bearer ${params.token}`,
        'Content-Type': 'application/json',
      },
      params: { limit: take, role: 'user' },
      timeout: 10_000,
    });
    throwIfSessionTranscriptStoredContentUnavailableResponse(response.status, response.data);

    const data = response?.data as unknown;
    const raw = data && typeof data === 'object' ? (data as Record<string, unknown>).messages : null;
    const rows = requireAvailableTranscriptRows(raw);

    return rows.some(({ row: msg }) => {
      const createdAt = typeof msg?.createdAt === 'number' && Number.isFinite(msg.createdAt)
        ? Math.trunc(msg.createdAt)
        : null;
      return createdAt !== null && createdAt > failureAtMs;
    });
  } catch (error) {
    if (isAuthenticationError(error)) throw error;
    rethrowUnavailableTranscriptQueryError(error);
    logTranscriptQueryFailure('[API] Failed to fetch transcript messages for continuation recovery suppression', error);
    throw error;
  }
}
