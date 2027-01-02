import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { buildChangesReadRequest, ChangeEntrySchema, ChangesResponseSchema, CurrentCursorResponseSchema, CursorGoneErrorSchema, readAuthoritativeSessionDeletionChangeV1 } from '@happier-dev/protocol/changes';
import type { ChangeEntry, ChangeKind, ChangesResponse, CursorGoneError } from '@happier-dev/protocol/changes';
import axios from '@/api/client/credentialAxios';
import { createAuthenticationHttpStatusError, createHttpStatusError, isAuthenticationStatus } from './client/httpStatusError';
import { carryServerRetryAfter } from './client/classifyServerEndpointError';
import { resolveServerHttpBaseUrl } from './client/serverHttpBaseUrl';

const changesResponseReader = answerReader(ChangesResponseSchema);
const cursorGoneAnswer = answerReader(CursorGoneErrorSchema);

export {
  ChangeEntrySchema,
  ChangesResponseSchema,
  CursorGoneErrorSchema,
  type ChangeEntry,
  type ChangesResponse,
  type CursorGoneError,
};

export const DEFAULT_ACCOUNT_CHANGES_PAGE_LIMIT = 200;

export async function fetchChangesAccountId(opts: {
  token: string;
  serverHttpBaseUrl?: string;
  signal?: AbortSignal;
}): Promise<string> {
  const serverUrl = (opts.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, '');
  const response = await axios.get(`${serverUrl}/v1/account/profile`, {
    params: { projection: 'self' },
    headers: {
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      Authorization: `Bearer ${opts.token}`,
      'Content-Type': 'application/json',
    },
    timeout: 15_000,
    ...(opts.signal ? { signal: opts.signal } : {}),
    validateStatus: () => true,
  });

  if (isAuthenticationStatus(response.status)) {
    throw createAuthenticationHttpStatusError(
      response.status,
      `Authentication failed while fetching account profile (${response.status})`,
      response.data,
    );
  }

  if (response.status < 200 || response.status >= 300) {
    throw carryServerRetryAfter(createHttpStatusError(response.status, `Failed to fetch account profile (${response.status})`), response);
  }

  const data = response.data as { id?: unknown };
  const id = data.id;
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error('Invalid /v1/account/profile response');
  }
  return id;
}

/** Whether this Home still has a physical deletion fact in this requester's Account feed. */
export async function hasPhysicalSessionDeletion(opts: Readonly<{
  token: string;
  sessionId: string;
  signal?: AbortSignal;
}>): Promise<boolean> {
  const cursor = await axios.get(`${resolveServerHttpBaseUrl()}/v2/cursor`, {
    headers: {
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      Authorization: `Bearer ${opts.token}`,
    },
    timeout: 15_000,
    ...(opts.signal ? { signal: opts.signal } : {}),
    validateStatus: () => true,
  });
  if (cursor.status !== 200) return false;
  const parsed = answerReader(CurrentCursorResponseSchema).safeParse(cursor.data);
  if (!parsed.success) return false;

  // Home coalesces one row per Account/kind/entity. Starting at the retained
  // floor lets us read that exact row without scanning the Account feed.
  const page = await fetchChanges({ ...opts, after: parsed.data.changesFloor, limit: 1, kinds: ['session'] });
  return page.status === 'ok' && page.response.changes.some(change => {
    const deletion = readAuthoritativeSessionDeletionChangeV1(change);
    return deletion?.sessionId === opts.sessionId && deletion.physicalDeletion === true;
  });
}

export async function fetchChanges(opts: { token: string; after: number; limit?: number; kinds?: readonly ChangeKind[];
  sessionId?: string; sessionAccessSessionId?: string; signal?: AbortSignal }): Promise<{
  status: 'ok';
  response: ChangesResponse;
} | {
  status: 'cursor-gone';
  currentCursor: number;
} | {
  status: 'error';
  error: unknown;
}> {
  const after = Number.isFinite(opts.after) && opts.after >= 0 ? Math.floor(opts.after) : 0;
  const limit = typeof opts.limit === 'number' && opts.limit > 0 ? Math.min(Math.floor(opts.limit), 500) : DEFAULT_ACCOUNT_CHANGES_PAGE_LIMIT;
  const serverUrl = resolveServerHttpBaseUrl();
  const read = buildChangesReadRequest({ after, limit, kinds: opts.kinds,
    sessionId: opts.sessionId, sessionAccessSessionId: opts.sessionAccessSessionId });

  try {
    const response = await axios.get(`${serverUrl}${read.path}`, {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        Authorization: `Bearer ${opts.token}`,
        ...read.headers,
      },
      timeout: 15_000,
      ...(opts.signal ? { signal: opts.signal } : {}),
      validateStatus: () => true,
    });

    if (response.status === 410) {
      const parsed = cursorGoneAnswer.safeParse(response.data);
      if (parsed.success) {
        return { status: 'cursor-gone', currentCursor: parsed.data.currentCursor };
      }
      return { status: 'error', error: parsed.error };
    }

    if (response.status < 200 || response.status >= 300) {
      if (isAuthenticationStatus(response.status)) {
        return {
          status: 'error',
          error: createAuthenticationHttpStatusError(response.status, `Authentication failed while fetching changes (${response.status})`, response.data),
        };
      }
      return { status: 'error', error: carryServerRetryAfter({ status: response.status, body: response.data }, response) };
    }

    const parsed = changesResponseReader.safeParse(response.data);
    if (!parsed.success) {
      return { status: 'error', error: parsed.error };
    }

    return { status: 'ok', response: parsed.data };
  } catch (error) {
    return { status: 'error', error };
  }
}
