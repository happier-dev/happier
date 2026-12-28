import { createExternalSessionCandidateMetadataMatcher } from '@happier-dev/plugin-sdk/sessions/external';
import {
  deriveExternalSessionActivity,
  pageExternalSessionCandidatesByActivity,
} from '@happier-dev/plugin-sdk/sessions/external';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { AgentExternalSessionCandidateIndexLookup, AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';
import { resolveCodexExternalTranscriptFiles, searchCodexExternalTranscript, parseCodexContentSearchProgress, CodexContentSearchYield } from './transcriptSource.js';
import { raceWithTimeout } from '@happier-dev/plugin-sdk/async';
import { findExternalSessionContentMatchRange } from '@happier-dev/plugin-sdk/sessions/external';
import { createExternalSessionContentSearchControl, ExternalSessionContentSearchYield } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { expandHomePath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import { resolveCodexRuntimeHomeEnvironment } from '../../../auth/services/state/sharing/files.js';
import { assertCodexNativeProxyAvailable, CodexNativeProxyUnavailableError } from './nativeProxy.js';
import { readCodexNativeCandidateTitle } from './candidateMetadata.js';

import {
  createCodexNativeAppServerClient,
  type CodexAppServerClient,
  type DisposableCodexAppServerClient,
} from '../../../runtime/appServer/client.js';
import {
  buildCodexAgentRuntimeDescriptorV1,
  readExactCodexProviderSessionId,
} from '../../../../protocol/runtimeDescriptorV1.js';
import {
  type CodexRolloutCandidateEntry,
  type CodexRolloutCandidateGroup,
  type CodexRolloutHeadIndexStateLookup,
  type CodexRolloutCandidateScanBoundary,
  canSearchCodexRolloutFilename,
  collectCodexRolloutCandidateEntries,
  compareCodexRolloutCandidateCodeUnits,
  filterCodexRolloutCandidatesBySearchTerm,
  normalizeCodexRolloutCandidateSearchTerm,
  resolveCodexRolloutSearchBuildConcurrency,
  resolveCodexRolloutSearchCandidateLimit,
  scanCodexRolloutCandidateChunk,
  selectCodexRolloutCandidateEntries,
  withRolloutCandidateTitles,
} from '../../../rollout/discovery/candidates.js';
import { homeEntries as resolveHomeEntries } from '../../../rollout/discovery/homeEntries.js';
import { CodexRolloutPreparation, parseCodexRolloutPreparationState } from '../../../rollout/discovery/preparation.js';
import { readCodexSessionMetaFromRollout } from '../../../rollout/discovery/indexData.js';
import { readCodexRolloutHead } from '../../../rollout/discovery/rolloutTitle.js';
import {
  CodexExternalSessionCandidateSourceChangedError,
  DONE_CODEX_EXTERNAL_SESSION_ROLLOUT_SCAN,
  advanceCodexExternalSessionRolloutScanState,
  createInitialCodexExternalSessionIndexCursor,
  decodeCodexExternalSessionIndexCursor,
  decodeCodexExternalSessionCandidateCursor,
  encodeCodexExternalSessionCandidateCursor,
  encodeCodexExternalSessionIndexCursor,
  type CodexExternalSessionIndexCursor,
  type CodexExternalSessionNativeCandidateCursorState,
  type CodexExternalSessionRolloutScanState,
} from './candidates.js';
import {
  projectCodexExternalSessionCandidateToAgent,
  type CodexExternalSessionCandidate,
  type CodexExternalSessionSource,
} from './models.js';
import {
  mapCodexExternalSessionWorkWithConcurrency,
  throwIfCodexExternalSessionInvocationStopped,
  type CodexExternalSessionInvocationBounds,
} from './invocationBounds.js';

export { CodexExternalSessionCandidateSourceChangedError } from './candidates.js';

export class CodexExternalSessionNativeListingUnavailableError extends Error {
  constructor() {
    super('Codex native session listing is unavailable; retry this candidate page.');
    this.name = 'CodexExternalSessionNativeListingUnavailableError';
  }
}

type CodexAppServerThread = Readonly<{
  id: string;
  preview?: string;
  name?: string | null;
  createdAt?: number;
  updatedAt?: number;
  cwd?: string;
}>;

type ThreadListResult = Readonly<{
  data?: unknown;
  nextCursor?: string | null;
}>;

async function disposeCodexAppServerClientBestEffort(
  client: DisposableCodexAppServerClient | null,
): Promise<void> {
  if (!client) return;
  try {
    await client.dispose();
  } catch {
    // A teardown failure does not replace the candidate/status probe outcome.
  }
}

function readThreadListPageSize(env: NodeJS.ProcessEnv): number {
  const raw = Number.parseInt(String(env.HAPPIER_CODEX_APP_SERVER_THREAD_LIST_PAGE_SIZE ?? ''), 10);
  const configured = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 200;
  return Math.max(1, Math.min(1000, configured));
}

function asThreadArray(value: unknown): CodexAppServerThread[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is CodexAppServerThread => {
    return Boolean(entry) && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string';
  });
}

type CodexAppServerCandidatePage = Readonly<{
  candidates: readonly CodexExternalSessionCandidate[];
  nextCursor: string | null;
  requestCursor: string | null;
  /**
   * `thread/list` is requested in descending `updated_at` order. When a
   * continuation exists, its last raw row is the highest timestamp any later
   * page may carry; null means the provider gave no usable frontier.
   */
  continuationFrontierUpdatedAtMs: number | null;
}>;

type CodexAppServerCandidatePages = Readonly<{
  active: CodexAppServerCandidatePage | null;
  archived: CodexAppServerCandidatePage | null;
  incomplete: boolean;
  /** No Codex server runs for this home, so a retry of the same page cannot help. */
  serverAbsent?: boolean;
}>;

function readNextCursor(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : null;
}

function readLoadedThreadIds(value: unknown): ReadonlySet<string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return new Set();
  const data = (value as Readonly<{ data?: unknown }>).data;
  if (!Array.isArray(data)) return new Set();
  return new Set(data.flatMap((entry) => {
    if (typeof entry === 'string') return [entry];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const id = (entry as Readonly<{ id?: unknown }>).id;
    return typeof id === 'string' ? [id] : [];
  }));
}

function toCodexAppServerCandidate(
  thread: CodexAppServerThread,
  archived: boolean,
  processEnv: NodeJS.ProcessEnv,
  loadedThreadIds: ReadonlySet<string>,
): CodexExternalSessionCandidate {
  const createdAtMs = Number.isFinite(thread.createdAt)
    ? Math.trunc((thread.createdAt as number) * 1000)
    : Number.isFinite(thread.updatedAt)
      ? Math.trunc((thread.updatedAt as number) * 1000)
      : 0;
  const updatedAtMs = Number.isFinite(thread.updatedAt)
    ? Math.trunc((thread.updatedAt as number) * 1000)
    : createdAtMs;
  const title = readCodexNativeCandidateTitle(thread);
  const runtimeDescriptorV1 = buildCodexAgentRuntimeDescriptorV1({
    backendMode: 'appServer',
    providerSessionId: thread.id,
    ...(loadedThreadIds.has(thread.id) ? { appServerTransport: 'daemonProxy' } : {}),
  });
  return {
    remoteSessionId: thread.id,
    ...(title ? { title } : {}),
    ...(createdAtMs !== undefined ? { createdAtMs } : {}),
    updatedAtMs,
    activity: deriveExternalSessionActivity({ updatedAtMs, env: processEnv }),
    archived,
    details: {
      ...(typeof thread.cwd === 'string' && thread.cwd.trim() ? { cwd: thread.cwd.trim() } : {}),
      runtimeDescriptorV1,
      codexBackendMode: 'appServer',
    },
  };
}

