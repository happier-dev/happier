import { createExternalSessionCandidateMetadataMatcher } from '@happier-dev/plugin-sdk/sessions/external';
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

import {
  mapCodexExternalSessionWorkWithConcurrency,
  throwIfCodexExternalSessionInvocationStopped,
  type CodexExternalSessionInvocationBounds,
} from '../../surfaces/sessions/external/invocationBounds.js';
import type { CodexExternalSessionSource } from '../../surfaces/sessions/external/models.js';
import type { CodexExternalSessionHomeEntry } from './homeEntries.js';
import { homeEntries } from './homeEntries.js';
import { readExactCodexProviderSessionId } from '../../../protocol/runtimeDescriptorV1.js';
import {
  parseCodexRolloutFilename,
  readCodexSessionMetaFromRollout,
  selectCodexRolloutDirectoryFiles,
} from './indexData.js';
import { readCodexRolloutHead, readCodexRolloutHeadWithIndexState, type CodexRolloutHeadIndexState, type CodexRolloutHeadReadScope } from './rolloutTitle.js';
import type { CodexSessionThread } from './sessionThread.js';

export type CodexRolloutCandidateGroup = Readonly<{
  updatedAtMs: number;
  archived: boolean;
  latestFilePath: string;
  earliestFilePath: string;
  latestSortMs: number;
  earliestSortMs: number;
}>;

export type CodexRolloutCandidateEntry = Readonly<{
  remoteSessionId: string;
  cwd?: string;
  createdAtMs?: number;
  source: CodexExternalSessionHomeEntry['source'];
  group: CodexRolloutCandidateGroup;
  /**
   * The session's first user message, read from the same earliest rollout file
   * the selected-candidate build reads. Absent when the row has no usable title;
   * an identifier-only row is correct, an invented one is not.
   */
  title?: string;
  /** Present only for an internal Codex thread, classified by the same head read. */
  thread?: CodexSessionThread;
  /** The host candidate index's checkpoint for this row's head, when the host supplied a lookup. */
  headIndexState?: CodexRolloutHeadIndexState;
  logFiles?: readonly Readonly<{ path: string; sizeBytes: number }>[];
}>;

/** The host candidate index's stored checkpoint for one chunk row, if it holds one. */
export type CodexRolloutHeadIndexStateLookup = (entry: CodexRolloutCandidateEntry) => unknown;

export type CodexRolloutCandidateSelection = Readonly<
  | {
    kind: 'direct';
    entries: CodexRolloutCandidateEntry[];
    totalCount: number;
    buildMode: 'sessionStore' | 'knownRolloutFiles';
    searchIncomplete?: boolean;
  }
  | {
    kind: 'candidateSearch';
    entries: CodexRolloutCandidateEntry[];
    groupedTotalCount: number;
    searchIncomplete: boolean;
  }
>;

/**
 * Continuation key for the bounded candidate scan the host candidate-index owner
 * drives. It names a traversal position — the last rollout file consumed, in the
 * deterministic container/filename order below — not a position in the final
 * last-activity order, because the host index alone sorts and serves the ordered
 * page. A traversal position is stable under the mutation a browse actually
 * races: appending to an existing rollout moves that session's activity key but
 * not its place in the traversal. Fencing it on every swept file's mtime instead
 * would restart the whole multi-chunk build on any live Codex turn.
 *
 * `sourceGeneration` is scoped to exactly what THIS resume point depends on: the
 * single day container the cursor resumes inside. The filename anchor is stable
 * when files are added or appended, including inside that same container. New
 * files below the frontier can be visited; files above it wait for the next scan.
 * Only container replacement/removal invalidates the resume point — fencing
 * directory entry changes makes an active Codex install restart faster than the
 * build advances, and it never converges.
 */
export type CodexRolloutCandidateScanBoundary = Readonly<{
  sourceGeneration: string;
  containerKey: string;
  fileName: string;
  scanned: number;
}>;

export type CodexRolloutCandidateScanChunk = Readonly<{
  entries: CodexRolloutCandidateEntry[];
  sourceGeneration: string;
  /** Cumulative rollout files consumed by this build, for `preparation.scanned`. */
  scanned: number;
  nextBoundary: CodexRolloutCandidateScanBoundary | null;
  sourceChanged?: boolean;
}>;

type RolloutFileEntry = Readonly<{
  filePath: string;
  mtimeMs: number;
  archived: boolean;
}>;

type CandidateContainer = Readonly<{
  key: string;
  dir: string;
  entries?: Awaited<ReturnType<typeof readDirectoryEntries>>;
  archived: boolean;
  source: CodexExternalSessionHomeEntry['source'];
}>;

type RolloutLogFactScan = Readonly<{
  roots: ReadonlyMap<string, string>;
  ids?: ReadonlySet<string>;
}>;

type SearchableRolloutCandidate = Readonly<{
  remoteSessionId: string;
  title?: string | null;
  details?: unknown;
}>;

