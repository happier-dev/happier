import type { RequestOriginDeclaration } from '@happier-dev/protocol/telemetryRequestOrigin';
import { SESSION_LOOKUP_BY_TAGS_TAG_MAX_CODE_UNITS_V2 } from '@happier-dev/protocol/sessions/control/contract';
import { resolveSessionIdPrefixScanMaxPages } from './sessionIdPrefixScanBudget';

import type { StoredCredentials } from '@/persistence';
import type { SessionSnapshotRefreshReason } from '@/api/session/sessionSnapshotRefreshReason';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import {
  fetchSessionById,
  fetchSessionListQueryPage,
  fetchSessionListPage,
  lookupSessionsByTags,
  resolveSessionDetailAccessProjectionVersion,
  type RawSessionRecord,
} from '@/session/transport/http/sessionsHttp';

const SESSION_PREFIX_LOOKUP_ORIGIN = {
  owner: 'session-lookup', purpose: 'resolve-session-id-prefix',
  callSite: 'session/query/resolveSessionId.ts#resolveSessionIdOrPrefix',
} satisfies RequestOriginDeclaration;

export type ResolveSessionIdResult =
  | { ok: true; sessionId: string; rawSession?: RawSessionRecord }
  | { ok: false; code: 'session_not_found' | 'session_id_ambiguous' | 'session_lookup_timeout' | 'unsupported'; candidates?: string[] };

function normalizeIdOrPrefix(value: string): string {
  return value.trim();
}

export function isFullSessionId(value: string): boolean {
  return /^c[a-z0-9]{24}$/.test(value)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export type SessionSelectorListPage = Readonly<{
  sessions: readonly Readonly<{ id: string; tag?: string }>[];
  nextCursor: string | null;
  hasNext: boolean;
}>;

type SessionSelectorPageReader = (input: Readonly<{
  cursor?: string;
  limit: number;
  archivedOnly: boolean;
}>) => Promise<SessionSelectorListPage>;

export async function resolveSessionIdOrPrefixFromSessionList(params: Readonly<{
  idOrPrefix: string;
  listPage: SessionSelectorPageReader;
  signal?: AbortSignal;
}>): Promise<ResolveSessionIdResult> {
  params.signal?.throwIfAborted();
  const input = normalizeIdOrPrefix(params.idOrPrefix);
  if (!input) return { ok: false, code: 'session_not_found' };
  if (isFullSessionId(input)) return { ok: true, sessionId: input };

  return scanSessionSelectorPages(input, params.listPage, params.signal, true);
}

function ambiguousSessionMatches(matches: Set<string>): ResolveSessionIdResult {
  return { ok: false, code: 'session_id_ambiguous', candidates: Array.from(matches).slice(0, 10) };
}

async function scanSessionSelectorPages(
  input: string,
  listPage: SessionSelectorPageReader,
  signal: AbortSignal | undefined,
  matchExactIdAndTag: boolean,
): Promise<ResolveSessionIdResult> {
  const maxPages = resolveSessionIdPrefixScanMaxPages();
  const prefixMatches = new Set<string>();
  const tagMatches = new Set<string>();
  let scanComplete = true;

  for (const archivedOnly of [false, true]) {
    let cursor: string | undefined;
    let hasNext = false;
    for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
      signal?.throwIfAborted();
      const page = await listPage({
        limit: 200,
        archivedOnly,
        ...(cursor ? { cursor } : {}),
      });
      signal?.throwIfAborted();
      for (const session of page.sessions) {
        const id = matchExactIdAndTag ? session.id.trim() : session.id;
        if (!id) continue;
        if (matchExactIdAndTag && id === input) return { ok: true, sessionId: id };
        if (id.startsWith(input)) {
          prefixMatches.add(id);
          if (!matchExactIdAndTag && prefixMatches.size > 1) return ambiguousSessionMatches(prefixMatches);
        }
        if (matchExactIdAndTag && session.tag?.trim() === input) tagMatches.add(id);
      }
      hasNext = page.hasNext;
      if (!hasNext || !page.nextCursor) break;
      cursor = page.nextCursor;
    }
    scanComplete &&= !hasNext;
  }

  if (tagMatches.size === 1) {
    return { ok: true, sessionId: Array.from(tagMatches)[0]! };
  }
  if (tagMatches.size > 1) {
    return ambiguousSessionMatches(tagMatches);
  }
  if (prefixMatches.size === 1) {
    return scanComplete
      ? { ok: true, sessionId: Array.from(prefixMatches)[0]! }
      : { ok: false, code: 'session_lookup_timeout' };
  }
  if (prefixMatches.size === 0) return { ok: false, code: 'session_not_found' };
  return ambiguousSessionMatches(prefixMatches);
}