function compareCodexAppServerCandidates(
  left: CodexExternalSessionCandidate,
  right: CodexExternalSessionCandidate,
): number {
  return right.updatedAtMs - left.updatedAtMs
    || compareCodexRolloutCandidateCodeUnits(left.remoteSessionId, right.remoteSessionId);
}

async function listThreadsForArchiveStateWithClient(params: Readonly<{
  client: CodexAppServerClient;
  processEnv: NodeJS.ProcessEnv;
  archived: boolean;
  cursor: string | null;
  loadedThreadIds: ReadonlySet<string> | Promise<ReadonlySet<string>>;
}> & CodexExternalSessionInvocationBounds): Promise<CodexAppServerCandidatePage> {
  const pageSize = readThreadListPageSize(params.processEnv);
  throwIfCodexExternalSessionInvocationStopped(params);
  const [result, loadedThreadIds] = await Promise.all([
    params.client.request('thread/list', {
      limit: pageSize,
      sortKey: 'updated_at',
      archived: params.archived,
      ...(params.cursor ? { cursor: params.cursor } : {}),
    }) as Promise<ThreadListResult>,
    params.loadedThreadIds,
  ]);
  throwIfCodexExternalSessionInvocationStopped(params);
  const nextCursor = readNextCursor(result?.nextCursor);
  const candidates = asThreadArray(result?.data)
    .map((thread) => toCodexAppServerCandidate(
      thread,
      params.archived,
      params.processEnv,
      loadedThreadIds,
    ))
    .sort(compareCodexAppServerCandidates);
  return Object.freeze({
    candidates,
    nextCursor,
    requestCursor: params.cursor,
    continuationFrontierUpdatedAtMs: nextCursor
      ? candidates.at(-1)?.updatedAtMs ?? null
      : null,
  });
}

async function listCodexExternalSessionCandidatePagesWithClient(params: Readonly<{
  client: CodexAppServerClient;
  processEnv: NodeJS.ProcessEnv;
  active: CodexExternalSessionNativeCandidateCursorState;
  archived: CodexExternalSessionNativeCandidateCursorState;
  loadedThreadIds?: ReadonlySet<string> | Promise<ReadonlySet<string>>;
}> & CodexExternalSessionInvocationBounds): Promise<CodexAppServerCandidatePages> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const [active, archived] = await Promise.all([
    params.active.done
      ? Promise.resolve(null)
      : listThreadsForArchiveStateWithClient({
        ...params,
        archived: false,
        cursor: params.active.cursor,
        loadedThreadIds: params.loadedThreadIds ?? new Set(),
      }),
    params.archived.done
      ? Promise.resolve(null)
      : listThreadsForArchiveStateWithClient({
        ...params,
        archived: true,
        cursor: params.archived.cursor,
        loadedThreadIds: params.loadedThreadIds ?? new Set(),
      }),
  ]);
  throwIfCodexExternalSessionInvocationStopped(params);
  return Object.freeze({ active, archived, incomplete: false });
}

/**
 * Retained as the small client-boundary probe used by cancellation coverage.
 * It intentionally reads exactly one native page per archive state; paging is
 * owned by the v5 candidate cursor below, never by a leaf-local drain loop.
 */
export async function listCodexExternalSessionCandidatesViaExistingAppServerClient(params: Readonly<{
  client: CodexAppServerClient;
  processEnv: NodeJS.ProcessEnv;
}> & CodexExternalSessionInvocationBounds): Promise<CodexExternalSessionCandidate[]> {
  const cursor = createInitialCodexExternalSessionIndexCursor();
  const pages = await listCodexExternalSessionCandidatePagesWithClient({
    ...params,
    active: cursor.active,
    archived: cursor.archived,
    loadedThreadIds: new Set(),
  });
  return [...(pages.active?.candidates ?? []), ...(pages.archived?.candidates ?? [])];
}

async function listCodexSessionCandidatesViaAppServerWithBudget(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  exec: ExecService;
  searchTerm?: string;
  active: CodexExternalSessionNativeCandidateCursorState;
  archived: CodexExternalSessionNativeCandidateCursorState;
}> & CodexExternalSessionInvocationBounds): Promise<CodexAppServerCandidatePages> {
  throwIfCodexExternalSessionInvocationStopped(params);
  if (params.active.done && params.archived.done) {
    return Object.freeze({ active: null, archived: null, incomplete: false });
  }
  const homeEntries = await resolveHomeEntries({
    source: params.source,
    activeServerDir: params.activeServerDir,
    env: params.env,
    signal: params.signal,
    deadlineAtMs: params.deadlineAtMs,
    onProgress: params.onProgress,
    preparation: params.preparation,
  });
  throwIfCodexExternalSessionInvocationStopped(params);

  const [homeEntry] = homeEntries;
  if (!homeEntry) {
    return Object.freeze({ active: null, archived: null, incomplete: false });
  }
  // Proxy reads share the caller's invocation deadline; standalone callers
  // retain the native client's request lifecycle instead of a second cutoff.
  const budgetMs = params.deadlineAtMs === undefined
    ? null
    : params.deadlineAtMs - Date.now();
  let incomplete = homeEntries.length > 1;
  const searchTerm = typeof params.searchTerm === 'string' ? params.searchTerm.trim().toLowerCase() : '';
  const sourceEnvironment = {
    ...process.env,
    ...params.env,
  } as NodeJS.ProcessEnv;
  const processEnv = { ...sourceEnvironment, ...await resolveCodexRuntimeHomeEnvironment({
    env: sourceEnvironment, codexHome: homeEntry.codexHome, home: homeEntry.source.home, cwd: process.cwd(),
    expandHomePath: value => expandHomePath(value, resolveHomeDirFromEnvironment(sourceEnvironment)),
  }) };
  const abortController = new AbortController();
  const signal = params.signal
    ? AbortSignal.any([params.signal, abortController.signal])
    : abortController.signal;
  let client: Awaited<ReturnType<typeof createCodexNativeAppServerClient>> | null = null;

  const listPromise = (async (): Promise<CodexAppServerCandidatePages | null> => {
    try {
      // Discovery reads only an already-running server. A missing proxy is
      // unavailable native history, never authority to start/backfill a store.
      await assertCodexNativeProxyAvailable(processEnv, signal);
      client = await createCodexNativeAppServerClient({
        exec: params.exec,
        logger: params.logger,
        processEnv,
        signal,
        transport: { kind: 'daemonProxy' },
      });
      const loadedThreadIds = params.active.done && params.archived.done
        ? new Set<string>()
        : client.request('thread/loaded/list').then(readLoadedThreadIds);
      return await listCodexExternalSessionCandidatePagesWithClient({
        client,
        processEnv,
        active: params.active,
        archived: params.archived,
        loadedThreadIds,
        signal,
        deadlineAtMs: params.deadlineAtMs,
        onProgress: params.onProgress,
        preparation: params.preparation,
      });
    } catch (error) {
      throwIfCodexExternalSessionInvocationStopped(params);
      return error instanceof CodexNativeProxyUnavailableError
        ? Object.freeze({ active: null, archived: null, incomplete: true, serverAbsent: true })
        : null;
    } finally {
      await disposeCodexAppServerClientBestEffort(client);
    }
  })();

  const budgetedResult = budgetMs === null
    ? { type: 'resolved' as const, value: await listPromise }
    : await raceWithTimeout(listPromise, budgetMs);
  throwIfCodexExternalSessionInvocationStopped(params);
  const result = budgetedResult.type === 'resolved' ? budgetedResult.value : null;
  if (budgetedResult.type === 'timeout') {
    abortController.abort();
    void disposeCodexAppServerClientBestEffort(client);
    void listPromise.catch(() => null);
  }
  if (!result) {
    return Object.freeze({ active: null, archived: null, incomplete: true });
  }
  if (result.serverAbsent) return result;

  const matchesMetadata = createExternalSessionCandidateMetadataMatcher(searchTerm, 'invariant', 'space-separated');
  const applySourceAndSearch = (
    page: CodexAppServerCandidatePage | null,
  ): CodexAppServerCandidatePage | null => page && Object.freeze({
    ...page,
    candidates: page.candidates.map((candidate) => ({
      ...candidate,
      details: { ...(candidate.details ?? {}), source: homeEntry.source },
    })).filter((candidate) => {
      const details = candidate.details as Record<string, unknown> | undefined;
      const cwd = typeof details?.cwd === 'string' ? details.cwd : undefined;
      return matchesMetadata(candidate.remoteSessionId, candidate.title || undefined, cwd || undefined);
    }),
  });
  return Object.freeze({
    active: applySourceAndSearch(result.active),
    archived: applySourceAndSearch(result.archived),
    incomplete,
  });
}

