import { readdir, realpath, stat } from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { canonicalizePath, isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { resolveCodexMaterializedSessionsRoot } from '../../auth/services/home/sync/sessionFiles.js';
import {
  parseCodexRolloutFilename,
  isMatchingCodexRolloutIdentity,
  readCodexPhysicalRolloutId,
  readCodexSessionMetaFromRollout,
  readCodexSessionMetaWithStatsFromRollout,
  resolveCodexLogicalRolloutPath,
  resolveExistingCodexRolloutPath,
  selectCodexRolloutDirectoryFiles,
  type CodexSessionMetaCache,
  type CodexSessionMetaPayload,
} from './indexData.js';
import {
  mapCodexExternalSessionWorkWithConcurrency,
  throwIfCodexExternalSessionInvocationStopped,
  type CodexExternalSessionInvocationBounds,
} from '../../surfaces/sessions/external/invocationBounds.js';
import { readExactCodexProviderSessionId } from '../../../protocol/runtimeDescriptorV1.js';

export type CodexRolloutFile = Readonly<{
  filePath: string;
  fileRelPath: string;
  sortMs: number;
  mtimeMs: number;
  /** Source metadata retained by the root-family inventory for transcript semantics. */
  sessionId?: string;
  rootSessionId?: string;
}>;

type CodexRolloutMembership = 'exact_thread' | 'root_session_family' | 'physical_rollout';
type CodexTargetedRolloutMembership = Exclude<CodexRolloutMembership, 'root_session_family'>;

export type CodexSessionRolloutResourceIdentity = Readonly<{
  sourceGeneration: readonly string[];
  streams: readonly Readonly<{
    fileRelPath: string;
    physicalGeneration: string;
  }>[];
}>;

export type CodexRootSessionRolloutInventory = Readonly<{
  sourceGeneration: readonly string[];
  requested: readonly Readonly<{
    remoteSessionId: string;
    files: readonly CodexRolloutFile[];
  }>[];
}>;

type CodexPhysicalFileMetadata = Readonly<{
  dev: number | bigint;
  ino: number | bigint;
  birthtimeMs: number;
}>;

function formatPhysicalGeneration(metadata: CodexPhysicalFileMetadata): string {
  return [
    String(metadata.dev),
    String(metadata.ino),
    String(Math.trunc(metadata.birthtimeMs)),
  ].join(':');
}

function readNonEmptySessionId(value: unknown): string | undefined {
  // Codex recorded this id in session_meta; keep its exact bytes.
  return readExactCodexProviderSessionId(value) ?? undefined;
}

function matchingRolloutSessionIds(filePath: string, sessionMeta: Readonly<{ id?: string; session_id?: string }> | null,
  requestedIds: ReadonlySet<string>, membership: CodexRolloutMembership,
  filename?: ReturnType<typeof parseCodexRolloutFilename>): string[] {
  const parsed = filename === undefined && membership !== 'physical_rollout' ? parseCodexRolloutFilename(filePath) : filename;
  const candidates = membership === 'physical_rollout'
    ? [readCodexPhysicalRolloutId(filePath)]
    : [parsed?.threadId ?? parsed?.sessionId, sessionMeta?.id,
      ...(membership === 'root_session_family' ? [sessionMeta?.session_id] : [])];
  return [...requestedIds].filter(requestedId => candidates.some(candidate => {
    const recordedId = readExactCodexProviderSessionId(candidate);
    return recordedId !== null && isMatchingCodexRolloutIdentity(recordedId, requestedId);
  }));
}

async function readPathGenerationAsync(path: string): Promise<string> {
  try {
    return formatPhysicalGeneration(await stat(path));
  } catch {
    return 'missing';
  }
}

export function resolveCodexHomeFromRolloutFilePath(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/');
  const markers = ['/sessions/', '/archived_sessions/'];
  for (const marker of markers) {
    const index = normalized.indexOf(marker);
    if (index > 0) {
      return normalized.slice(0, index);
    }
  }
  return null;
}

function parseRolloutTimestampFromFilename(filePath: string): number | null {
  const name = filePath.split(/[/\\\\]/).pop() ?? '';
  const match = /^rollout-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})/.exec(name);
  if (!match) return null;
  const compact = match[1];
  const isoLike = compact.replace(/T(\d{2})-(\d{2})-(\d{2})/, 'T$1:$2:$3');
  const ms = Date.parse(`${isoLike}Z`);
  return Number.isFinite(ms) ? ms : null;
}

