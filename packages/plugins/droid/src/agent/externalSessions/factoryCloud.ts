import { isRecord } from '@happier-dev/plugin-sdk';
import { toManagedServiceResponse } from '@happier-dev/plugin-sdk/managed-services';
import {
  createAgentExternalSessionsProducerOverflowFailure,
  createExternalSessionCandidateMetadataMatcher,
  isAgentExternalSessionsResultWithinByteBudget,
  type AgentExternalSessionCandidate,
  type AgentExternalSessionsInvocation,
  type AgentExternalSessionsListCandidatesRequest,
  type AgentExternalSessionsListCandidatesResult,
  type AgentExternalSessionsResolveLinkIdentityRequest,
  type AgentExternalSessionsResolvedIdentity,
  type AgentExternalSessionsResult,
} from '@happier-dev/plugin-sdk/sessions/external';

export const FACTORY_CLOUD_SOURCE_KIND = 'droidFactoryCloud';

const invalidFormat = () => ({ ok: false, code: 'format_unsupported' } as const);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

async function readSessionJson(
  request: AgentExternalSessionsInvocation,
  pathAndQuery: string,
): Promise<AgentExternalSessionsResult<unknown>> {
  request.signal.throwIfAborted();
  const response = await request.managedEndpointRead({ pathAndQuery });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401 || response.status === 403) return { ok: false, code: 'not_authorized' };
    if (response.status === 404) return { ok: false, code: 'candidate_not_found' };
    return { ok: false, code: 'agent_unavailable', retryable: response.status === 429 || response.status >= 500 };
  }
  try {
    return { ok: true, value: await toManagedServiceResponse(response).json() };
  } catch (error) {
    request.signal.throwIfAborted();
    if (error instanceof SyntaxError) return invalidFormat();
    throw error;
  }
}

function readCandidate(raw: unknown): AgentExternalSessionCandidate | null {
  if (!isRecord(raw) || typeof raw.sessionId !== 'string' || !raw.sessionId ||
      !isCount(raw.createdAt) || !isCount(raw.updatedAt) || !isCount(raw.messageCount)) return null;
  const parentId = typeof raw.parent_session_id === 'string' ? raw.parent_session_id : undefined;
  return {
    remoteSessionId: raw.sessionId,
    createdAtMs: raw.createdAt,
    updatedAtMs: raw.updatedAt,
    messageCount: raw.messageCount,
    ...(typeof raw.title === 'string' && raw.title ? { title: raw.title } : {}),
    ...(parentId ? { thread: { kind: 'subagent', parentRemoteSessionId: parentId } } : {}),
  };
}

export async function listFactoryCloudCandidates(
  request: AgentExternalSessionsListCandidatesRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsListCandidatesResult>> {
  if (request.searchTarget === 'content') {
    return { ok: true, value: { candidates: [], nextCursor: null, contentCoverage: 'unsupported' } };
  }
  // Factory v0 accepts 1–100 rows and may continue after an empty page.
  const limit = Math.min(request.maxItems, 100);
  const query = new URLSearchParams({ limit: String(limit) });
  if (request.cursor) query.set('cursor', request.cursor);
  if (typeof request.source.computerId === 'string') query.set('computerId', request.source.computerId);
  const result = await readSessionJson(request, '/api/v0/sessions?' + query);
  if (!result.ok) return result;
  const page = result.value;
  if (!isRecord(page) || !Array.isArray(page.sessions) || page.sessions.length > limit
      || !isRecord(page.pagination) || typeof page.pagination.hasMore !== 'boolean') return invalidFormat();
  const nextCursor = page.pagination.nextCursor;
  if (page.pagination.hasMore ? typeof nextCursor !== 'string' || !nextCursor : nextCursor !== null) {
    return invalidFormat();
  }
  const matchesMetadata = createExternalSessionCandidateMetadataMatcher(request.searchTerm ?? '', 'locale');
  const candidates = new Map<string, AgentExternalSessionCandidate>();
  for (const raw of page.sessions) {
    const candidate = readCandidate(raw);
    if (!candidate) return invalidFormat();
    if ((request.includeThreads || !candidate.thread) && matchesMetadata(candidate.remoteSessionId, candidate.title)) {
      candidates.set(candidate.remoteSessionId, candidate);
    }
  }
  const value = {
    candidates: [...candidates.values()],
    nextCursor: typeof nextCursor === 'string' ? nextCursor : null,
    ...(request.searchTerm && nextCursor ? { searchIncomplete: true } : {}),
  };
  return isAgentExternalSessionsResultWithinByteBudget({ ok: true, value }, request.maxSerializedBytes)
    ? { ok: true, value }
    : createAgentExternalSessionsProducerOverflowFailure('Factory inventory exceeds the caller result budget.');
}

export async function resolveFactoryCloudIdentity(
  request: AgentExternalSessionsResolveLinkIdentityRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsResolvedIdentity>> {
  const id = request.remoteSessionId;
  if (id === '.' || id === '..') return { ok: false, code: 'invalid_request' };
  const query = typeof request.source.computerId === 'string'
    ? '?' + new URLSearchParams({ computerId: request.source.computerId })
    : '';
  const result = await readSessionJson(request, '/api/v0/sessions/' + encodeURIComponent(id) + query);
  if (!result.ok) return result;
  if (readCandidate(result.value)?.remoteSessionId !== id) return invalidFormat();
  return { ok: true, value: { source: request.source, remoteSessionId: id, linkData: {} } };
}