async function buildRolloutCandidate(params: Readonly<{
  remoteSessionId: string;
  group: CodexRolloutCandidateGroup;
  env: NodeJS.ProcessEnv;
  source: CodexRolloutCandidateEntry['source'];
}> & CodexExternalSessionInvocationBounds): Promise<CodexExternalSessionCandidate> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const sameFile = params.group.latestFilePath === params.group.earliestFilePath;
  const [latestMeta, earliestMetaOrUndefined, { title, thread, createdAtMs }] = await Promise.all([
    readCodexSessionMetaFromRollout(params.group.latestFilePath, params),
    sameFile
      ? Promise.resolve(undefined)
      : readCodexSessionMetaFromRollout(params.group.earliestFilePath, params),
    readCodexRolloutHead(
      params.group.earliestFilePath,
      params,
    ),
  ]);
  const earliestMeta = sameFile ? latestMeta : earliestMetaOrUndefined;
  throwIfCodexExternalSessionInvocationStopped(params);
  const canonicalRemoteSessionId = [
    latestMeta?.id,
    earliestMeta?.id,
    params.remoteSessionId,
  ].find((value): value is string => readExactCodexProviderSessionId(value) !== null)
    ?? params.remoteSessionId;
  const cwd = latestMeta && typeof latestMeta.cwd === 'string' && latestMeta.cwd.trim()
    ? latestMeta.cwd.trim()
    : undefined;
  const updatedAtMs = Math.trunc(params.group.updatedAtMs);
  return {
    remoteSessionId: canonicalRemoteSessionId,
    ...(title ? { title } : {}),
    ...(thread ? { thread } : {}),
    ...(createdAtMs !== undefined ? { createdAtMs } : {}),
    updatedAtMs,
    archived: params.group.archived,
    activity: deriveExternalSessionActivity({ updatedAtMs, env: params.env }),
    details: {
      ...(cwd ? { cwd } : {}),
      source: params.source,
    },
  };
}

/**
 * One row of the canonical merged candidate ordering. A rollout row carries the
 * ordering key the corpus scan already produced and is built only if the page
 * actually selects it; an app-server row arrives already built.
 */
type CodexMergedOrderingRow = Readonly<
  | {
    kind: 'rolloutEntry';
    remoteSessionId: string;
    updatedAtMs: number;
    entry: CodexRolloutCandidateEntry;
  }
  | {
    kind: 'candidate';
    remoteSessionId: string;
    updatedAtMs: number;
    candidate: CodexExternalSessionCandidate;
  }
>;

function compareCodexMergedOrderingRows(
  left: CodexMergedOrderingRow,
  right: CodexMergedOrderingRow,
): number {
  return right.updatedAtMs - left.updatedAtMs
    || compareCodexRolloutCandidateCodeUnits(left.remoteSessionId, right.remoteSessionId);
}

function toCodexMergedOrderingCandidateRow(
  candidate: CodexExternalSessionCandidate,
): CodexMergedOrderingRow {
  return {
    kind: 'candidate',
    remoteSessionId: candidate.remoteSessionId,
    updatedAtMs: Math.trunc(candidate.updatedAtMs),
    candidate,
  };
}

/**
 * The whole rollout ordering, not a page of it.
 *
 * The rollout corpus is enumerated and ordered in full before anything is
 * paged — the per-row cost is the rollout read that turns an ordered row into a
 * candidate, which is why only the selected page is built. Returning a prefix
 * instead made the merged ordering a function of the requested depth: an
 * app-server row that displaces its rollout twin toward the tail shortens the
 * ordering as the prefix deepens, which serves the displaced identity again on
 * the next page and drops the neighbour it shifted past.
 */
/**
 * The rollout half of a searched page: one bounded searched window per
 * request, continued across requests by the v6 cursor's scan state.
 *
 * Exact ID lookups and fast filename previews prune by filename before they
 * stat or open anything. The cursor records that producer (`filenameSelection`)
 * so it can reproduce those rows. Other searches consume one bounded scan chunk
 * (`scanCodexRolloutCandidateChunk`) sized by the same searched-candidate-limit
 * budget that always bounded the searched window — the whole-corpus
 * enumeration this replaces walked and statted every rollout file behind a
 * single request, which does not fit the per-source head acquisition on a real
 * corpus and is why the chunk scanner exists. The cursor records the chunk
 * scan's resume boundary, so a continuation reproduces or advances that exact
 * chunk instead of restarting the corpus from its head — restarting would
 * re-serve the first window forever and strand the corpus behind it.
 * `searchIncomplete` is how the host learns a served window was not the whole
 * corpus while the cursor still carries the resume point that continues it.
 */