function parseRemoteSessionTimestampMs(remoteSessionId: string): number | null {
  const normalized = String(remoteSessionId ?? '').replace(/-/g, '').trim().toLowerCase();
  if (!/^[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$/.test(normalized)) {
    return null;
  }
  try {
    const ms = Number.parseInt(normalized.slice(0, 12), 16);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    const date = new Date(ms);
    const year = date.getUTCFullYear();
    if (year < 2020 || year > 2100) return null;
    return ms;
  } catch {
    return null;
  }
}

const ROOT_SESSION_FAMILY_CLOCK_SKEW_MS = 2_000;
const ROOT_SESSION_FAMILY_FILENAME_TIMEZONE_WINDOW_MS = 24 * 60 * 60 * 1_000;
const CODEX_ROLLOUT_MEMBERSHIP_CONCURRENCY = 8;

function readTargetedDayScanLimitDays(env?: NodeJS.ProcessEnv): number {
  const raw = Number.parseInt(String(env?.HAPPIER_CODEX_EXTERNAL_SESSIONS_MAX_DAY_SCAN_DAYS ?? ''), 10);
  const configured = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 365;
  return Math.max(1, Math.min(3_650, configured));
}

function toDayDirParts(date: Date): readonly [string, string, string] {
  return [
    String(date.getUTCFullYear()),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ];
}

function buildLikelyRolloutDayDirs(params: Readonly<{ codexHome: string; remoteSessionId: string; env?: NodeJS.ProcessEnv }>): string[] {
  const remoteSessionTimestampMs = parseRemoteSessionTimestampMs(params.remoteSessionId);
  if (remoteSessionTimestampMs === null) return [];

  const maxDayScanDays = readTargetedDayScanLimitDays(params.env);
  const startDayMs = Date.UTC(
    new Date(remoteSessionTimestampMs).getUTCFullYear(),
    new Date(remoteSessionTimestampMs).getUTCMonth(),
    new Date(remoteSessionTimestampMs).getUTCDate(),
  );
  const currentDay = new Date();
  const currentDayMs = Date.UTC(currentDay.getUTCFullYear(), currentDay.getUTCMonth(), currentDay.getUTCDate());
  const elapsedDays = Math.max(0, Math.trunc((currentDayMs - startDayMs) / 86_400_000));
  if (elapsedDays > maxDayScanDays) return [];

  const results: string[] = [];
  const seen = new Set<string>();
  for (let offsetDays = -1; offsetDays <= elapsedDays + 1; offsetDays++) {
    const dayMs = startDayMs + offsetDays * 86_400_000;
    const parts = toDayDirParts(new Date(dayMs));
    const sessionDir = join(params.codexHome, 'sessions', ...parts);
    const archivedDir = join(params.codexHome, 'archived_sessions', ...parts);
    if (!seen.has(sessionDir)) {
      seen.add(sessionDir);
      results.push(sessionDir);
    }
    if (!seen.has(archivedDir)) {
      seen.add(archivedDir);
      results.push(archivedDir);
    }
  }
  return results;
}

async function collectRolloutMatchesFromFlatDir(params: Readonly<{
  codexHome: string;
  dir: string;
  remoteSessionIds: ReadonlySet<string>;
  membership: CodexTargetedRolloutMembership;
}> & CodexExternalSessionInvocationBounds): Promise<Map<string, CodexRolloutFile[]>> {
  throwIfCodexExternalSessionInvocationStopped(params);
  let entries: Pick<Dirent, 'name' | 'isDirectory' | 'isFile' | 'isSymbolicLink'>[];
  try {
    entries = params.preparation ? await params.preparation.readDirectory(params.dir) : await readdir(params.dir, { withFileTypes: true });
  } catch {
    throwIfCodexExternalSessionInvocationStopped(params);
    return new Map();
  }
  throwIfCodexExternalSessionInvocationStopped(params);

  const matchesBySessionId = new Map<string, CodexRolloutFile[]>();
  const rolloutNames = selectCodexRolloutDirectoryFiles(entries);
  const candidatePaths: string[] = [];
  for (const entry of entries) {
    const name = typeof entry.name === 'string' ? entry.name : String(entry.name);
    if (!rolloutNames.has(name)) continue;
    candidatePaths.push(join(params.dir, name));
  }

  const inspectFile = async (filePath: string): Promise<Readonly<{ matchingSessionIds: readonly string[]; member: CodexRolloutFile }> | null> => {
    throwIfCodexExternalSessionInvocationStopped(params);
    let sessionMeta: CodexSessionMetaPayload | null = null;
    let knownMetadata: Stats | null = null;
    if (params.membership !== 'physical_rollout') {
      if (params.preparation) {
        sessionMeta = await readCodexSessionMetaFromRollout(filePath, params);
      } else {
        const metaResult = await readCodexSessionMetaWithStatsFromRollout(filePath, params);
        sessionMeta = metaResult.sessionMeta;
        knownMetadata = metaResult.metadata;
      }
      throwIfCodexExternalSessionInvocationStopped(params);
    }
    const sessionId = readNonEmptySessionId(sessionMeta?.id);
    const rootSessionId = readNonEmptySessionId(sessionMeta?.session_id);
    const matchingSessionIds = matchingRolloutSessionIds(filePath, sessionMeta, params.remoteSessionIds, params.membership);
    if (matchingSessionIds.length === 0) return null;

    const match = knownMetadata
      ? buildCodexRolloutFileFromStats(params.codexHome, filePath, knownMetadata)
      : await describeRolloutFile({
        codexHome: params.codexHome,
        filePath,
        signal: params.signal,
        deadlineAtMs: params.deadlineAtMs,
        onProgress: params.onProgress,
        preparation: params.preparation,
      });
    throwIfCodexExternalSessionInvocationStopped(params);
    if (!match) return null;
    return {
      matchingSessionIds,
      member: {
        ...match,
        ...(sessionId ? { sessionId } : {}),
        ...(rootSessionId ? { rootSessionId } : {}),
      },
    };
  };

  const inspected = params.preparation
    ? await (async () => {
      const results: Array<Awaited<ReturnType<typeof inspectFile>>> = [];
      for (const filePath of candidatePaths) {
        results.push(await inspectFile(filePath));
      }
      return results;
    })()
    : await mapCodexExternalSessionWorkWithConcurrency(
      candidatePaths,
      CODEX_ROLLOUT_MEMBERSHIP_CONCURRENCY,
      inspectFile,
      params,
    );

  for (const result of inspected) {
    if (!result) continue;
    for (const remoteSessionId of result.matchingSessionIds) {
      const matches = matchesBySessionId.get(remoteSessionId);
      if (matches) {
        matches.push(result.member);
      } else {
        matchesBySessionId.set(remoteSessionId, [result.member]);
      }
    }
  }

  return matchesBySessionId;
}

async function collectTargetedRolloutMatches(params: Readonly<{
  codexHome: string;
  remoteSessionId: string;
  membership: CodexTargetedRolloutMembership;
}> & CodexExternalSessionInvocationBounds): Promise<CodexRolloutFile[] | null> {
  const likelyDayDirs = buildLikelyRolloutDayDirs({
    codexHome: params.codexHome,
    remoteSessionId: params.remoteSessionId,
    env: process.env,
  });
  if (likelyDayDirs.length === 0) return null;

  throwIfCodexExternalSessionInvocationStopped(params);
  const matches = (
    await Promise.all(
      likelyDayDirs.map((dir) => collectRolloutMatchesFromFlatDir({
        codexHome: params.codexHome,
        dir,
        remoteSessionIds: new Set([params.remoteSessionId]),
        membership: params.membership,
        signal: params.signal,
        deadlineAtMs: params.deadlineAtMs,
        onProgress: params.onProgress,
        preparation: params.preparation,
      })),
    )
  ).flatMap(
    (matchesBySessionId) =>
      matchesBySessionId.get(params.remoteSessionId) ?? [],
  );
  throwIfCodexExternalSessionInvocationStopped(params);
  matches.sort((a, b) => a.sortMs - b.sortMs || a.mtimeMs - b.mtimeMs);
  return matches;
}

function buildCodexRolloutFileFromStats(
  codexHome: string,
  filePath: string,
  s: Readonly<{ birthtimeMs: number; mtimeMs: number }>,
): CodexRolloutFile {
  const fromName = parseRolloutTimestampFromFilename(filePath);
  const fromBirth = Number.isFinite(s.birthtimeMs) && s.birthtimeMs > 0
    ? s.birthtimeMs
    : null;
  return {
    filePath,
    fileRelPath: relative(codexHome, filePath),
    sortMs: Math.max(fromName ?? 0, fromBirth ?? 0, s.mtimeMs),
    mtimeMs: s.mtimeMs,
  };
}

async function describeRolloutFile(params: Readonly<{
  codexHome: string;
  filePath: string;
}> & CodexExternalSessionInvocationBounds): Promise<CodexRolloutFile | null> {
  throwIfCodexExternalSessionInvocationStopped(params);
  try {
    const s = params.preparation ? await params.preparation.readMetadata(params.filePath) : await stat(params.filePath);
    throwIfCodexExternalSessionInvocationStopped(params);
    return buildCodexRolloutFileFromStats(params.codexHome, params.filePath, s);
  } catch {
    throwIfCodexExternalSessionInvocationStopped(params);
    return null;
  }
}

export async function readRecordedCodexRollout(params: Readonly<{
  codexHome: string;
  rolloutPath: string;
  remoteSessionId: string;
}> & CodexExternalSessionInvocationBounds): Promise<Readonly<{
  file: CodexRolloutFile;
  sessionMeta: CodexSessionMetaPayload;
}> | null> {
  if (!isAbsolute(params.rolloutPath)) return null;
  const [recordedPath, sessionsRoot, archivedRoot] = await Promise.all([
    canonicalizePath(params.rolloutPath),
    canonicalizePath(resolveCodexMaterializedSessionsRoot(params.codexHome)),
    canonicalizePath(join(params.codexHome, 'archived_sessions')),
  ]);
  const isInsideRolloutRoot = (path: string) => isCanonicalAbsolutePathInsideRoot(sessionsRoot, path)
    || isCanonicalAbsolutePathInsideRoot(archivedRoot, path);
  if (!isInsideRolloutRoot(recordedPath)) return null;

  let filePath = recordedPath;
  if (params.rolloutPath === resolveCodexLogicalRolloutPath(params.rolloutPath)) {
    const physicalPath = await resolveExistingCodexRolloutPath(params.rolloutPath).catch(() => null);
    throwIfCodexExternalSessionInvocationStopped(params);
    if (!physicalPath) return null;
    if (physicalPath !== params.rolloutPath) {
      filePath = await canonicalizePath(physicalPath);
      if (!isInsideRolloutRoot(filePath)) return null;
    }
  }
  const { sessionMeta, metadata } = await readCodexSessionMetaWithStatsFromRollout(filePath, params);
  if (!sessionMeta || !isMatchingCodexRolloutIdentity(sessionMeta.id, params.remoteSessionId)) return null;
  const file = metadata ? buildCodexRolloutFileFromStats(params.codexHome, filePath, metadata)
    : await describeRolloutFile({ ...params, filePath });
  return file ? { file, sessionMeta } : null;
}

async function resolveMatchingRolloutFile(params: Readonly<{
  codexHome: string;
  filePath: string;
  remoteSessionId: string;
  membership: CodexTargetedRolloutMembership;
}> & CodexExternalSessionInvocationBounds): Promise<CodexRolloutFile | null> {
  throwIfCodexExternalSessionInvocationStopped(params);
  if (params.membership === 'physical_rollout') {
    return isMatchingCodexRolloutIdentity(readCodexPhysicalRolloutId(params.filePath), params.remoteSessionId)
      ? await describeRolloutFile(params)
      : null;
  }
  const filename = parseCodexRolloutFilename(params.filePath);
  const matchesByName = isMatchingCodexRolloutIdentity(filename?.threadId ?? filename?.sessionId, params.remoteSessionId);
  let knownMetadata: Stats | null = null;
  if (!matchesByName) {
    let sessionMeta: CodexSessionMetaPayload | null;
    if (params.preparation) {
      sessionMeta = await readCodexSessionMetaFromRollout(params.filePath, params);
    } else {
      const metaResult = await readCodexSessionMetaWithStatsFromRollout(params.filePath, params);
      sessionMeta = metaResult.sessionMeta;
      knownMetadata = metaResult.metadata;
    }
    throwIfCodexExternalSessionInvocationStopped(params);
    if (!isMatchingCodexRolloutIdentity(sessionMeta?.id, params.remoteSessionId)) {
      return null;
    }
  }

  return knownMetadata
    ? buildCodexRolloutFileFromStats(params.codexHome, params.filePath, knownMetadata)
    : await describeRolloutFile(params);
}

export async function describeCodexRolloutFileSetResourceIdentity(
  params: Readonly<{
    codexHome: string;
    files: readonly Pick<CodexRolloutFile, 'filePath' | 'fileRelPath'>[];
  }> & CodexExternalSessionInvocationBounds,
): Promise<CodexSessionRolloutResourceIdentity> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const [codexHomeGeneration, sessionsGeneration, archivedSessionsGeneration, streams] =
    await Promise.all([
      readPathGenerationAsync(params.codexHome),
      readPathGenerationAsync(join(params.codexHome, 'sessions')),
      readPathGenerationAsync(join(params.codexHome, 'archived_sessions')),
      Promise.all(params.files.map(async (file) => ({
        fileRelPath: file.fileRelPath,
        physicalGeneration: await readPathGenerationAsync(file.filePath),
      }))),
    ]);
  throwIfCodexExternalSessionInvocationStopped(params);
  return {
    sourceGeneration: [
      codexHomeGeneration,
      sessionsGeneration,
      archivedSessionsGeneration,
    ],
    streams: streams.sort((left, right) =>
      left.fileRelPath.localeCompare(right.fileRelPath),
    ),
  };
}