type GroupedRolloutCandidates = Map<string, {
  group: CodexRolloutCandidateGroup;
  source: CodexExternalSessionHomeEntry['source'];
}>;

/**
 * Ordering is compared by UTF-16 code unit, never by `localeCompare`: the host
 * candidate-query owner sorts and validates candidate pages with an explicit
 * code-unit comparator, and Codex provider ids are not guaranteed lowercase
 * UUIDs (both rollout filenames and `session_meta.id` accept arbitrary ids), so
 * ICU collation would order a page the host then rejects as unordered.
 */
export function compareCodexRolloutCandidateCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * The single candidate ordering rule: most recent activity first, with the
 * provider session id breaking ties so paging is deterministic.
 */
export function compareCodexRolloutCandidateEntries(
  left: CodexRolloutCandidateEntry,
  right: CodexRolloutCandidateEntry,
): number {
  return right.group.updatedAtMs - left.group.updatedAtMs
    || compareCodexRolloutCandidateCodeUnits(
      String(left.remoteSessionId),
      String(right.remoteSessionId),
    );
}

function mergeRolloutCandidateFile(params: Readonly<{
  grouped: GroupedRolloutCandidates;
  remoteSessionId: string;
  filePath: string;
  mtimeMs: number;
  archived: boolean;
  source: CodexExternalSessionHomeEntry['source'];
}>): void {
  const entrySortMs = parseRolloutTimestampMs(params.filePath);
  const existing = params.grouped.get(params.remoteSessionId);
  if (!existing) {
    params.grouped.set(params.remoteSessionId, {
      source: params.source,
      group: {
        updatedAtMs: params.mtimeMs,
        archived: params.archived,
        latestFilePath: params.filePath,
        earliestFilePath: params.filePath,
        latestSortMs: entrySortMs,
        earliestSortMs: entrySortMs,
      },
    });
    return;
  }
  params.grouped.set(params.remoteSessionId, {
    source: entrySortMs >= existing.group.latestSortMs ? params.source : existing.source,
    group: {
      updatedAtMs: Math.max(existing.group.updatedAtMs, params.mtimeMs),
      archived: existing.group.archived && params.archived,
      latestFilePath: entrySortMs >= existing.group.latestSortMs
        ? params.filePath
        : existing.group.latestFilePath,
      earliestFilePath: entrySortMs <= existing.group.earliestSortMs
        ? params.filePath
        : existing.group.earliestFilePath,
      latestSortMs: Math.max(existing.group.latestSortMs, entrySortMs),
      earliestSortMs: Math.min(existing.group.earliestSortMs, entrySortMs),
    },
  });
}

function toOrderedRolloutCandidateEntries(
  grouped: GroupedRolloutCandidates,
): CodexRolloutCandidateEntry[] {
  return Array.from(grouped.entries())
    .map(([remoteSessionId, entry]) => ({
      remoteSessionId,
      source: entry.source,
      group: entry.group,
    }))
    .sort(compareCodexRolloutCandidateEntries);
}

const CODEX_CANDIDATE_DISCOVERY_CONCURRENCY = 16;

async function collectRolloutFilePaths(params: Readonly<{
  rootDir: string;
  maxDepth: number;
  archived: boolean;
  filenameIncludes?: string;
}> & CodexExternalSessionInvocationBounds): Promise<Array<Readonly<{ filePath: string; archived: boolean }>>> {
  const maxDepth = Math.max(0, Math.trunc(params.maxDepth));
  const filenameIncludes = typeof params.filenameIncludes === 'string'
    ? params.filenameIncludes.trim().toLowerCase()
    : '';
  const pendingFiles: Array<Readonly<{ filePath: string; archived: boolean }>> = [];
  let currentDirs: string[] = [params.rootDir];

  for (let depth = 0; depth <= maxDepth && currentDirs.length > 0; depth += 1) {
    const nextDirs: string[] = [];
    const dirEntriesList = await mapCodexExternalSessionWorkWithConcurrency(
      currentDirs,
      CODEX_CANDIDATE_DISCOVERY_CONCURRENCY,
      async (dir) => {
        try {
          const entries = await readdir(dir, { withFileTypes: true });
          return { dir, entries };
        } catch {
          throwIfCodexExternalSessionInvocationStopped(params);
          return null;
        }
      },
      params,
    );
    for (const dirResult of dirEntriesList) {
      if (!dirResult) continue;
      const { dir, entries } = dirResult;
      const rolloutNames = selectCodexRolloutDirectoryFiles(entries);
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const name = typeof entry.name === 'string' ? entry.name : String(entry.name);
        const full = join(dir, name);
        if (entry.isDirectory()) {
          if (depth < maxDepth) nextDirs.push(full);
          continue;
        }
        if (!rolloutNames.has(name)) continue;
        if (filenameIncludes && !name.toLowerCase().includes(filenameIncludes)) continue;
        pendingFiles.push({ filePath: full, archived: params.archived });
      }
    }
    currentDirs = nextDirs;
  }

  return pendingFiles;
}