async function listRolloutCandidateOrdering(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  searchTerm?: string;
  searchMode?: 'fast' | 'full';
  searchTarget?: 'metadata' | 'content';
  limit: number;
  scan: CodexExternalSessionRolloutScanState;
}> & CodexExternalSessionInvocationBounds): Promise<Readonly<{
  rows: CodexMergedOrderingRow[];
  /** The resolved producer of `rows`, stored verbatim in the next cursor. */
  scan: CodexExternalSessionRolloutScanState;
  /** The chunk scan's continuation boundary; null when `rows` are complete. */
  nextBoundary: CodexRolloutCandidateScanBoundary | null;
  searchIncomplete?: boolean;
}>> {
  const searchTerm = normalizeCodexRolloutCandidateSearchTerm(params.searchTerm);
  if (
    (params.scan.kind === 'auto' || params.scan.kind === 'filenameSelection')
    && params.searchTarget !== 'content'
    && searchTerm
    && canSearchCodexRolloutFilename(searchTerm)
  ) {
    const selection = await selectCodexRolloutCandidateEntries({
      source: params.source,
      activeServerDir: params.activeServerDir,
      env: params.env,
      offset: 0,
      limit: Number.MAX_SAFE_INTEGER,
      searchTerm: params.searchTerm,
      searchMode: params.searchMode,
      filenameOnly: true,
      signal: params.signal,
      deadlineAtMs: params.deadlineAtMs,
      onProgress: params.onProgress,
      preparation: params.preparation,
    });
    if (selection.kind === 'direct' && selection.entries.length > 0) {
      return {
        rows: selection.entries.map((entry) => ({
          kind: 'rolloutEntry' as const,
          remoteSessionId: entry.remoteSessionId,
          updatedAtMs: Math.trunc(entry.group.updatedAtMs),
          entry,
        })),
        scan: Object.freeze({ kind: 'filenameSelection', boundary: null }),
        nextBoundary: null,
        ...(selection.searchIncomplete ? { searchIncomplete: true } : {}),
      };
    }
    if (params.scan.kind === 'filenameSelection') {
      // The cursor pages rows a filename selection produced; that selection no
      // longer exists, so the offset has nothing left to index.
      throw new CodexExternalSessionCandidateSourceChangedError();
    }
    if (params.searchMode === 'fast') {
      return {
        rows: [],
        scan: DONE_CODEX_EXTERNAL_SESSION_ROLLOUT_SCAN,
        nextBoundary: null,
        searchIncomplete: true,
      };
    }
  }
  if (params.scan.kind === 'done') {
    return {
      rows: [],
      scan: DONE_CODEX_EXTERNAL_SESSION_ROLLOUT_SCAN,
      nextBoundary: null,
    };
  }

  const after = params.scan.kind === 'chunkScan' ? params.scan.boundary : null;
  const chunk = await scanCodexRolloutCandidateChunk({
    source: params.source,
    activeServerDir: params.activeServerDir,
    env: params.env,
    // The host's requested page is the work window too. Hydrating the entire
    // configured search window before selecting a small page can consume the
    // invocation on rows this response cannot serve. The scan cursor continues
    // remaining rows, including a window whose title filter finds no match.
    limit: Math.min(params.limit, resolveCodexRolloutSearchCandidateLimit({
      env: params.env,
      searchMode: params.searchMode,
    })),
    after,
    includeTitles: params.searchTarget !== 'content',
    signal: params.signal,
    deadlineAtMs: params.deadlineAtMs,
    onProgress: params.onProgress,
    preparation: params.preparation,
  });
  if (chunk.sourceChanged) {
    throw new CodexExternalSessionCandidateSourceChangedError();
  }

  if (params.searchTarget === 'content') {
    // Content does not filter candidate metadata. Keep the scanned ordering
    // cheap and build only the row whose transcript this request can finish.
    return {
      rows: chunk.entries.map((entry) => ({
        kind: 'rolloutEntry' as const,
        remoteSessionId: entry.remoteSessionId,
        updatedAtMs: Math.trunc(entry.group.updatedAtMs),
        entry,
      })),
      scan: Object.freeze({ kind: 'chunkScan', boundary: after }),
      nextBoundary: chunk.nextBoundary,
      ...(chunk.nextBoundary ? { searchIncomplete: true } : {}),
    };
  }

  // Candidate search matches on the title and cwd that only a built candidate
  // carries, so this branch has to build every searched row before it can
  // filter. The bounded searched window is what keeps that affordable, and
  // `searchIncomplete` is how the host learns the window was not the corpus.
  const built = await mapCodexExternalSessionWorkWithConcurrency(
    chunk.entries,
    resolveCodexRolloutSearchBuildConcurrency(params.env),
    ({ remoteSessionId, group, source }) => buildRolloutCandidate({
      remoteSessionId,
      group,
      env: params.env,
      source,
      signal: params.signal,
      deadlineAtMs: params.deadlineAtMs,
      onProgress: params.onProgress,
      preparation: params.preparation,
    }),
    params,
  );
  const filtered = filterCodexRolloutCandidatesBySearchTerm({
    candidates: built,
    searchTerm: params.searchTerm ?? '',
  });
  return {
    rows: filtered.map(toCodexMergedOrderingCandidateRow),
    scan: Object.freeze({ kind: 'chunkScan', boundary: after }),
    nextBoundary: chunk.nextBoundary,
    ...(chunk.nextBoundary ? { searchIncomplete: true } : {}),
  };
}

/**
 * Internal threads are classified only once a row is built, so a searched page
 * drops them after the build; the page may come back short while its cursor
 * still continues the ordering. Native app-server rows are never threads: the
 * default `thread/list` lists interactive sources only.
 */
async function buildCodexMergedOrderingPage(
  rows: readonly CodexMergedOrderingRow[],
  params: Readonly<{ env: NodeJS.ProcessEnv; includeThreads?: boolean }> & CodexExternalSessionInvocationBounds,
): Promise<CodexExternalSessionCandidate[]> {
  const built = await mapCodexExternalSessionWorkWithConcurrency(
    rows,
    resolveCodexRolloutSearchBuildConcurrency(params.env),
    async (row) => row.kind === 'candidate'
      ? row.candidate
      : await buildRolloutCandidate({
        remoteSessionId: row.entry.remoteSessionId,
        group: row.entry.group,
        env: params.env,
        source: row.entry.source,
        // Exact-id lookups are the host candidate index's hydration route, so a
        // selected row must carry the title the indexed row deliberately does
        // not persist. It is one bounded rollout read per served row.
        signal: params.signal,
        deadlineAtMs: params.deadlineAtMs,
        onProgress: params.onProgress,
        preparation: params.preparation,
      }),
    params,
  );
  return params.includeThreads ? built : built.filter((candidate) => !candidate.thread);
}

/**
 * Page rows carry identity, file recency, archive state and the head the
 * page read for this exact row. Rows the page only ordered are never opened.
 */
function buildRolloutScanCandidate(params: Readonly<{
  entry: CodexRolloutCandidateEntry;
  env: NodeJS.ProcessEnv;
}>): CodexExternalSessionCandidate {
  const { group, title, thread, createdAtMs } = params.entry;
  const updatedAtMs = Math.trunc(group.updatedAtMs);
  return {
    remoteSessionId: params.entry.remoteSessionId,
    ...(title ? { title } : {}),
    ...(thread ? { thread } : {}),
    ...(createdAtMs !== undefined ? { createdAtMs } : {}),
    updatedAtMs,
    archived: group.archived,
    activity: deriveExternalSessionActivity({ updatedAtMs, env: params.env }),
    details: { source: params.entry.source, ...(params.entry.cwd ? { cwd: params.entry.cwd } : {}) },
    ...(params.entry.headIndexState ? { candidateIndexState: params.entry.headIndexState } : {}),
  };
}