async function collectCodexRolloutFilesByMembership(params: Readonly<{
  codexHome: string;
  remoteSessionId: string;
  membership: CodexTargetedRolloutMembership;
}> & CodexExternalSessionInvocationBounds): Promise<CodexRolloutFile[]> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const targetedMatches = await collectTargetedRolloutMatches(params);
  throwIfCodexExternalSessionInvocationStopped(params);
  if (targetedMatches && targetedMatches.length > 0) {
    return targetedMatches;
  }

  const matches: CodexRolloutFile[] = [];
  if (params.preparation) {
    const walk = async (dir: string, depth: number): Promise<void> => {
      throwIfCodexExternalSessionInvocationStopped(params);
      if (depth > 10) return;
      let entries: Pick<Dirent, 'name' | 'isDirectory' | 'isFile' | 'isSymbolicLink'>[];
      try {
        entries = await params.preparation!.readDirectory(dir);
      } catch {
        throwIfCodexExternalSessionInvocationStopped(params);
        return;
      }
      throwIfCodexExternalSessionInvocationStopped(params);
      const rolloutNames = selectCodexRolloutDirectoryFiles(entries);
      for (const entry of entries) {
        throwIfCodexExternalSessionInvocationStopped(params);
        if (entry.isSymbolicLink()) continue;
        const name = typeof entry.name === 'string' ? entry.name : String(entry.name);
        const full = join(dir, name);
        if (entry.isDirectory()) {
          await walk(full, depth + 1);
          continue;
        }
        if (!rolloutNames.has(name)) continue;
        const match = await resolveMatchingRolloutFile({
          codexHome: params.codexHome,
          filePath: full,
          remoteSessionId: params.remoteSessionId,
          membership: params.membership,
          signal: params.signal,
          deadlineAtMs: params.deadlineAtMs,
          onProgress: params.onProgress,
          preparation: params.preparation,
        });
        throwIfCodexExternalSessionInvocationStopped(params);
        if (match) {
          matches.push(match);
        }
      }
    };

    await walk(join(params.codexHome, 'sessions'), 0);
    await walk(join(params.codexHome, 'archived_sessions'), 0);
  } else {
    const candidateFiles: string[] = [];
    let currentDirs: string[] = [
      join(params.codexHome, 'sessions'),
      join(params.codexHome, 'archived_sessions'),
    ];
    for (let depth = 0; depth <= 10 && currentDirs.length > 0; depth += 1) {
      throwIfCodexExternalSessionInvocationStopped(params);
      const dirResults = await mapCodexExternalSessionWorkWithConcurrency(
        currentDirs,
        CODEX_ROLLOUT_MEMBERSHIP_CONCURRENCY,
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
      const nextDirs: string[] = [];
      for (const result of dirResults) {
        if (!result) continue;
        const rolloutNames = selectCodexRolloutDirectoryFiles(result.entries);
        for (const entry of result.entries) {
          if (entry.isSymbolicLink()) continue;
          const name = typeof entry.name === 'string' ? entry.name : String(entry.name);
          const full = join(result.dir, name);
          if (entry.isDirectory()) {
            if (depth < 10) nextDirs.push(full);
            continue;
          }
          if (rolloutNames.has(name)) {
            candidateFiles.push(full);
          }
        }
      }
      currentDirs = nextDirs;
    }

    const resolved = await mapCodexExternalSessionWorkWithConcurrency(
      candidateFiles,
      CODEX_ROLLOUT_MEMBERSHIP_CONCURRENCY,
      async (filePath) => await resolveMatchingRolloutFile({
        codexHome: params.codexHome,
        filePath,
        remoteSessionId: params.remoteSessionId,
        membership: params.membership,
        signal: params.signal,
        deadlineAtMs: params.deadlineAtMs,
        onProgress: params.onProgress,
      }),
      params,
    );
    for (const match of resolved) {
      if (match) matches.push(match);
    }
  }

  matches.sort((a, b) => a.sortMs - b.sortMs || a.mtimeMs - b.mtimeMs);
  return matches;
}