function parseRolloutTimestampMs(filePath: string): number {
  const name = basename(filePath);
  const match = /^rollout-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})-/i.exec(name);
  if (!match) return Number.NEGATIVE_INFINITY;
  const iso = `${match[1].replace(/T(\d{2})-(\d{2})-(\d{2})$/, 'T$1:$2:$3')}Z`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function parsePositiveIntEnv(params: Readonly<{
  env: NodeJS.ProcessEnv;
  key: string;
  defaultValue: number;
  min: number;
  max: number;
}>): number {
  const raw = Number.parseInt(String(params.env[params.key] ?? ''), 10);
  const configured = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : params.defaultValue;
  return Math.max(params.min, Math.min(params.max, configured));
}

export function resolveCodexRolloutSearchCandidateLimit(params: Readonly<{
  env: NodeJS.ProcessEnv;
  searchMode?: 'fast' | 'full';
}>): number {
  if (params.searchMode === 'fast') {
    return parsePositiveIntEnv({
      env: params.env,
      key: 'HAPPIER_CODEX_EXTERNAL_SESSIONS_FAST_SEARCH_CANDIDATE_LIMIT',
      defaultValue: 200,
      min: 1,
      max: 5000,
    });
  }
  return parsePositiveIntEnv({
    env: params.env,
    key: 'HAPPIER_CODEX_EXTERNAL_SESSIONS_FULL_SEARCH_CANDIDATE_LIMIT',
    defaultValue: 1000,
    min: 1,
    max: 25_000,
  });
}

export function resolveCodexRolloutSearchBuildConcurrency(env: NodeJS.ProcessEnv): number {
  return parsePositiveIntEnv({
    env,
    key: 'HAPPIER_CODEX_EXTERNAL_SESSIONS_SEARCH_BUILD_CONCURRENCY',
    defaultValue: 8,
    min: 1,
    max: 64,
  });
}

export function normalizeCodexRolloutCandidateSearchTerm(searchTerm: string | undefined): string {
  return typeof searchTerm === 'string' ? searchTerm.trim().toLowerCase() : '';
}

export function canSearchCodexRolloutFilename(searchTerm: string): boolean {
  return searchTerm.length >= 4 && /^[a-z0-9._:-]+$/i.test(searchTerm);
}

async function resolveRolloutCandidateSessionId(
  filePath: string,
  bounds: CodexExternalSessionInvocationBounds,
): Promise<string | null> {
  throwIfCodexExternalSessionInvocationStopped(bounds);
  const fromFilename = parseCodexRolloutFilename(filePath);
  if (fromFilename) {
    // Composite continuation filenames identify the same resumable thread as their first UUID.
    return fromFilename.threadId ?? fromFilename.sessionId;
  }
  const sessionMeta = await readCodexSessionMetaFromRollout(filePath, bounds);
  throwIfCodexExternalSessionInvocationStopped(bounds);
  // Codex recorded this id in session_meta; keep its exact bytes so the
  // candidate names the same session the rollout inventory matches.
  return readExactCodexProviderSessionId(sessionMeta?.id);
}