/**
 * The host keys its stored checkpoints by the published candidate identity, so
 * a chunk row is looked up through the same projection that publishes it.
 */
function createRolloutHeadIndexStateLookup(
  readCandidateIndexState: AgentExternalSessionCandidateIndexLookup | undefined,
): CodexRolloutHeadIndexStateLookup | undefined {
  if (!readCandidateIndexState) return undefined;
  return (entry) => {
    const { remoteSessionId, linkData } = projectCodexExternalSessionCandidateToAgent({
      remoteSessionId: entry.remoteSessionId,
      updatedAtMs: 0,
      details: { source: entry.source },
    });
    return readCandidateIndexState({ remoteSessionId, ...(linkData ? { linkData } : {}) });
  };
}

/**
 * Unsearched Browse in activity order. A Codex session's last activity is the
 * newest mtime among its rollout files, so one stat pass
 * (`collectCodexRolloutCandidateEntries`) orders the whole corpus without
 * opening a rollout. Heads — title, cwd, thread classification — are read only
 * for the rows this page shows, through the host's per-row checkpoint, and an
 * internal thread in a top-level listing is classified from line 1 and skipped.
 */
async function listRolloutCandidatesByActivity(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  cursor?: string;
  limit: number;
  includeThreads?: boolean;
  updatedAfterMs?: number;
  includeTitles?: boolean;
  readCandidateIndexState?: AgentExternalSessionCandidateIndexLookup;
  resultBudget?: CodexCandidateResultBudget;
}> & CodexExternalSessionInvocationBounds): Promise<Readonly<{
  candidates: CodexExternalSessionCandidate[];
  nextCursor: string | null;
}>> {
  const resultBudget = params.resultBudget;
  const after = params.cursor
    ? decodeCodexExternalSessionCandidateCursor(params.cursor)
    : null;
  if (params.cursor && !after) {
    throw new CodexExternalSessionCandidateSourceChangedError();
  }
  const entries = await collectCodexRolloutCandidateEntries({
    source: params.source,
    activeServerDir: params.activeServerDir,
    env: params.env,
    signal: params.signal,
    deadlineAtMs: params.deadlineAtMs,
    onProgress: params.onProgress,
    preparation: params.preparation,
  });
  const readHeadIndexState = createRolloutHeadIndexStateLookup(params.readCandidateIndexState);
  const page = await pageExternalSessionCandidatesByActivity({
    entries: entries.flatMap((entry) => (
      params.updatedAfterMs !== undefined && entry.group.updatedAtMs < params.updatedAfterMs
        ? []
        : [{ updatedAtMs: Math.trunc(entry.group.updatedAtMs), remoteSessionId: entry.remoteSessionId, entry }]
    )),
    after,
    limit: params.limit,
    ...(params.signal ? { signal: params.signal } : {}),
    ...(resultBudget ? {
      fitsAppend: (candidates: readonly CodexExternalSessionCandidate[], proposed: CodexExternalSessionCandidate) => resultBudget.fitsAppend(
        candidates,
        proposed,
        encodeCodexExternalSessionCandidateCursor(proposed),
      ),
    } : {}),
    readRows: async (rows) => {
      const withHeads = params.includeTitles === false
        ? await mapCodexExternalSessionWorkWithConcurrency(rows, resolveCodexRolloutSearchBuildConcurrency(params.env), async ({ entry }) => {
          // Title-free inventory still obeys the same native thread admission as
          // Browse; the head owner stops immediately after classifying metadata.
          const { thread, cwd } = await readCodexRolloutHead(entry.group.earliestFilePath, params);
          return { ...entry, ...(thread ? { thread } : {}), ...(cwd ? { cwd } : {}) };
        }, params)
        : await withRolloutCandidateTitles({
          entries: rows.map(({ entry }) => entry),
          env: params.env,
          readHeadIndexState,
          // A top-level listing drops internal threads: classify them from line 1 only.
          ...(params.includeThreads === true ? {} : { includeThreadTitles: false }),
          signal: params.signal,
          deadlineAtMs: params.deadlineAtMs,
          onProgress: params.onProgress,
          preparation: params.preparation,
        });
      return withHeads.map((entry) => (
        params.includeThreads || !entry.thread
          ? buildRolloutScanCandidate({ entry, env: params.env })
          : null
      ));
    },
  });
  return {
    candidates: page.candidates,
    nextCursor: page.next ? encodeCodexExternalSessionCandidateCursor(page.next) : null,
  };
}

function terminalNativeCandidateCursorState(): CodexExternalSessionNativeCandidateCursorState {
  return Object.freeze({ cursor: null, previousCursor: null, offset: 0, done: true });
}

function advanceNativeCandidateCursorState(params: Readonly<{
  state: CodexExternalSessionNativeCandidateCursorState;
  page: CodexAppServerCandidatePage | null;
  offset: number;
}>): CodexExternalSessionNativeCandidateCursorState {
  if (!params.page) return params.state;
  if (params.offset < 0 || params.offset > params.page.candidates.length) {
    throw new CodexExternalSessionCandidateSourceChangedError();
  }
  if (params.offset < params.page.candidates.length) {
    return Object.freeze({ ...params.state, offset: params.offset });
  }
  const nextCursor = params.page.nextCursor;
  if (!nextCursor) return terminalNativeCandidateCursorState();
  if (
    nextCursor === params.page.requestCursor
    || nextCursor === params.state.previousCursor
  ) {
    throw new CodexExternalSessionCandidateSourceChangedError();
  }
  return Object.freeze({
    cursor: nextCursor,
    previousCursor: params.page.requestCursor,
    offset: 0,
    done: false,
  });
}

function chooseNextMergedCandidateRow(params: Readonly<{
  rollout: CodexMergedOrderingRow | null;
  active: CodexMergedOrderingRow | null;
  archived: CodexMergedOrderingRow | null;
}>): Readonly<{ stream: 'rollout' | 'active' | 'archived'; row: CodexMergedOrderingRow }> | null {
  const choices = (['rollout', 'active', 'archived'] as const).flatMap((stream) => {
    const row = params[stream];
    return row ? [{ stream, row }] : [];
  });
  choices.sort((left, right) =>
    compareCodexMergedOrderingRows(left.row, right.row)
    || left.stream.localeCompare(right.stream),
  );
  return choices[0] ?? null;
}