type RolloutInventoryEntry = Readonly<{
  kind: 'directory' | 'file' | 'other';
  filePath: string;
  fileRelPath: string;
  nativeRelPath: string;
}> & {
  fromName?: number | null;
  filename?: ReturnType<typeof parseCodexRolloutFilename>;
  facts?: Readonly<{ sessionMeta: CodexSessionMetaPayload; metadata: Stats }>;
  matches?: Readonly<{ requested: string; ids: readonly string[]; file?: CodexRolloutFile }>;
};

async function readRolloutInventoryDirectory(codexHome: string, dir: string): Promise<RolloutInventoryEntry[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((left, right) => String(left.name) < String(right.name) ? -1 : String(left.name) > String(right.name) ? 1 : 0);
  const rolloutNames = selectCodexRolloutDirectoryFiles(entries);
  return entries.filter(entry => !entry.isSymbolicLink()).map(entry => {
    const name = String(entry.name);
    const filePath = join(dir, name);
    const nativeRelPath = relative(codexHome, filePath);
    return { kind: entry.isDirectory() ? 'directory' : rolloutNames.has(name) ? 'file' : 'other',
      filePath, nativeRelPath, fileRelPath: nativeRelPath.split(sep).join('/') };
  });
}

/** Contribution-lifetime native directory facts, with no matching or transcript
 * authority. Both observation and resumable callers use the inventory below. */
