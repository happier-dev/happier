import { isRecord } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { toManagedServiceResponse } from '@happier-dev/plugin-sdk/managed-services';
import {
  createAgentExternalSessionsProducerOverflowFailure,
  createExternalSessionCandidateMetadataMatcher,
  isAgentExternalSessionsResultWithinByteBudget,
  type AgentExternalSessionCandidate,
  type AgentExternalSessionTranscriptItem,
  type AgentExternalSessionsInvocation,
  type AgentExternalSessionsListCandidatesRequest,
  type AgentExternalSessionsListCandidatesResult,
  type AgentExternalSessionsPageTranscriptRequest,
  type AgentExternalSessionsReadAfterTranscriptRequest,
  type AgentExternalSessionsReadAfterTranscriptResult,
  type AgentExternalSessionsResolveLinkIdentityRequest,
  type AgentExternalSessionsResolvedIdentity,
  type AgentExternalSessionsResult,
  type AgentExternalSessionsTranscriptPage,
} from '@happier-dev/plugin-sdk/sessions/external';

import { devinRestSessionPath, devinRestSessionsPath, readDevinRestMessagePage, readDevinRestSessionIdentity } from '../cloud/rest.js';
import { DEVIN_CLOUD_ORGANIZATION_ID_PATTERN } from '../cloud/selection.js';

export const DEVIN_CLOUD_SOURCE_KIND = 'devinCloud';

const invalidFormat = () => ({ ok: false, code: 'format_unsupported' } as const);

function validPathSegment(value: string): boolean {
  return value.length > 0 && value !== '.' && value !== '..';
}

function bounded<T>(value: T, maxSerializedBytes: number | undefined): AgentExternalSessionsResult<T> {
  const result = { ok: true, value } as const;
  return isAgentExternalSessionsResultWithinByteBudget(result, maxSerializedBytes)
    ? result : createAgentExternalSessionsProducerOverflowFailure('Devin response exceeds the caller result budget.');
}

async function readCloudJson(
  request: AgentExternalSessionsInvocation,
  path: (organizationId: string) => string,
): Promise<AgentExternalSessionsResult<{ organizationId: string; body: unknown }>> {
  const read = request.managedEndpointRead.fromConnectedAccount;
  if (!read) return { ok: false, code: 'not_authorized' };
  let organizationId: string | undefined;
  const response = await read({
    pathAndQuery(facts) {
      const org = facts?.organizationId;
      if (typeof org !== 'string' || !validPathSegment(org) || !DEVIN_CLOUD_ORGANIZATION_ID_PATTERN.test(org)) {
        throw new PluginError({ code: 'credential_unavailable' });
      }
      organizationId = org;
      return path(org);
    },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401 || response.status === 403) return { ok: false, code: 'not_authorized' };
    if (response.status === 404) return { ok: false, code: 'candidate_not_found' };
    return { ok: false, code: 'agent_unavailable', retryable: response.status === 429 || response.status >= 500 };
  }
  try {
    const body: unknown = await toManagedServiceResponse(response).json();
    return organizationId ? { ok: true, value: { organizationId, body } } : invalidFormat();
  } catch (error) {
    if (error instanceof SyntaxError) return invalidFormat();
    throw error;
  }
}

function readPageQuery(request: Readonly<{ maxItems: number; cursor?: string }>): { limit: number; query: URLSearchParams } | null {
  if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) return null;
  // Devin REST v3 only accepts 1–200 items and an opaque forward cursor.
  const limit = Math.min(request.maxItems, 200);
  const query = new URLSearchParams({ first: String(limit) });
  if (request.cursor) query.set('after', request.cursor);
  return { limit, query };
}

function readCandidate(raw: unknown, organizationId: string): AgentExternalSessionCandidate | null {
  const identity = readDevinRestSessionIdentity(raw, organizationId);
  if (!identity) return null;
  const { row, sessionId } = identity;
  const updatedAtMs = typeof row.updated_at === 'number' ? row.updated_at * 1000 : NaN;
  const createdAtMs = typeof row.created_at === 'number' ? row.created_at * 1000 : NaN;
  if (!Number.isSafeInteger(updatedAtMs) || !Number.isSafeInteger(createdAtMs)) return null;
  const parentId = typeof row.parent_session_id === 'string' && row.parent_session_id;
  return {
    remoteSessionId: sessionId, updatedAtMs, createdAtMs,
    ...(typeof row.title === 'string' && row.title ? { title: row.title } : {}),
    ...(row.is_archived === true ? { archived: true } : {}),
    ...(parentId ? { thread: { kind: 'subagent', parentRemoteSessionId: parentId } } : {}),
  };
}

