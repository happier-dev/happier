import { projectSessionAroundRows } from './projectSessionAroundRows';
import { createExternalActionHeaderRefusalError } from '@/api/externalActionHeaderRefusal';
import { SESSION_LIST_PREVIEW_TEXT_LIMIT } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import type { AccountSettings } from '@happier-dev/protocol';

import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { StoredCredentials } from '@/persistence';
import { resolveSessionListContributionRegistry, type SessionListRegistryOptions } from './sessionListContributionRegistry';
import { summarizeSessionRowWithMetadata, type SessionSummary } from '@/cli/output/session/sessionSummary';
import { buildCliSessionRowModel, createCliSessionResumeRowReader, type CliSessionRowModel } from '@/cli/output/session/buildCliSessionRowModel';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import {
  fetchSessionById,
  fetchSessionRecordsBatch,
  fetchSessionsPage,
  fetchSessionsQueryPage,
  readSessionListAttentionContinuation,
  type RawSessionRecord,
  type SessionListAttentionContinuationV1,
} from '@/session/transport/http/sessionsHttp';
import { getSessionTranscriptWithContext } from './getSessionTranscript';
import type { SemanticTranscriptItem } from './transcript/semanticTranscriptItem';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { projectCliSessionAwarenessFromPresentationV1 } from '@/cli/output/session/sessionAwareness';
import { projectCliSessionListFilterFactsFromViewsV1, readCliSessionListOrganizationAssignmentsV1 } from '@/cli/output/session/sessionListFilterFacts';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { buildSessionAwarenessListResultV1, markSessionListQueryResultV1 } from '@happier-dev/protocol/sessions/awareness/action';
import type { SessionAwarenessListResultV1, SessionListQueryV1 } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { matchSessionBotFilterV1, matchSessionProjectScopeV1, matchSessionListStartedByV1, readSessionListStartedByV1, resolveSessionProjectScopeV1, type SessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { FollowRulePreviewCandidateV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRulePreviewV1';
import type { QualifiedProjectKeyV1, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { createSessionProjectKeyResolverV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { openSessionForRead, readSessionPresentationContentFromMaterial, type readSessionMetadataViews, type SessionTransportEncryptionMaterial } from '@/session/transport/encryption/sessionEncryptionContext';
import type { SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionStoredContentCodec';
import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import { decodeCurrentProjectSessionListCursorV1, encodeCurrentProjectSessionListCursorV1 } from '@happier-dev/protocol/sessions/listing/cursor';
import { readSessionProjectKeyProjection } from '@/session/metadata/readSessionProjectKeyProjection';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';



/**
 * Explicit previews are one transcript request per returned Session. `Promise.all` fired all of
 * them at once, so a 200-row page opened 200 concurrent requests against the Home; awareness
 * itself never triggers any of them.
 */
const LIST_SESSION_PREVIEW_CONCURRENCY = 4;

export type ListSessionsLastMessagePreview = Readonly<{
  id: string;
  createdAt: number;
  role: 'user' | 'assistant';
  text: string;
  truncated?: boolean;
}>;

export type ListSessionsJsonSession = SessionSummary & Readonly<{
  agentId: CliSessionRowModel['agentId'];
  vendorResumeEligible: boolean;
  vendorResumeReasonCode?: Extract<CliSessionRowModel['vendorResume'], { eligible: false }>['reasonCode'];
  lastMessagePreview?: ListSessionsLastMessagePreview;
}>;

type ListSessionsResultBase = Readonly<{
  project?: QualifiedProjectKeyV1;
  projectFilterUnavailableCount?: number;
  rows?: readonly CliSessionRowModel[];
  sessions: readonly ListSessionsJsonSession[];
  nextCursor: string | null;
  hasNext: boolean;
  queryVersion?: 1;
  metadataUpgradeRequiredCount?: number;
  botFilterUnavailableCount?: number;
}>;

export type ListSessionsResult = ListSessionsResultBase & (
  | SessionListAttentionContinuationV1
  | Readonly<{ attentionNextCursor?: never; attentionHasNext?: never }>
);

function normalizeResultLimit(limit: number | undefined): number | null {
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return null;
  return Math.floor(limit);
}

/**
 * Raised when a strict query asks a host-admitted one-Session corpus something only
 * the Account listing owner can answer. The caller turns it into the typed
 * `unsupported_action` result; a silently empty page would be a wrong answer.
 */
export class SessionListAdmittedQueryUnsupportedError extends Error {
  readonly arms: readonly string[];

  constructor(arms: readonly string[]) {
    super(`Session query arms unsupported for an admitted Session corpus: ${arms.join(', ')}`);
    this.name = 'SessionListAdmittedQueryUnsupportedError';
    this.arms = arms;
  }
}

function currentProjectListRefusal(code: 'invalid_parameters' | 'session_unavailable'
  | 'session_list_project_missing' | 'session_list_project_unresolved'): Error {
  return createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
}

export type AdmittedSessionListQueryAdmission =
  | Readonly<{ kind: 'match' }>
  | Readonly<{ kind: 'miss' }>
  | Readonly<{ kind: 'unsupported'; arms: readonly string[] }>;

/**
 * The one admission rule for a host-admitted single-Session corpus, shared by the
 * full-credential listing service and the restricted runtime reader so both answer a
 * strict query identically.
 *
 * Storage, archival and liveness are facts the detail row proves by itself. Scope,
 * attention, audience and tag membership are the Home's meaning: re-deriving them
 * here would make a second, diverging query evaluator, so they are reported as
 * unsupported instead.
 */
export function resolveAdmittedSessionListQueryAdmission(
  query: SessionListQueryV1,
  row: Readonly<{ active: boolean; archivedAt?: number | null }>,
): AdmittedSessionListQueryAdmission {
  const arms: string[] = [];
  if (query.underSessionId !== undefined) arms.push('underSessionId');
  if (query.coordinator !== undefined) arms.push('coordinator');
  if (query.scope !== 'all_accessible') arms.push('scope');
  if (query.attention !== 'any') arms.push('attention');
  if (query.audiences.include.length > 0 || query.audiences.exclude.length > 0) arms.push('audiences');
  if (query.tagIds.include.length > 0 || query.tagIds.exclude.length > 0) arms.push('tagIds');
  if (query.folderIds?.length) arms.push('folderIds');
  if (query.projectKeys && (query.projectKeys.include.length || query.projectKeys.exclude.length || query.projectKeys.none)) arms.push('projectKeys');
  if (arms.length > 0) return { kind: 'unsupported', arms };
  // An Account-corpus continuation cannot be replayed as the first (and only) page
  // of this corpus. Treat it as already past that row rather than ignoring it.
  if (query.cursor !== undefined || query.attentionCursor !== undefined) return { kind: 'miss' };
  if (query.storage === 'archived') {
    return row.archivedAt != null ? { kind: 'match' } : { kind: 'miss' };
  }
  if (row.archivedAt != null) return { kind: 'miss' };
  if (query.includeInactive || row.active) return { kind: 'match' };
  // `includeInactive: false` still admits an inactive row the Home's attention
  // predicate keeps, and the detail row cannot prove that.
  return { kind: 'unsupported', arms: ['includeInactive'] };
}

function requireSessionListAttentionContinuation(
  continuation: ReturnType<typeof readSessionListAttentionContinuation>,
): Exclude<ReturnType<typeof readSessionListAttentionContinuation>, null> {
  if (continuation === null) {
    throw new Error('Strict Session query response omitted attention continuation');
  }
  return continuation;
}

function toLastMessagePreview(message: SemanticTranscriptItem | undefined): ListSessionsLastMessagePreview | undefined {
  if (!message || !message.text) return undefined;
  const text = message.text.slice(0, SESSION_LIST_PREVIEW_TEXT_LIMIT);
  return {
    id: message.id,
    createdAt: message.createdAt,
    role: message.role === 'user' ? 'user' : 'assistant',
    text,
    ...(message.text.length > text.length ? { truncated: true } : {}),
  };
}

async function loadLastMessagePreview(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  crypto: SessionStoredContentCryptoContext;
  ownerMetadata: unknown;
  resolveAuthorizationHeaders?: ListSessionsParams['resolveAuthorizationHeaders'];
  signal?: AbortSignal;
}>): Promise<ListSessionsLastMessagePreview | undefined> {
  try {
    const res = await getSessionTranscriptWithContext({
      credentials: params.credentials,
      resolveAuthorizationHeaders: params.resolveAuthorizationHeaders,
      signal: params.signal,
      limit: 1,
      sessionListPreview: true,
      roles: ['user', 'assistant'],
      maxCharsPerMessage: SESSION_LIST_PREVIEW_TEXT_LIMIT,
    }, { sessionId: params.sessionId, ...params.crypto, ownerMetadata: params.ownerMetadata });
    if (!res.ok) return undefined;
    return toLastMessagePreview(res.items[0]);
  } catch {
    params.signal?.throwIfAborted();
    return undefined;
  }
}

/**
 * The host-admitted corpus as one page. Each admitted Session is read through the
 * detail route the principal already holds, so the cost is the size of the admitted
 * corpus rather than the size of the Account's.
 */
async function readAdmittedSessionsPage(params: Readonly<{
  token: string;
  sessionIds: readonly string[];
  query?: SessionListQueryV1;
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
  resolveAuthorizationHeaders?: ListSessionsParams['resolveAuthorizationHeaders'];
  signal?: AbortSignal;
}>): Promise<Readonly<{
  sessions: RawSessionRecord[];
  nextCursor: null;
  hasNext: false;
  // The admitted one-Session corpus has no attention continuation; naming the
  // fields as absent keeps it assignable to the continuation reader.
  attentionNextCursor?: never;
  attentionHasNext?: never;
  metadataUpgradeRequiredCount?: never;
}>> {
  const rawSessions = await Promise.all(params.sessionIds.map((sessionId) => fetchSessionById({
    reason: 'session-query',
    token: params.token,
    sessionId,
    serverFeaturesSnapshot: params.serverFeaturesSnapshot,
    ...(params.resolveAuthorizationHeaders
      ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
      : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  })));
  const query = params.query;
  const sessions: RawSessionRecord[] = [];
  for (const rawSession of rawSessions) {
    if (!rawSession) continue;
    if (!query) {
      sessions.push(rawSession);
      continue;
    }
    const admission = resolveAdmittedSessionListQueryAdmission(query, rawSession);
    if (admission.kind === 'unsupported') {
      throw new SessionListAdmittedQueryUnsupportedError(admission.arms);
    }
    if (admission.kind === 'match') sessions.push(rawSession);
  }
  return { sessions, nextCursor: null, hasNext: false };
}

type ListSessionsParams = SessionListRegistryOptions & Readonly<{
  project?: QualifiedProjectKeyV1;
  currentProject?: Readonly<{ serverId: string; sessionId: string }>;
  workspaceRefs?: readonly WorkspaceRefV1[];
  credentials: StoredCredentials;
  /** Account sign-in already bound to this read, if the transport has its own authorization. */
  contributionAccountCredentials?: StoredCredentials | null;
  /** Already-bound Account snapshot; external Actions must not fetch Account-wide settings. */
  accountSettings?: AccountSettings | null;
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET' | 'POST'; path: string; body?: unknown;
  }>) => Readonly<Record<string, string>> | null;
  query?: SessionListQueryV1;
  activeOnly?: boolean;
  archivedOnly?: boolean;
  includeSystem: boolean;
  resumableOnly: boolean;
  includeRows?: boolean;
  includeLastMessagePreview?: boolean;
  limit?: number;
  cursor?: string;
  /** The Session whose Agent asks. Its own key names it where the requester's sign-in brought none; the reader clears the key. */
  callerSession?: Readonly<{
    sessionId: string;
    open: () => Promise<Readonly<{ material: SessionTransportEncryptionMaterial }> | undefined>;
  }>;
  /** Host-admitted corpus; applied before any row, awareness, or preview projection. */
  allowedSessionIds?: readonly string[];
  aroundRows?: NonNullable<Parameters<NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['sessionList']>>[0]['aroundRows']>;
  /** Private current-fact projection for Follow preview; never part of an Action list DTO. */
  filterCandidates?: Readonly<{
    serverId: string; viewerAccountId?: string; filters?: readonly SessionListFilterV1[]; collect: (candidate: FollowRulePreviewCandidateV1) => void;
  }>;
}>;

type ListSessionsAroundResult = ReturnType<typeof projectSessionAroundRows>;
export function listSessions(params: ListSessionsParams & { aroundRows: NonNullable<ListSessionsParams['aroundRows']> }): Promise<ListSessionsAroundResult>;
export function listSessions(params: ListSessionsParams & { view: 'awareness'; aroundRows?: undefined }): Promise<SessionAwarenessListResultV1>;
export function listSessions(params: ListSessionsParams & { view?: 'summary'; aroundRows?: undefined }): Promise<ListSessionsResult>;
export function listSessions(params: ListSessionsParams & { aroundRows?: undefined }): Promise<ListSessionsResult | SessionAwarenessListResultV1>;
export function listSessions(params: ListSessionsParams): Promise<ListSessionsResult | SessionAwarenessListResultV1 | ListSessionsAroundResult>;
export async function listSessions(params: ListSessionsParams): Promise<ListSessionsResult | SessionAwarenessListResultV1 | ListSessionsAroundResult> {
  const allowedSessionIds = params.allowedSessionIds
    ? new Set(params.allowedSessionIds.map((sessionId) => sessionId.trim()).filter(Boolean))
    : null;
  const { currentProject } = params;
  let { cursor, query } = params;
  const suppliedCursor = cursor ?? query?.cursor ?? query?.attentionCursor;
  const scope = currentProject && suppliedCursor ? decodeCurrentProjectSessionListCursorV1(suppliedCursor) : null;
  if (currentProject && suppliedCursor) {
    if (!scope || scope.serverId !== currentProject.serverId || scope.sessionId !== currentProject.sessionId) {
      throw currentProjectListRefusal('invalid_parameters');
    }
    if (query) query = { ...query, ...(query.cursor ? { cursor: scope.cursor } : { attentionCursor: scope.cursor }) };
    else cursor = scope.cursor;
  }
  const accountEncryptionAuthorizationHeaders = params.resolveAuthorizationHeaders?.({
    method: 'GET', path: '/v1/account/encryption/currentness',
  });
  if (params.resolveAuthorizationHeaders && !accountEncryptionAuthorizationHeaders) {
    throw createExternalActionHeaderRefusalError();
  }
  const readInitialPage = () => (
    // A Session-bound principal is not an Account-wide list client: its admitted
    // corpus is read exactly, through the detail route, instead of paging the
    // Account corpus until the admitted row appears.
    allowedSessionIds
      ? readAdmittedSessionsPage({
          token: params.credentials.token,
          sessionIds: [...allowedSessionIds],
          serverFeaturesSnapshot: params.serverFeaturesSnapshot,
          ...(query ? { query } : {}),
          ...(params.resolveAuthorizationHeaders
            ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
            : {}),
          ...(params.signal ? { signal: params.signal } : {}),
        })
      : query
        ? fetchSessionsQueryPage({
            token: params.credentials.token,
            query,
            ...(params.aroundRows && !params.aroundRows.includeFinished ? { includeUnderSessionRoot: true } : {}),
            ...(params.resolveAuthorizationHeaders
              ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
              : {}),
            ...(params.signal ? { signal: params.signal } : {}),
          })
        : fetchSessionsPage({
            token: params.credentials.token,
            ...(params.resolveAuthorizationHeaders
              ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
              : {}),
            ...(cursor ? { cursor } : {}),
            ...(params.limit ? { limit: params.limit } : {}),
            activeOnly: params.activeOnly === true,
            archivedOnly: params.archivedOnly === true,
            ...(!params.activeOnly && !params.archivedOnly && !cursor ? { includePinned: false } : {}),
            ...(params.signal ? { signal: params.signal } : {}),
          })
  );
  const [readyPage, accountSettingsContext, accountEncryptionCurrentness, callerRows] = await Promise.all([
    !currentProject || scope ? readInitialPage() : undefined,
    Object.hasOwn(params, 'accountSettings')
      ? Promise.resolve({ settings: params.accountSettings ?? null })
      : bootstrapAccountSettingsContext({
          credentials: params.credentials,
          mode: 'blocking',
          publication: 'invocation',
          signal: params.signal,
          ...(params.resolveAuthorizationHeaders
            ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
            : {}),
        }),
    readAccountEncryptionCurrentnessForRead({
      credentials: params.credentials, token: params.credentials.token,
      signal: params.signal,
      ...(params.resolveAuthorizationHeaders
        ? { authorizationHeaders: accountEncryptionAuthorizationHeaders! }
        : {}),
    }),
    currentProject && !scope ? fetchSessionRecordsBatch({
      token: params.credentials.token, sessionIds: [currentProject.sessionId],
      resolveAuthorizationHeaders: params.resolveAuthorizationHeaders, signal: params.signal,
      serverFeaturesSnapshot: params.serverFeaturesSnapshot,
    }) : undefined,
  ]);
  return await withCliReadRecoveryHistory({
    credentials: params.credentials,
    admittedCurrentness: accountEncryptionCurrentness,
    allowUnavailableHistory: true,
    ...(params.resolveAuthorizationHeaders ? { authorizationHeaders: accountEncryptionAuthorizationHeaders! } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  }, async (history) => {
    params.signal?.throwIfAborted();
    const sessionProjectKeyResolver = params.project || currentProject || params.filterCandidates
      ? createSessionProjectKeyResolverV1(params.workspaceRefs) : undefined;
    let project = params.project;
    let currentWorkspaceId = scope?.workspaceId;
    if (scope) project = { serverId: scope.serverId, projectKey: scope.projectKey };
    else if (currentProject) {
      const caller = callerRows?.get(currentProject.sessionId);
      if (!caller) throw currentProjectListRefusal('session_unavailable');
      const stamp = readSessionProjectKeyProjection(caller);
      const ownsCaller = readSessionAccessProjectionRoleV1(caller) === 'owner';
      const needsCheckout = caller.workspaceId == null && params.workspaceRefs?.some(ref => ref.source !== undefined);
      const metadata = ownsCaller && (stamp === undefined || needsCheckout)
        ? (await openSessionForRead({ credentials: params.credentials, rawSession: caller, history,
          accountEncryptionMode: accountEncryptionCurrentness.mode,
          recipientEnvelopeReadiness: accountEncryptionCurrentness.recipientEnvelopeReadiness })).ownerMetadata
        : undefined;
      const resolved = stamp === null ? { kind: 'none' } as const
        : sessionProjectKeyResolver!(metadata, currentProject.serverId, stamp);
      if (resolved.kind !== 'resolved') {
        const code = resolved.kind === 'none' ? 'session_list_project_missing' : 'session_list_project_unresolved';
        throw currentProjectListRefusal(code);
      }
      project = resolved.projectKey;
      if (ownsCaller) {
        currentWorkspaceId = caller.workspaceId ?? resolved.ref?.id
          ?? (typeof metadata?.workspaceId === 'string' ? metadata.workspaceId : undefined);
      }
    }
    const initialPage = readyPage ?? await readInitialPage();
    const resultLimit = normalizeResultLimit(params.limit);
    const includePreviews = params.view !== 'awareness' && params.includeLastMessagePreview === true;
    const displayedRowById = new Map<string, Readonly<{
      rawRow: (typeof initialPage.sessions)[number];
      views: Pick<ReturnType<typeof readSessionMetadataViews>, 'presentation' | 'ownerMetadata'>;
      previewCrypto?: SessionStoredContentCryptoContext;
    }>>();
    const activityAtBySessionId = new Map<string, number>();
    const rowModels: CliSessionRowModel[] = [];
    let botFilterUnavailableCount = 0;
    let projectFilterUnavailableCount = 0;
    const sourceCheckouts = currentProject
      ? currentWorkspaceId ? { workspaceId: currentWorkspaceId } : undefined
      : 'project';
    const projectScope = project ? resolveSessionProjectScopeV1(project, params.workspaceRefs, undefined, sourceCheckouts) : undefined;
    let contributionRegistry: SessionListRegistryOptions['contributionRegistry'];
    const contributionAccountCredentials = params.resolveAuthorizationHeaders
      ? params.contributionAccountCredentials ?? null
      : params.credentials;
    const readResumeRow = contributionAccountCredentials && ((params.view !== 'awareness' && !params.aroundRows) || params.resumableOnly)
      ? createCliSessionResumeRowReader({ credentials: contributionAccountCredentials, ...(params.signal ? { signal: params.signal } : {}) })
      : buildCliSessionRowModel;
    const appendPageRows = async (rawRows: typeof initialPage.sessions) => {
      for (const rawRow of rawRows) {
        params.signal?.throwIfAborted();
        if (allowedSessionIds && !allowedSessionIds.has(rawRow.id)) continue;
        if (rawRow.id === currentProject?.sessionId) continue;
        const candidateFilters = params.filterCandidates?.filters;
        if (candidateFilters?.length) {
          const startedBy = readSessionListStartedByV1({ origin: rawRow.origin, ownerAccountId: rawRow.ownerAccountId,
            viewerAccountId: params.filterCandidates?.viewerAccountId });
          if (candidateFilters.every(filter => matchSessionListStartedByV1(filter.startedBy, startedBy) === 'miss')) continue;
        }
        let legacyOutcome: 'miss' | 'unavailable' | undefined;
        if (projectScope) {
          if (currentProject && readSessionProjectKeyProjection(rawRow) === null) legacyOutcome = 'miss';
          else if (!rawRow.projectKey && readSessionAccessProjectionRoleV1(rawRow) !== 'owner') {
            legacyOutcome = currentProject ? 'unavailable' : 'miss';
          }
        }
        const canMatchSource = projectScope?.projectSourceIds && rawRow.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1;
        if (legacyOutcome && !canMatchSource) {
          if (legacyOutcome === 'unavailable') projectFilterUnavailableCount += 1;
          continue;
        }
        const { presentation: accountPresentation, metadata, ownerMetadata, keyCustody, crypto } = await openSessionForRead({
          credentials: params.credentials,
          accountEncryptionMode: accountEncryptionCurrentness.mode,
          recipientEnvelopeReadiness: accountEncryptionCurrentness.recipientEnvelopeReadiness,
          rawSession: rawRow,
          history,
        });
        const own = !crypto && rawRow.id === params.callerSession?.sessionId ? await params.callerSession.open() : undefined;
        const presentation = own ? readSessionPresentationContentFromMaterial({ rawSession: rawRow, material: own.material }) : accountPresentation;
        if (own?.material.mode === 'e2ee') own.material.dataEncryptionKey.fill(0);
        params.signal?.throwIfAborted();
        if (projectScope) {
          const projectSourceId = canMatchSource && typeof metadata?.projectSourceId === 'string' ? metadata.projectSourceId : undefined;
          const match = matchSessionProjectScopeV1(ownerMetadata, projectScope.serverId,
            projectScope, params.workspaceRefs, { projectKey: rawRow.projectKey, sessionProjectKeyResolver, projectSourceId, legacyOutcome });
          if (match === 'unavailable') projectFilterUnavailableCount += 1;
          if (match !== 'match') continue;
        }
        if (query?.bot !== undefined) {
          const match = matchSessionBotFilterV1(presentation.metadata, query.bot);
          if (match === 'unavailable') botFilterUnavailableCount += 1;
          if (match !== 'match') continue;
        }
        displayedRowById.set(rawRow.id, { rawRow, views: { presentation, ownerMetadata },
          ...(includePreviews && crypto ? { previewCrypto: crypto } : {}),
        });
        const meaningfulActivityAt = (rawRow as { meaningfulActivityAt?: unknown }).meaningfulActivityAt;
        activityAtBySessionId.set(
          rawRow.id,
          typeof meaningfulActivityAt === 'number' && Number.isFinite(meaningfulActivityAt)
            ? meaningfulActivityAt
            : rawRow.updatedAt,
        );
        if (contributionRegistry === undefined) {
          contributionRegistry = await resolveSessionListContributionRegistry(
            params,
            contributionAccountCredentials,
          );
        }
        const row = await readResumeRow({
          rawSession: rawRow,
          contributionRegistry,
          accountSettings: accountSettingsContext.settings,
          opened: { presentation, keyCustody },
        });
        if (params.includeSystem || row.isSystem !== true) rowModels.push(row);
      }
    };
    await appendPageRows(initialPage.sessions);
    const presentationRows = () => {
      if (params.activeOnly) return rowModels.filter((row) => row.active === true);
      // An un-updated server's cursorless initial page prepends older pinned rows ahead of the
      // newest `limit` page rows while anchoring `nextCursor` to the page rows. Reorder stably by
      // effective activity before capping so older pins never displace fresh Sessions or skip them.
      if (!params.cursor && !query?.cursor && !query?.attentionCursor) {
        return [...rowModels].sort((a, b) =>
          (activityAtBySessionId.get(b.id) ?? b.updatedAt) - (activityAtBySessionId.get(a.id) ?? a.updatedAt));
      }
      return rowModels;
    };
    const filteredRows = () => params.resumableOnly
      ? presentationRows()
          .filter((row) => row.vendorResume.eligible === true && row.archivedAt === null && row.active !== true)
          .sort((a, b) => {
            const activityOrder = (activityAtBySessionId.get(b.id) ?? b.updatedAt)
              - (activityAtBySessionId.get(a.id) ?? a.updatedAt);
            if (activityOrder !== 0) return activityOrder;
            return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
          })
      : presentationRows();

    let page = initialPage;
    let moreAroundStorage = Boolean(params.aroundRows?.includeFinished && query?.storage === 'active' && !allowedSessionIds);
    // Count omitted candidates across consumed pages, not unique missing Sessions.
    // Pagination still follows the Home's cursors, independently of these omissions.
    let metadataUpgradeRequiredCount = initialPage.metadataUpgradeRequiredCount ?? 0;
    const shouldFillVisibleLimit = (params.includeSystem === false || params.resumableOnly)
      // The active endpoint intentionally has no cursor contract.
      && params.activeOnly === false
      && params.query === undefined
      && allowedSessionIds === null;
    const seekingProjectMatch = project !== undefined && allowedSessionIds === null;
    const seenCursors = new Set([cursor, query?.cursor].filter((cursor): cursor is string => Boolean(cursor)));
    const seenAttentionCursors = new Set(query?.attentionCursor ? [query.attentionCursor] : []);
    while (
      (seekingProjectMatch && filteredRows().length === 0)
      || (resultLimit !== null && shouldFillVisibleLimit && filteredRows().length < resultLimit)
      || params.filterCandidates !== undefined || params.aroundRows !== undefined
    ) {
      const attention = readSessionListAttentionContinuation(page);
      const cursor = page.hasNext ? page.nextCursor : null;
      const attentionCursor = !cursor && (seekingProjectMatch || params.filterCandidates) && query && attention?.attentionHasNext
        ? attention.attentionNextCursor : null;
      const continuationCursor = cursor ?? attentionCursor;
      if (!page.hasNext && !continuationCursor && moreAroundStorage && query) {
        moreAroundStorage = false;
        query = { ...query, storage: 'archived' };
        seenCursors.clear();
        page = await readInitialPage();
        metadataUpgradeRequiredCount += page.metadataUpgradeRequiredCount ?? 0;
        await appendPageRows(page.sessions);
        continue;
      }
      if (!continuationCursor) break;
      const seen = cursor ? seenCursors : seenAttentionCursors;
      if (seen.has(continuationCursor)) break;
      seen.add(continuationCursor);
      const authorization = params.resolveAuthorizationHeaders
        ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {};
      const cancellation = params.signal ? { signal: params.signal } : {};
      if (query) {
        const { cursor: _cursor, attentionCursor: _attentionCursor, ...selection } = query;
        const nextPage = await fetchSessionsQueryPage({
          token: params.credentials.token, ...authorization, ...cancellation,
          query: { ...selection, ...(cursor ? { cursor: continuationCursor } : { attentionCursor: continuationCursor }) },
        });
        // Each continuation advances only its own family, as in the UI controller.
        page = attentionCursor
          ? { ...nextPage, nextCursor: page.nextCursor, hasNext: page.hasNext }
          : { ...nextPage, attentionNextCursor: attention?.attentionNextCursor ?? null,
            attentionHasNext: attention?.attentionHasNext ?? false };
      } else {
        page = await fetchSessionsPage({
          token: params.credentials.token,
          ...authorization,
          cursor: continuationCursor,
          // The server cursor is after the whole raw page, so do not fetch more
          // raw rows than can still be returned after client-side filtering.
          ...(resultLimit !== null ? { limit: resultLimit - filteredRows().length } : {}),
          activeOnly: params.activeOnly === true,
          archivedOnly: params.archivedOnly === true,
          ...cancellation,
        });
      }
      metadataUpgradeRequiredCount += page.metadataUpgradeRequiredCount ?? 0;
      await appendPageRows(page.sessions);
    }

    const limitedRows = resultLimit === null ? filteredRows() : filteredRows().slice(0, resultLimit);
    if (params.filterCandidates) {
      const projection = params.filterCandidates;
      const nowMs = Date.now();
      const assignments = await readCliSessionListOrganizationAssignmentsV1({ credentials: params.credentials,
        serverId: projection.serverId, sessionIds: limitedRows.map(row => row.id), filters: projection.filters ?? [],
        resolveAuthorizationHeaders: params.resolveAuthorizationHeaders, signal: params.signal });
      for (const row of limitedRows) {
        const displayed = displayedRowById.get(row.id);
        if (!displayed) throw new Error(`Missing raw session row for ${row.id}`);
        projection.collect({ source: { kind: 'session', sessionId: row.id }, facts: projectCliSessionListFilterFactsFromViewsV1({
          row: displayed.rawRow, nowMs,
          serverId: projection.serverId, viewerAccountId: projection.viewerAccountId, workspaceRefs: params.workspaceRefs,
          workspaceContext: { sessionProjectKeyResolver },
          preparedFacts: { workspaceRefs: params.workspaceRefs, tagIds: assignments?.get(row.id)?.tagIds,
            folderId: assignments?.get(row.id)?.folderId },
        }, displayed.views) });
      }
    }
    // A server continuation describes the authenticated Account corpus, not the
    // host-admitted subset. Never expose it to a Session-scoped autonomous caller.
    const pinCursor = (cursor: string | null) => cursor && currentProject && project
      ? encodeCurrentProjectSessionListCursorV1({ ...project, sessionId: currentProject.sessionId, cursor,
        ...(currentWorkspaceId ? { workspaceId: currentWorkspaceId } : {}) })
      : cursor;
    const nextCursor = allowedSessionIds ? null : pinCursor(page.nextCursor);
    const hasNext = allowedSessionIds ? false : page.hasNext;
    const attention = allowedSessionIds
      ? query
        ? { attentionNextCursor: null, attentionHasNext: false } as const
        : null
      : readSessionListAttentionContinuation(page);
    const attentionContinuation = attention && { ...attention, attentionNextCursor: pinCursor(attention.attentionNextCursor) };
    if (params.view === 'awareness' || params.aroundRows) {
      if (params.aroundRows && (hasNext || metadataUpgradeRequiredCount > 0)) {
        throw new SessionListAdmittedQueryUnsupportedError(['around']);
      }
      const nowMs = Date.now();
      const awarenessRows = limitedRows.map((row) => {
        const displayed = displayedRowById.get(row.id);
        if (!displayed) throw new Error(`Missing raw session row for ${row.id}`);
        return { raw: displayed.rawRow, awareness: projectCliSessionAwarenessFromPresentationV1({
          row: displayed.rawRow,
          nowMs,
        }, displayed.views.presentation) };
      });
      if (params.aroundRows) return projectSessionAroundRows(awarenessRows, params.aroundRows.callerSessionId);
      const sessions = awarenessRows.map(row => row.awareness);
      const pageResult = {
        ...(project ? { project, projectFilterUnavailableCount } : {}),
        sessions,
        nextCursor,
        hasNext,
        ...(metadataUpgradeRequiredCount > 0 ? { metadataUpgradeRequiredCount } : {}),
        ...(botFilterUnavailableCount > 0 ? { botFilterUnavailableCount } : {}),
      };
      return query
        ? buildSessionAwarenessListResultV1({
            ...pageResult,
            ...requireSessionListAttentionContinuation(attentionContinuation),
          })
        : buildSessionAwarenessListResultV1(pageResult);
    }
    let sessions = limitedRows.map((row) => {
        const displayed = displayedRowById.get(row.id);
        if (!displayed) throw new Error(`Missing raw session row for ${row.id}`);
        const session = summarizeSessionRowWithMetadata({
          credentials: params.credentials,
          row: displayed.rawRow,
          metadata: displayed.views.presentation.metadata,
        });
        return {
          ...session,
          agentId: row.agentId,
          vendorResumeEligible: row.vendorResume.eligible,
          ...(row.vendorResume.eligible ? {} : { vendorResumeReasonCode: row.vendorResume.reasonCode }),
        };
    });

    if (includePreviews) {
      sessions = await mapWithConcurrency(sessions, LIST_SESSION_PREVIEW_CONCURRENCY, async (session) => {
        const displayed = displayedRowById.get(session.id);
        const crypto = displayed?.previewCrypto;
        if (!crypto) return session;
        const preview = await loadLastMessagePreview({
          credentials: params.credentials,
          sessionId: session.id,
          crypto,
          ownerMetadata: displayed.views.ownerMetadata,
          resolveAuthorizationHeaders: params.resolveAuthorizationHeaders,
          signal: params.signal,
        });
        return preview ? { ...session, lastMessagePreview: preview } : session;
      }, { signal: params.signal });
    }

    const result = {
      ...(project ? { project, projectFilterUnavailableCount } : {}),
      sessions,
      nextCursor,
      hasNext,
      ...(metadataUpgradeRequiredCount > 0 ? { metadataUpgradeRequiredCount } : {}),
      ...(botFilterUnavailableCount > 0 ? { botFilterUnavailableCount } : {}),
      ...(params.includeRows === true ? { rows: limitedRows } : {}),
    };
    if (!query) {
      return attentionContinuation === null
        ? result
        : { ...result, ...attentionContinuation };
    }
    return markSessionListQueryResultV1({
      ...result,
      ...requireSessionListAttentionContinuation(attentionContinuation),
    });
  });
}