export class CodexRolloutObservationInventory {
  private readonly directories = new Map<string, Readonly<{ signature: string; physicalPath: string; entries: RolloutInventoryEntry[] }>>();
  readonly sessionMetaCache: CodexSessionMetaCache = new Map();

  clear(): void { this.directories.clear(); this.sessionMetaCache.clear(); }

  invalidate(changedFiles?: readonly string[]): void {
    const changed = changedFiles === undefined ? null : new Set(changedFiles);
    if (changed?.size === 0) return;
    for (const directory of this.directories.values()) for (const entry of directory.entries) {
      if (!changed || changed.has(entry.filePath) || changed.has(join(directory.physicalPath, basename(entry.filePath)))) {
        entry.facts = undefined; entry.matches = undefined;
      }
    }
  }

  async readDirectory(codexHome: string, dir: string): Promise<RolloutInventoryEntry[]> {
    const metadata = await stat(dir, { bigint: true });
    const signature = `${metadata.dev}:${metadata.ino}:${metadata.birthtimeNs}:${metadata.mtimeNs}:${metadata.ctimeNs}`;
    const remembered = this.directories.get(dir);
    if (remembered?.signature === signature) return remembered.entries;
    const entries = await readRolloutInventoryDirectory(codexHome, dir);
    // Directory mtime changes on sibling creation, not on filename mutation.
    // Preserve lexical facts for surviving paths instead of reparsing every
    // sibling when a new rollout joins today's directory.
    const prior = new Map(remembered?.entries.map(entry => [entry.filePath, entry]));
    for (const entry of entries) {
      const previous = prior.get(entry.filePath);
      if (previous?.kind === entry.kind) {
        entry.fromName = previous.fromName;
        entry.filename = previous.filename;
        entry.facts = previous.facts;
        entry.matches = previous.matches;
      }
    }
    this.directories.set(dir, { signature, physicalPath: await realpath(dir), entries });
    return entries;
  }

  retainDirectories(visited: ReadonlySet<string>): void {
    for (const dir of this.directories.keys()) if (!visited.has(dir)) this.directories.delete(dir);
    const files = new Set([...this.directories.values()].flatMap(directory => directory.entries.map(entry => entry.filePath)));
    for (const file of this.sessionMetaCache.keys()) if (!files.has(file)) this.sessionMetaCache.delete(file);
  }
}

/** The existing observation demand owns these facts. Transcript reads may use
 * them only while that demand is live, and still validate native file versions. */
export class CodexRolloutObservationInventories {
  private readonly demands = new Map<AbortSignal, Map<string, CodexRolloutObservationInventory>>();

  observe(codexHome: string, lifetime: AbortSignal): CodexRolloutObservationInventory {
    lifetime.throwIfAborted();
    let homes = this.demands.get(lifetime);
    if (!homes) {
      homes = new Map();
      this.demands.set(lifetime, homes);
      const owned = homes;
      lifetime.addEventListener('abort', () => {
        for (const inventory of owned.values()) inventory.clear();
        owned.clear();
        this.demands.delete(lifetime);
      }, { once: true });
    }
    let inventory = homes.get(codexHome);
    if (!inventory) {
      inventory = new CodexRolloutObservationInventory();
      homes.set(codexHome, inventory);
    }
    return inventory;
  }

  read(codexHome: string): CodexRolloutObservationInventory | undefined {
    for (const homes of this.demands.values()) {
      const inventory = homes.get(codexHome);
      if (inventory) return inventory;
    }
    return undefined;
  }
}

export const codexRolloutObservationInventories = new CodexRolloutObservationInventories();