export async function collectCodexRolloutCandidateEntries(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  filenameIncludes?: string;
}> & CodexExternalSessionInvocationBounds): Promise<CodexRolloutCandidateEntry[]> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const entries = await homeEntries({
    source: params.source,
    activeServerDir: params.activeServerDir,
    env: params.env,
    signal: params.signal,
    deadlineAtMs: params.deadlineAtMs,
    onProgress: params.onProgress,
    preparation: params.preparation,
  });
  throwIfCodexExternalSessionInvocationStopped(params);
  const grouped: GroupedRolloutCandidates = new Map();
  const statConcurrency = params.env.HAPPIER_CODEX_EXTERNAL_SESSIONS_SEARCH_BUILD_CONCURRENCY
    ? resolveCodexRolloutSearchBuildConcurrency(params.env)
    : CODEX_CANDIDATE_DISCOVERY_CONCURRENCY;

  for (const homeEntry of entries) {
    throwIfCodexExternalSessionInvocationStopped(params);
    const [sessionPaths, archivedPaths] = await Promise.all([
      collectRolloutFilePaths({
        rootDir: join(homeEntry.codexHome, 'sessions'),
        maxDepth: 10,
        archived: false,
        filenameIncludes: params.filenameIncludes,
        signal: params.signal,
        deadlineAtMs: params.deadlineAtMs,
        onProgress: params.onProgress,
        preparation: params.preparation,
      }),
      collectRolloutFilePaths({
        rootDir: join(homeEntry.codexHome, 'archived_sessions'),
        maxDepth: 10,
        archived: true,
        filenameIncludes: params.filenameIncludes,
        signal: params.signal,
        deadlineAtMs: params.deadlineAtMs,
        onProgress: params.onProgress,
        preparation: params.preparation,
      }),
    ]);
    const allPaths = [...sessionPaths, ...archivedPaths];
    const statted = allPaths.length > 0
      ? await mapCodexExternalSessionWorkWithConcurrency(
        allPaths,
        statConcurrency,
        async ({ filePath, archived }) => {
          try {
            const metadata = await stat(filePath);
            return { filePath, mtimeMs: metadata.mtimeMs, archived };
          } catch {
            return null;
          }
        },
        params,
      )
      : [];
    const files = statted.filter((file): file is RolloutFileEntry => file !== null);
    const unresolvedFiles: RolloutFileEntry[] = [];
    for (const entry of files) {
      throwIfCodexExternalSessionInvocationStopped(params);
      const fromFilename = parseCodexRolloutFilename(entry.filePath);
      if (fromFilename) {
        const remoteSessionId = fromFilename.threadId ?? fromFilename.sessionId;
        mergeRolloutCandidateFile({
          grouped,
          remoteSessionId,
          filePath: entry.filePath,
          mtimeMs: entry.mtimeMs,
          archived: entry.archived,
          source: homeEntry.source,
        });
      } else {
        unresolvedFiles.push(entry);
      }
    }
    if (unresolvedFiles.length > 0) {
      const resolvedIds = await mapCodexExternalSessionWorkWithConcurrency(
        unresolvedFiles,
        CODEX_CANDIDATE_DISCOVERY_CONCURRENCY,
        async (entry) => ({
          entry,
          remoteSessionId: await resolveRolloutCandidateSessionId(entry.filePath, params),
        }),
        params,
      );
      for (const { entry, remoteSessionId } of resolvedIds) {
        if (!remoteSessionId) continue;
        mergeRolloutCandidateFile({
          grouped,
          remoteSessionId,
          filePath: entry.filePath,
          mtimeMs: entry.mtimeMs,
          archived: entry.archived,
          source: homeEntry.source,
        });
      }
    }
  }

  return toOrderedRolloutCandidateEntries(grouped);
}

export async function selectCodexRolloutCandidateEntries(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  offset?: number;
  limit?: number;
  searchTerm?: string;
  searchMode?: 'fast' | 'full';
  /**
   * Restrict this selection to the filename-pruned branches: the caller owns
   * the general searched window and must not pay this function's whole-corpus
   * enumeration for a term that matched no rollout filename.
   */
  filenameOnly?: boolean;
}> & CodexExternalSessionInvocationBounds): Promise<CodexRolloutCandidateSelection> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const searchTerm = normalizeCodexRolloutCandidateSearchTerm(params.searchTerm);
  const offset = Math.max(0, Math.trunc(params.offset ?? 0));
  const requestedLimit = Math.max(1, Math.trunc(params.limit ?? 1));

  if (searchTerm && canSearchCodexRolloutFilename(searchTerm)) {
    const filenameMatches = await collectCodexRolloutCandidateEntries({
      source: params.source,
      activeServerDir: params.activeServerDir,
      env: params.env,
      filenameIncludes: searchTerm,
      signal: params.signal,
      deadlineAtMs: params.deadlineAtMs,
      onProgress: params.onProgress,
      preparation: params.preparation,
    });
    if (filenameMatches.length > 0) {
      const exactIdMatch = filenameMatches.some(({ remoteSessionId }) => remoteSessionId.toLowerCase() === searchTerm);
      return {
        kind: 'direct',
        entries: filenameMatches.slice(offset, offset + requestedLimit),
        totalCount: filenameMatches.length,
        buildMode: exactIdMatch ? 'knownRolloutFiles' : 'sessionStore',
        ...(params.searchMode === 'fast' && !exactIdMatch ? { searchIncomplete: true } : {}),
      };
    }
    if (params.searchMode === 'fast') {
      return {
        kind: 'direct',
        entries: [],
        totalCount: 0,
        buildMode: 'sessionStore',
        searchIncomplete: true,
      };
    }
    if (params.filenameOnly) {
      // Full mode continues past filename misses in the caller's own bounded
      // searched window; this selection must not enumerate the corpus here.
      return {
        kind: 'direct',
        entries: [],
        totalCount: 0,
        buildMode: 'sessionStore',
      };
    }
  }

  const groupedCandidates = await collectCodexRolloutCandidateEntries({
    source: params.source,
    activeServerDir: params.activeServerDir,
    env: params.env,
    signal: params.signal,
    deadlineAtMs: params.deadlineAtMs,
    onProgress: params.onProgress,
    preparation: params.preparation,
  });

  if (!searchTerm) {
    return {
      kind: 'direct',
      entries: groupedCandidates.slice(offset, offset + requestedLimit),
      totalCount: groupedCandidates.length,
      buildMode: 'sessionStore',
    };
  }

  const searchCandidateLimit = resolveCodexRolloutSearchCandidateLimit({
    env: params.env,
    searchMode: params.searchMode,
  });
  const entriesToSearch = groupedCandidates.slice(0, searchCandidateLimit);
  return {
    kind: 'candidateSearch',
    entries: entriesToSearch,
    groupedTotalCount: groupedCandidates.length,
    searchIncomplete: entriesToSearch.length < groupedCandidates.length,
  };
}