export async function listDevinCloudCandidates(
  request: AgentExternalSessionsListCandidatesRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsListCandidatesResult>> {
  if (request.searchTarget === 'content') {
    return { ok: true, value: { candidates: [], nextCursor: null, contentCoverage: 'unsupported' } };
  }
  const paging = readPageQuery(request);
  if (!paging) return { ok: false, code: 'invalid_request' };
  const response = await readCloudJson(request, org => devinRestSessionsPath(org) + '?' + paging.query);
  if (!response.ok) return response;
  const { organizationId, body: page } = response.value;
  if (!isRecord(page) || !Array.isArray(page.items) || page.items.length > paging.limit
      || (page.has_next_page !== undefined && typeof page.has_next_page !== 'boolean')) return invalidFormat();
  let nextCursor: string | null = null;
  if (page.has_next_page === true) {
    if (typeof page.end_cursor !== 'string' || !page.end_cursor || page.end_cursor === request.cursor) return invalidFormat();
    nextCursor = page.end_cursor;
  }
  const matchesMetadata = createExternalSessionCandidateMetadataMatcher(request.searchTerm ?? '', 'locale');
  const candidates: AgentExternalSessionCandidate[] = [];
  for (const raw of page.items) {
    const candidate = readCandidate(raw, organizationId);
    if (!candidate) return invalidFormat();
    if ((request.includeThreads || !candidate.thread) && matchesMetadata(candidate.remoteSessionId, candidate.title)) {
      candidates.push(candidate);
    }
  }
  const value = { candidates, nextCursor, ...(request.searchTerm && nextCursor ? { searchIncomplete: true } : {}) };
  return bounded(value, request.maxSerializedBytes);
}

export async function resolveDevinCloudLinkIdentity(
  request: AgentExternalSessionsResolveLinkIdentityRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsResolvedIdentity>> {
  const { source, remoteSessionId } = request;
  if (!validPathSegment(remoteSessionId)) return { ok: false, code: 'invalid_request' };
  const response = await readCloudJson(request, org => devinRestSessionPath(org, remoteSessionId));
  if (!response.ok) return response;
  const { organizationId, body } = response.value;
  if (!readDevinRestSessionIdentity(body, organizationId, remoteSessionId)) return invalidFormat();
  return bounded({ source, remoteSessionId, linkData: {} }, request.maxSerializedBytes);
}

// The Viewer sends its existing unpositioned tail when an empty page has no
// vendor cursor. Prefix the opaque vendor tokens so none collide with it.
const transcriptStart = 'tail';
const transcriptAfterPrefix = 'after:';

function readTranscriptCursor(cursor?: string): string | undefined | null {
  if (cursor === undefined || cursor === transcriptStart) return undefined;
  return cursor.startsWith(transcriptAfterPrefix) && cursor.length > transcriptAfterPrefix.length
    ? cursor.slice(transcriptAfterPrefix.length) : null;
}

async function readTranscript(
  request: AgentExternalSessionsPageTranscriptRequest | AgentExternalSessionsReadAfterTranscriptRequest,
  cursor: string | undefined,
): Promise<AgentExternalSessionsResult<{
  items: readonly AgentExternalSessionTranscriptItem[];
  nextCursor: string | null;
  hasMore: boolean;
}>> {
  if (request.projection === 'terminal') return { ok: false, code: 'unsupported' };
  const paging = readPageQuery({ maxItems: request.maxItems, cursor });
  if (!paging || !validPathSegment(request.remoteSessionId)) return { ok: false, code: 'invalid_request' };
  const response = await readCloudJson(request,
    org => devinRestSessionPath(org, request.remoteSessionId) + '/messages?' + paging.query);
  if (!response.ok) return response;
  let page: ReturnType<typeof readDevinRestMessagePage>;
  try {
    page = readDevinRestMessagePage(response.value.body);
  } catch (error) {
    if (error instanceof PluginError && error.code === 'devin_rest_invalid_response') return invalidFormat();
    throw error;
  }
  if (page.messages.length > paging.limit || (page.hasMore && page.nextCursor === cursor)) return invalidFormat();
  const items = page.messages.map((message): AgentExternalSessionTranscriptItem => {
    const identity = { id: message.eventId, createdAtMs: message.createdAt * 1000 };
    return message.source === 'user'
      ? { ...identity, messageRole: 'user', raw: { role: 'user', content: { type: 'text', text: message.text } } }
      : { ...identity, messageRole: 'agent', raw: { role: 'agent',
        content: { type: 'acp', agentId: 'devin', data: { type: 'message', message: message.text } } } };
  });
  return { ok: true, value: {
    items, hasMore: page.hasMore, nextCursor: page.nextCursor ? transcriptAfterPrefix + page.nextCursor : null,
  } };
}

export async function pageDevinCloudTranscript(
  request: AgentExternalSessionsPageTranscriptRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsTranscriptPage>> {
  if (request.direction !== 'newer') return { ok: false, code: 'unsupported' };
  const cursor = readTranscriptCursor(request.cursor);
  if (cursor === null) return { ok: false, code: 'invalid_request' };
  const result = await readTranscript(request, cursor);
  if (!result.ok) return result;
  const { items, hasMore, nextCursor } = result.value;
  // The host gives the Page and ReadAfter cursors different scopes. Both
  // continue from this page's vendor frontier, even before the final page.
  return bounded({
    items, hasMore, nextCursor: hasMore ? nextCursor : null, tailCursor: nextCursor, truncated: false,
  }, request.maxSerializedBytes);
}

export async function readAfterDevinCloudTranscript(
  request: AgentExternalSessionsReadAfterTranscriptRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAfterTranscriptResult>> {
  const cursor = readTranscriptCursor(request.cursor);
  if (cursor === null) return { ok: true, value: { outcome: 'gap_or_cursor_expired' } };
  const result = await readTranscript(request, cursor);
  if (!result.ok) {
    return result.code === 'candidate_not_found' ? { ok: true, value: { outcome: 'source_unavailable' } } : result;
  }
  const { items, hasMore, nextCursor } = result.value;
  if (items.length === 0 && !hasMore) return { ok: true, value: { outcome: 'already_current' } };
  if (!nextCursor || nextCursor === request.cursor) return invalidFormat();
  return bounded({
    outcome: 'advanced', items, nextCursor, boundary: request.remoteSessionId, hasMore,
  }, request.maxSerializedBytes);
}
