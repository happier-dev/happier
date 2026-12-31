import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import type { Disposable } from '@happier-dev/plugin-sdk';
import type {
  SessionEvent,
  SessionSummary,
  SessionWatchEvent,
  SessionWatchQuery,
  CurrentSessionHandle,
  SessionHandle,
  SessionSendRequest,
  SessionsService,
} from '@happier-dev/plugin-sdk/sessions';
import type { SubagentsService } from '@happier-dev/plugin-sdk/sessions/subagents';
import type { AgentSessionSubagentObservationPublisher } from '@happier-dev/plugin-sdk/agents/runtime';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { readAuthenticationStatus } from '@/api/client/httpStatusError';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { StoredCredentials } from '@/persistence';
import { openSessionForRead, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import type { ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';
import {
  fetchSessionById,
  fetchSessionRecordsBatch,
  fetchSessionsPage,
  type RawSessionListRow,
  type RawSessionRecord,
} from '@/session/transport/http/sessionsHttp';
import type { SemanticTranscriptItem } from './transcript/semanticTranscriptItem';
import type { HostExternalSessionsAuthorService } from '@/session/external/privateContract';
import type { PluginSubagentsHostService } from '@/session/subagents/pluginSubagentsService';
import { openSessionEventSource } from '@/session/transport/socket/sessionSocketAgentState';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';
import { hasPluginSessionAccess, projectPluginSessionAccessIdentity } from '@happier-dev/protocol/sessions/pluginAccess';
import type { PluginSessionAccess, PluginSessionAccessScope } from '@happier-dev/protocol';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { projectPluginSessionPlacement } from './pluginSessionDestination';
import { runWithAdmittedSessionTransportTarget, type AdmittedSessionTransportTarget } from './resolveSessionTransportContext';
import { observePluginSessionInventory, pluginSessionRuntimeAvailability as runtimeAvailability,
  type ObservedPluginSession } from './pluginSessionsInventoryObservation';
import { resolveServerHttpBaseUrl, resolveServerHttpHomeIdentityBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { decodeSessionMediaImagePixels } from '@/session/media/imageInspection';
import { normalizeSessionMediaMimeType, sniffSessionMediaMimeType } from '@/session/media/mime';
import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { SessionImageReadReferenceV1Schema } from '@happier-dev/protocol/sessions/media/imageReferenceV1';
export type { PluginSessionAccess, PluginSessionAccessScope } from '@happier-dev/protocol';

const CURSOR_PREFIX = 'plugin_sessions_v1_';
const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 100;
const MAX_SCAN_PAGES = 1_000;
const MAX_INVENTORY_ITEMS = 100_000;
const MAX_CURSOR_ENTRIES = 128;
const SESSION_MESSAGE_WATCH_RETRY_INTERVAL_MS = 1_000;
const SESSION_MESSAGE_WATCH_PAGE_LIMIT = 100;

type StoragePolicy = SessionSummary['storagePolicy'];
type InventoryQuery = Readonly<{
  machineId?: string;
  projectId?: string;
  state?: SessionSummary['state'];
}>;


type PluginSessionSystemRecordCapabilities = Pick<
  SessionHandle,
  | 'listSystemRecords'
  | 'upsertSystemRecord'
  | 'readSystemRecord'
  | 'deleteSystemRecord'
>;

export type PluginSessionHandleCapabilities = Readonly<
  PluginSessionSystemRecordCapabilities
  & Partial<Pick<
    SessionHandle,
    | 'auth'
    | 'permissions'
    | 'mcp'
    | 'media'
  >>
  & Readonly<{ subagents?: PluginSubagentsHostService }>
  & Partial<Pick<CurrentSessionHandle, 'setDisplayTitle'>>
>;

const subagentObservationBySessions = new WeakMap<
  SessionsService,
  AgentSessionSubagentObservationPublisher
>();

/** Associates one host-only writer without adding a reflectable public key. */
export function bindPluginSessionsSubagentObservation<TSessions extends SessionsService>(
  sessions: TSessions,
  publisher: AgentSessionSubagentObservationPublisher,
): TSessions {
  subagentObservationBySessions.set(sessions, publisher);
  return sessions;
}

export function readPluginSessionsSubagentObservation(
  sessions: SessionsService,
): AgentSessionSubagentObservationPublisher | undefined {
  return subagentObservationBySessions.get(sessions);
}

export type PluginSessionsInventoryParams = Readonly<{
  credentials: StoredCredentials;
  /** Captured public Home URL; never a process-local HTTP carrier. */
  serverUrl?: string;
  signal: AbortSignal;
  readCredentials?: () => Promise<StoredCredentials | null>;
  currentSessionId: string | null;
  /** Existing Session named by this Channel delivery's admitted binding. */
  channelIngressSessionId?: string;
  /** Required final authority; an omitted binding must never become ambient Session access. */
  sessionScopes: readonly PluginSessionAccessScope[];
  isCurrent: () => boolean;
  external: HostExternalSessionsAuthorService;
  readStoragePolicy?: () => Promise<StoragePolicy>;
  fetchPage?: (params: Readonly<{
    token: string;
    cursor?: string;
    limit?: number;
    archivedOnly?: boolean;
    includePinned?: boolean;
    signal?: AbortSignal;
  }>) => Promise<{ sessions: RawSessionListRow[]; nextCursor: string | null; hasNext: boolean }>;
  fetchById?: (params: Readonly<{
    token: string;
    sessionId: string;
    serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
    signal?: AbortSignal;
  }>) => Promise<RawSessionRecord | null>;
  /** Watch reads: every Session id one feed delivery changed, in one read. Missing ids map to null. */
  fetchByIds?: (params: Readonly<{
    token: string;
    sessionIds: readonly string[];
    serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
    signal?: AbortSignal;
  }>) => Promise<ReadonlyMap<string, RawSessionRecord | null>>;
  /** The daemon's already-retained snapshot for this exact Home. */
  resolveServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined;
  messageWatchRetryIntervalMs?: number;
  executeMessageAction: (params: Readonly<{
    sessionId: string;
    request: SessionSendRequest;
    signal: AbortSignal;
  }>) => Promise<import('@happier-dev/protocol').SessionInputAdmissionResultV1>;
  materializeAttachment?: (params: Readonly<{
    sessionId: string;
    request: Parameters<SessionHandle['materializeAttachment']>[0];
    signal: AbortSignal;
  }>) => ReturnType<SessionHandle['materializeAttachment']>;
  readAccountEncryptionCurrentness?: (
    credentials: StoredCredentials,
  ) => Promise<AccountEncryptionCurrentnessResponse>;
  createHandleCapabilities: (context: Readonly<{
    sessionId: string;
    readSummary: SessionHandle['summary'];
  }>) => PluginSessionHandleCapabilities;
}>;

type InventoryPhase = 'unarchived' | 'archived';
type CursorSnapshot = Readonly<{
  queryKey: string;
  credentialKey: string;
  items: readonly SessionSummary[];
  offset: number;
}>;
type WithoutRevision<T> = T extends unknown ? Omit<T, 'revision'> : never;
type SessionWatchEventInput = WithoutRevision<SessionWatchEvent>;

function pluginError(code: string, message: string): PluginError {
  return new PluginError({ code, message });
}

async function callInventoryBoundary<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    assertNotAborted(signal);
    if (isPluginError(error)) throw error;
    if (readAuthenticationStatus(error) !== null) {
      throw pluginError('plugin_sessions_not_authenticated', 'Session inventory authentication failed');
    }
    throw new PluginError({
      code: 'plugin_sessions_inventory_unavailable',
      message: 'Session inventory is temporarily unavailable',
      retryable: true,
    });
  }
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw pluginError('plugin_operation_aborted', 'Plugin session operation was aborted');
}

function combineAbortSignals(lifetimeSignal: AbortSignal, callerSignal?: AbortSignal): AbortSignal {
  if (!callerSignal || callerSignal === lifetimeSignal) return lifetimeSignal;
  return AbortSignal.any([lifetimeSignal, callerSignal]);
}

function normalizeFilter(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
}

function normalizeQuery(query: InventoryQuery): InventoryQuery {
  return Object.freeze({
    ...(normalizeFilter(query.machineId) ? { machineId: normalizeFilter(query.machineId) } : {}),
    ...(normalizeFilter(query.projectId) ? { projectId: normalizeFilter(query.projectId) } : {}),
    ...(query.state ? { state: query.state } : {}),
  });
}

function queryKey(query: InventoryQuery): string {
  return JSON.stringify([query.machineId ?? null, query.projectId ?? null, query.state ?? null]);
}

function credentialKey(credentials: StoredCredentials): string {
  return createHash('sha256').update(credentials.token).digest('hex');
}

function readMetadataString(metadata: Record<string, unknown> | null, key: string): string | undefined {
  const value = metadata?.[key];
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized || undefined;
}

function readTitle(metadata: Record<string, unknown> | null): string | undefined {
  const summary = metadata?.summary;
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return undefined;
  return readMetadataString(summary as Record<string, unknown>, 'text');
}

function sessionState(raw: RawSessionListRow | RawSessionRecord): SessionSummary['state'] {
  if (typeof raw.archivedAt === 'number') return 'archived';
  return raw.active ? 'active' : 'stopped';
}

type SessionRowProjection = Readonly<{
  credentials: StoredCredentials;
  raw: RawSessionListRow | RawSessionRecord;
  storagePolicy: StoragePolicy;
  accountEncryptionMode: AccountEncryptionCurrentnessResponse['mode'];
  history: ResourceDataKeyHistory;
}>;

/** One opening supplies both presentation and the independent owner attestation. */
async function readSessionRow(params: SessionRowProjection) {
  return projectSessionRow(params.raw, params.storagePolicy, await openSessionForRead({
    credentials: params.credentials,
    rawSession: params.raw,
    accountEncryptionMode: params.accountEncryptionMode,
    history: params.history,
    includeRawOwnerMetadata: true,
  }));
}

function projectSessionRow(raw: SessionRowProjection['raw'], storagePolicy: StoragePolicy, opened: NonNullable<Awaited<ReturnType<typeof openSessionForRead>>>) {
  const { presentation: { metadata }, rawOwnerMetadata, crypto } = opened;
  const { machineId, projectId } = projectPluginSessionAccessIdentity(raw, metadata);
  const state = sessionState(raw);
  const title = readTitle(metadata);
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  return { metadata, crypto, summary: Object.freeze({
    id: raw.id,
    ...(title ? { title } : {}),
    ...(machineId ? { machineId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(agentId ? { agentId } : {}),
    ...(rawOwnerMetadata ? { hasAttestedContext: rawOwnerMetadata.system?.attestedContext !== undefined } : {}),
    ...(raw.botPausedAt != null ? { botPausedAt: raw.botPausedAt } : {}),
    state,
    runtimeAvailability: runtimeAvailability(state),
    storagePolicy,
    encryptionMode: raw.encryptionMode === 'plain' ? 'plain' : 'e2ee',
    updatedAtMs: raw.updatedAt,
  }) };
}

/**
 * Runs one inventory read with its lazy recovery-history lease, admitted from the currentness that read already holds.
 * A finite list can retain rows opened with current custody during a history outage.
 * A watch keeps its reconciliation pending when a history read fails.
 */
async function withInventoryReadHistory<T>(
  params: Readonly<{ credentials: StoredCredentials; admittedCurrentness: AccountEncryptionIdentity;
    signal?: AbortSignal; allowUnavailableHistory?: boolean }>,
  use: (history: ResourceDataKeyHistory) => Promise<T>,
): Promise<T> {
  return await withCliReadRecoveryHistory(params, async history => await use({
    read: () => callInventoryBoundary(history.read, params.signal),
  }));
}

function matchesQuery(summary: SessionSummary, query: InventoryQuery): boolean {
  return (!query.machineId || (
    summary.machineId !== undefined
    && summary.machineId === query.machineId
  ))
    && (!query.projectId || summary.projectId === query.projectId)
    && (!query.state || summary.state === query.state);
}

function hasSessionAccess(
  scopes: readonly PluginSessionAccessScope[],
  summary: SessionSummary,
  access: PluginSessionAccess,
): boolean {
  return hasPluginSessionAccess({ scopes, session: summary, access });
}

async function scanSessionInventory(input: Readonly<{
  query: InventoryQuery;
  credentials: StoredCredentials;
  storagePolicy: StoragePolicy;
  accountEncryptionMode: AccountEncryptionCurrentnessResponse['mode'];
  /** The scan's lazy recovery-history lease; every page shares its one read. */
  history: ResourceDataKeyHistory;
  fetchPage: NonNullable<PluginSessionsInventoryParams['fetchPage']>;
  accepts: (summary: SessionSummary) => boolean;
  signal?: AbortSignal;
  assertCurrent: () => void;
}>): Promise<readonly ObservedPluginSession[]> {
  const items: ObservedPluginSession[] = [];
  const seen = new Set<string>();
  const phases: readonly InventoryPhase[] = input.query.state === 'archived'
    ? ['archived'] : input.query.state ? ['unarchived'] : ['unarchived', 'archived'];
  let pages = 0;
  for (const phase of phases) {
    let upstream: string | undefined;
    do {
      assertNotAborted(input.signal);
      input.assertCurrent();
      if (++pages > MAX_SCAN_PAGES) {
        throw pluginError('plugin_sessions_inventory_too_large', 'Plugin session inventory scan exceeded its page bound');
      }
      const page = await callInventoryBoundary(() => input.fetchPage({ token: input.credentials.token,
        ...(upstream ? { cursor: upstream } : {}), limit: MAX_PAGE_LIMIT,
        ...(phase === 'archived' ? { archivedOnly: true } : { includePinned: false }), ...(input.signal ? { signal: input.signal } : {}) }));
      assertNotAborted(input.signal);
      input.assertCurrent();
      for (const raw of page.sessions) {
        if (seen.has(raw.id)) throw pluginError('plugin_sessions_inventory_invalid', 'Session inventory contained a duplicate identity');
        seen.add(raw.id);
        const { summary: item } = await readSessionRow({ credentials: input.credentials, raw, storagePolicy: input.storagePolicy,
          accountEncryptionMode: input.accountEncryptionMode, history: input.history });
        assertNotAborted(input.signal);
        input.assertCurrent();
        if (input.accepts(item)) items.push({ item, activeAt: raw.activeAt });
        if (seen.size > MAX_INVENTORY_ITEMS) {
          throw pluginError('plugin_sessions_inventory_too_large', 'Plugin session inventory exceeded its item bound');
        }
      }
      upstream = page.hasNext && page.nextCursor ? page.nextCursor : undefined;
    } while (upstream);
  }
  return Object.freeze(items);
}

function projectSessionMessageEvent(item: SemanticTranscriptItem): Extract<SessionEvent, { kind: 'message' }> | null {
  if (
    typeof item.seq !== 'number'
    || !Number.isSafeInteger(item.seq)
    || item.seq < 0
    || item.id.trim().length === 0
  ) {
    return null;
  }
  const sender = item.semanticRole === 'user'
    ? 'user' as const
    : item.semanticRole === 'assistant' || item.semanticRole === 'reasoning'
      ? 'agent' as const
      : item.semanticRole === 'tool'
        ? 'tool' as const
        : item.semanticRole === 'event'
          ? 'system' as const
          : null;
  if (!sender) return null;
  const text = typeof item.text === 'string' && item.text.length > 0
    ? item.text
    : typeof item.summary === 'string' && item.summary.length > 0
      ? item.summary
      : null;
  if (!text) return null;
  return Object.freeze({
    sequence: item.seq,
    kind: 'message' as const,
    message: Object.freeze({
      version: 1 as const,
      messageId: item.id,
      sender,
      parts: Object.freeze([
        Object.freeze({ kind: 'text' as const, text }),
      ]) as readonly [{ readonly kind: 'text'; readonly text: string }],
    }),
  });
}

function readStoragePolicyFromSnapshot(snapshot: CliServerFeaturesSnapshot | undefined): StoragePolicy {
  return snapshot?.status === 'ready'
    ? snapshot.features.capabilities.encryption.storagePolicy
    : 'required_e2ee';
}

type AdmittedChannelIngressSession = Readonly<{ session: SessionHandle; latestTurnId: string | null }>;
type PluginSessionsInventory = SessionsService & Readonly<{
  readChannelIngressSession(id: string, options?: { signal?: AbortSignal }): Promise<AdmittedChannelIngressSession | null>;
}>;

export function createPluginSessionsInventory(
  params: PluginSessionsInventoryParams,
): PluginSessionsInventory {
  const fetchPage = params.fetchPage ?? (async (request) => await fetchSessionsPage(request));
  const fetchById = params.fetchById ?? (async (request) => await fetchSessionById({ ...request, reason: 'session-query' }));
  const fetchByIds = params.fetchByIds ?? (async (request) => await fetchSessionRecordsBatch(request));
  const resolveServerFeaturesSnapshot = params.resolveServerFeaturesSnapshot;
  const readStoragePolicy = params.readStoragePolicy
    ?? (async () => readStoragePolicyFromSnapshot(resolveServerFeaturesSnapshot?.()));
  // Ordinary summaries borrow the held, push-updated observation; a Channel's admitted target also authors input.
  const readAccountEncryptionCurrentness = params.readAccountEncryptionCurrentness
    ?? ((credentials: StoredCredentials) => readAccountEncryptionCurrentnessForRead({ credentials, token: credentials.token }));
  const readChannelAccountEncryptionCurrentness = params.readAccountEncryptionCurrentness
    ?? ((credentials: StoredCredentials, signal?: AbortSignal) =>
      fetchAccountEncryptionCurrentness({ credentials, token: credentials.token, signal }));
  const fetchInventorySession = (token: string, sessionId: string, serverFeaturesSnapshot?: CliServerFeaturesSnapshot,
    signal?: AbortSignal) => callInventoryBoundary(() => fetchById({ token, sessionId,
      ...(signal ? { signal } : {}), ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}) }), signal);
  const messageRetryIntervalMs = Math.max(1, Math.floor(params.messageWatchRetryIntervalMs ?? SESSION_MESSAGE_WATCH_RETRY_INTERVAL_MS));
  const cursors = new Map<string, CursorSnapshot>();

  const isOccurrenceCurrent = (): boolean => {
    if (params.signal.aborted) return false;
    try {
      return params.isCurrent() === true;
    } catch {
      return false;
    }
  };
  const assertGenerationCurrent = (): void => {
    if (!isOccurrenceCurrent()) throw pluginError('plugin_generation_retired', 'Plugin generation is retired');
  };
  const readCurrentCredentials = async (signal?: AbortSignal): Promise<StoredCredentials> => {
    assertNotAborted(signal);
    assertGenerationCurrent();
    const credentials = params.readCredentials
      ? await callInventoryBoundary(params.readCredentials)
      : params.credentials;
    assertNotAborted(signal);
    assertGenerationCurrent();
    if (!credentials) {
      throw pluginError('plugin_sessions_not_authenticated', 'Session inventory authentication is unavailable');
    }
    return credentials;
  };
  const assertDeclaredSessionAccess = (access: PluginSessionAccess): void => {
    if (!params.sessionScopes.some((scope) => scope.access.includes(access))) {
      throw pluginError('plugin_session_scope_unavailable', 'This Session access scope is unavailable');
    }
  };
  const hasMetadataIndependentSessionAccess = (
    sessionId: string,
    access: PluginSessionAccess,
  ): boolean => params.sessionScopes.some((scope) => (
    scope.access.includes(access)
    && (scope.sessionIds === undefined || scope.sessionIds.includes(sessionId))
    && scope.machineIds === undefined
    && scope.projectIds === undefined
  ));
  const assertSynchronouslyAccessibleSession = (
    sessionId: string,
    access: PluginSessionAccess,
  ): void => {
    assertGenerationCurrent();
    if (!hasMetadataIndependentSessionAccess(sessionId, access)) {
      throw pluginError('plugin_session_scope_unavailable', 'This Session access scope is unavailable');
    }
  };
  const readSession = async (
    sessionId: string,
    signal?: AbortSignal,
    currentCredentials?: StoredCredentials,
  ): Promise<Readonly<{
    credentials: StoredCredentials;
    accountMode: AccountEncryptionCurrentnessResponse['mode'];
    summary: SessionSummary | null;
    raw: RawSessionRecord | null;
    /** The presentation metadata the summary was projected from. */
    metadata: Record<string, unknown> | null;
    crypto: SessionStoredContentCryptoContext | null;
    admittedChannelTarget?: AdmittedSessionTransportTarget;
  }>> => {
    const credentials = currentCredentials ?? await readCurrentCredentials(signal);
    const channelHomeIdentity = params.channelIngressSessionId === sessionId ? resolveServerHttpHomeIdentityBaseUrl() : undefined;
    const serverFeaturesSnapshot = params.resolveServerFeaturesSnapshot?.();
    const [raw, storagePolicy, accountEncryptionCurrentness] = await Promise.all([
      fetchInventorySession(credentials.token, sessionId, serverFeaturesSnapshot, signal),
      callInventoryBoundary(readStoragePolicy),
      callInventoryBoundary(() => channelHomeIdentity === undefined ? readAccountEncryptionCurrentness(credentials)
        : readChannelAccountEncryptionCurrentness(credentials, signal), signal),
    ]);
    assertNotAborted(signal);
    assertGenerationCurrent();
    const accountMode = accountEncryptionCurrentness.mode;
    const unavailable = { credentials, accountMode, raw: null, summary: null, metadata: null, crypto: null };
    if (!raw || (channelHomeIdentity !== undefined
      && (raw.id !== sessionId || readSessionAccessProjectionRoleV1(raw) !== 'owner'))) return unavailable;
    return await withInventoryReadHistory({ credentials, admittedCurrentness: accountEncryptionCurrentness,
      ...(signal ? { signal } : {}) }, async history => {
      const content = { credentials, rawSession: raw, accountEncryptionMode: accountMode, history, includeRawOwnerMetadata: true };
      const opened = channelHomeIdentity === undefined ? await openSessionForRead(content)
        : await openSessionForRead({ ...content, requireOwnerNamedKeyForSessionId: sessionId });
      assertNotAborted(signal);
      assertGenerationCurrent();
      if (!opened) return unavailable;
      const { summary, metadata, crypto } = projectSessionRow(raw, storagePolicy, opened);
      const admittedChannelTarget: AdmittedSessionTransportTarget | undefined = channelHomeIdentity !== undefined && crypto
        ? { token: credentials.token, homeIdentityBaseUrl: channelHomeIdentity,
            target: { ...crypto, ok: true, sessionId, rawSession: raw, accountEncryptionCurrentness } }
        : undefined;
      return Object.freeze({ credentials, accountMode, raw, metadata, crypto,
        ...(admittedChannelTarget ? { admittedChannelTarget } : {}),
        summary: Object.freeze({ ...summary,
          ...projectPluginSessionPlacement({ sessionId: raw.id, serverUrl: params.serverUrl, serverFeaturesSnapshot }) }) });
    });
  };
  const assertSessionAccess = async (
    sessionId: string,
    access: PluginSessionAccess,
    signal?: AbortSignal,
  ): Promise<StoredCredentials> => {
    assertDeclaredSessionAccess(access);
    const credentials = await readCurrentCredentials(signal);
    if (hasMetadataIndependentSessionAccess(sessionId, access)) return credentials;
    const session = await readSession(sessionId, signal, credentials);
    if (!session.summary) {
      throw pluginError('plugin_session_not_found', 'Session is not available to this account');
    }
    if (!hasSessionAccess(params.sessionScopes, session.summary, access)) {
      throw pluginError('plugin_session_scope_unavailable', 'This Session access scope is unavailable');
    }
    return session.credentials;
  };
  const readAuthorizedSession = async (
    sessionId: string,
    access: PluginSessionAccess,
    signal?: AbortSignal,
  ) => {
    assertDeclaredSessionAccess(access);
    const session = await readSession(sessionId, signal);
    if (!session.summary || !session.raw) {
      throw pluginError('plugin_session_not_found', 'Session is not available to this account');
    }
    if (!hasSessionAccess(params.sessionScopes, session.summary, access)) {
      throw pluginError('plugin_session_scope_unavailable', 'This Session access scope is unavailable');
    }
    return Object.freeze({ ...session, summary: session.summary, raw: session.raw });
  };
  const unavailableHandleMethod = () => {
    throw pluginError('plugin_session_service_unavailable', 'This Session capability is unavailable');
  };
  const unavailableSubagents = Object.freeze({
    capabilities: unavailableHandleMethod,
    list: unavailableHandleMethod,
    get: unavailableHandleMethod,
    observe: unavailableHandleMethod,
    watch: unavailableHandleMethod,
  });
  const unavailableSubagentReads: SubagentsService = Object.freeze({
    list: unavailableHandleMethod,
    get: unavailableHandleMethod,
    watch: unavailableHandleMethod,
  });
  const unavailableSubagentObservation: AgentSessionSubagentObservationPublisher = Object.freeze({
    observe: unavailableHandleMethod,
  });

  const createSessionService = (sessionId: string, admitted?: Readonly<{
    summary: SessionSummary;
    transport: AdmittedSessionTransportTarget;
  }>): Readonly<{
    handle: SessionHandle;
    currentCapability: Pick<CurrentSessionHandle, 'setDisplayTitle'>;
    subagentObservation: AgentSessionSubagentObservationPublisher;
  }> => {
    const readSummary: SessionHandle['summary'] = async (options) => {
      assertNotAborted(options?.signal);
      if (!admitted) return (await readAuthorizedSession(sessionId, 'read', options?.signal)).summary;
      assertGenerationCurrent();
      return admitted.summary;
    };
    const handleCapabilities = params.createHandleCapabilities({ sessionId, readSummary });
    const {
      setDisplayTitle,
      listSystemRecords,
      upsertSystemRecord,
      readSystemRecord,
      deleteSystemRecord,
      auth,
      permissions,
      mcp,
      media,
      subagents,
      ...baseCapabilities
    } = handleCapabilities;
    const guardedListSystemRecords: SessionHandle['listSystemRecords'] = async (query, options) => {
      await assertSessionAccess(sessionId, 'read', options?.signal);
      return await listSystemRecords(query, options);
    };
    const guardedUpsertSystemRecord: SessionHandle['upsertSystemRecord'] = async (request, options) => {
      await assertSessionAccess(sessionId, 'write', options?.signal);
      return await upsertSystemRecord(request, options);
    };
    const guardedReadSystemRecord: SessionHandle['readSystemRecord'] = async (request, options) => {
      await assertSessionAccess(sessionId, 'read', options?.signal);
      return await readSystemRecord(request, options);
    };
    const guardedDeleteSystemRecord: SessionHandle['deleteSystemRecord'] = async (request, options) => {
      await assertSessionAccess(sessionId, 'write', options?.signal);
      return await deleteSystemRecord(request, options);
    };
    const unavailableAuth: SessionHandle['auth'] = Object.freeze({
      services: Object.freeze({ refreshRuntimeAuth: unavailableHandleMethod }),
    });
    const unavailablePermissions: SessionHandle['permissions'] = Object.freeze({
      requestDecision: unavailableHandleMethod,
      getMode: unavailableHandleMethod,
    });
    const unavailableMcp: SessionHandle['mcp'] = Object.freeze({ elicit: unavailableHandleMethod });
    const unavailableMedia: SessionHandle['media'] = Object.freeze({ registerSourceRoot: unavailableHandleMethod });
    const guardedAuth: SessionHandle['auth'] = Object.freeze({
      services: Object.freeze({
        async refreshRuntimeAuth(
          ...args: Parameters<SessionHandle['auth']['services']['refreshRuntimeAuth']>
        ) {
          const [request, options] = args;
          await assertSessionAccess(sessionId, 'control', options?.signal);
          return await (auth ?? unavailableAuth).services.refreshRuntimeAuth(request, options);
        },
      }),
    });
    const settleObservedDecision = permissions?.settleObservedDecision?.bind(permissions);
    const guardedPermissions: SessionHandle['permissions'] = Object.freeze({
      ...(settleObservedDecision ? {
        async settleObservedDecision(request: Parameters<NonNullable<SessionHandle['permissions']['settleObservedDecision']>>[0]) {
          await assertSessionAccess(sessionId, 'control');
          return await settleObservedDecision(request);
        },
      } : {}),
      async requestDecision(
        ...args: Parameters<SessionHandle['permissions']['requestDecision']>
      ) {
        const [request, options] = args;
        await assertSessionAccess(sessionId, 'control', options?.signal);
        return await (permissions ?? unavailablePermissions).requestDecision(request, options);
      },
      getMode() {
        assertSynchronouslyAccessibleSession(sessionId, 'control');
        return (permissions ?? unavailablePermissions).getMode();
      },
    });
    const guardedMcp: SessionHandle['mcp'] = Object.freeze({
      async elicit(...args: Parameters<SessionHandle['mcp']['elicit']>) {
        const [request, options] = args;
        await assertSessionAccess(sessionId, 'control', options?.signal);
        return await (mcp ?? unavailableMcp).elicit(request, options);
      },
    });
    const readImageBytes = (async (media, options) => {
      const invalid = () => pluginError('plugin_session_media_unavailable', 'The image is unavailable in this Session');
      const parsed = SessionImageReadReferenceV1Schema.safeParse(media);
      if (!parsed.success) throw invalid();
      const selected = parsed.data;
      if (('message' in selected ? selected.message.sessionId : selected.file?.sessionId) !== sessionId) throw invalid();
      const signal = options?.signal;
      // The authorizing read already opened this Session's presentation metadata, with its recovery history.
      const { credentials, metadata, raw, crypto } = await readAuthorizedSession(sessionId, 'read', signal);
      if (typeof metadata?.path !== 'string') throw invalid();
      const { messageAttachmentToStructuredImageInput, sessionMediaToStructuredImageInput, verifySessionStructuredImageInput } = await import('@/session/attachments/resolveTrustedSessionAttachmentLocalImagePaths');
      const image = 'message' in selected ? await runWithServerHttpBaseUrl(params.serverUrl ?? resolveServerHttpBaseUrl(), async () => {
        if (!crypto) throw invalid();
        const reference = selected.message;
        const { readCurrentMessageActionReferenceRowV1, resolveServerMessageActionReferenceV1 } = await import('@/api/session/messageActionReference');
        const admitted = await resolveServerMessageActionReferenceV1({ token: credentials.token, reference, signal });
        if (admitted.status !== 'available') throw invalid();
        const row = await readCurrentMessageActionReferenceRowV1({ credentials, token: credentials.token,
          reference, durableMessage: admitted.message, openedSession: { sessionId: raw.id, crypto }, signal });
        return row?.observedRevision === reference.observedRevision
          ? messageAttachmentToStructuredImageInput(row.decryptedContent, selected.attachmentId) : undefined;
      }) : sessionMediaToStructuredImageInput(selected);
      if (!image) throw invalid();
      const verified = await verifySessionStructuredImageInput({ cwd: metadata.path, sessionId, image,
        maxBytes: configuration.filesUploadMaxFileBytes });
      if (verified.status !== 'verified') throw invalid();
      assertNotAborted(options?.signal);
      assertGenerationCurrent();
      return verified.bytes;
    }) satisfies NonNullable<SessionHandle['media']['readImageBytes']>;
    const guardedMedia: SessionHandle['media'] = Object.freeze({
      ...(sessionId === params.currentSessionId ? {
        readImageBytes,
        async readImagePixels(media: Parameters<typeof readImageBytes>[0], options?: Parameters<typeof readImageBytes>[1]) {
          const pixels = await decodeSessionMediaImagePixels(await readImageBytes(media, options));
          assertNotAborted(options?.signal);
          assertGenerationCurrent();
          return pixels;
        },
      } : {}),
      ...(media?.publishToolResultMedia ? {
        async publishToolResultMedia(
          ...args: Parameters<NonNullable<SessionHandle['media']['publishToolResultMedia']>>
        ) {
          const [request, options] = args;
          await assertSessionAccess(sessionId, 'control', options?.signal);
          await media.publishToolResultMedia!(request, options);
        },
      } : {}),
      async registerSourceRoot(
        ...args: Parameters<SessionHandle['media']['registerSourceRoot']>
      ) {
        const [request, options] = args;
        await assertSessionAccess(sessionId, 'control', options?.signal);
        const source = await (media ?? unavailableMedia).registerSourceRoot(request, options);
        return Object.freeze({
          async publishGenerated(
            ...publishArgs: Parameters<Awaited<ReturnType<SessionHandle['media']['registerSourceRoot']>>['publishGenerated']>
          ) {
            const [mediaRequest, publishOptions] = publishArgs;
            await assertSessionAccess(sessionId, 'control', publishOptions?.signal);
            return await source.publishGenerated(mediaRequest, publishOptions);
          },
          dispose: () => source.dispose(),
        });
      },
    });
    const guardedSubagentObservation: AgentSessionSubagentObservationPublisher = Object.freeze({
      async observe(...args: Parameters<PluginSubagentsHostService['observe']>) {
        const [input, options] = args;
        await assertSessionAccess(sessionId, 'control', options?.signal);
        return await (subagents ?? unavailableSubagents).observe(input, options);
      },
    });
    const guardedSubagents: SubagentsService = Object.freeze({
      async list(...args: Parameters<SessionHandle['subagents']['list']>) {
        const [query] = args;
        await assertSessionAccess(sessionId, 'control', query?.signal);
        return await (subagents ?? unavailableSubagents).list(query);
      },
      async get(...args: Parameters<SessionHandle['subagents']['get']>) {
        const [id, options] = args;
        await assertSessionAccess(sessionId, 'control', options?.signal);
        return await (subagents ?? unavailableSubagents).get(id, options);
      },
      watch(...args: Parameters<SessionHandle['subagents']['watch']>) {
        const [query, listener] = args;
        assertDeclaredSessionAccess('control');
        let disposed = false;
        let subscription: Disposable | null = null;
        void assertSessionAccess(sessionId, 'control').then(() => {
          if (disposed) return;
          subscription = (subagents ?? unavailableSubagents).watch(query, listener);
        }).catch(() => undefined);
        return Object.freeze({
          dispose() {
            if (disposed) return;
            disposed = true;
            subscription?.dispose();
          },
        });
      },
    });
    const handle = Object.freeze({
      summary: readSummary,
      async materializeAttachment(request: Parameters<SessionHandle['materializeAttachment']>[0], options?: { signal?: AbortSignal }) {
        const operationSignal = combineAbortSignals(params.signal, options?.signal);
        assertNotAborted(operationSignal);
        await assertSessionAccess(sessionId, 'write', operationSignal);
        assertGenerationCurrent();
        if (!params.materializeAttachment) throw new PluginError({
          code: 'plugin_session_attachment_unavailable',
          message: 'The hosted Session attachment transfer owner is unavailable',
        });
        const result = await params.materializeAttachment({ sessionId, request, signal: operationSignal });
        assertNotAborted(operationSignal);
        assertGenerationCurrent();
        return result;
      },
      async send(request: SessionSendRequest, options?: { signal?: AbortSignal }) {
        const operationSignal = combineAbortSignals(params.signal, options?.signal);
        assertNotAborted(options?.signal);
        if (!admitted) await assertSessionAccess(sessionId, 'write', operationSignal);
        else if (!hasSessionAccess(params.sessionScopes, admitted.summary, 'write')) {
          throw pluginError('plugin_session_scope_unavailable', 'This Session access scope is unavailable');
        }
        let transport = admitted?.transport;
        if (transport && transport.target.rawSession.archivedAt != null) {
          assertNotAborted(operationSignal);
          assertGenerationCurrent();
          // Channels restores an archived Session through the native Action before sending to it.
          const latest = await fetchInventorySession(transport.token, sessionId, resolveServerFeaturesSnapshot?.(), operationSignal);
          if (latest?.id !== sessionId) throw pluginError('plugin_session_not_found', 'Session is not available to this account');
          transport = { ...transport, target: { ...transport.target,
            rawSession: { ...transport.target.rawSession, archivedAt: latest.archivedAt } } };
        }
        assertNotAborted(operationSignal);
        assertGenerationCurrent();
        const execute = () => params.executeMessageAction({ sessionId, request, signal: operationSignal });
        const result = await (transport ? runWithAdmittedSessionTransportTarget(transport, execute) : execute());
        assertGenerationCurrent();
        return Object.freeze(result);
      },
      listSystemRecords: guardedListSystemRecords,
      upsertSystemRecord: guardedUpsertSystemRecord,
      readSystemRecord: guardedReadSystemRecord,
      deleteSystemRecord: guardedDeleteSystemRecord,
      watch(listener: (event: SessionEvent) => void, options?: Parameters<SessionHandle['watch']>[1]): Disposable {
        assertDeclaredSessionAccess('read');
        assertGenerationCurrent();
        const includeMessages = options?.includeMessages !== false;
        const lifetime = new AbortController();
        const signal = combineAbortSignals(params.signal, lifetime.signal);
        let source: ReturnType<typeof openSessionEventSource> | null = null;
        let cursor = '0';
        let lastDeliveredSequence = -1;
        let previousSnapshot: string | undefined;
        let previousActivity: Extract<SessionEvent, { kind: 'activity' }>['activity']['state'] | undefined;
        const isWatching = () => !signal.aborted && isOccurrenceCurrent();
        const close = () => { void source?.close().catch(() => undefined); };
        signal.addEventListener('abort', close, { once: true });
        const emit = (event: SessionEvent) => {
          if (!isWatching()) return;
          try {
            const result = (listener as (value: SessionEvent) => void | Promise<void>)(event);
            if (result) void result.catch(() => undefined);
          } catch {
            // Plugin listeners cannot take down the host-owned observation loop.
          }
        };
        const observe = async () => {
          try {
            // Authorize before subscribing, then subscribe before the baseline read.
            const { readSessionProjectedTurnStatus } = await import('@/session/query/detectSessionTurnInFlight');
            const credentials = await assertSessionAccess(sessionId, 'read', signal);
            if (!isWatching()) return;
            source = openSessionEventSource({
              token: credentials.token,
              sessionId,
              watch: includeMessages ? undefined : {
                ephemerals: (event) => event.type === 'activity' && event.id === sessionId,
              },
            });
            while (isWatching()) {
              const revision = source.currentRevision();
              let retryAt: number | null = null;
              try {
                const session = await readAuthorizedSession(sessionId, 'read', signal);
                if (!isWatching()) return;
                if (session.credentials.token !== credentials.token) return;
                const snapshot = includeMessages ? JSON.stringify([
                  session.summary, session.raw.latestTurnId, session.raw.latestTurnStatus,
                  session.raw.latestTurnStatusObservedAt, session.raw.latestReadyEventSeq,
                  session.raw.agentStateVersion,
                ]) : undefined;
                // A cursor-owning consumer also needs to recheck on message and reconnect wakes.
                if (!includeMessages || (previousSnapshot !== undefined && previousSnapshot !== snapshot)) {
                  emit({ kind: 'changed', sequence: session.raw.seq, summary: session.summary });
                }
                previousSnapshot = snapshot;
                // Liveness alone is not work: only the canonical turn projection
                // makes a running Session active, including turns without output.
                const activity = session.summary.state === 'stopped' || session.summary.state === 'archived'
                  ? 'stopped'
                  : readSessionProjectedTurnStatus(session.raw.latestTurnStatus) === 'in_progress' ? 'active' : 'idle';
                if (previousActivity !== activity) {
                  emit({ kind: 'activity', sequence: session.raw.seq, activity: {
                    state: activity,
                    observedAtMs: session.raw.latestTurnStatusObservedAt ?? session.raw.updatedAt,
                  } });
                  previousActivity = activity;
                }
                let hasMore = includeMessages;
                while (hasMore && isWatching()) {
                  const { getSessionTranscript } = await import('./getSessionTranscript');
                  const page = await getSessionTranscript({
                    credentials: session.credentials,
                    idOrPrefix: sessionId,
                    // The first page reuses this wake's fresh summary read; later pages of the same wake too.
                    session: session.raw,
                    limit: SESSION_MESSAGE_WATCH_PAGE_LIMIT,
                    cursor,
                    direction: 'after',
                    scope: 'main',
                    roles: ['user', 'assistant'],
                    includeTools: true,
                    includeReasoning: true,
                    includeEvents: true,
                    includeRaw: false,
                    includeStructuredPayload: false,
                    signal,
                    serverFeaturesSnapshot: params.resolveServerFeaturesSnapshot?.(),
                  });
                  if (!isWatching()) return;
                  if (!page.ok) {
                    throw pluginError('plugin_session_messages_unavailable', 'Session messages are temporarily unavailable');
                  }
                  if (page.sessionId !== sessionId) {
                    throw pluginError('plugin_session_binding_mismatch', 'Session message observation resolved a different Session');
                  }
                  const events = page.items
                    .map(projectSessionMessageEvent)
                    .filter((event): event is Extract<SessionEvent, { kind: 'message' }> => event !== null)
                    .sort((left, right) => left.sequence - right.sequence);
                  for (const event of events) {
                    if (!isWatching()) return;
                    if (event.sequence <= lastDeliveredSequence) continue;
                    lastDeliveredSequence = event.sequence;
                    emit(event);
                  }
                  const previousCursor = cursor;
                  if (page.nextCursor !== null) cursor = page.nextCursor;
                  hasMore = page.hasMore && cursor !== previousCursor;
                }
              } catch (error) {
                if (isPluginError(error) && !error.retryable) return;
                if (readAuthenticationStatus(error) !== null) return;
                // Keep the frontier and reuse this observation owner's recovery
                // cadence only after a failed read. Healthy watches stay parked.
                retryAt = Date.now() + messageRetryIntervalMs;
              }
              if (!isWatching()) return;
              const changed = await source.waitForChange(revision, { deadlineMs: retryAt, signal });
              if (!changed && retryAt === null) return;
            }
          } finally {
            signal.removeEventListener('abort', close);
            await source?.close();
          }
        };
        void observe().catch(() => undefined);
        return Object.freeze({ dispose: () => lifetime.abort() });
      },
      auth: guardedAuth,
      permissions: guardedPermissions,
      mcp: guardedMcp,
      media: guardedMedia,
      subagents: guardedSubagents,
      ...baseCapabilities,
    });
    const currentCapability = Object.freeze({
      async setDisplayTitle(title: string | null, options?: { signal?: AbortSignal }) {
        if (!setDisplayTitle) {
          throw pluginError('plugin_session_display_title_unavailable', 'Session title mutation is unavailable');
        }
        await assertSessionAccess(sessionId, 'control', options?.signal);
        await setDisplayTitle(title, options);
      },
    });
    return Object.freeze({
      handle,
      currentCapability,
      subagentObservation: guardedSubagentObservation,
    });
  };

  const scanInventory = async (
    query: InventoryQuery,
    credentials: StoredCredentials,
    signal?: AbortSignal,
  ): Promise<readonly SessionSummary[]> => {
    const [storagePolicy, accountEncryptionCurrentness] = await Promise.all([
      callInventoryBoundary(readStoragePolicy),
      callInventoryBoundary(async () => await readAccountEncryptionCurrentness(credentials)),
    ]);
    assertNotAborted(signal);
    assertGenerationCurrent();
    const rows = await withInventoryReadHistory({ credentials, admittedCurrentness: accountEncryptionCurrentness, allowUnavailableHistory: true,
      ...(signal ? { signal } : {}) }, async history => await scanSessionInventory({ query, credentials, storagePolicy,
      accountEncryptionMode: accountEncryptionCurrentness.mode, history, fetchPage, signal, assertCurrent: assertGenerationCurrent,
      accepts: summary => hasSessionAccess(params.sessionScopes, summary, 'read') && matchesQuery(summary, query) }));
    return Object.freeze(rows.map(row => row.item));
  };

  const readCursor = (raw: string, query: InventoryQuery, currentCredentialKey: string): CursorSnapshot => {
    if (!raw.startsWith(CURSOR_PREFIX) || raw.length > 256) {
      throw pluginError('plugin_sessions_cursor_invalid', 'Invalid plugin sessions cursor');
    }
    const snapshot = cursors.get(raw);
    if (
      !snapshot
      || snapshot.queryKey !== queryKey(query)
      || snapshot.credentialKey !== currentCredentialKey
    ) {
      throw pluginError('plugin_sessions_cursor_invalid', 'Invalid plugin sessions cursor');
    }
    return snapshot;
  };

  const storeCursor = (snapshot: CursorSnapshot): string => {
    while (cursors.size >= MAX_CURSOR_ENTRIES) {
      const oldest = cursors.keys().next().value as string | undefined;
      if (!oldest) break;
      cursors.delete(oldest);
    }
    const cursor = `${CURSOR_PREFIX}${randomUUID()}`;
    cursors.set(cursor, snapshot);
    return cursor;
  };

  const list = async (rawQuery: {
    cursor?: string;
    limit?: number;
    machineId?: string;
    projectId?: string;
    state?: SessionSummary['state'];
  } = {}, options?: { signal?: AbortSignal }): Promise<{ items: readonly SessionSummary[]; nextCursor?: string }> => {
    assertNotAborted(options?.signal);
    assertGenerationCurrent();
    assertDeclaredSessionAccess('read');
    const credentials = await readCurrentCredentials(options?.signal);
    const query = normalizeQuery(rawQuery);
    const limit = typeof rawQuery.limit === 'number' && Number.isFinite(rawQuery.limit)
      ? Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.floor(rawQuery.limit)))
      : DEFAULT_PAGE_LIMIT;
    const snapshot = rawQuery.cursor
      ? readCursor(rawQuery.cursor, query, credentialKey(credentials))
      : Object.freeze({
          queryKey: queryKey(query),
          credentialKey: credentialKey(credentials),
          items: await scanInventory(query, credentials, options?.signal),
          offset: 0,
        });
    assertNotAborted(options?.signal);
    assertGenerationCurrent();
    const items = snapshot.items.slice(snapshot.offset, snapshot.offset + limit);
    const nextOffset = snapshot.offset + items.length;
    return Object.freeze({
      items: Object.freeze(items),
      ...(nextOffset < snapshot.items.length
        ? { nextCursor: storeCursor(Object.freeze({ ...snapshot, offset: nextOffset })) }
        : {}),
    });
  };

  const readSessionHandle = async (id: string, options?: { signal?: AbortSignal }) => {
    assertNotAborted(options?.signal);
    assertGenerationCurrent();
    const normalizedId = id.trim();
    if (!normalizedId) throw pluginError('plugin_session_id_invalid', 'Session id is required');
    assertDeclaredSessionAccess('read');
    const { summary, admittedChannelTarget } = await readSession(normalizedId, options?.signal);
    if (!summary || !hasSessionAccess(params.sessionScopes, summary, 'read')) return null;
    const { handle } = createSessionService(normalizedId, admittedChannelTarget ? { summary, transport: admittedChannelTarget } : undefined);
    return { handle, admittedChannelTarget };
  };
  const get: SessionsService['get'] = async (id, options) => (await readSessionHandle(id, options))?.handle ?? null;
  const readChannelIngressSession: PluginSessionsInventory['readChannelIngressSession'] = async (id, options) => {
    if (id.trim() !== params.channelIngressSessionId) return null;
    const result = await readSessionHandle(id, options);
    if (!result?.admittedChannelTarget) return null;
    return { session: result.handle, latestTurnId: result.admittedChannelTarget.target.rawSession.latestTurnId ?? null };
  };

  const watch = (rawQuery: SessionWatchQuery, listener: (event: SessionWatchEvent) => void): Disposable => {
    assertGenerationCurrent();
    assertDeclaredSessionAccess('read');
    const query = normalizeQuery(rawQuery);
    const sessionId = normalizeFilter(rawQuery.sessionId);
    if (rawQuery.sessionId !== undefined && sessionId === undefined) {
      throw pluginError('plugin_session_id_invalid', 'Session id is required');
    }
    let disposed = false;
    let revision = 0;
    let initialized = false;
    const previous = new Map<string, SessionSummary>();
    const lifetime = new AbortController();
    const signal = combineAbortSignals(params.signal, lifetime.signal);
    const serverBaseUrl = resolveServerHttpBaseUrl();
    let subscription: Disposable | undefined;
    let delivery = Promise.resolve();
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      lifetime.abort();
      params.signal.removeEventListener('abort', dispose);
      subscription?.dispose();
      previous.clear();
    };
    const emit = (event: SessionWatchEventInput) => {
      if (disposed || !isOccurrenceCurrent()) return;
      try {
        listener(Object.freeze({ ...event, revision: String(++revision) }) as SessionWatchEvent);
      } catch {
        // Plugin listeners cannot take down the host-owned observation.
      }
    };
    const accepts = (item: SessionSummary) => hasSessionAccess(params.sessionScopes, item, 'read') && matchesQuery(item, query);
    const applyUpsert = (item: SessionSummary) => {
      if (accepts(item)) {
        previous.set(item.id, item); emit({ kind: 'upserted', item });
      } else if (previous.delete(item.id)) emit({ kind: 'removed', id: item.id });
    };
    params.signal.addEventListener('abort', dispose, { once: true });
    void (async () => {
      const credentials = await readCurrentCredentials(signal);
      if (disposed) return;
      // Each delivery's read is one operation: its lease is admitted from the identity that delivery read.
      const loadMany = async (sessionIds: readonly string[], identity: AccountEncryptionIdentity, signal: AbortSignal) => {
        const serverFeaturesSnapshot = resolveServerFeaturesSnapshot?.();
        const [raws, storagePolicy] = await Promise.all([
          callInventoryBoundary(() => fetchByIds({ token: credentials.token, sessionIds, signal,
            ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}) })), callInventoryBoundary(readStoragePolicy),
        ]);
        assertNotAborted(signal);
        const accountEncryptionMode = identity.mode;
        return await withInventoryReadHistory({ credentials, admittedCurrentness: identity, signal }, async history => {
          const observed = new Map<string, ObservedPluginSession | null>();
          for (const id of sessionIds) {
            const raw = raws.get(id);
            if (!raw) {
              observed.set(id, null);
              continue;
            }
            const { summary: item } = await readSessionRow({ credentials, raw, storagePolicy, accountEncryptionMode, history });
            assertNotAborted(signal);
            observed.set(id, { item, activeAt: raw.activeAt });
          }
          return observed;
        });
      };
      subscription = observePluginSessionInventory({ credentials, serverBaseUrl, sessionId,
        async loadSnapshot(identity, signal) {
          if (sessionId !== undefined) {
            const row = (await loadMany([sessionId], identity, signal)).get(sessionId);
            return row ? [row] : [];
          }
          const storagePolicy = await callInventoryBoundary(readStoragePolicy);
          return await withInventoryReadHistory({ credentials, admittedCurrentness: identity, signal },
            async history => await scanSessionInventory({ query: {}, credentials, storagePolicy, accountEncryptionMode: identity.mode,
              history, fetchPage, signal, assertCurrent: () => assertNotAborted(signal), accepts: () => true }));
        },
        loadMany,
      }, (event, isCurrent) => {
        delivery = delivery.then(async () => {
          if (disposed) return;
          if (!isOccurrenceCurrent()) { dispose(); return; }
          if (event.kind === 'resyncRequired') { emit(event); return; }
          const current = await readCurrentCredentials(signal);
          if (current.token !== credentials.token || !isDeepStrictEqual(current.encryption, credentials.encryption)) {
            emit({ kind: 'resyncRequired' }); dispose(); return;
          }
          if (!isCurrent() || disposed) return;
          if (event.kind === 'snapshot') {
            const items = event.items.filter(accepts);
            if (!initialized) {
              for (const item of items) previous.set(item.id, item);
              initialized = true;
              emit({ kind: 'snapshot', items: Object.freeze(items) });
            } else {
              // Only real recovery snapshots need membership reconciliation. The
              // producer keeps equal row identities, so this needs no signatures.
              const present = new Set(items.map(item => item.id));
              for (const item of items) if (previous.get(item.id) !== item) applyUpsert(item);
              for (const id of previous.keys()) if (!present.has(id)) { previous.delete(id); emit({ kind: 'removed', id }); }
            }
          } else if (event.kind === 'upserted') applyUpsert(event.item);
          else if (previous.delete(event.id)) emit(event);
        }).catch(() => { if (!disposed) { emit({ kind: 'resyncRequired' }); dispose(); } });
      });
      if (disposed) subscription.dispose();
    })().catch(() => { if (!disposed) { emit({ kind: 'resyncRequired' }); dispose(); } });
    return Object.freeze({ dispose });
  };

  const currentService = params.currentSessionId === null || params.sessionScopes.length === 0
    ? null
    : createSessionService(params.currentSessionId);
  const current = currentService
    ? Object.freeze({ ...currentService.handle, ...currentService.currentCapability })
    : null;
  const decodeImagePixels: NonNullable<SessionsService['decodeImagePixels']> = async (image, options) => {
    assertNotAborted(options?.signal);
    assertGenerationCurrent();
    const invalid = () => pluginError('plugin_session_media_unavailable', 'The upload is not a supported image or exceeds the upload limit');
    const length = readCanonicalPaddedBase64DecodedLength(image.base64);
    if (!length || length > configuration.filesUploadMaxFileBytes) throw invalid();
    const mimeType = normalizeSessionMediaMimeType(image.mimeType);
    const bytes = Buffer.from(image.base64, 'base64');
    if (!mimeType || sniffSessionMediaMimeType(bytes) !== mimeType) throw invalid();
    const pixels = await decodeSessionMediaImagePixels(bytes).catch(() => { throw invalid(); });
    assertNotAborted(options?.signal);
    assertGenerationCurrent();
    return pixels;
  };
  const sessions = {
    current,
    decodeImagePixels,
    list,
    get,
    watch,
    subagents: current?.subagents ?? unavailableSubagentReads,
    external: params.external,
    readChannelIngressSession,
  };
  Object.defineProperty(sessions, 'readChannelIngressSession', { enumerable: false });
  return bindPluginSessionsSubagentObservation(
    Object.freeze(sessions),
    currentService?.subagentObservation ?? unavailableSubagentObservation,
  );
}