async function readDirectoryEntries(
  dir: string,
  bounds: CodexExternalSessionInvocationBounds,
): Promise<Pick<Dirent, 'name' | 'isDirectory' | 'isFile' | 'isSymbolicLink'>[]> {
  if (bounds.preparation) return await bounds.preparation.readDirectory(dir);
  throwIfCodexExternalSessionInvocationStopped(bounds);
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    throwIfCodexExternalSessionInvocationStopped(bounds);
    return entries;
  } catch {
    throwIfCodexExternalSessionInvocationStopped(bounds);
    return [];
  }
}

async function describeDirectoryGeneration(
  dir: string,
  bounds: CodexExternalSessionInvocationBounds,
): Promise<string> {
  throwIfCodexExternalSessionInvocationStopped(bounds);
  try {
    const metadata = await stat(dir, { bigint: true });
    throwIfCodexExternalSessionInvocationStopped(bounds);
    return [
      String(metadata.dev),
      String(metadata.ino),
      String(metadata.birthtimeNs),
    ].join(':');
  } catch {
    throwIfCodexExternalSessionInvocationStopped(bounds);
    return 'missing';
  }
}

function directoryEntryName(entry: Pick<Dirent, 'name'>): string {
  return typeof entry.name === 'string' ? entry.name : String(entry.name);
}

function isDirectoryEntry(entry: Pick<Dirent, 'name' | 'isDirectory' | 'isSymbolicLink'>, pattern: RegExp): boolean {
  return entry.isDirectory()
    && !entry.isSymbolicLink()
    && pattern.test(directoryEntryName(entry));
}

async function listCandidateContainersForHome(params: Readonly<{
  entry: CodexExternalSessionHomeEntry;
  homeIndex: number;
  logFacts?: RolloutLogFactScan;
}> & CodexExternalSessionInvocationBounds): Promise<CandidateContainer[]> {
  const containers: CandidateContainer[] = [];
  const homeKey = String(params.homeIndex).padStart(6, '0');
  const sessionsAlias = join(params.entry.codexHome, 'sessions');
  const sessionsRoot = params.logFacts ? params.logFacts.roots.get(sessionsAlias) : sessionsAlias;
  if (sessionsRoot) {
    const yearEntries = await readDirectoryEntries(sessionsRoot, params);
    containers.push({
      key: `${homeKey}:2:0000/00/00`,
      dir: sessionsRoot,
      ...(params.logFacts && { entries: yearEntries }),
      archived: false,
      source: params.entry.source,
    });
    const yearNames = yearEntries
      .filter((entry) => isDirectoryEntry(entry, /^\d{4}$/u))
      .map((entry) => directoryEntryName(entry));
    if (params.preparation) {
      for (const year of yearNames) {
        throwIfCodexExternalSessionInvocationStopped(params);
        const yearDir = join(sessionsRoot, year);
        const monthEntries = await readDirectoryEntries(yearDir, params);
        for (const monthEntry of monthEntries.filter((entry) =>
          isDirectoryEntry(entry, /^(?:0[1-9]|1[0-2])$/u),
        )) {
          throwIfCodexExternalSessionInvocationStopped(params);
          const month = directoryEntryName(monthEntry);
          const monthDir = join(yearDir, month);
          const dayEntries = await readDirectoryEntries(monthDir, params);
          for (const dayEntry of dayEntries.filter((entry) =>
            isDirectoryEntry(entry, /^(?:0[1-9]|[12]\d|3[01])$/u),
          )) {
            throwIfCodexExternalSessionInvocationStopped(params);
            const day = directoryEntryName(dayEntry);
            // Codex's measured native layout is sessions/YYYY/MM/DD/*.jsonl.
            // Keep day contents lazy so page one never stats/builds the full corpus.
            containers.push({
              key: `${homeKey}:2:${year}/${month}/${day}`,
              dir: join(monthDir, day),
              archived: false,
              source: params.entry.source,
            });
          }
        }
      }
    } else if (yearNames.length > 0) {
      const monthDirs = (await mapCodexExternalSessionWorkWithConcurrency(
        yearNames,
        CODEX_CANDIDATE_DISCOVERY_CONCURRENCY,
        async (year) => {
          const yearDir = join(sessionsRoot, year);
          const monthEntries = await readDirectoryEntries(yearDir, params);
          return monthEntries
            .filter((entry) => isDirectoryEntry(entry, /^(?:0[1-9]|1[0-2])$/u))
            .map((entry) => {
              const month = directoryEntryName(entry);
              return { year, month, monthDir: join(yearDir, month) };
            });
        },
        params,
      )).flat();
      if (monthDirs.length > 0) {
        const dayContainers = (await mapCodexExternalSessionWorkWithConcurrency(
          monthDirs,
          CODEX_CANDIDATE_DISCOVERY_CONCURRENCY,
          async ({ year, month, monthDir }) => {
            const dayEntries = await readDirectoryEntries(monthDir, params);
            return dayEntries
              .filter((entry) => isDirectoryEntry(entry, /^(?:0[1-9]|[12]\d|3[01])$/u))
              .map((entry) => {
                const day = directoryEntryName(entry);
                return {
                  key: `${homeKey}:2:${year}/${month}/${day}`,
                  dir: join(monthDir, day),
                  archived: false,
                  source: params.entry.source,
                } satisfies CandidateContainer;
              });
          },
          params,
        )).flat();
        containers.push(...dayContainers);
      }
    }
  }

  const archiveAlias = join(params.entry.codexHome, 'archived_sessions');
  const archiveRoot = params.logFacts ? params.logFacts.roots.get(archiveAlias) : archiveAlias;
  if (archiveRoot) {
    containers.push({
      key: `${homeKey}:1:0000/00/00`,
      dir: archiveRoot,
      archived: true,
      source: params.entry.source,
    });
  }
  return containers;
}