export async function inventoryCodexRootSessionRolloutFiles(params: Readonly<{
  codexHome: string;
  remoteSessionIds: readonly string[];
  observationInventory?: CodexRolloutObservationInventory;
  changedFiles?: readonly string[];
}> & CodexExternalSessionInvocationBounds): Promise<CodexRootSessionRolloutInventory> {
  throwIfCodexExternalSessionInvocationStopped(params);
  params.observationInventory?.invalidate(params.changedFiles);
  const requestedIds = new Set(params.remoteSessionIds);
  const filesByRootSessionId = new Map<string, CodexRolloutFile[]>();
  for (const remoteSessionId of requestedIds) {
    filesByRootSessionId.set(remoteSessionId, []);
  }

  const sourceGeneration = [
    await readPathGenerationAsync(params.codexHome),
  ];
  throwIfCodexExternalSessionInvocationStopped(params);
  sourceGeneration.push(
    await readPathGenerationAsync(join(params.codexHome, 'sessions')),
  );
  throwIfCodexExternalSessionInvocationStopped(params);
  sourceGeneration.push(
    await readPathGenerationAsync(join(params.codexHome, 'archived_sessions')),
  );
  throwIfCodexExternalSessionInvocationStopped(params);

  const preparation = params.preparation;
  const progress = preparation?.rootInventory(params.codexHome, params.remoteSessionIds, sourceGeneration);
  // Resume facts are locators, not authority. Re-authorize selected paths on
  // every invocation; unrelated completed heads need no further native I/O.
  const nativeBounds = { ...params, preparation: undefined,
    sessionMetaCache: params.observationInventory?.sessionMetaCache };
  const inventoryIds = new Set(progress?.requestedIds ?? requestedIds);
  const requestedIdentity = JSON.stringify([...inventoryIds].sort());
  const requestedStartTimes = [...inventoryIds].map(
    parseRemoteSessionTimestampMs,
  );
  const earliestRequestedStartMs = requestedStartTimes.some(
    (timestampMs) => timestampMs === null,
  )
    ? null
    : Math.min(...requestedStartTimes as number[]);

  // Compare path components in the same order as the sorted depth-first walk.
  // Whole-string comparison would misorder `a/x` and its sibling `a.jsonl`.
  const comparePaths = (left: string, right: string) => {
    const a = left.split('/');
    const b = right.split('/');
    if (a[0] !== b[0]) return a[0] === 'sessions' ? -1 : 1;
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
      if (a[index] !== b[index]) return a[index]! < b[index]! ? -1 : 1;
    }
    return a.length - b.length;
  };
  const resumeAfter = progress?.afterPath;
  const visitedDirectories = new Set<string>();
  const commitFile = (path: string) => {
    if (!progress || !preparation) return;
    progress.afterPath = path;
    preparation.control.checkWork();
  };
  // Codex creates a family member (a subagent thread) while an earlier member
  // is still being written: the spawner records the spawn after the child
  // exists. Without a resumable preparation cursor, heads past the family's
  // latest write (plus the local-time filename window) cannot hold a member and
  // stay unread. Codex resume appends to the thread's existing rollout, which
  // moves that member's last write. Members named by their file and revert
  // rollouts are always read, and each member found widens the window, so later
  // children are still found. Ids without a UUIDv7 start read every head.
  const deferUnreadHeads = !progress && earliestRequestedStartMs !== null;
  const deferredHeads: RolloutInventoryEntry[] = [];
  let familyLastWriteMs = earliestRequestedStartMs ?? 0;
  const classifyHead = async (entry: RolloutInventoryEntry, knownMetadata: Readonly<{ birthtimeMs: number; mtimeMs: number }> | null): Promise<void> => {
    const full = entry.filePath;
    const fileRelPath = entry.fileRelPath;
    let metadata = knownMetadata;
    await preparation?.authorize(full);
    let sessionMeta: CodexSessionMetaPayload | null;
    let readStats: Stats | null = null;
    if (entry.facts?.sessionMeta) {
      sessionMeta = entry.facts.sessionMeta;
      readStats = entry.facts.metadata;
    } else {
      const metaResult = await readCodexSessionMetaWithStatsFromRollout(full, nativeBounds);
      sessionMeta = metaResult.sessionMeta;
      readStats = metaResult.metadata;
    }
    throwIfCodexExternalSessionInvocationStopped(nativeBounds);
    const sessionId = readNonEmptySessionId(sessionMeta?.id);
    const metadataRootSessionId = readNonEmptySessionId(sessionMeta?.session_id);
    const matchingIds = matchingRolloutSessionIds(full, sessionMeta, inventoryIds, 'root_session_family', entry.filename);
    try {
      const current = entry.facts?.metadata ?? readStats ?? await stat(full);
      // Null/incomplete heads are retried; complete facts belong only to the
      // live observation demand and invalidate on named writes or topology.
      if (sessionMeta) entry.facts = { sessionMeta, metadata: current };
      if (matchingIds.length === 0) {
        entry.matches = { requested: requestedIdentity, ids: [] };
        commitFile(fileRelPath); return;
      }
      metadata ??= current;
      throwIfCodexExternalSessionInvocationStopped(nativeBounds);
      const fromName = entry.fromName;
      const fromBirth = (
        Number.isFinite(metadata.birthtimeMs) && metadata.birthtimeMs > 0
      )
        ? metadata.birthtimeMs
        : null;
      const file = {
        filePath: full,
        fileRelPath: entry.nativeRelPath,
        sortMs: Math.max(
          fromName ?? 0,
          fromBirth ?? 0,
          metadata.mtimeMs,
        ),
        mtimeMs: metadata.mtimeMs,
        ...(sessionId ? { sessionId } : {}),
        ...(metadataRootSessionId ? { rootSessionId: metadataRootSessionId } : {}),
      };
      entry.matches = { requested: requestedIdentity, ids: matchingIds, file };
      familyLastWriteMs = Math.max(familyLastWriteMs, file.mtimeMs);
      if (progress) progress.files.push({ ref: { home: progress.home, path: fileRelPath }, matchingIds, generation: formatPhysicalGeneration(current),
        sortMs: file.sortMs, mtimeMs: file.mtimeMs });
      else for (const id of matchingIds) filesByRootSessionId.get(id)?.push(file);
    } catch (error) {
      throwIfCodexExternalSessionInvocationStopped(params);
    }
    commitFile(fileRelPath);
  };
  // Codex files a rollout under `sessions/YYYY/MM/DD` for the same local date its
  // file name carries, so a dated directory that ends before the filename
  // window of the earliest requested start holds only rollouts the walk skips.
  const endsBeforeRequestedStart = (dirRelPath: string): boolean => {
    if (earliestRequestedStartMs === null) return false;
    const match = /^sessions\/(\d{4})(?:\/(\d{2})(?:\/(\d{2}))?)?$/.exec(dirRelPath);
    if (!match) return false;
    const year = Number(match[1]);
    const month = match[2] === undefined ? null : Number(match[2]);
    const day = match[3] === undefined ? null : Number(match[3]);
    const endMs = month === null ? Date.UTC(year + 1, 0, 1)
      : day === null ? Date.UTC(year, month, 1)
      : Date.UTC(year, month - 1, day + 1);
    return endMs <= earliestRequestedStartMs - ROOT_SESSION_FAMILY_FILENAME_TIMEZONE_WINDOW_MS;
  };
  const walk = async (dir: string, depth: number): Promise<void> => {
    throwIfCodexExternalSessionInvocationStopped(nativeBounds);
    if (depth > 10) return;
    let entries: RolloutInventoryEntry[];
    try {
      await preparation?.authorize(dir);
      entries = params.observationInventory
        ? await params.observationInventory.readDirectory(params.codexHome, dir)
        : await readRolloutInventoryDirectory(params.codexHome, dir);
      visitedDirectories.add(dir);
    } catch (error) {
      throwIfCodexExternalSessionInvocationStopped(params);
      // Unreadable storage is not evidence that a previously indexed rollout
      // disappeared. Only actual missing paths establish absence.
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
      return;
    }
    for (const entry of entries) {
      throwIfCodexExternalSessionInvocationStopped(nativeBounds);
      const full = entry.filePath;
      const fileRelPath = entry.fileRelPath;
      if (resumeAfter && comparePaths(fileRelPath, resumeAfter) <= 0
        && !(entry.kind === 'directory' && resumeAfter.startsWith(`${fileRelPath}/`))) continue;
      if (entry.kind === 'directory') {
        if (!endsBeforeRequestedStart(fileRelPath)) await walk(full, depth + 1);
        continue;
      }
      if (entry.kind !== 'file') continue;
      if (entry.facts && entry.matches?.requested === requestedIdentity) {
        const { file, ids } = entry.matches;
        if (file) {
          familyLastWriteMs = Math.max(familyLastWriteMs, file.mtimeMs);
          for (const id of ids) filesByRootSessionId.get(id)?.push(file);
        }
        continue;
      }
      // Parse only past the cursor frontier, retaining the facts for observed
      // directories without redoing completed-prefix work on resumed scans.
      if (entry.fromName === undefined) entry.fromName = parseRolloutTimestampFromFilename(full);
      if (entry.filename === undefined) entry.filename = parseCodexRolloutFilename(full);

      let metadata: Readonly<{ birthtimeMs: number; mtimeMs: number }> | null = null;
      if (earliestRequestedStartMs !== null) {
        const fromName = entry.fromName;
        if (
          fromName !== null
          && fromName
            < earliestRequestedStartMs
              - ROOT_SESSION_FAMILY_FILENAME_TIMEZONE_WINDOW_MS
        ) {
          commitFile(fileRelPath);
          continue;
        }
        if (fromName === null) {
          try {
            metadata = await stat(full);
          } catch (error) {
            throwIfCodexExternalSessionInvocationStopped(params);
            continue;
          }
          const createdAtMs = (
            Number.isFinite(metadata.birthtimeMs)
            && metadata.birthtimeMs > 0
          )
            ? metadata.birthtimeMs
            : metadata.mtimeMs;
          if (
            createdAtMs
              < earliestRequestedStartMs - ROOT_SESSION_FAMILY_CLOCK_SKEW_MS
          ) {
            commitFile(fileRelPath);
            continue;
          }
        }
      }

      // A `<thread>_<rollout>` name is a revert's new immutable rollout, written
      // whenever a thread is reverted, so it is always read.
      if (deferUnreadHeads && !entry.facts && entry.fromName !== null && !entry.filename?.turnId
        && matchingRolloutSessionIds(full, null, inventoryIds, 'root_session_family', entry.filename).length === 0) {
        deferredHeads.push(entry);
        continue;
      }
      await classifyHead(entry, metadata);
    }
  };

  if (requestedIds.size > 0 && !progress?.complete) {
    if (preparation) {
      const scan = async () => {
        // Preserve active-before-archived discovery and its cancellation boundary.
        await walk(join(params.codexHome, 'sessions'), 0);
        await walk(join(params.codexHome, 'archived_sessions'), 0);
        deferredHeads.sort((left, right) => left.fromName! - right.fromName!);
        for (const entry of deferredHeads) {
          throwIfCodexExternalSessionInvocationStopped(nativeBounds);
          if (entry.fromName! > familyLastWriteMs + ROOT_SESSION_FAMILY_FILENAME_TIMEZONE_WINDOW_MS + ROOT_SESSION_FAMILY_CLOCK_SKEW_MS) break;
          await classifyHead(entry, null);
        }
        if (progress) progress.complete = true;
        return true;
      };
      await preparation.control.prepare(scan);
    } else {
      const discoveryConcurrency = 16;
      const collectTree = async (rootDir: string) => {
        const immediateHeads: Array<Readonly<{
          entry: RolloutInventoryEntry;
          metadata: Readonly<{ birthtimeMs: number; mtimeMs: number }> | null;
        }>> = [];
        const sequentialHeads: Array<Readonly<{
          entry: RolloutInventoryEntry;
          metadata: Readonly<{ birthtimeMs: number; mtimeMs: number }> | null;
        }>> = [];
        const namelessFiles: RolloutInventoryEntry[] = [];
        let currentDirs: string[] = [rootDir];
        for (let depth = 0; depth <= 10 && currentDirs.length > 0; depth += 1) {
          const nextDirs: string[] = [];
          const dirEntriesList = await mapCodexExternalSessionWorkWithConcurrency(
            currentDirs,
            discoveryConcurrency,
            async (dir) => {
              try {
                const entries = params.observationInventory
                  ? await params.observationInventory.readDirectory(params.codexHome, dir)
                  : await readRolloutInventoryDirectory(params.codexHome, dir);
                visitedDirectories.add(dir);
                return entries;
              } catch (error) {
                throwIfCodexExternalSessionInvocationStopped(params);
                const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
                if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
                return null;
              }
            },
            nativeBounds,
          );
          for (const entries of dirEntriesList) {
            if (!entries) continue;
            for (const entry of entries) {
              const full = entry.filePath;
              const fileRelPath = entry.fileRelPath;
              if (entry.kind === 'directory') {
                if (!endsBeforeRequestedStart(fileRelPath)) nextDirs.push(full);
                continue;
              }
              if (entry.kind !== 'file') continue;
              if (entry.facts && entry.matches?.requested === requestedIdentity) {
                const { file, ids } = entry.matches;
                if (file) {
                  familyLastWriteMs = Math.max(familyLastWriteMs, file.mtimeMs);
                  for (const id of ids) filesByRootSessionId.get(id)?.push(file);
                }
                continue;
              }
              if (entry.fromName === undefined) entry.fromName = parseRolloutTimestampFromFilename(full);
              if (entry.filename === undefined) entry.filename = parseCodexRolloutFilename(full);
              if (earliestRequestedStartMs !== null) {
                const fromName = entry.fromName;
                if (
                  fromName !== null
                  && fromName < earliestRequestedStartMs - ROOT_SESSION_FAMILY_FILENAME_TIMEZONE_WINDOW_MS
                ) {
                  continue;
                }
                if (fromName === null) {
                  namelessFiles.push(entry);
                  continue;
                }
              }
              if (deferUnreadHeads && !entry.facts && entry.fromName !== null && !entry.filename?.turnId
                && matchingRolloutSessionIds(full, null, inventoryIds, 'root_session_family', entry.filename).length === 0) {
                deferredHeads.push(entry);
                continue;
              }
              immediateHeads.push({ entry, metadata: null });
            }
          }
          currentDirs = nextDirs;
        }
        if (namelessFiles.length > 0 && earliestRequestedStartMs !== null) {
          for (const entry of namelessFiles) {
            throwIfCodexExternalSessionInvocationStopped(nativeBounds);
            try {
              const metadata = await stat(entry.filePath);
              const createdAtMs = (Number.isFinite(metadata.birthtimeMs) && metadata.birthtimeMs > 0)
                ? metadata.birthtimeMs
                : metadata.mtimeMs;
              if (createdAtMs < earliestRequestedStartMs - ROOT_SESSION_FAMILY_CLOCK_SKEW_MS) continue;
              sequentialHeads.push({ entry, metadata });
            } catch {
              throwIfCodexExternalSessionInvocationStopped(params);
            }
          }
        }
        return { immediateHeads, sequentialHeads };
      };
      // Preserve active-before-archived discovery and its cancellation boundary.
      const sessionTree = await collectTree(join(params.codexHome, 'sessions'));
      const archivedTree = await collectTree(join(params.codexHome, 'archived_sessions'));
      for (const { entry, metadata } of [...sessionTree.sequentialHeads, ...archivedTree.sequentialHeads]) {
        throwIfCodexExternalSessionInvocationStopped(nativeBounds);
        await classifyHead(entry, metadata);
      }
      const allImmediateHeads = [...sessionTree.immediateHeads, ...archivedTree.immediateHeads];
      if (allImmediateHeads.length > 0) {
        await mapCodexExternalSessionWorkWithConcurrency(
          allImmediateHeads,
          discoveryConcurrency,
          async ({ entry, metadata }) => { await classifyHead(entry, metadata); },
          nativeBounds,
        );
      }
      deferredHeads.sort((left, right) => left.fromName! - right.fromName!);
      let deferredIndex = 0;
      while (deferredIndex < deferredHeads.length) {
        throwIfCodexExternalSessionInvocationStopped(nativeBounds);
        const cutoffMs = familyLastWriteMs + ROOT_SESSION_FAMILY_FILENAME_TIMEZONE_WINDOW_MS + ROOT_SESSION_FAMILY_CLOCK_SKEW_MS;
        const wave: RolloutInventoryEntry[] = [];
        while (deferredIndex < deferredHeads.length && deferredHeads[deferredIndex]!.fromName! <= cutoffMs) {
          wave.push(deferredHeads[deferredIndex]!);
          deferredIndex += 1;
        }
        if (wave.length === 0) break;
        await mapCodexExternalSessionWorkWithConcurrency(
          wave,
          discoveryConcurrency,
          async (entry) => { await classifyHead(entry, null); },
          nativeBounds,
        );
      }
    }
  }
  params.observationInventory?.retainDirectories(visitedDirectories);
  throwIfCodexExternalSessionInvocationStopped(params);
  for (const file of progress?.files ?? []) {
    const filePath = join(params.codexHome, ...file.ref.path.split('/'));
    await preparation?.authorize(filePath);
    const current = await stat(filePath).catch(() => null);
    const sessionMeta = await readCodexSessionMetaFromRollout(filePath, nativeBounds);
    const currentIds = matchingRolloutSessionIds(filePath, sessionMeta, inventoryIds, 'root_session_family');
    if (!current || formatPhysicalGeneration(current) !== file.generation || file.matchingIds.some(id => !currentIds.includes(id))) {
      preparation!.invalidate();
    }
    const member = { filePath, fileRelPath: relative(params.codexHome, filePath), sortMs: file.sortMs, mtimeMs: file.mtimeMs,
      ...(sessionMeta?.id ? { sessionId: sessionMeta.id } : {}), ...(sessionMeta?.session_id ? { rootSessionId: sessionMeta.session_id } : {}) };
    for (const id of file.matchingIds) filesByRootSessionId.get(id)?.push(member);
  }

  return {
    sourceGeneration,
    requested: params.remoteSessionIds.map((remoteSessionId) => ({
      remoteSessionId,
      files: (filesByRootSessionId.get(remoteSessionId) ?? []).sort(
        (left, right) =>
          left.sortMs - right.sortMs
          || left.mtimeMs - right.mtimeMs
          || left.fileRelPath.localeCompare(right.fileRelPath),
      ),
    })),
  };
}

export async function collectCodexSessionRolloutFiles(
  params: Readonly<{ codexHome: string; remoteSessionId: string }> & CodexExternalSessionInvocationBounds,
): Promise<CodexRolloutFile[]> {
  return await collectCodexRolloutFilesByMembership({
    ...params,
    membership: 'exact_thread',
  });
}

/** Resolve an immutable history base in the same store as its referencing rollout. */
export async function resolveCodexHistoryBaseRollout(
  params: Readonly<{ codexHome: string; rolloutId: string }> & CodexExternalSessionInvocationBounds,
): Promise<CodexRolloutFile | null> {
  const matches = await collectCodexRolloutFilesByMembership({
    ...params,
    remoteSessionId: params.rolloutId,
    membership: 'physical_rollout',
  });
  return matches.length === 1 ? matches[0]! : null;
}

export async function collectCodexRootSessionRolloutFiles(
  params: Readonly<{ codexHome: string; remoteSessionId: string }> & CodexExternalSessionInvocationBounds,
): Promise<CodexRolloutFile[]> {
  const inventory = await inventoryCodexRootSessionRolloutFiles({
    ...params,
    remoteSessionIds: [params.remoteSessionId],
  });
  return inventory.requested[0]?.files.slice() ?? [];
}