function selectBoundedCodexMergedCandidatePage(params: Readonly<{
  rolloutRows: readonly CodexMergedOrderingRow[];
  cursor: CodexExternalSessionIndexCursor;
  activePage: CodexAppServerCandidatePage | null;
  archivedPage: CodexAppServerCandidatePage | null;
  /** A failed native listing permits partial rollout order, never completeness. */
  nativeListingIncomplete?: boolean;
  limit: number;
  rolloutScan: Readonly<{
    current: CodexExternalSessionRolloutScanState;
    nextBoundary: CodexRolloutCandidateScanBoundary | null;
  }>;
}>): Readonly<{
  rows: readonly CodexMergedOrderingRow[];
  cursor: CodexExternalSessionIndexCursor;
  hasMore: boolean;
  hasPendingNativeContinuation: boolean;
}> {
  if (params.cursor.rolloutOffset > params.rolloutRows.length) {
    throw new CodexExternalSessionCandidateSourceChangedError();
  }
  let rolloutOffset = params.cursor.rolloutOffset;
  let activeOffset = params.cursor.active.offset;
  let archivedOffset = params.cursor.archived.offset;
  const emittedIds = new Set<string>();
  const suppressedRolloutIds = new Set(params.cursor.suppressedRolloutIds);
  const rolloutRowsById = new Map(
    params.rolloutRows.map((row) => [row.remoteSessionId, row] as const),
  );
  const rolloutIndexesById = new Map(
    params.rolloutRows.map((row, index) => [row.remoteSessionId, index] as const),
  );
  /**
   * A native row owns an overlap only when it is at least as new as the
   * rollout row. The opposite direction is essential for bounded paging: a
   * rollout row released above the native continuation frontier can safely
   * remain canonical when its older native twin arrives later, with no
   * historical-id cache in the cursor.
   */
  const nativeOwnsIdentity = (candidate: CodexExternalSessionCandidate): boolean => {
    const rollout = rolloutRowsById.get(candidate.remoteSessionId);
    return !rollout || candidate.updatedAtMs >= rollout.updatedAtMs;
  };
  const nativeIds = new Set([
    ...(params.activePage?.candidates ?? []),
    ...(params.archivedPage?.candidates ?? []),
  ].filter(nativeOwnsIdentity).map((candidate) => candidate.remoteSessionId));

  let nativeContinuationFrontierUpdatedAtMs: number | null = null;
  let nativeContinuationUnknown = false;
  for (const [state, page] of [
    [params.cursor.active, params.activePage],
    [params.cursor.archived, params.archivedPage],
  ] as const) {
    if (state.done) continue;
    if (!page) {
      nativeContinuationUnknown = true;
      continue;
    }
    if (!page.nextCursor) continue;
    if (page.continuationFrontierUpdatedAtMs === null) {
      nativeContinuationUnknown = true;
      continue;
    }
    nativeContinuationFrontierUpdatedAtMs = Math.max(
      nativeContinuationFrontierUpdatedAtMs ?? page.continuationFrontierUpdatedAtMs,
      page.continuationFrontierUpdatedAtMs,
    );
  }
  const selected: CodexMergedOrderingRow[] = [];

  const nextRollout = (): CodexMergedOrderingRow | null => {
    while (rolloutOffset < params.rolloutRows.length) {
      const row = params.rolloutRows[rolloutOffset]!;
      if (
        nativeIds.has(row.remoteSessionId)
        || suppressedRolloutIds.has(row.remoteSessionId)
        || emittedIds.has(row.remoteSessionId)
      ) {
        suppressedRolloutIds.delete(row.remoteSessionId);
        rolloutOffset += 1;
        continue;
      }
      // A later native page can only carry rows at or below this frontier.
      // Equality stays withheld because an equal-timestamp native twin wins;
      // strict precedence lets a released rollout row remain canonical when a
      // later, older native twin arrives.
      if (
        (nativeContinuationUnknown && params.nativeListingIncomplete !== true)
        || (
          nativeContinuationFrontierUpdatedAtMs !== null
          && row.updatedAtMs <= nativeContinuationFrontierUpdatedAtMs
        )
      ) {
        return null;
      }
      return row;
    }
    return null;
  };
  const nextNative = (
    page: CodexAppServerCandidatePage | null,
    stream: 'active' | 'archived',
  ): CodexMergedOrderingRow | null => {
    if (!page) return null;
    let offset = stream === 'active' ? activeOffset : archivedOffset;
    while (offset < page.candidates.length) {
      const candidate = page.candidates[offset]!;
      if (!emittedIds.has(candidate.remoteSessionId) && nativeOwnsIdentity(candidate)) {
        break;
      }
      offset += 1;
    }
    if (stream === 'active') activeOffset = offset;
    else archivedOffset = offset;
    const candidate = page.candidates[offset];
    return candidate ? toCodexMergedOrderingCandidateRow(candidate) : null;
  };

  while (selected.length < params.limit) {
    const next = chooseNextMergedCandidateRow({
      rollout: nextRollout(),
      active: nextNative(params.activePage, 'active'),
      archived: nextNative(params.archivedPage, 'archived'),
    });
    if (!next) break;
    selected.push(next.row);
    emittedIds.add(next.row.remoteSessionId);
    if (next.stream !== 'rollout') {
      const rolloutIndex = rolloutIndexesById.get(next.row.remoteSessionId);
      if (
        (rolloutIndex !== undefined && rolloutIndex >= rolloutOffset)
        || (rolloutIndex === undefined && params.rolloutScan.nextBoundary !== null)
      ) {
        suppressedRolloutIds.add(next.row.remoteSessionId);
      }
    }
    if (next.stream === 'rollout') rolloutOffset += 1;
    if (next.stream === 'active') activeOffset += 1;
    if (next.stream === 'archived') archivedOffset += 1;
  }

  const active = advanceNativeCandidateCursorState({
    state: params.cursor.active,
    page: params.activePage,
    offset: activeOffset,
  });
  const archived = advanceNativeCandidateCursorState({
    state: params.cursor.archived,
    page: params.archivedPage,
    offset: archivedOffset,
  });
  // The rollout stream continues only when rows remain in the scan the cursor
  // already reproduces, or when an exhausted chunk scan carries a continuation
  // boundary for the next chunk. Without the boundary term, a corpus larger
  // than one searched window would end the search with an incomplete flag but
  // no cursor — the rows behind the window permanently unreachable.
  const rolloutScan = advanceCodexExternalSessionRolloutScanState({
    current: params.rolloutScan.current,
    rowsLength: params.rolloutRows.length,
    rolloutOffset,
    nextBoundary: params.rolloutScan.nextBoundary,
  });
  // A scan that advanced past the rows this request reproduced starts its next
  // chunk at offset zero; only an unexhausted scan keeps its row offset.
  const nextRolloutOffset = rolloutOffset < params.rolloutRows.length ? rolloutOffset : 0;
  const hasMore =
    rolloutOffset < params.rolloutRows.length
    || rolloutScan.kind === 'chunkScan'
    || !active.done
    || !archived.done;
  return Object.freeze({
    rows: Object.freeze(selected),
    cursor: Object.freeze({
      v: 6,
      kind: 'codexMergedCandidatePage',
      rolloutOffset: nextRolloutOffset,
      rolloutScan,
      suppressedRolloutIds: Object.freeze([...suppressedRolloutIds]),
      active,
      archived,
    }),
    hasMore,
    hasPendingNativeContinuation: !active.done || !archived.done,
  });
}

type CodexCandidateResultBudget = Readonly<{
  fits(page: CodexCandidateListPage): boolean;
  fitsAppend(candidates: readonly CodexExternalSessionCandidate[], proposed: CodexExternalSessionCandidate, nextCursor: string): boolean;
}>;

type CodexCandidateListPage = Readonly<{
  candidates: CodexExternalSessionCandidate[];
  nextCursor: string | null;
  searchIncomplete?: boolean;
  contentCoverage?: 'complete' | 'partial' | 'unsupported';
}>;