/**
 * Fingerprints exactly what one resume point depends on: the container the
 * cursor resumes inside. Its physical identity must remain intact; changes to
 * its children cannot move the filename anchor and must not invalidate it.
 */
async function resolveResumeContainerGeneration(params: Readonly<{
  containers: readonly CandidateContainer[];
  containerKey: string | null;
}> & CodexExternalSessionInvocationBounds): Promise<string> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const hash = createHash('sha256').update('codexRolloutCandidateResume:v1\n', 'utf8');
  if (!params.containerKey) {
    return hash.update('none\n', 'utf8').digest('base64url');
  }
  const container = params.containers.find(({ key }) => key === params.containerKey);
  hash.update(`${params.containerKey}:`, 'utf8');
  hash.update(
    container
      ? `${await describeDirectoryGeneration(container.dir, params)}\n`
      : 'missing\n',
    'utf8',
  );
  return hash.digest('base64url');
}

async function listCandidateCorpusContainers(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  logFacts?: RolloutLogFactScan;
}> & CodexExternalSessionInvocationBounds): Promise<CandidateContainer[]> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const entries = (await homeEntries(params))
    .sort((left, right) =>
      compareCodexRolloutCandidateCodeUnits(left.codexHome, right.codexHome)
      || compareCodexRolloutCandidateCodeUnits(
        JSON.stringify(left.source),
        JSON.stringify(right.source),
      ),
    );
  const perHome = await Promise.all(entries.map((entry, homeIndex) =>
    listCandidateContainersForHome({
      entry,
      homeIndex,
      logFacts: params.logFacts,
      signal: params.signal,
      deadlineAtMs: params.deadlineAtMs,
      onProgress: params.onProgress,
      preparation: params.preparation,
    }),
  ));
  throwIfCodexExternalSessionInvocationStopped(params);
  return perHome
    .flat()
    .sort((left, right) => compareCodexRolloutCandidateCodeUnits(right.key, left.key));
}

function rolloutCandidateFileNames(
  entries: readonly Pick<Dirent, 'name' | 'isDirectory' | 'isFile' | 'isSymbolicLink'>[],
  includePhysicalSiblings?: boolean,
): string[] {
  return [...selectCodexRolloutDirectoryFiles(entries, includePhysicalSiblings)]
    // Newest creation stamp first, by UTF-16 code unit for the same reason the
    // candidate order is: an ICU collation here would put the traversal and the
    // `fileName` cursor comparison below into different orders.
    .sort((left, right) => compareCodexRolloutCandidateCodeUnits(right, left));
}

/**
 * Reads the head (title, cwd, thread classification) for exactly the rows a
 * page shows — never for a row it only ordered or skipped — from the same
 * earliest rollout file the selected-candidate build reads. The same head read
 * classifies internal threads from line 1's `session_meta`; with
 * `includeThreadTitles: false` it stops there for a thread.
 */