type ResolveSessionIdParams = Readonly<{
  reason: SessionSnapshotRefreshReason;
  credentials: StoredCredentials;
  idOrPrefix: string;
  /** Host-known exact target, not an interactive tag/prefix selector. */
  exact?: true;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET' | 'POST'; path: string; body?: unknown;
  }>) => Readonly<Record<string, string>> | null;
  signal?: AbortSignal;
  /** Snapshot already bound to this exact Home; absence preserves released detail semantics. */
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
}>;

export function resolveSessionIdOrPrefix(params: ResolveSessionIdParams): Promise<ResolveSessionIdResult> {
  return resolveSessionSelector(params);
}

export function resolveSessionIdForResume(
  params: ResolveSessionIdParams,
  readResumeDetail: typeof fetchSessionById,
): Promise<ResolveSessionIdResult> {
  return resolveSessionSelector(params, readResumeDetail);
}

async function resolveSessionSelector(
  params: ResolveSessionIdParams,
  readResumeDetail?: typeof fetchSessionById,
): Promise<ResolveSessionIdResult> {
  params.signal?.throwIfAborted();
  const input = normalizeIdOrPrefix(params.idOrPrefix);
  if (!input) return { ok: false, code: 'session_not_found' };

  // Resume also gives short exact IDs precedence over tags and prefixes.
  if (params.exact || readResumeDetail || input.length >= 12) {
    const exact = await (readResumeDetail ?? fetchSessionById)({
      reason: params.reason,
      token: params.credentials.token,
      sessionId: input,
      ...(params.resolveAuthorizationHeaders
        ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
        : {}),
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
    });
    if (exact) {
      return { ok: true, sessionId: input, rawSession: exact };
    }
    if (params.exact) return { ok: false, code: 'session_not_found' };
  }

  const indexedTagLookup = input.length <= SESSION_LOOKUP_BY_TAGS_TAG_MAX_CODE_UNITS_V2
    ? await lookupSessionsByTags({
        token: params.credentials.token,
        tags: [input],
        ...(params.resolveAuthorizationHeaders
          ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
          : {}),
        ...(params.signal ? { signal: params.signal } : {}),
      })
    : null;
  if (indexedTagLookup?.state === 'available') {
    const indexedMatches = new Map(
      indexedTagLookup.sessions.map((session) => [session.id, session]),
    );
    if (indexedMatches.size === 1) {
      const rawSession = indexedMatches.values().next().value;
      if (rawSession) {
        // Resume needs the detail projection for runtime placement when opening owner metadata.
        return readResumeDetail
          ? { ok: true, sessionId: rawSession.id }
          : { ok: true, sessionId: rawSession.id, rawSession };
      }
    }
    if (indexedMatches.size > 1) {
      return {
        ok: false,
        code: 'session_id_ambiguous',
        candidates: Array.from(indexedMatches.keys()).slice(0, 10),
      };
    }
  }
  if (indexedTagLookup?.state === 'unavailable') return { ok: false, code: 'unsupported' };

  const useCurrentAccessQuery = resolveSessionDetailAccessProjectionVersion({
    serverFeaturesSnapshot: params.serverFeaturesSnapshot,
  }) === 1;

  const request = {
    requestOrigin: SESSION_PREFIX_LOOKUP_ORIGIN,
    token: params.credentials.token,
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  };

  return scanSessionSelectorPages(input, ({ cursor, limit, archivedOnly }) => useCurrentAccessQuery
    ? fetchSessionListQueryPage({
        ...request,
        query: {
          v: 1,
          storage: archivedOnly ? 'archived' : 'active',
          includeInactive: true,
          scope: 'all_accessible',
          attention: 'any',
          audiences: { include: [], exclude: [] },
          tagIds: { include: [], exclude: [] },
          limit,
          ...(cursor ? { cursor } : {}),
        },
      })
    : fetchSessionListPage({ ...request, cursor, limit, archivedOnly }), params.signal, false);
}
