import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';
import type { MemoryExternalTranscriptSourceV1, MemorySearchQueryV1 } from '@happier-dev/protocol/memory/memorySearch';
import type { MemoryIndexSourceStatusV1, MemoryWorkerStatusV1 } from '@happier-dev/protocol/memory/memoryStatus';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';
import { ACCOUNT_CHANGES_PAGE_LIMIT_V1 } from '@happier-dev/protocol/changes';
import { DEFAULT_SESSION_SPAWN_OPERATION_TIMEOUT_MS } from '@happier-dev/protocol/sessions/creation/sessionSpawnBudget';

import type { SessionChangeNotification } from '@/api/apiMachine';
import { configuration } from '@/configuration';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readSessionRollbackRangesV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import type { SessionRollbackRangeV1 } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import type { StoredCredentials } from '@/persistence';
import type { DecryptedTranscriptRow } from '@/session/replay/decryptTranscriptRows';
import { DEFAULT_MEMORY_SETTINGS, readMemorySettingsFromDisk, type MemorySettingsV1 } from '@/settings/memorySettings';
import { subscribeOptionalRuntimeInstallSuccess } from '@/packagedRuntime/installables/optionalRuntimes';
import { startSingleFlightIntervalLoop, type SingleFlightIntervalLoopHandle } from '@/daemon/lifecycle/singleFlightIntervalLoop';
import type { SessionLaunchActivity } from '@/daemon/spawn/spawnRequestCoalescer';
import { openSessionForRead, resolveSessionEncryptionContextFromCredentials, resolveSessionStoredContentEncryptionMode,
  type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import { withStoredCredentialRecoveryHistory } from '@/api/client/storedCredentialRecoveryHistory';
import { fetchSessionById, fetchSessionRecordsBatch, isSessionReadBatchUnsupported, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION } from '@happier-dev/protocol/sessions/control/contract';
import { AccountEncryptionMaterialUnavailableError } from '@/api/client/encryptionKey';
import { readRequesterAccountEncryptionCurrentness, waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import { collectRetainedSessionInventoryVisibility, fetchSessionInventoryPage } from '@/daemon/sessions/sessionInventoryVisibility';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { commitMemorySystemRecords } from '@/session/systemRecords/memory/commitMemorySystemRecords';
import { readCliProjectPromptStackContext } from '@/agent/prompting/coding/sessionProjectPromptStack';
import { ensureProtectedLocalStateDirectory } from '@/utils/fs/protectedLocalState';
import { logger } from '@/ui/logger';
import { timeWebLatencyPhase } from '@/daemon/externalActions/webLatencyTrace';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

import { resolveMemoryIndexPaths } from './memoryIndexPaths';
import { isSummaryShardIndexBehind, openSummaryShardIndexReader, type SummaryShardIndexReader } from './summaryShardIndexDb';
import { isDeepIndexBehind, openDeepIndexReader, type DeepIndexReader } from './deepIndex/deepIndexDb';
import type { MemorySearchIndexReaders } from './searchMemory';
import { createMemoryExternalTranscriptObservation, type MemoryExternalObservation } from './externalTranscriptObservation';
import { isExternalMemoryStorageId } from './externalTranscriptIndex';
import { buildUnavailableMemoryEmbeddingsDiagnostics, type OperationalMemoryEmbeddingsDiagnostics } from './resolveOperationalMemoryEmbeddingsSettings';
import { syncMemoryDocuments, type MemoryDocumentSearchScope } from './syncMemoryDocuments';
import { runMemoryHintsExecutionRun } from './hints/runMemoryHintsExecutionRun';
import type { ConnectMemoryIndexer, MemoryIndexerConnection, MemoryIndexerHost, MemoryIndexerSnapshot, MemorySessionInventoryObservation } from './memoryIndexerBoundary';
import type { MemoryQueryEmbedding } from './deepIndex/embeddings/embeddingsProviderTypes';
import { applyMemoryIndexerPublication } from './memoryIndexerBoundary';
import { readMemorySessionLocality, readMemorySessionOwnerFacts, resolveMemoryInventorySessionEligibility } from './inventory/refreshMemoryInventory';
import { readIndexTranscriptPage } from './transcript/readIndexTranscriptPage';
import { fetchMemorySemanticTranscriptPage } from './transcript/fetchSemanticPage';

type MemorySessionChange = Pick<SessionChangeNotification, 'sessionId' | 'memoryInputsChanged' | 'pushed'>;
type DeferredMemorySessionChange = MemorySessionChange & Readonly<{
  transcriptSuffix?: Readonly<{ observedSeq: number; unchangedAfterSeq?: number }>;
}>;

export type MemoryWorkerHandle = Readonly<{
  /** Joins the incumbent settings admission, including initial process policy. */
  waitForReady: (signal?: AbortSignal) => Promise<void>;
  stop: () => void | Promise<void>;
  reloadSettings: (signal?: AbortSignal) => Promise<void>;
  /** Clears derived indexes and progress without changing saved settings or the model-cache policy. */
  clearIndex: (signal?: AbortSignal) => Promise<void>;
  ensureUpToDate: (sessionId?: string, signal?: AbortSignal) => Promise<void>;
  /** Exact authorized changes arrive through the incumbent Account carrier. */
  noteSessionChanges?: (changes: readonly MemorySessionChange[], signal?: AbortSignal) => Promise<void>;
  noteSessionChanged?: (change: MemorySessionChange) => Promise<void>;
  noteCommittedRows?: (batch: Readonly<{
    sessionId: string; accountId: string; rows: readonly DecryptedTranscriptRow[];
  }>) => Promise<boolean>;
  /** Transcript revisions arrive through the incumbent durable Account change stream. */
  noteSessionTranscriptRevised?: (change: Readonly<{ sessionId: string; seq: number; messageId?: string }>) => Promise<void>;
  attachExternalObservation?: (observation: MemoryExternalObservation) => () => void;
  readExternalTranscriptPage?: (request: Readonly<{ source: MemoryExternalTranscriptSourceV1; cursor?: string }>, signal?: AbortSignal) => Promise<AgentExternalSessionsTranscriptPage | null>;
  /** Fresh attachment admission; omitted by legacy/unsupported worker implementations. */
  resolveDocumentSearchScope?: (scope: MemorySearchQueryV1['scope'], signal?: AbortSignal) => Promise<MemoryDocumentSearchScope>;
  /**
   * The memory-owner removal operation for Sessions that were deleted, whose
   * access was revoked, or that are no longer eligible. It clears the derived
   * indexes and every worker-local candidate/observed/backfill/crypto fact.
   * It rejects when the purge fails so a caller consuming a durable change
   * fact never acknowledges its cursor before the removal succeeded.
   */
  removeSessions: (sessionIds: readonly string[]) => Promise<void>;
  /** Re-checks the finite retained set after the Account changes cursor is lost. */
  reconcileRetainedSessionAccess: () => Promise<void>;
  /**
   * Every Session identity the derived index still retains. Consumers of a
   * durable access reset reconcile exactly this finite set against current
   * Account access, including while memory is disabled and the long-lived DB
   * handles are closed.
   */
  listIndexedSessionIds: () => readonly string[];
  /** Live archive-state transition from the incumbent Session update seam. */
  applySessionArchivedState: (
    change: Readonly<{ sessionId: string; archived: boolean }>,
  ) => Promise<void>;
  getSettings: () => MemorySettingsV1;
  getEmbeddingsDiagnostics: () => OperationalMemoryEmbeddingsDiagnostics;
  embedQuery?: (text: string, signal?: AbortSignal) => Promise<MemoryQueryEmbedding<Float32Array> | null>;
  getWorkerStatus: () => MemoryWorkerStatusV1;
  borrowSearchIndexReaders: () => MemorySearchIndexReaders;
  getTier1DbPath: () => string | null;
  getIndexSources?: () => readonly MemoryIndexSourceStatusV1[];
  getDeepDbPath: () => string | null;
  getTier1DbPhysicalPath?: () => string;
  getDeepDbPhysicalPath?: () => string;
}>;


/** Daemon policy, wake sources and read projection. Index writes belong to the connection. */
export async function prepareMemoryWorker(params: Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  sessionLaunchActivity?: SessionLaunchActivity;
  getServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined;
  acquireEmbeddingPack?: MemoryIndexerHost['acquireEmbeddingPack'];
  reportMissingEmbeddingPack?: MemoryIndexerHost['reportMissingEmbeddingPack'];
  env?: NodeJS.ProcessEnv;
  deps?: Readonly<{
    fetchDecryptedTranscriptPageAfterSeq?: (args: Readonly<{ sessionId: string; afterSeq: number; limit: number; signal?: AbortSignal }>) => Promise<DecryptedTranscriptRow[]>;
    connectIndexer?: ConnectMemoryIndexer;
  }>;
}>): Promise<MemoryWorkerHandle> {
  const paths = resolveMemoryIndexPaths();
  let stopped = false;
  let desired = DEFAULT_MEMORY_SETTINGS;
  let snapshot: MemoryIndexerSnapshot = {
    // This private projection is not readable by product RPCs until admission.
    settings: DEFAULT_MEMORY_SETTINGS, embeddings: buildUnavailableMemoryEmbeddingsDiagnostics(DEFAULT_MEMORY_SETTINGS.embeddings),
    worker: { state: 'indexing', lastTickAtMs: null, lastInventoryAtMs: null, currentSessionId: null, currentPhase: null },
    indexesQualified: false, candidateSessionIds: [], observedSeqBySessionId: [], editedSessionIds: [], externalSources: [],
  };
  let connection: MemoryIndexerConnection | null = null;
  let connecting: Promise<MemoryIndexerConnection> | null = null;
  let connectionLifetime = new AbortController();
  let retirement: Promise<void> = Promise.resolve();
  let searchSummaryReader: SummaryShardIndexReader | null = null;
  let searchDeepReader: DeepIndexReader | null = null;
  let workLoop: SingleFlightIntervalLoopHandle | null = null;
  const pendingSessionChanges = new Map<string, DeferredMemorySessionChange>();
  const launchActivity = params.sessionLaunchActivity;
  let activeChangeRead: AbortController | null = null;
  let launchDeferral: { startedAtMs: number; reported: boolean } | null = null;
  const unsubscribeLaunchActivity = launchActivity?.subscribeChanges(() => {
    if (launchActivity.hasInFlightRequests()) {
      if (!pendingSessionChanges.size) return;
      launchDeferral ??= { startedAtMs: Date.now(), reported: false };
      activeChangeRead?.abort();
    }
    workLoop?.trigger();
  });
  let loopPolicy: string | null = null;
  let policyWorkRequested = false;
  let settingsApplied = false;
  let settingsOperation: Promise<void> = Promise.resolve();
  type Withdrawal = Readonly<{ kind: 'remove'; sessionIds: readonly string[] }>
    | Readonly<{ kind: 'reset' }>;
  const pendingArchivePurges = new Set<string>();
  // The failed authoritative fact stays unsatisfied until its actual replay
  // succeeds. An unrelated no-op or settings reload cannot erase a revoke.
  let failedWithdrawal: Withdrawal | undefined;
  let clearPromise: Promise<void> | null = null;
  let stopPromise: Promise<void> | null = null;
  let externalNeedsRefresh = true;
  let retireForPluginChange = false;
  const observedSessionIds = new Set<string>();
  // Retained rows predate this worker's volatile admissions. Read their identities
  // once at startup; subsequent writers are represented by the indexer projection.
  // Files of an earlier version are read only after the writer has brought them up to date.
  const startupRetainedSessionIds = new Set<string>();
  let retainedRowsRead = false;
  // The existing v1 dirty-Session record carries deferred exact eligibility and unapplied index
  // changes across restart. The Account feed can continue after the IDs are handed off durably.
  // On first use without the record, retained rows still revalidate their transcript revisions.
  const unappliedRevisionsPath = join(paths.memoryDir, 'unapplied-revisions.json');
  const unappliedRevisionSessionIds = new Set<string>();
  let unappliedRevisionsWrite: Promise<void> = Promise.resolve();
  const persistUnappliedRevisions = () => {
    const sessionIds = [...new Set([...unappliedRevisionSessionIds, ...pendingSessionChanges.keys()])].sort();
    const write = unappliedRevisionsWrite.catch(() => {}).then(() => writeJsonAtomic(unappliedRevisionsPath, { v: 1, sessionIds }));
    unappliedRevisionsWrite = write;
    return write;
  };
  // Exact requests are owned here before their first await or child publication.
  const activeSessionRequests = new Set<{ sessionId: string; removed: boolean }>();
  // Volatile only. The Account change carrier still owns the observed frontier.
  const committedRowsBySessionId = new Map<string, DecryptedTranscriptRow[]>();
  const accountId = readAccountIdFromToken(params.credentials.token);
  const pendingRevisions = new Map<string, Readonly<{
    sessionId: string; seq: number; messageId?: string; revised?: boolean;
    eligibility?: MemorySessionInventoryObservation['eligibility'];
    cryptoInputs?: MemorySessionInventoryObservation['cryptoInputs'];
    indexableAppendUnchangedAfterSeq?: number;
  }>>();
  const observation = createMemoryExternalTranscriptObservation({ credentials: params.credentials,
    onChange: (refresh, cause) => {
      externalNeedsRefresh ||= refresh;
      if (cause === 'registry') {
        retireForPluginChange = true;
        void reloadSettings().catch(markFailure);
      }
      workLoop?.trigger();
    } });
  const markFailure = (_error: unknown) => {
    observedSessionIds.clear();
    snapshot = { ...snapshot, worker: { ...snapshot.worker, state: 'error', currentSessionId: null, currentPhase: null, idleGraceUntilMs: null } };
  };
  const withRetainedTranscript = async <T>(sessionId: string, signal: AbortSignal | undefined,
    use: (crypto: SessionStoredContentCryptoContext, rollbackRanges: readonly SessionRollbackRangeV1[]) => Promise<T>): Promise<T> => {
    const rawSession = await fetchSessionById({ reason: 'memory-change', projection: SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION,
      token: params.credentials.token, sessionId, signal });
    signal?.throwIfAborted();
    if (!rawSession || readSessionAccessProjectionRoleV1(rawSession) !== 'owner') throw new AccountEncryptionMaterialUnavailableError();
    const opened = await openSessionForRead({ credentials: params.credentials, rawSession, accountEncryptionMode: 'e2ee', includeRawOwnerMetadata: true });
    try {
      signal?.throwIfAborted();
      if (!opened.crypto) throw new AccountEncryptionMaterialUnavailableError();
      if (rawSession.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1) {
        if (!opened.rawOwnerMetadata) throw new AccountEncryptionMaterialUnavailableError();
        return await use(opened.crypto, opened.rawOwnerMetadata.history?.sessionRollbackRangesV1?.ranges ?? []);
      }
      return await use(opened.crypto, readSessionRollbackRangesV1FromMetadata(opened.ownerMetadata)?.ranges ?? []);
    } finally {
      if (opened.keyCustody === 'predecessor' && opened.crypto?.mode === 'e2ee') opened.crypto.ctx.encryptionKey.fill(0);
    }
  };
  const host: MemoryIndexerHost = {
    ...(params.acquireEmbeddingPack ? { acquireEmbeddingPack: params.acquireEmbeddingPack } : {}),
    ...(params.reportMissingEmbeddingPack ? { reportMissingEmbeddingPack: params.reportMissingEmbeddingPack } : {}),
    publish: next => {
      const priorDeadline = snapshot.nextWorkAtMs;
      snapshot = applyMemoryIndexerPublication(snapshot, next);
      for (const id of next.removedSessionIds ?? []) {
        startupRetainedSessionIds.delete(id);
        pendingArchivePurges.delete(id);
      }
      if (snapshot.nextWorkAtMs !== priorDeadline) workLoop?.trigger();
    },
    failed: markFailure,
    settled: () => {
      if (snapshot.worker.state === 'error') return;
      // A drained child has applied every revision of the Sessions it observed and holds no edit for.
      let applied = false;
      for (const id of unappliedRevisionSessionIds) {
        if (!observedSessionIds.has(id) || pendingRevisions.has(id) || snapshot.editedSessionIds.includes(id)) continue;
        unappliedRevisionSessionIds.delete(id);
        applied = true;
      }
      if (applied) void persistUnappliedRevisions().catch(error => {
        // The larger record on disk only revalidates those Sessions again.
        logger.warn('[memoryWorker] Applied revision record could not be written', error);
      });
      snapshot = { ...snapshot, worker: { ...snapshot.worker, state: desired.enabled ? 'idle' : 'disabled',
        currentSessionId: null, currentPhase: null, idleGraceUntilMs: null, activeOperations: [] },
        // The installed model stays usable: the next search loads it again. Only an unfinished download ends here.
        embeddings: snapshot.embeddings.runtimeState === 'downloading'
          ? { ...snapshot.embeddings, runtimeState: 'unavailable' } : snapshot.embeddings };
    },
    observeSessions: async ids => {
      const unseen = ids.filter(id => !observedSessionIds.has(id));
      for (const id of unseen) observedSessionIds.add(id);
      return unseen.filter(id => unappliedRevisionSessionIds.has(id));
    },
    readRetainedLocality: async (session, accountEncryptionMode, signal) => {
      signal?.throwIfAborted();
      const local = await readMemorySessionLocality({ ...params, session, accountEncryptionMode });
      signal?.throwIfAborted();
      return local;
    },
    readRetainedIndexPage: (request, signal) => withRetainedTranscript(request.sessionId, signal, (crypto, rollbackRanges) =>
      readIndexTranscriptPage({ ...request, token: params.credentials.token, crypto, rollbackRanges, signal })),
    readRetainedSemanticPage: (request, signal) => withRetainedTranscript(request.sessionId, signal, async (contentContext, rollbackRanges) => ({
      ...await fetchMemorySemanticTranscriptPage({ ...request, token: params.credentials.token, contentContext, rollbackRanges, signal }),
      sessionEncryptionMode: contentContext.mode,
    })),
    readExternalSources: async (refresh, signal) => {
      if (refresh || externalNeedsRefresh) {
        externalNeedsRefresh = false;
        try { await observation.refresh(desired, signal); }
        catch (error) { externalNeedsRefresh = true; throw error; }
      }
      return observation.takeSnapshot();
    },
    runHint: (request, signal) => runMemoryHintsExecutionRun({ ...request, credentials: params.credentials, machineId: params.machineId, signal }),
    commitHint: async (request, signal) => {
      signal?.throwIfAborted();
      const raw = await fetchSessionById({ reason: 'memory-change', projection: SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION, token: params.credentials.token, sessionId: request.sessionId, signal });
      signal?.throwIfAborted();
      if (!raw) return;
      const mode = resolveSessionStoredContentEncryptionMode(raw, request.sessionEncryptionMode === 'e2ee', { credentials: params.credentials });
      let ctx = mode === 'plain' ? null : resolveSessionEncryptionContextFromCredentials(params.credentials, raw);
      if (mode === 'e2ee' && !ctx) {
        const refreshed = await resolveSessionTransportContext({
          reason: 'memory-change', credentials: params.credentials, idOrPrefix: raw.id, exact: true, session: raw, signal,
        });
        if (!refreshed.ok || refreshed.mode !== 'e2ee') throw new AccountEncryptionMaterialUnavailableError();
        ctx = refreshed.ctx;
      }
      await commitMemorySystemRecords({ credentials: params.credentials, sessionId: request.sessionId, mode,
        ...(ctx ? { ctx } : {}), shard: { sessionId: request.sessionId, payload: request.shardPayload },
        synopsis: request.synopsisPayload ? { sessionId: request.sessionId, payload: request.synopsisPayload } : null, signal });
    },
  };
  const getIndexer = async (): Promise<MemoryIndexerConnection> => {
    await retirement;
    if (stopped) throw new Error('memory_worker_stopped');
    if (connection) return connection;
    if (connecting) return connecting;
    connectionLifetime = new AbortController();
    const pending = (async () => {
      const next = params.deps?.connectIndexer
        ? await params.deps.connectIndexer(host)
        : await connectProcessIndexer();
      if (stopped) { await next.retire(); throw new Error('memory_worker_stopped'); }
      connection = next;
      // The production service applies current policy in its private bootstrap;
      // only the source-test connection needs initialization at this boundary.
      try {
        if (params.deps?.connectIndexer) await next.applySettings(desired, connectionLifetime.signal);
      }
      catch (error) { connection = null; await next.retire(); throw error; }
      return next;
    })();
    connecting = pending;
    try { return await pending; }
    catch (error) { if (!connectionLifetime.signal.aborted) markFailure(error); throw error; }
    finally { if (connecting === pending) connecting = null; }
  };
  const connectProcessIndexer = async (): Promise<MemoryIndexerConnection> => {
    const { connectProcessMemoryIndexer } = await import('./processMemoryIndexer');
    const selected = desired.conversationSearch.indexExternal;
    const lease = selected.enabled && selected.agents.length
      ? await (await import('@/plugins/runtime/reload/runtimeLease')).acquireAuthoritativePluginRuntimeRegistryLease()
      : null;
    try {
      const registry = lease?.registry;
      const pluginIds = registry ? [...new Set(registry.contributes.agents
        .filter(agent => selected.agents.includes(agent.id)).flatMap(agent => agent.identity ? [agent.identity.pluginId] : []))] : [];
      if (pluginIds.length && (!registry?.readAdmittedBackgroundServicePlugins || !registry.prepareBackgroundServiceProcessAgentServices)) {
        throw new Error('memory_indexer_admitted_readers_unavailable');
      }
      const indexer = await connectProcessMemoryIndexer({ credentials: params.credentials, machineId: params.machineId,
        host, readSettings: () => desired,
        readIndexesQualified: () => snapshot.indexesQualified
          && snapshot.settings.includeArchivedSessions === desired.includeArchivedSessions,
        plugins: registry?.readAdmittedBackgroundServicePlugins?.(pluginIds),
        ...(registry?.prepareBackgroundServiceProcessAgentServices ? { pluginHost: {
          prepareAgentInvocationServices: request => registry.prepareBackgroundServiceProcessAgentServices!(request),
          openManagedEndpointRead: async ({ agentId, occurrenceId, source, signal }) => {
            const [{ readRegistryCatalogHook }, { openBackgroundServiceManagedEndpointRead }, { resolveAgentContributionQualifiedId }] = await Promise.all([
              import('@/agent/catalog/runtimeEntry'), import('@/plugins/runtime/lifecycle/contributions/backgroundServiceManagedEndpointRead'),
              import('@/plugins/projection/registry/agentRoutingIdentity'),
            ]);
            await readRegistryCatalogHook(registry, agentId, entry => entry);
            const runtime = registry.agentRuntimesByAgentId.get(agentId);
            if (!runtime?.externalSessionsManagedEndpointRead || runtime.occurrenceId !== occurrenceId || !runtime.isCurrent()) {
              throw new Error('memory_indexer_agent_endpoint_unavailable');
            }
            return await openBackgroundServiceManagedEndpointRead(runtime.externalSessionsManagedEndpointRead, {
              identity: { pluginId: runtime.pluginId, agentId, occurrenceId, sourceCustody: runtime.sourceCustody,
                contributionQualifiedId: resolveAgentContributionQualifiedId({ pluginId: runtime.pluginId, localId: runtime.localAgentId }) },
              source, signal,
            });
          },
        } } : {}),
      });
      return { ...indexer, retire: async () => { try { await indexer.retire(); } finally { await lease?.release(); } } };
    } catch (error) { await lease?.release(); throw error; }
  };
  const call = async <T>(run: (indexer: MemoryIndexerConnection, signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> => {
    signal?.throwIfAborted();
    const indexer = await getIndexer();
    const operationSignal = signal ? AbortSignal.any([signal, connectionLifetime.signal]) : connectionLifetime.signal;
    operationSignal.throwIfAborted();
    try { return await run(indexer, operationSignal); }
    catch (error) { if (!operationSignal.aborted) markFailure(error); throw error; }
  };
  const callWithRevisions = (run?: (indexer: MemoryIndexerConnection, signal: AbortSignal) => Promise<void>, signal?: AbortSignal) => (
    call(async (indexer, operationSignal) => {
      const revisions = new Map(pendingRevisions);
      const observations = [...revisions.values()].flatMap(change => {
        if (change.eligibility === undefined) return [];
        const rows = committedRowsBySessionId.get(change.sessionId);
        const frontier = change.eligibility?.observedSeq ?? 0;
        const committedRows = change.revised ? undefined : rows?.filter(row => row.seq <= frontier);
        if (rows) {
          const later = change.revised ? [] : rows.filter(row => row.seq > frontier);
          if (later.length) committedRowsBySessionId.set(change.sessionId, later);
          else committedRowsBySessionId.delete(change.sessionId);
        }
        return [{ sessionId: change.sessionId, eligibility: change.eligibility, cryptoInputs: change.cryptoInputs, committedRows,
          indexableAppendUnchangedAfterSeq: change.revised ? undefined : change.indexableAppendUnchangedAfterSeq }];
      });
      await Promise.all([
        ...[...revisions.values()].filter(change => change.revised).map(({ sessionId, seq, messageId }) =>
          indexer.revise({ sessionId, seq, ...(messageId ? { messageId } : {}) }, operationSignal)),
        ...(observations.length ? [indexer.inventory(operationSignal, observations)] : []),
        ...(run ? [run(indexer, operationSignal)] : []),
      ]);
      for (const change of revisions.values()) {
        if (pendingRevisions.get(change.sessionId) === change && !snapshot.editedSessionIds.includes(change.sessionId)) pendingRevisions.delete(change.sessionId);
      }
      return revisions;
    }, signal)
  );
  const stopLoops = async () => {
    const priorWork = workLoop;
    workLoop = null; loopPolicy = null;
    await priorWork?.stop();
  };
  const retireIndexer = async () => {
    // A retired child cannot deliver another status publication. Retirement
    // owns withdrawal of its volatile grace, just as failure does above.
    snapshot = { ...snapshot, worker: { ...snapshot.worker, idleGraceUntilMs: null,
      currentPhase: snapshot.worker.currentPhase === 'idle_grace' ? null : snapshot.worker.currentPhase } };
    connectionLifetime.abort();
    searchSummaryReader?.close();
    searchSummaryReader = null;
    searchDeepReader?.close();
    searchDeepReader = null;
    observedSessionIds.clear();
    const prior = connection;
    const priorConnecting = connecting;
    connection = null;
    retirement = (async () => {
      await stopLoops();
      const indexer = prior ?? await priorConnecting?.catch(() => null);
      // A pending factory can publish its connection after retirement began.
      // It belongs to this drain, never to the next settings occurrence.
      if (connection === indexer) connection = null;
      await indexer?.retire();
    })();
    await retirement;
  };
  const hasArchivedChange = async (signal?: AbortSignal): Promise<boolean> => {
    if (desired.includeArchivedSessions) return false;
    try {
      const archived = await collectRetainedSessionInventoryVisibility({
        retainedSessionIds: withReaders(retainedIds), scopes: ['archived'], signal,
        fetchInventoryPage: args => fetchSessionInventoryPage({ token: params.credentials.token,
          limit: desired.worker.sessionListPageLimit, ...args }),
      });
      signal?.throwIfAborted();
      if (archived.size > 0) return true;
      snapshot = { ...snapshot, settings: { ...snapshot.settings, includeArchivedSessions: false } };
    } catch (error) {
      signal?.throwIfAborted();
      // Retained rows may still be archived. Preserve the existing truthful
      // effective-policy projection until observation/purge succeeds.
      snapshot = { ...snapshot, settings: { ...snapshot.settings, includeArchivedSessions: true } };
      logger.debug('[memoryWorker] Archived observation incomplete', { message: error instanceof Error ? error.message : String(error) });
    }
    return false;
  };
  const startLoops = async () => {
    if (!configuration.isDaemonProcess || !desired.enabled || stopped) return;
    const policy = JSON.stringify(desired.worker);
    if (loopPolicy === policy && workLoop) return;
    await stopLoops();
    loopPolicy = policy;
    workLoop = startSingleFlightIntervalLoop({
      intervalMs: desired.worker.tickIntervalMs,
      task: async signal => {
        if (launchActivity?.hasInFlightRequests()) {
          if (!pendingSessionChanges.size || launchDeferral?.reported) return { nextAutomaticRunAfterMs: null };
          const now = Date.now();
          launchDeferral ??= { startedAtMs: now, reported: false };
          const waitedMs = now - launchDeferral.startedAtMs;
          const untilDiagnosticMs = DEFAULT_SESSION_SPAWN_OPERATION_TIMEOUT_MS - waitedMs;
          if (untilDiagnosticMs > 0) return { nextAutomaticRunAfterMs: untilDiagnosticMs };
          launchDeferral.reported = true;
          logger.warn('[memoryWorker] Session eligibility is waiting for launch settlement', {
            waitedMs, pendingSessions: pendingSessionChanges.size,
          });
          return { nextAutomaticRunAfterMs: null };
        }
        if (pendingSessionChanges.size > 0) {
          const attempt = new AbortController();
          activeChangeRead = attempt;
          const lifetime = AbortSignal.any([signal, connectionLifetime.signal]);
          const readSignal = AbortSignal.any([lifetime, attempt.signal]);
          try {
            await runPendingSessionChanges(lifetime, readSignal);
          } catch (error) {
            if (!readSignal.aborted) throw error;
          } finally {
            activeChangeRead = null;
          }
          if (readSignal.aborted) return { nextAutomaticRunAfterMs: null };
        }
        const deadlineDue = snapshot.nextWorkAtMs != null && snapshot.nextWorkAtMs <= Date.now();
        const needsTick = policyWorkRequested || externalNeedsRefresh || observation.hasPendingChanges() || deadlineDue
          || [...pendingRevisions.values()].some(change => change.revised && change.eligibility === undefined);
        if (needsTick || pendingRevisions.size > 0) {
          policyWorkRequested = false;
          try { await callWithRevisions(needsTick ? (indexer, signal) => indexer.tick(signal) : undefined, signal); }
          catch (error) {
            if (!signal.aborted) {
              markFailure(error);
              logger.debug('[memoryWorker] Tick failed', { message: error instanceof Error ? error.message : String(error) });
            }
            // Failure is visible; a later real change/explicit refresh retries.
            return { nextAutomaticRunAfterMs: null };
          }
        }
        return { nextAutomaticRunAfterMs: snapshot.nextWorkAtMs == null ? null : snapshot.nextWorkAtMs - Date.now() };
      },
      onError: error => {
        markFailure(error);
        logger.warn('[memoryWorker] Scheduled Session observation failed', { message: error instanceof Error ? error.message : String(error) });
      },
    });
    // Policy admission already inventories in its first child tick. Starting
    // a concurrent observation here would re-admit that same initial frontier.
    workLoop.trigger();
  };
  const coversWithdrawal = (retry: Withdrawal, failed: Withdrawal): boolean => {
    if (retry.kind === 'remove' && failed.kind === 'remove') {
      const requested = new Set(retry.sessionIds);
      return failed.sessionIds.every(id => requested.has(id));
    }
    return retry.kind === 'reset' && failed.kind === 'reset';
  };
  const serializeSettings = (run: () => Promise<void>, recovery?: true | Withdrawal) => {
    const next = settingsOperation.catch(error => {
      if (failedWithdrawal) {
        if (!recovery || recovery === true || !coversWithdrawal(recovery, failedWithdrawal)) throw error;
      } else if (recovery !== true) throw error;
    }).then(async () => {
      try {
        await run();
        if (recovery && recovery !== true && failedWithdrawal && coversWithdrawal(recovery, failedWithdrawal)) {
          failedWithdrawal = undefined;
        }
      } catch (error) {
        // Only this operation's own started failure supplies an unsatisfied
        // withdrawal, never a rejected preceding policy admission.
        if (recovery && recovery !== true) failedWithdrawal = recovery;
        throw error;
      }
    });
    settingsOperation = next;
    return next;
  };
  const waitForReady = async (signal?: AbortSignal): Promise<void> => {
    let incumbent: Promise<void>;
    do {
      incumbent = settingsOperation;
      if (signal) await waitForObservation(incumbent, signal);
      else await incumbent;
    } while (incumbent !== settingsOperation);
    if (stopped) throw new Error('memory_worker_stopped');
  };
  const applySettings = async (next: MemorySettingsV1, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const changed = JSON.stringify(next) !== JSON.stringify(desired);
    if (settingsApplied && !changed && !retireForPluginChange) {
      if (next.enabled && await hasArchivedChange(signal)) {
        await callWithRevisions((indexer, signal) => indexer.inventory(signal), signal);
      }
      await startLoops();
      return;
    }
    settingsApplied = false;
    policyWorkRequested = next.enabled;
    if (changed || retireForPluginChange) {
      // Prior-policy rows are not qualified for the replacement occurrence,
      // including when its process fails before publishing its first facts.
      snapshot = { ...snapshot, indexesQualified: false };
      discardPendingEligibility();
      await retireIndexer();
      const registryChanged = retireForPluginChange;
      retireForPluginChange = false;
      await observation.configure(next, desired, registryChanged);
    }
    desired = next;
    externalNeedsRefresh ||= changed;
    if (!next.enabled) {
      await retireIndexer();
      await observation.refresh(next, signal ?? new AbortController().signal);
      if (next.deleteOnDisable) {
        await Promise.allSettled([unappliedRevisionsWrite]);
        // Built-in packs belong to Local Models. This directory owns the indexes and custom embedding cache.
        await rm(paths.memoryDir, { recursive: true, force: true });
        startupRetainedSessionIds.clear();
        pendingArchivePurges.clear();
        pendingSessionChanges.clear();
        launchDeferral = null;
      }
      snapshot = { ...snapshot, settings: next, indexesQualified: false,
        embeddings: buildUnavailableMemoryEmbeddingsDiagnostics(next.embeddings),
        worker: { ...snapshot.worker, state: 'disabled', currentSessionId: null, currentPhase: null, idleGraceUntilMs: null, activeOperations: [] } };
      settingsApplied = true;
      return;
    }
    await ensureProtectedLocalStateDirectory(paths.memoryDir, { authority: 'owned' });
    const existing = connection;
    const indexer = await getIndexer();
    if (existing || !params.deps?.connectIndexer) await timeWebLatencyPhase('memory.startup.policy',
      () => indexer.applySettings(next, signal ? AbortSignal.any([signal, connectionLifetime.signal]) : connectionLifetime.signal));
    if (!retainedRowsRead) await readRetainedRows();
    await startLoops();
    settingsApplied = true;
  };
  const reloadSettings = (signal?: AbortSignal) => serializeSettings(async () => {
    if (stopped) return;
    signal?.throwIfAborted();
    try { await applySettings(await readMemorySettingsFromDisk(), signal); }
    catch (error) { settingsApplied = false; throw error; }
  }, true);
  const withReaders = <T>(read: (tier1: SummaryShardIndexReader | null, deep: DeepIndexReader | null) => T): T => {
    let tier1: SummaryShardIndexReader | null = null;
    let deep: DeepIndexReader | null = null;
    try {
      if (existsSync(paths.tier1DbPath)) tier1 = openSummaryShardIndexReader({ dbPath: paths.tier1DbPath });
      if (existsSync(paths.deepDbPath)) deep = openDeepIndexReader({ dbPath: paths.deepDbPath });
      return read(tier1, deep);
    } finally { deep?.close(); tier1?.close(); }
  };
  const retainedIds = (tier1: SummaryShardIndexReader | null, deep: DeepIndexReader | null) => {
    const ids = new Set(tier1?.listIndexedSessionIds().filter(id => !isExternalMemoryStorageId(id)) ?? []);
    const externalIds = new Set(deep?.listExternalSourceStates().map(state => state.sessionId) ?? []);
    for (const id of deep?.listIndexedSessionIds() ?? []) if (!externalIds.has(id)) ids.add(id);
    return [...ids];
  };
  const indexesAreBehind = () => isSummaryShardIndexBehind(paths.tier1DbPath) || isDeepIndexBehind(paths.deepDbPath);
  const readRetainedRows = async () => {
    for (const id of withReaders(retainedIds)) startupRetainedSessionIds.add(id);
    retainedRowsRead = true;
    const record = await readFile(unappliedRevisionsPath, 'utf8').then(text => JSON.parse(text) as unknown, () => null);
    const recorded = record && typeof record === 'object' && 'v' in record && record.v === 1 && 'sessionIds' in record
      && Array.isArray(record.sessionIds) && record.sessionIds.every(id => typeof id === 'string') ? record.sessionIds as string[] : null;
    for (const id of recorded ?? startupRetainedSessionIds) {
      if (startupRetainedSessionIds.has(id) || !launchActivity) unappliedRevisionSessionIds.add(id);
      if (launchActivity && recorded) pendingSessionChanges.set(id, { sessionId: id });
    }
  };
  /**
   * The last Session read that admitted each Session, with its eligibility under this settings basis.
   * Only the transcript seq and owner-metadata locality can move an admitted Session's Memory inputs
   * (archive, removal and access have their own carriers; a later `updatedAt` only widens selection),
   * so a change row that pushes the seq and proves locality unchanged needs no Session read.
   */
  const pushedAdmissions = new Map<string, Readonly<{ basis: MemorySettingsV1;
    acceptsCommittedRows: boolean;
    rollbackRangeCount: number;
    eligibility: NonNullable<ReturnType<typeof resolveMemoryInventorySessionEligibility>> }>>();
  const hasAdmittedSessionWork = (sessionId: string) => observedSessionIds.has(sessionId) || pendingRevisions.has(sessionId)
    || [...activeSessionRequests].some(request => request.sessionId === sessionId)
    || snapshot.candidateSessionIds.includes(sessionId) || snapshot.editedSessionIds.includes(sessionId)
    || snapshot.worker.currentSessionId === sessionId
    || snapshot.worker.activeOperations?.some(operation => operation.sessionIds.includes(sessionId))
    || snapshot.observedSeqBySessionId.some(([id]) => id === sessionId);
  const hasSessionWork = (sessionId: string) => hasAdmittedSessionWork(sessionId)
    // Only the writer can look into files of an earlier version, so it is asked about every Session.
    || (!retainedRowsRead && indexesAreBehind())
    || withReaders((tier1, deep) => tier1?.hasSessionIndexData(sessionId) === true || deep?.hasSessionIndexData(sessionId) === true);
  function discardPendingEligibility() {
    pushedAdmissions.clear();
    committedRowsBySessionId.clear();
    for (const [id, change] of pendingRevisions) {
      if (change.revised) {
        const { eligibility: _eligibility, cryptoInputs: _cryptoInputs, ...revision } = change;
        pendingRevisions.set(id, revision);
      } else pendingRevisions.delete(id);
    }
  }
  const forgetPendingSessionObservations = (sessionIds: readonly string[]) => {
    for (const id of sessionIds) {
      observedSessionIds.delete(id);
      pendingRevisions.delete(id);
      pushedAdmissions.delete(id);
      committedRowsBySessionId.delete(id);
    }
    for (const request of activeSessionRequests) if (sessionIds.includes(request.sessionId)) request.removed = true;
  };
  const resolveDocumentSearchScope = async (scope: MemorySearchQueryV1['scope'], signal?: AbortSignal): Promise<MemoryDocumentSearchScope> => {
    await waitForReady(signal);
    signal?.throwIfAborted();
    if (stopped || !desired.enabled || !snapshot.indexesQualified) return { state: 'unavailable', eligibleDocuments: [] };
    const basis = desired;
    return await syncMemoryDocuments({ credentials: params.credentials, machineId: params.machineId, scope,
      includeArchivedSessions: basis.includeArchivedSessions, signal,
      getServerFeaturesSnapshot: params.getServerFeaturesSnapshot,
      readProjectContext: (projectRef, signal) => readCliProjectPromptStackContext({ credentials: params.credentials, projectRef, signal }),
      // The writer is its own process. A search does not wait for it to start when the index already holds these documents.
      writeIndex: async (update, signal) => {
        if (withReaders((_tier1, deep) => deep?.holdsDocumentIndexData(update) === true)) return;
        await call((indexer, signal) => indexer.indexDocuments(update, signal), signal);
      },
      assertCurrent: () => { if (stopped || desired !== basis) throw new Error('memory_document_scope_changed'); } });
  };
  const unsubscribeInstall = subscribeOptionalRuntimeInstallSuccess(key => {
    const embeddings = snapshot.embeddings;
    if (key !== INSTALLABLE_KEYS.LOCAL_EMBEDDINGS || !desired.enabled || !connection
      || embeddings.providerKind !== 'local_transformers' || !embeddings.usingFallback
      || embeddings.runtimeState === 'downloading') return;
    void call((indexer, signal) => indexer.retryEmbeddings(signal)).catch(markFailure);
  });
  const initialization = serializeSettings(async () => {
    if (stopped) return;
    const initialSettings = await timeWebLatencyPhase('memory.startup.settingsRead', readMemorySettingsFromDisk);
    if (stopped) return;
    if (!indexesAreBehind()) await readRetainedRows();
    snapshot = { ...snapshot, settings: initialSettings,
      embeddings: buildUnavailableMemoryEmbeddingsDiagnostics(initialSettings.embeddings),
      worker: { ...snapshot.worker, state: initialSettings.enabled ? 'indexing' : 'disabled' } };
    await applySettings(initialSettings);
  });
  void initialization.catch(error => {
    if (stopped) return;
    markFailure(error);
    logger.warn('[memoryWorker] Initial policy admission failed; awaiting explicit settings recovery');
  });
  const readChangedSessions = async (sessionIds: readonly string[], signal: AbortSignal) => {
    const token = params.credentials.token;
    if (sessionIds.length > 1) {
      try {
        return await fetchSessionRecordsBatch({ token, sessionIds, signal, reason: 'memory-change',
          projection: SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION });
      } catch (error) {
        if (!isSessionReadBatchUnsupported(error)) throw error;
        logger.infoFile('[memoryWorker] Home lacks Session batch reads; using exact eligibility reads');
      }
    }
    const sessions = new Map<string, RawSessionRecord | null>();
    for (const sessionId of sessionIds) {
      signal.throwIfAborted();
      sessions.set(sessionId, await fetchSessionById({ reason: 'memory-change', projection: SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION, token, sessionId, signal }));
    }
    return sessions;
  };

  const reconcileSessionChanges = async (
    relevant: readonly DeferredMemorySessionChange[],
    lifetime: AbortSignal,
    signal: AbortSignal,
  ) => {
    const basis = desired;
    signal.throwIfAborted();
    const requests: { change: DeferredMemorySessionChange; request: { sessionId: string; removed: boolean } }[] = [];
    const probes = new Set<{ sessionId: string; removed: boolean }>();
    try {
      for (const change of relevant) {
        const { sessionId } = change;
        const pushedSeq = change.pushed?.transcriptSeq;
        const known = startupRetainedSessionIds.has(sessionId) || unappliedRevisionSessionIds.has(sessionId)
          || hasSessionWork(sessionId);
        if (pushedSeq === 0 && !known) continue;
        const held = pushedAdmissions.get(sessionId);
        if (held && held.basis === desired && pushedSeq !== undefined && change.pushed?.localityUnchanged === true
          && hasAdmittedSessionWork(sessionId)) {
          const pending = pendingRevisions.get(sessionId);
          const observed = pending?.eligibility ? pending.eligibility.observedSeq : snapshot.observedSeqBySessionId.find(([id]) => id === sessionId)?.[1];
          if (observed !== undefined && pushedSeq <= observed) continue;
          const eligibility = { ...held.eligibility, observedSeq: pushedSeq };
          pushedAdmissions.set(sessionId, { ...held, eligibility });
          pendingRevisions.set(sessionId, { ...pending, sessionId,
            seq: Math.max(pending?.seq ?? 0, pushedSeq), eligibility,
            indexableAppendUnchangedAfterSeq: change.pushed.indexableAppendUnchanged
              ? pending?.indexableAppendUnchangedAfterSeq ?? observed
              : undefined });
          workLoop?.trigger();
          continue;
        }
        // Register with withdrawal before probing Home or opening metadata.
        const request = { sessionId, removed: false };
        activeSessionRequests.add(request);
        probes.add(request);
        requests.push({ change, request });
      }
      const sessionIds = requests.flatMap(({ request }) => request.removed ? [] : [request.sessionId]);
      if (!sessionIds.length) return;
      const [sessions, currentness] = await Promise.all([
        readChangedSessions(sessionIds, signal),
        readRequesterAccountEncryptionCurrentness({ token: params.credentials.token, signal }),
      ]);
      // Locality is a read: one lazy history lease for the batch, read only for a Session current custody cannot open.
      const sessionOwnerFacts = await withStoredCredentialRecoveryHistory(params.credentials, async () => {
        const facts = new Map<string, Awaited<ReturnType<typeof readMemorySessionOwnerFacts>>>();
        for (const session of sessions.values()) {
          if (!session) continue;
          facts.set(session.id, await readMemorySessionOwnerFacts({ ...params, session, accountEncryptionMode: currentness.mode }));
        }
        return facts;
      });
      for (const { change, request } of requests) {
        signal.throwIfAborted();
        if (stopped || desired !== basis) return;
        if (request.removed) continue;
        const session = sessions.get(change.sessionId);
        const owner = sessionOwnerFacts.get(change.sessionId);
        if (owner === null) continue;
        const eligibility = session && owner?.local === true
          ? resolveMemoryInventorySessionEligibility({ session, backfillPolicy: basis.backfillPolicy,
            includeArchivedSessions: basis.includeArchivedSessions, enabledAtMs: basis.enabledAtMs ?? 0, nowMs: Date.now() }) : null;
        if (!session || !eligibility || owner?.local !== true) {
          // This ineligible read cannot write; only other admitted work needs removal.
          pushedAdmissions.delete(change.sessionId);
          committedRowsBySessionId.delete(change.sessionId);
          activeSessionRequests.delete(request);
          if (!hasSessionWork(change.sessionId)) continue;
          forgetPendingSessionObservations([change.sessionId]);
          const loop = workLoop; loop?.pause();
          // Finish a withdrawal once discovered, even if a launch pauses later eligibility work.
          try {
            await call((indexer, signal) => indexer.inventory(signal, [{ sessionId: change.sessionId, eligibility: null }]), lifetime);
            startupRetainedSessionIds.delete(change.sessionId);
          }
          finally { if (!stopped && desired.enabled && workLoop === loop) loop?.resume(); }
          continue;
        }
        if (owner.mode === null) continue;
        const pending = pendingRevisions.get(change.sessionId);
        const observed = pending?.eligibility ? pending.eligibility.observedSeq : snapshot.observedSeqBySessionId.find(([id]) => id === change.sessionId)?.[1];
        const acceptsCommittedRows = readSessionAccessProjectionRoleV1(session) === 'owner';
        if (!acceptsCommittedRows) committedRowsBySessionId.delete(change.sessionId);
        const rollbackRangeCount = owner.rollbackRanges.length;
        // Rewind appends owner ranges without advancing the physical transcript.
        const rewound = rollbackRangeCount > (pushedAdmissions.get(change.sessionId)?.rollbackRangeCount ?? 0);
        pushedAdmissions.set(change.sessionId, { basis, eligibility, acceptsCommittedRows, rollbackRangeCount });
        if (!rewound && observed !== undefined && observed === eligibility.observedSeq) continue;
        pendingRevisions.set(change.sessionId, { ...pending, sessionId: change.sessionId,
          seq: Math.max(pending?.seq ?? 0, eligibility.observedSeq ?? 0), eligibility,
          revised: rewound || pending?.revised,
          indexableAppendUnchangedAfterSeq: change.transcriptSuffix && change.transcriptSuffix.observedSeq === eligibility.observedSeq
            ? change.transcriptSuffix.unchangedAfterSeq : undefined,
          cryptoInputs: { encryptionMode: owner.mode, dataEncryptionKey: session.dataEncryptionKey,
            effectiveAccess: session.effectiveAccess, share: session.share,
            metadataLayoutVersion: session.metadataLayoutVersion, metadata: session.metadata, rollbackRanges: owner.rollbackRanges },
        });
        // Do not hold the change carrier behind transcript/index IO.
        workLoop?.trigger();
      }
    } finally {
      for (const request of probes) activeSessionRequests.delete(request);
    }
  };

  async function runPendingSessionChanges(lifetime: AbortSignal, signal: AbortSignal): Promise<void> {
    const changes: DeferredMemorySessionChange[] = [];
    for (const change of pendingSessionChanges.values()) {
      changes.push(change);
      if (changes.length === ACCOUNT_CHANGES_PAGE_LIMIT_V1) break;
    }
    await reconcileSessionChanges(changes, lifetime, signal);
    signal.throwIfAborted();
    for (const change of changes) {
      const { sessionId } = change;
      if (pendingSessionChanges.get(sessionId) !== change) continue;
      pendingSessionChanges.delete(sessionId);
      // The eligibility read can admit an index update that survives only as a dirty ID.
      if (pendingRevisions.has(sessionId)) unappliedRevisionSessionIds.add(sessionId);
    }
    await persistUnappliedRevisions().catch(error => {
      // The earlier durable receipt remains conservative and may replay exact observations.
      logger.warn('[memoryWorker] Applied Session eligibility could not be recorded', error);
    });
    if (pendingSessionChanges.size) workLoop?.trigger();
    else launchDeferral = null;
  }

  const noteSessionChanges = async (changes: readonly MemorySessionChange[], pageSignal?: AbortSignal) => {
    // Activity and presence writes leave Memory eligibility and observedSeq unchanged.
    const relevant = changes.filter(change => change.memoryInputsChanged !== false);
    if (relevant.length === 0) return;
    await waitForReady(pageSignal);
    if (stopped || !desired.enabled) return;
    const lifetime = pageSignal ? AbortSignal.any([connectionLifetime.signal, pageSignal]) : connectionLifetime.signal;
    lifetime.throwIfAborted();
    if (!launchActivity || !workLoop) return await reconcileSessionChanges(relevant, lifetime, lifetime);

    for (const change of relevant) {
      const { sessionId } = change;
      const queued = pendingSessionChanges.get(sessionId);
      if (!queued) {
        pendingSessionChanges.set(sessionId, change);
        continue;
      }
      // Coalescing still requires an exact locality read. A consecutive append proof
      // can cover the suffix after the previous observation, never its unchecked prefix.
      const priorSeq = queued.transcriptSuffix?.observedSeq ?? queued.pushed?.transcriptSeq;
      const observedSeq = change.pushed?.transcriptSeq;
      if (observedSeq === undefined) {
        pendingSessionChanges.set(sessionId, { sessionId });
        continue;
      }
      const unchangedAfterSeq = change.pushed?.indexableAppendUnchanged && priorSeq !== undefined
        && (observedSeq === priorSeq || observedSeq === priorSeq + 1)
        ? queued.transcriptSuffix?.unchangedAfterSeq ?? priorSeq : undefined;
      // Only an uninterrupted series of explicit zeros proves an empty transcript.
      // Keep the suffix for known Sessions, without carrying forward a locality proof.
      pendingSessionChanges.set(sessionId, { sessionId, transcriptSuffix: { observedSeq, unchangedAfterSeq },
        ...(queued.pushed?.transcriptSeq === 0 && observedSeq === 0 ? { pushed: { transcriptSeq: 0 } } : {}),
      });
    }
    await persistUnappliedRevisions();
    lifetime.throwIfAborted();
    workLoop?.trigger();
  };

  return {
    waitForReady,
    reloadSettings,
    stop: () => {
      if (stopPromise) return stopPromise;
      stopped = true;
      committedRowsBySessionId.clear();
      connectionLifetime.abort();
      unsubscribeInstall();
      unsubscribeLaunchActivity?.();
      stopPromise = (async () => {
        // Join failed/cancelled admission too; it must not skip physical cleanup.
        await Promise.allSettled([settingsOperation]);
        try { await retireIndexer(); }
        finally { await Promise.allSettled([unappliedRevisionsWrite]); await observation.dispose(); }
      })();
      return stopPromise;
    },
    clearIndex: async signal => {
      await waitForReady(signal);
      signal?.throwIfAborted();
      if (stopped) return Promise.reject(new Error('memory_worker_stopped'));
      if (clearPromise) return clearPromise;
      clearPromise = serializeSettings(async () => {
        const prior = desired;
        await retireIndexer();
        try {
          signal?.throwIfAborted();
          for (const path of [paths.tier1DbPath, paths.deepDbPath]) {
            for (const suffix of ['', '-wal', '-shm']) await rm(path + suffix, { force: true });
          }
          snapshot = { ...snapshot, indexesQualified: false, candidateSessionIds: [], observedSeqBySessionId: [], editedSessionIds: [], externalSources: [] };
          observedSessionIds.clear();
          discardPendingEligibility();
          pendingRevisions.clear();
          startupRetainedSessionIds.clear();
          pendingArchivePurges.clear();
        } finally { externalNeedsRefresh = true; settingsApplied = false; await applySettings(prior); }
      }).finally(() => { clearPromise = null; });
      return clearPromise;
    },
    ensureUpToDate: async (sessionId, signal) => {
      signal?.throwIfAborted();
      if (stopped) return;
      const request = sessionId ? { sessionId, removed: false } : undefined;
      if (request) activeSessionRequests.add(request);
      try {
        await reloadSettings(signal);
        if (!desired.enabled || request?.removed) return;
        const admittedRevisions = await callWithRevisions((indexer, signal) => indexer.refresh(sessionId, signal), signal);
        if (request?.removed) return;
        // A real revision can arrive while a source read is in flight. Keep
        // that newer fact until its own command and scheduler turn settle.
        if ([...pendingRevisions].some(([id, change]) => admittedRevisions.get(id) !== change)) await callWithRevisions(async () => {}, signal);
        await resolveDocumentSearchScope(sessionId ? { type: 'session', sessionId } : { type: 'global' }, signal);
      } catch (error) {
        // First observation can precede a cancelled retained-snapshot read.
        // The next child must still validate that snapshot's same-seq edits.
        if (signal?.aborted) {
          if (sessionId) observedSessionIds.delete(sessionId);
          else observedSessionIds.clear();
        }
        throw error;
      } finally { if (request) activeSessionRequests.delete(request); }
    },
    noteSessionChanges,
    noteSessionChanged: change => noteSessionChanges([change]),
    noteCommittedRows: async batch => {
      if (!accountId || accountId !== batch.accountId) return false;
      await waitForReady();
      const held = pushedAdmissions.get(batch.sessionId);
      if (stopped || !desired.enabled || desired.indexMode !== 'deep' || !held?.acceptsCommittedRows || held.basis !== desired
        || !hasAdmittedSessionWork(batch.sessionId)) return false;
      const frontier = held.eligibility.observedSeq;
      if (frontier === undefined) return false;
      const incoming = batch.rows.filter(row => row.seq > frontier);
      if (!incoming.length) return false;
      const bySeq = new Map((committedRowsBySessionId.get(batch.sessionId) ?? [])
        .filter(row => row.seq > frontier).map(row => [row.seq, row]));
      for (const row of incoming) bySeq.set(row.seq, row);
      const rows = [...bySeq.values()].sort((left, right) => left.seq - right.seq);
      committedRowsBySessionId.set(batch.sessionId, rows.slice(-configuration.memoryMaxTranscriptWindowMessages));
      return true;
    },
    noteSessionTranscriptRevised: async change => {
      await waitForReady();
      if (stopped) return;
      // Append hints are cursor-blocking and must never open SQLite readers.
      // A never-admitted Session reads current content on its first normal admission.
      if (!startupRetainedSessionIds.has(change.sessionId) && !hasAdmittedSessionWork(change.sessionId)) return;
      // Durable before the Account cursor can advance past this revision.
      if (!unappliedRevisionSessionIds.has(change.sessionId)) {
        unappliedRevisionSessionIds.add(change.sessionId);
        await persistUnappliedRevisions();
      }
      pendingRevisions.set(change.sessionId, { ...pendingRevisions.get(change.sessionId), ...change, revised: true });
      // Receipt must not hold the Account change stream behind transcript IO.
      // The incumbent single-flight work pump carries this fact to the child.
      workLoop?.trigger();
    },
    attachExternalObservation: next => {
      const detach = observation.attach(next);
      return detach;
    },
    readExternalTranscriptPage: async (request, signal) => {
      await waitForReady(signal);
      return await call((indexer, signal) => indexer.readExternalPage(request, signal), signal);
    },
    embedQuery: async (text, signal) => {
      await waitForReady(signal);
      const result = await call((indexer, signal) => indexer.embedQuery(text, signal), signal);
      return result && { ...result, vector: Float32Array.from(result.vector) };
    },
    resolveDocumentSearchScope,
    removeSessions: ids => {
      const requested = [...new Set(ids.map(id => id.trim()).filter(Boolean))];
      const admitted = new Set(requested.filter(id => hasAdmittedSessionWork(id)
        || failedWithdrawal?.kind === 'remove' && failedWithdrawal.sessionIds.includes(id)));
      const withdrawal: { kind: 'remove'; sessionIds: readonly string[] } = { kind: 'remove', sessionIds: requested };
      // Withdraw already-admitted writes immediately. Queue the physical purge
      // before returning, so pending readers cannot overtake a pre-ready revoke.
      forgetPendingSessionObservations(requested);
      const loop = workLoop; loop?.pause();
      return serializeSettings(async () => {
        // Keep the selection made before withdrawing pending observations,
        // and include any writer facts published while initial admission ran.
        const selected = requested.filter(id => admitted.has(id) || hasSessionWork(id));
        if (selected.length) {
          withdrawal.sessionIds = selected;
          forgetPendingSessionObservations(selected);
          await call((indexer, signal) => indexer.removeSessions(selected, signal));
          for (const id of selected) startupRetainedSessionIds.delete(id);
        }
        let removedDeferredChange = false;
        for (const id of requested) {
          removedDeferredChange = pendingSessionChanges.delete(id) || removedDeferredChange;
        }
        if (removedDeferredChange) {
          if (!pendingSessionChanges.size) launchDeferral = null;
          await persistUnappliedRevisions();
        }
      }, withdrawal).finally(() => { if (!stopped && desired.enabled && workLoop === loop) loop?.resume(); });
    },
    reconcileRetainedSessionAccess: () => serializeSettings(async () => {
      // Cursor loss also loses revisions: every retained Session revalidates on first sight.
      if (retainedRowsRead) {
        for (const id of withReaders(retainedIds)) unappliedRevisionSessionIds.add(id);
        await persistUnappliedRevisions();
      }
      // Drain already-admitted work before requalifying after cursor loss.
      snapshot = { ...snapshot, indexesQualified: false };
      discardPendingEligibility();
      await retireIndexer();
      // Cursor loss also discards append/new-Session facts. Reconcile retained
      // access in custody, then let the existing pump catch up current content.
      policyWorkRequested = desired.enabled;
      try { await call((indexer, signal) => indexer.reconcileAccess(signal)); }
      finally { await startLoops(); }
    }, { kind: 'reset' }),
    applySessionArchivedState: change => {
      const loop = workLoop;
      if (settingsApplied && change.archived && !desired.includeArchivedSessions) {
        forgetPendingSessionObservations([change.sessionId]);
        loop?.pause();
      }
      const purge = async () => {
        if (!change.archived) pendingArchivePurges.delete(change.sessionId);
        if (stopped || !change.archived || desired.includeArchivedSessions) return;
        pendingArchivePurges.add(change.sessionId);
        if (!hasSessionWork(change.sessionId)) {
          pendingArchivePurges.delete(change.sessionId);
          return;
        }
        // A queued authorization predates this exclusion; it cannot be sent
        // after the child has purged the archived Session.
        forgetPendingSessionObservations([change.sessionId]);
        loop?.pause();
        await call((indexer, signal) => indexer.archive(change, signal));
        startupRetainedSessionIds.delete(change.sessionId);
      };
      // The live event carries no durable cursor. Report its own failure to
      // the listener while leaving the settings queue available for reconciliation.
      let archiveOperation: Promise<void> | undefined;
      return serializeSettings(async () => {
        archiveOperation = purge();
        await archiveOperation.catch(() => {});
      }).then(() => archiveOperation)
        .finally(() => { if (!stopped && desired.enabled && workLoop === loop) loop?.resume(); });
    },
    listIndexedSessionIds: () => snapshot.indexesQualified ? withReaders(retainedIds) : [],
    getSettings: () => snapshot.settings,
    getEmbeddingsDiagnostics: () => snapshot.embeddings,
    getWorkerStatus: () => {
      if (!snapshot.indexesQualified) return snapshot.worker;
      const observed = new Map(snapshot.observedSeqBySessionId);
      for (const change of pendingRevisions.values()) observed.set(change.sessionId,
        Math.max(observed.get(change.sessionId) ?? 0, change.seq));
      return withReaders((tier1, deep) => ({ ...snapshot.worker,
        sessionProgress: [...new Set([...snapshot.candidateSessionIds, ...snapshot.observedSeqBySessionId.map(([id]) => id), ...retainedIds(tier1, deep)])].map(sessionId => {
          const cursors = tier1?.getSessionCursors({ sessionId, nowMs: Date.now() });
          return { sessionId, observedSeq: observed.get(sessionId) ?? null,
            checkedSeq: desired.indexMode === 'deep' ? cursors?.lastObservedSeq ?? 0 : null,
            indexedSeq: desired.indexMode === 'deep' ? cursors?.lastDeepIndexedSeq ?? 0 : cursors?.lastHintedSeq ?? 0 };
        }) }));
    },
    getIndexSources: () => {
      const project = (tier1: SummaryShardIndexReader | null, deep: DeepIndexReader | null) => {
      const sessionIds = [...new Set([...snapshot.candidateSessionIds, ...snapshot.observedSeqBySessionId.map(([id]) => id), ...retainedIds(tier1, deep)])];
      const sessions: MemoryIndexSourceStatusV1[] = sessionIds.map(sessionId => {
        const source = { type: 'happier_session' as const, sessionId };
        if (!desired.enabled || (desired.indexMode === 'hints' && !desired.hints.enabled)) return { source, state: 'disabled' };
        const status = tier1?.getMemorySessionIndexStatus(sessionId);
        const pending = pendingRevisions.has(sessionId) || snapshot.editedSessionIds.includes(sessionId) || snapshot.worker.activeOperations?.some(operation => operation.kind === 'transcript' && operation.sessionIds.includes(sessionId));
        const errorCode = status === 'failed' ? tier1?.getMemorySessionIndexErrorCode(sessionId) : null;
        return { source, state: snapshot.worker.state === 'error' || status === 'failed' ? 'error'
          : !snapshot.indexesQualified || pending ? 'indexing' : status === 'indexed' || status === 'empty' ? 'ready' : 'indexing',
          ...(errorCode ? { errorCode } : {}) };
      });
      return [...sessions, ...snapshot.externalSources.map(row => !desired.enabled || !desired.conversationSearch.indexExternal.enabled
        ? { ...row, state: 'disabled' as const } : snapshot.worker.state === 'error' ? { ...row, state: 'error' as const } : row)];
      };
      return snapshot.indexesQualified ? withReaders(project) : project(null, null);
    },
    borrowSearchIndexReaders: () => {
      const { signal } = connectionLifetime;
      const assertCurrent = () => {
        signal.throwIfAborted();
        if (stopped || !desired.enabled || !snapshot.indexesQualified) throw new Error('memory_index_missing');
      };
      return { signal,
        isSessionWithdrawn: sessionId => !desired.includeArchivedSessions && pendingArchivePurges.has(sessionId),
        summary: () => {
          assertCurrent();
          return searchSummaryReader ??= openSummaryShardIndexReader({ dbPath: paths.tier1DbPath });
        },
        deep: () => {
          assertCurrent();
          return searchDeepReader ??= openDeepIndexReader({ dbPath: paths.deepDbPath });
        },
      };
    },
    getTier1DbPath: () => !stopped && desired.enabled && snapshot.indexesQualified && existsSync(paths.tier1DbPath) ? paths.tier1DbPath : null,
    getDeepDbPath: () => !stopped && desired.enabled && snapshot.indexesQualified && existsSync(paths.deepDbPath) ? paths.deepDbPath : null,
    getTier1DbPhysicalPath: () => paths.tier1DbPath,
    getDeepDbPhysicalPath: () => paths.deepDbPath,
  };
}

/** Ready-owner convenience; daemon composition only needs the prepared handle. */
export async function startMemoryWorker(params: Parameters<typeof prepareMemoryWorker>[0]): Promise<MemoryWorkerHandle> {
  const worker = await prepareMemoryWorker(params);
  try { await worker.waitForReady(); return worker; }
  catch (error) { await worker.stop(); throw error; }
}