export async function listCodexSessionCandidates(input: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  exec: ExecService;
  cursor?: string;
  limit: number;
  searchTerm?: string;
  searchMode?: 'fast' | 'full';
  searchTarget?: 'metadata' | 'content';
  scanDeadlineAtMs?: number;
  ripgrep?: AgentExternalSessionsInvocation['ripgrep'];
  resultBudget?: CodexCandidateResultBudget;
  /** Include internal threads (approval reviewers, spawned sub-agents). Absent: top-level sessions only. */
  includeThreads?: boolean;
  updatedAfterMs?: number;
  includeTitles?: boolean;
  /** The host candidate index's stored checkpoints, consulted by unsearched index chunks. */
  readCandidateIndexState?: AgentExternalSessionCandidateIndexLookup;
}> & CodexExternalSessionInvocationBounds): Promise<CodexCandidateListPage> {
  const contentSearchControl = input.searchTarget === 'content' ? createExternalSessionContentSearchControl({
    signal: input.signal,
    deadlineAtMs: input.scanDeadlineAtMs ?? input.deadlineAtMs,
  }) : undefined;
  let params: typeof input & CodexExternalSessionInvocationBounds = contentSearchControl
    ? { ...input, contentSearchControl, onProgress: contentSearchControl.checkWork }
    : input;
  throwIfCodexExternalSessionInvocationStopped(params);
  const searchTerm = typeof params.searchTerm === 'string' ? (params.searchTarget === 'content' ? params.searchTerm : params.searchTerm.trim()).toLowerCase() : '';
  const search = { target: params.searchTarget === 'content' ? 'content' as const : 'metadata' as const, term: searchTerm };
  const limit = Math.max(1, Math.trunc(params.limit));
  // Every unsearched browse — the ordinary mounted machine Browse included —
  // is one activity-ordered page. Real searches run the merged ordering against
  // one bounded searched window per request (`listRolloutCandidateOrdering`).
  if (!searchTerm && params.searchTarget !== 'content') {
    return await listRolloutCandidatesByActivity({
      resultBudget: params.resultBudget,
      source: params.source,
      activeServerDir: params.activeServerDir,
      env: params.env,
      cursor: params.cursor,
      limit,
      includeThreads: params.includeThreads,
      updatedAfterMs: params.updatedAfterMs,
      includeTitles: params.includeTitles,
      readCandidateIndexState: params.readCandidateIndexState,
      signal: params.signal,
      deadlineAtMs: params.deadlineAtMs,
      onProgress: params.onProgress,
      preparation: params.preparation,
    });
  }
  const cursor = params.cursor
    ? decodeCodexExternalSessionIndexCursor(params.cursor)
    : createInitialCodexExternalSessionIndexCursor();
  if (!cursor) throw new CodexExternalSessionCandidateSourceChangedError();
  if (params.cursor && (cursor.search?.term !== search.term || (cursor.search?.target ?? 'metadata') !== search.target)) throw new CodexExternalSessionCandidateSourceChangedError();
  let contentProgress = cursor.contentProgress === undefined ? undefined : parseCodexContentSearchProgress(cursor.contentProgress) ?? undefined;
  if (cursor.contentProgress !== undefined && (!contentProgress || search.target !== 'content')) throw new CodexExternalSessionCandidateSourceChangedError();
  if (search.target === 'content' && !params.ripgrep) return { candidates: [], nextCursor: null, contentCoverage: 'unsupported' };
  if (contentSearchControl) {
    const state = cursor.preparation === undefined ? undefined : parseCodexRolloutPreparationState(cursor.preparation);
    if (cursor.preparation !== undefined && !state) throw new CodexExternalSessionCandidateSourceChangedError();
    // Home admission and retained-path verification always run fresh, with the
    // hard invocation bounds. Cooperative work is charged only after a new
    // native preparation fact has been committed to this cursor.
    const bounds = { signal: params.signal, deadlineAtMs: params.deadlineAtMs };
    const homes = await resolveHomeEntries({ ...params, ...bounds, onProgress: undefined });
    homes.sort((left, right) => compareCodexRolloutCandidateCodeUnits(left.codexHome, right.codexHome)
      || compareCodexRolloutCandidateCodeUnits(JSON.stringify(left.source), JSON.stringify(right.source)));
    params = { ...params, onProgress: undefined, preparation: new CodexRolloutPreparation(homes.map(({ codexHome }) => codexHome), contentSearchControl,
      state ?? undefined, () => throwIfCodexExternalSessionInvocationStopped(bounds), () => { throw new CodexExternalSessionCandidateSourceChangedError(); }) };
  }
  try {
    const rolloutOrdering = await listRolloutCandidateOrdering({
      source: params.source,
      activeServerDir: params.activeServerDir,
      env: params.env,
      searchTerm,
      searchMode: params.searchMode,
      searchTarget: params.searchTarget,
      limit,
      scan: cursor.rolloutScan,
      signal: params.signal,
      deadlineAtMs: params.deadlineAtMs,
      onProgress: params.onProgress,
      preparation: params.preparation,
    });
    const serveRolloutOnlyPage = async (ordering: Readonly<{
      rows: CodexMergedOrderingRow[];
      scan: CodexExternalSessionRolloutScanState;
      nextBoundary: CodexRolloutCandidateScanBoundary | null;
    }>) => {
      if (cursor.rolloutOffset > ordering.rows.length) {
        throw new CodexExternalSessionCandidateSourceChangedError();
      }
      const pageRows = ordering.rows.slice(cursor.rolloutOffset, cursor.rolloutOffset + limit);
      const nextOffset = cursor.rolloutOffset + pageRows.length;
      const hasMore = nextOffset < ordering.rows.length;
      return {
        candidates: await buildCodexMergedOrderingPage(pageRows, params),
        nextCursor: hasMore
          ? encodeCodexExternalSessionIndexCursor(Object.freeze({
            v: 6 as const,
            kind: 'codexMergedCandidatePage' as const,
            rolloutOffset: nextOffset,
            rolloutScan: advanceCodexExternalSessionRolloutScanState({
              current: ordering.scan,
              rowsLength: ordering.rows.length,
              rolloutOffset: nextOffset,
              nextBoundary: ordering.nextBoundary,
            }),
            suppressedRolloutIds: Object.freeze([]),
            active: terminalNativeCandidateCursorState(),
            archived: terminalNativeCandidateCursorState(),
            search,
          }))
          : null,
      };
    };
    const exactRolloutIdMatch = search.target === 'metadata' && Boolean(searchTerm)
      && rolloutOrdering.rows.some((row) => row.remoteSessionId.toLowerCase() === searchTerm)
      && rolloutOrdering.searchIncomplete !== true;
    if (exactRolloutIdMatch) {
      return await serveRolloutOnlyPage({
        rows: [...rolloutOrdering.rows].sort(compareCodexMergedOrderingRows),
        scan: rolloutOrdering.scan,
        nextBoundary: rolloutOrdering.nextBoundary,
      });
    }

    // The probe's existing budget is an upper bound, not a minimum amount of
    // caller time. A short invocation must still be able to drain an empty or
    // immediately available native stream and advance its real cursor.
    const skipsNativeListing = params.searchMode === 'fast' && search.target === 'metadata';
    const appServerListing = skipsNativeListing
      ? {
        active: null,
        archived: null,
        incomplete: false,
      }
      : await listCodexSessionCandidatesViaAppServerWithBudget({
        source: params.source,
        logger: params.logger,
        activeServerDir: params.activeServerDir,
        env: params.env,
        exec: params.exec,
        searchTerm: search.target === 'content' ? '' : searchTerm,
        active: cursor.active,
        archived: cursor.archived,
        signal: params.signal,
        deadlineAtMs: params.deadlineAtMs,
        onProgress: params.onProgress,
        preparation: params.preparation,
      });
    throwIfCodexExternalSessionInvocationStopped(params);
    if (appServerListing.incomplete
      && !appServerListing.active && !appServerListing.archived
      && rolloutOrdering.rows.length === 0 && rolloutOrdering.nextBoundary === null) {
      // A native listing failure cannot discard independently readable rollout
      // hits. Serve their advancing page with partial coverage first; once the
      // rollout frontier is drained, retain this retryable native failure rather
      // than publishing an unchanged success cursor or false completeness.
      throw new CodexExternalSessionNativeListingUnavailableError();
    }
    const nativeCursor = skipsNativeListing
      ? Object.freeze({
        ...cursor,
        active: terminalNativeCandidateCursorState(),
        archived: terminalNativeCandidateCursorState(),
      })
      : cursor;
    const pageSelection = {
      rolloutRows: [...rolloutOrdering.rows].sort(compareCodexMergedOrderingRows),
      cursor: nativeCursor,
      activePage: appServerListing.active,
      archivedPage: appServerListing.archived,
      nativeListingIncomplete: appServerListing.incomplete,
      limit,
      rolloutScan: {
        current: rolloutOrdering.scan,
        nextBoundary: rolloutOrdering.nextBoundary,
      },
    };
    let page = selectBoundedCodexMergedCandidatePage(pageSelection);
    const searchIncomplete = skipsNativeListing
      || rolloutOrdering.searchIncomplete === true
      || appServerListing.incomplete === true
      || (Boolean(searchTerm) && page.hasPendingNativeContinuation);

    let candidates: CodexExternalSessionCandidate[];
    let completedContentRows = 0;
    let contentPartial = page.hasMore || appServerListing.incomplete;
    if (search.target === 'content' && params.ripgrep) {
      candidates = [];
      const filesById = await resolveCodexExternalTranscriptFiles({ ...params, remoteSessionIds: page.rows.map((row) => row.remoteSessionId) });
      let processedRows = 0;
      for (const row of page.rows) {
        try {
          // Replaying source-bound preparation may consume the cooperative
          // slice. The decoder's control commits a native step before yielding.
          contentSearchControl?.assertNotYielded();
          throwIfCodexExternalSessionInvocationStopped(params);
          if (contentProgress && contentProgress.remoteSessionId !== row.remoteSessionId) throw new CodexExternalSessionCandidateSourceChangedError();
          const result = await searchCodexExternalTranscript({ ...params, remoteSessionId: row.remoteSessionId, query: searchTerm, ripgrep: params.ripgrep,
            files: filesById.get(row.remoteSessionId) ?? [], progress: contentProgress });
          contentProgress = undefined;
          contentPartial ||= result.partial || result.unsearchable;
          // Titles are output projection, not search preparation. Read them
          // freshly only after the native codec has completed this row; keeping
          // text in a continuation would make the cursor its authority.
          if (result.match || result.unsearchable) {
            const built = await buildCodexMergedOrderingPage([row], { ...params, preparation: undefined });
            for (const candidate of built) candidates.push(result.match ? { ...candidate, match: result.match } : candidate);
          }
          processedRows += 1;
        } catch (error) {
          if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
          if (error instanceof CodexContentSearchYield) contentProgress = error.progress;
          break;
        }
      }
      if (processedRows < page.rows.length) {
        // Re-run the same canonical selector for the completed prefix. Native
        // offsets, suppressed twins and the rollout scan boundary all advance
        // together; the unfinished row remains first on the next request.
        page = selectBoundedCodexMergedCandidatePage({ ...pageSelection, limit: processedRows });
        contentPartial = true;
      }
      completedContentRows = processedRows;
    } else candidates = await buildCodexMergedOrderingPage(page.rows, params);
    // Without a running Codex server the local sessions are all there is to
    // search. Their last page ends the search as incomplete, not as a failure.
    const endsWithLocalRows = appServerListing.serverAbsent === true
      && page.rows.length > 0 && rolloutOrdering.nextBoundary === null
      && cursor.rolloutOffset + page.rows.length === rolloutOrdering.rows.length;
    const result: CodexCandidateListPage = {
      candidates,
      nextCursor: page.hasMore && !endsWithLocalRows
        ? encodeCodexExternalSessionIndexCursor({ ...page.cursor, search, ...(contentProgress ? { contentProgress } : {}),
          ...(params.preparation && (contentProgress || completedContentRows === 0) ? { preparation: params.preparation.state } : {}) })
        : null,
      ...(searchIncomplete ? { searchIncomplete: true } : {}),
      ...(search.target === 'content' ? { contentCoverage: contentPartial ? 'partial' as const : 'complete' as const } : {}),
    };
    if (search.target === 'content' && params.resultBudget && !params.resultBudget.fits(result)) {
      const original = [...candidates];
      const contextSnippet = (text: string, context: number) => {
        const hit = findExternalSessionContentMatchRange(text, searchTerm);
        if (!hit) return text;
        let start = Math.max(0, hit.start - context);
        let end = Math.min(text.length, hit.end + context);
        if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start]!)) start -= 1;
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end += 1;
        return text.slice(start, end);
      };
      // First preserve every hit's phrase; then allocate remaining payload space
      // to context through the producer's real serialized-envelope predicate.
      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = original[index]!;
        if (candidate.match) candidates[index] = { ...candidate, match: { ...candidate.match, snippet: contextSnippet(candidate.match.snippet, 0) } };
      }
      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = original[index]!;
        if (!candidate.match) continue;
        const match = candidate.match;
        let lower = 0;
        let upper = match.snippet.length;
        while (lower < upper) {
          const middle = Math.ceil((lower + upper) / 2);
          candidates[index] = { ...candidate, match: { ...match, snippet: contextSnippet(match.snippet, middle) } };
          if (params.resultBudget.fits(result)) lower = middle;
          else upper = middle - 1;
        }
        candidates[index] = { ...candidate, match: { ...match, snippet: contextSnippet(match.snippet, lower) } };
      }
      if (!params.resultBudget.fits(result)) throw new Error('Codex candidate result byte budget cannot fit the continuation envelope.');
    }
    return result;
  } catch (error) {
    if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
    const result: CodexCandidateListPage = {
      candidates: [],
      nextCursor: encodeCodexExternalSessionIndexCursor({ ...cursor, search, ...(contentProgress ? { contentProgress } : {}), ...(params.preparation ? { preparation: params.preparation.state } : {}) }),
      contentCoverage: 'partial',
      searchIncomplete: true,
    };
    if (params.resultBudget && !params.resultBudget.fits(result)) {
      throw new Error('Codex candidate result byte budget cannot fit the continuation envelope.');
    }
    return result;
  }
}
