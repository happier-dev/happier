import { createHash } from 'node:crypto';
import { hashOrderedChatRecordPrefix, pageOrderedChatRecords, readAfterOrderedChatRecords, verifyOrderedChatRecordPrefix } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type {
  AgentExternalSessionCandidate,
  AgentExternalSessionTranscriptItem,
  AgentExternalSessionsInvocation,
  AgentExternalSessionsListCandidatesRequest,
  AgentExternalSessionsListCandidatesResult,
  AgentExternalSessionsPageTranscriptRequest,
  AgentExternalSessionsReadAfterTranscriptRequest,
  AgentExternalSessionsReadAfterTranscriptResult,
  AgentExternalSessionsResolveLinkIdentityRequest,
  AgentExternalSessionsResolvedIdentity,
  AgentExternalSessionsResult,
  AgentExternalSessionsTranscriptPage,
} from '@happier-dev/plugin-sdk/sessions/external';
import {
  createAgentExternalSessionsProducerOverflowFailure,
  createExternalSessionCandidateMetadataMatcher,
  isAgentExternalSessionsResultWithinByteBudget,
} from '@happier-dev/plugin-sdk/sessions/external';
import { isRecord } from '@happier-dev/plugin-sdk';
import { toManagedServiceResponse } from '@happier-dev/plugin-sdk/managed-services';

import { cursorCloudAgentPath } from './cloudApi.js';

const ok = <T>(value: T): AgentExternalSessionsResult<T> => ({ ok: true, value });
const invalidFormat = () => ({ ok: false, code: 'format_unsupported' } as const);
const transcriptOverflow = 'Cursor Cloud transcript record exceeds the caller result budget.';

async function readJson(
  request: AgentExternalSessionsInvocation,
  pathAndQuery: string,
): Promise<AgentExternalSessionsResult<unknown>> {
  const response = await request.managedEndpointRead({ pathAndQuery });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 404) return { ok: false, code: 'candidate_not_found' };
    if (response.status === 401 || response.status === 403) return { ok: false, code: 'not_authorized' };
    return {
      ok: false, code: 'agent_unavailable',
      retryable: response.status === 429 || response.status >= 500,
    };
  }
  try {
    return ok(await toManagedServiceResponse(response).json());
  } catch (error) {
    request.signal.throwIfAborted();
    if (error instanceof SyntaxError) return invalidFormat();
    throw error;
  }
}

function readCandidate(raw: unknown): AgentExternalSessionCandidate | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.createdAt !== 'string'
      || typeof raw.updatedAt !== 'string') return null;
  const createdAtMs = Date.parse(raw.createdAt);
  const updatedAtMs = Date.parse(raw.updatedAt);
  if (!Number.isSafeInteger(createdAtMs) || !Number.isSafeInteger(updatedAtMs)) return null;
  return { remoteSessionId: raw.id, createdAtMs, updatedAtMs, ...(typeof raw.name === 'string' && raw.name ? { title: raw.name } : {}) };
}