export async function withRolloutCandidateTitles(params: Readonly<{
  entries: readonly CodexRolloutCandidateEntry[];
  env: NodeJS.ProcessEnv;
  readHeadIndexState?: CodexRolloutHeadIndexStateLookup;
  includeThreadTitles?: CodexRolloutHeadReadScope['includeThreadTitles'];
}> & CodexExternalSessionInvocationBounds): Promise<CodexRolloutCandidateEntry[]> {
  const readHeadIndexState = params.readHeadIndexState;
  return await mapCodexExternalSessionWorkWithConcurrency(
    params.entries,
    resolveCodexRolloutSearchBuildConcurrency(params.env),
    async (entry) => {
      // A row the host already checkpointed is not re-read while its rollout is unchanged.
      const { head: { title, thread, cwd, createdAtMs }, indexState } = readHeadIndexState
        ? await readCodexRolloutHeadWithIndexState(entry.group.earliestFilePath, params, readHeadIndexState(entry))
        : { head: await readCodexRolloutHead(entry.group.earliestFilePath, params), indexState: undefined };
      return {
        ...entry,
        ...(title ? { title } : {}),
        ...(cwd ? { cwd } : {}),
        ...(createdAtMs !== undefined ? { createdAtMs } : {}),
        ...(thread ? { thread } : {}),
        ...(indexState ? { headIndexState: indexState } : {}),
      };
    },
    params,
  );
}

/**
 * One bounded scan chunk of the rollout corpus, in newest-container-first
 * traversal order, for a searched window (`listRolloutCandidateOrdering`).
 * Only the rollout files this chunk consumes are statted or opened. Unsearched
 * Browse does not use it: it orders the whole corpus by rollout mtime in one
 * stat pass (`collectCodexRolloutCandidateEntries`) and reads heads only for
 * the rows a page shows.
 */
export async function scanCodexRolloutCandidateChunk(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  limit: number;
  after?: CodexRolloutCandidateScanBoundary | null;
  includeTitles?: boolean;
  logFacts?: RolloutLogFactScan;
  /** False when the caller drops internal threads: they are classified from line 1 only. */
  includeThreadTitles?: boolean;
  updatedAfterMs?: number;
  readHeadIndexState?: CodexRolloutHeadIndexStateLookup;
}> & CodexExternalSessionInvocationBounds): Promise<CodexRolloutCandidateScanChunk> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const containers = await listCandidateCorpusContainers(params);
  throwIfCodexExternalSessionInvocationStopped(params);
  const after = params.after ?? null;
  const resumeGeneration = await resolveResumeContainerGeneration({
    containers,
    containerKey: after?.containerKey ?? null,
    signal: params.signal,
    deadlineAtMs: params.deadlineAtMs,
    onProgress: params.onProgress,
    preparation: params.preparation,
  });
  if (after && after.sourceGeneration !== resumeGeneration) {
    return {
      entries: [],
      sourceGeneration: resumeGeneration,
      scanned: after.scanned,
      nextBoundary: null,
      sourceChanged: true,
    };
  }

  const limit = Math.max(1, Math.trunc(params.limit));
  const grouped: GroupedRolloutCandidates = new Map();
  const logFiles = new Map<string, Array<{ path: string; sizeBytes: number }>>();
  let lastConsumed: Readonly<{
    containerKey: string;
    fileName: string;
    sourceGeneration: string;
  }> | null = null;
  let scanned = after?.scanned ?? 0;
  let hasMore = false;
  const readMetadata = async (filePath: string) => {
    try {
      if (params.logFacts) {
        const file = await lstat(filePath);
        throwIfCodexExternalSessionInvocationStopped(params);
        return file.isFile() ? { mtimeMs: file.mtimeMs, sizeBytes: file.size } : null;
      }
      const metadata = params.preparation ? await params.preparation.readMetadata(filePath) : await stat(filePath);
      throwIfCodexExternalSessionInvocationStopped(params);
      return { mtimeMs: metadata.mtimeMs, sizeBytes: null };
    } catch {
      throwIfCodexExternalSessionInvocationStopped(params);
      return null;
    }
  };

  outer:
  for (const container of containers) {
    throwIfCodexExternalSessionInvocationStopped(params);
    // Containers are ordered by descending key, so everything already consumed
    // sorts above the boundary container.
    if (after && compareCodexRolloutCandidateCodeUnits(container.key, after.containerKey) > 0) {
      continue;
    }
    // Capture physical identity before listing. Directory growth preserves the
    // filename frontier; replacement/removal must still fence its continuation.
    const containerGeneration = container.key === after?.containerKey
      ? resumeGeneration
      : await resolveResumeContainerGeneration({
        containers,
        containerKey: container.key,
        signal: params.signal,
        deadlineAtMs: params.deadlineAtMs,
        onProgress: params.onProgress,
        preparation: params.preparation,
      });
    const fileNames = rolloutCandidateFileNames(
      container.entries ?? await readDirectoryEntries(container.dir, params),
      params.logFacts !== undefined,
    );
    // A container that fits the caller's remaining census can overlap its file
    // stats through Codex's existing filesystem work limit. Partial pages and
    // selected identities retain the exact native traversal frontier.
    const censusFiles = params.logFacts && !params.logFacts.ids
      && container.key !== after?.containerKey && fileNames.length <= limit - grouped.size
      ? await mapCodexExternalSessionWorkWithConcurrency(fileNames, resolveCodexRolloutSearchBuildConcurrency(params.env), async fileName => {
        const identity = parseCodexRolloutFilename(fileName);
        if (!identity) return null;
        const filePath = join(container.dir, fileName);
        return { identity, filePath, metadata: await readMetadata(filePath) };
      }, params)
      : undefined;
    for (let fileIndex = 0; fileIndex < fileNames.length; fileIndex += 1) {
      const fileName = fileNames[fileIndex]!;
      throwIfCodexExternalSessionInvocationStopped(params);
      if (
        after
        && container.key === after.containerKey
        && compareCodexRolloutCandidateCodeUnits(fileName, after.fileName) >= 0
      ) {
        continue;
      }
      const censusFile = censusFiles?.[fileIndex];
      const filePath = censusFile?.filePath ?? join(container.dir, fileName);
      let metadata = censusFiles ? censusFile?.metadata ?? null : undefined;
      if (metadata === undefined && params.updatedAfterMs !== undefined) metadata = await readMetadata(filePath);
      // The worker's history window is based on last activity, not the rollout
      // filename's creation date. Excluded files consume traversal progress but
      // no candidate slots or native identity/title reads.
      if (metadata === null || (metadata && params.updatedAfterMs !== undefined && metadata.mtimeMs < params.updatedAfterMs)) {
        scanned += 1;
        lastConsumed = { containerKey: container.key, fileName, sourceGeneration: containerGeneration };
        continue;
      }
      const filename = params.logFacts ? censusFile?.identity ?? parseCodexRolloutFilename(fileName) : null;
      const remoteSessionId = params.logFacts
        ? filename?.threadId ?? filename?.sessionId
        : await resolveRolloutCandidateSessionId(filePath, params);
      if (!remoteSessionId || (params.logFacts?.ids && !params.logFacts.ids.has(filename?.threadId?.toLowerCase() ?? remoteSessionId))) {
        scanned += 1;
        lastConsumed = { containerKey: container.key, fileName, sourceGeneration: containerGeneration };
        continue;
      }
      // Stop before consuming a file that would exceed the chunk bound, so the
      // boundary always names a fully consumed file.
      if (!grouped.has(remoteSessionId) && grouped.size >= limit) {
        hasMore = true;
        break outer;
      }
      metadata ??= await readMetadata(filePath);
      if (!metadata) {
        scanned += 1;
        lastConsumed = { containerKey: container.key, fileName, sourceGeneration: containerGeneration };
        continue;
      }
      mergeRolloutCandidateFile({
        grouped,
        remoteSessionId,
        filePath,
        mtimeMs: metadata.mtimeMs,
        archived: container.archived,
        source: container.source,
      });
      if (metadata.sizeBytes !== null) {
        const files = logFiles.get(remoteSessionId) ?? [];
        files.push({ path: filePath, sizeBytes: metadata.sizeBytes });
        logFiles.set(remoteSessionId, files);
      }
      scanned += 1;
      lastConsumed = { containerKey: container.key, fileName, sourceGeneration: containerGeneration };
    }
  }

  return {
    entries: params.logFacts ? toOrderedRolloutCandidateEntries(grouped).map(entry => ({
      ...entry, logFiles: logFiles.get(entry.remoteSessionId),
    })) : params.includeTitles === false ? toOrderedRolloutCandidateEntries(grouped) : await withRolloutCandidateTitles({
      entries: toOrderedRolloutCandidateEntries(grouped),
      env: params.env,
      readHeadIndexState: params.readHeadIndexState,
      ...(params.includeThreadTitles === false ? { includeThreadTitles: false } : {}),
      signal: params.signal,
      deadlineAtMs: params.deadlineAtMs,
      onProgress: params.onProgress,
      preparation: params.preparation,
    }),
    sourceGeneration: resumeGeneration,
    scanned,
    nextBoundary: hasMore && lastConsumed
      ? { ...lastConsumed, scanned }
      : null,
  };
}

function readCandidateCwd(candidate: SearchableRolloutCandidate): string | undefined {
  if (!candidate.details || typeof candidate.details !== 'object' || Array.isArray(candidate.details)) {
    return undefined;
  }
  const cwd = (candidate.details as Readonly<{ cwd?: unknown }>).cwd;
  return typeof cwd === 'string' ? cwd : undefined;
}

export function filterCodexRolloutCandidatesBySearchTerm<T extends SearchableRolloutCandidate>(params: Readonly<{
  candidates: readonly T[];
  searchTerm: string;
}>): T[] {
  const searchTerm = normalizeCodexRolloutCandidateSearchTerm(params.searchTerm);
  if (!searchTerm) {
    return [...params.candidates];
  }
  const matchesMetadata = createExternalSessionCandidateMetadataMatcher(searchTerm, 'invariant', 'space-separated');
  return params.candidates.filter((candidate) => matchesMetadata(
    candidate.remoteSessionId,
    typeof candidate.title === 'string' && candidate.title ? candidate.title : undefined,
    readCandidateCwd(candidate) || undefined,
  ));
}