export async function listCursorCloudCandidates(
  request: AgentExternalSessionsListCandidatesRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsListCandidatesResult>> {
  if (request.searchTarget === 'content') return ok({ candidates: [], nextCursor: null, contentCoverage: 'unsupported' });
  // The documented v1 inventory accepts 1–100 per page and an opaque continuation.
  const query = new URLSearchParams({ limit: String(Math.min(request.maxItems, 100)) });
  if (request.cursor) query.set('cursor', request.cursor);
  const result = await readJson(request, '/v1/agents?' + query);
  if (!result.ok) return result;
  const raw = result.value;
  if (!isRecord(raw) || !Array.isArray(raw.items) || (raw.nextCursor !== undefined && typeof raw.nextCursor !== 'string')) return invalidFormat();
  const matchesMetadata = createExternalSessionCandidateMetadataMatcher(request.searchTerm ?? '', 'locale');
  const candidates: AgentExternalSessionCandidate[] = [];
  for (const row of raw.items) {
    const candidate = readCandidate(row);
    if (!candidate) return invalidFormat();
    if (matchesMetadata(candidate.remoteSessionId, candidate.title)) candidates.push(candidate);
  }
  const nextCursor = raw.nextCursor || null;
  const value = { candidates, nextCursor, ...(request.searchTerm && nextCursor ? { searchIncomplete: true } : {}) };
  return isAgentExternalSessionsResultWithinByteBudget({ ok: true, value }, request.maxSerializedBytes)
    ? ok(value) : createAgentExternalSessionsProducerOverflowFailure('Cursor Cloud inventory exceeds the caller result budget.');
}

export async function resolveCursorCloudIdentity(
  request: AgentExternalSessionsResolveLinkIdentityRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsResolvedIdentity>> {
  const result = await readJson(request, cursorCloudAgentPath(request.remoteSessionId));
  if (!result.ok) return result;
  if (readCandidate(result.value)?.remoteSessionId !== request.remoteSessionId) return invalidFormat();
  return ok({ source: request.source, remoteSessionId: request.remoteSessionId, linkData: {} });
}

async function readConversation(
  request: AgentExternalSessionsPageTranscriptRequest | AgentExternalSessionsReadAfterTranscriptRequest,
): Promise<AgentExternalSessionsResult<readonly AgentExternalSessionTranscriptItem[]>> {
  // v1 run results only contain their final result. v0 is the public full conversation view.
  const result = await readJson(request, '/v0/agents/' + encodeURIComponent(request.remoteSessionId) + '/conversation');
  if (!result.ok) return result;
  const raw = result.value;
  if (!isRecord(raw) || raw.id !== request.remoteSessionId || !Array.isArray(raw.messages)) return invalidFormat();
  const items: AgentExternalSessionTranscriptItem[] = [];
  for (const message of raw.messages) {
    if (!isRecord(message) || typeof message.id !== 'string' || typeof message.text !== 'string') return invalidFormat();
    if (message.type === 'user_message') {
      items.push({ id: message.id, messageRole: 'user', raw: { role: 'user', content: { type: 'text', text: message.text } } });
    } else if (message.type === 'assistant_message') {
      items.push({ id: message.id, messageRole: 'agent', raw: { role: 'agent', content: {
        type: 'acp', agentId: 'cursor', data: { type: 'message', message: message.text },
      } } });
    } else {
      return invalidFormat();
    }
  }
  return ok(items);
}

// The host qualifies this frontier by source, occurrence and remote Session.
const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('base64url');

function readFrontier(raw: string | undefined) {
  if (raw === undefined) return null;
  const match = /^cursor-cloud-v1:(\d+):([a-zA-Z0-9_-]{43})$/u.exec(raw);
  if (!match) return null;
  const position = Number(match[1]);
  return Number.isSafeInteger(position) ? { position, prefix: match[2]! } : null;
}

function captureConversation(items: readonly AgentExternalSessionTranscriptItem[]) {
  const recordWitnesses = items.map(item => hash(JSON.stringify(item)));
  return {
    recordWitnesses,
    cursor: (position: number) => `cursor-cloud-v1:${position}:${hashOrderedChatRecordPrefix(recordWitnesses, position)}`,
    readMessage: (index: number) => ({ items: [items[index]!], partial: false }),
  };
}

export async function pageCursorCloudTranscript(
  request: AgentExternalSessionsPageTranscriptRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsTranscriptPage>> {
  const previous = readFrontier(request.cursor);
  if (request.cursor !== undefined && !previous) return { ok: false, code: 'invalid_request' };
  const result = await readConversation(request);
  if (!result.ok) return result;
  const snapshot = captureConversation(result.value);
  if (previous && !verifyOrderedChatRecordPrefix(snapshot.recordWitnesses, previous)) return { ok: false, code: 'source_invalid' };
  return pageOrderedChatRecords({
    request, position: previous?.position, total: result.value.length,
    cursor: snapshot.cursor, readMessage: snapshot.readMessage,
    overflowMessage: transcriptOverflow,
  });
}

export async function readAfterCursorCloudTranscript(
  request: AgentExternalSessionsReadAfterTranscriptRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAfterTranscriptResult>> {
  const previous = readFrontier(request.cursor);
  if (!previous) return ok({ outcome: 'gap_or_cursor_expired' });
  const result = await readConversation(request);
  if (!result.ok) return result.code === 'candidate_not_found' ? ok({ outcome: 'source_unavailable' }) : result;
  const snapshot = captureConversation(result.value);
  if (!verifyOrderedChatRecordPrefix(snapshot.recordWitnesses, previous)) return ok({ outcome: 'source_replaced' });
  return readAfterOrderedChatRecords({
    request, position: previous.position, total: result.value.length, boundary: request.remoteSessionId,
    cursor: snapshot.cursor, readMessage: snapshot.readMessage,
    overflowMessage: transcriptOverflow,
  });
}
