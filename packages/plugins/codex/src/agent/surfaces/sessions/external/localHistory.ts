import { lstat, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import type { AgentLocalHistoryContribution } from '@happier-dev/plugin-sdk/sessions/external';

import { scanCodexRolloutCandidateChunk } from '../../../rollout/discovery/candidates.js';
import { homeEntries } from '../../../rollout/discovery/homeEntries.js';
import {
  isMatchingCodexRolloutIdentity,
  parseCodexRolloutFilename,
  resolveCodexLogicalRolloutPath,
} from '../../../rollout/discovery/indexData.js';
import { readExactCodexProviderSessionId } from '../../../../protocol/runtimeDescriptorV1.js';
import { CodexExternalSessionCandidateSourceChangedError, decodeRolloutCandidateScanBoundary } from './candidates.js';
import {
  mapCodexExternalSessionWorkWithConcurrency,
  throwIfCodexExternalSessionInvocationStopped,
  type CodexExternalSessionInvocationBounds,
} from './invocationBounds.js';
import { projectCodexExternalSessionSourceToAgent, type CodexExternalSessionSource } from './models.js';

type LocalHistorySource = Readonly<{
  env: NodeJS.ProcessEnv;
  source: CodexExternalSessionSource;
}> & CodexExternalSessionInvocationBounds;

type LocalHistoryLog = Extract<Awaited<ReturnType<AgentLocalHistoryContribution['describeLogs']>>, { ok: true }>['value']['logs'][number];
type CodexHistoryRootMapping = Readonly<{ alias: string; path: string }>;

function decodeLocalHistoryBoundary(cursor: string) {
  try {
    const [kind, boundary]: readonly unknown[] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return kind === 'codexLocalHistory' ? decodeRolloutCandidateScanBoundary(boundary) : null;
  } catch {
    return null;
  }
}

export async function listCodexLocalHistoryCandidates(params: LocalHistorySource & Readonly<{
  cursor?: string;
  limit: number;
  updatedAfterMs?: number;
  logFactIds?: ReadonlySet<string>;
  rootMappings?: readonly CodexHistoryRootMapping[];
}>) {
  const after = params.cursor ? decodeLocalHistoryBoundary(params.cursor) : null;
  if (params.cursor && !after) throw new CodexExternalSessionCandidateSourceChangedError();
  const mappings = params.rootMappings ?? await codexHistoryRootMappings(params);
  const roots = new Map(mappings.map(root => [root.alias, root.path]));
  const chunk = await scanCodexRolloutCandidateChunk({ ...params, after, logFacts: { roots, ids: params.logFactIds } });
  if (chunk.sourceChanged) throw new CodexExternalSessionCandidateSourceChangedError();
  return {
    candidates: chunk.entries.map(entry => {
      const segments = entry.logFiles ?? [];
      return {
        remoteSessionId: entry.remoteSessionId,
        updatedAtMs: Math.trunc(entry.group.updatedAtMs),
        archived: entry.group.archived,
        linkData: { source: projectCodexExternalSessionSourceToAgent(entry.source) },
        logFacts: {
          sizeBytes: segments.reduce((bytes, segment) => bytes + segment.sizeBytes, 0),
          primaryPath: entry.group.latestFilePath,
          segments,
        },
      };
    }),
    nextCursor: chunk.nextBoundary
      ? Buffer.from(JSON.stringify(['codexLocalHistory', chunk.nextBoundary]), 'utf8').toString('base64url')
      : null,
  };
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

async function codexHistoryRootMappings(params: LocalHistorySource): Promise<readonly CodexHistoryRootMapping[]> {
  const homes = await homeEntries(params);
  const roots = await Promise.all(homes.flatMap(home => ['sessions', 'archived_sessions'].map(async directory => {
    throwIfCodexExternalSessionInvocationStopped(params);
    const alias = join(home.codexHome, directory);
    try {
      const path = await realpath(alias);
      return (await stat(path)).isDirectory() ? { alias, path } : null;
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  })));
  throwIfCodexExternalSessionInvocationStopped(params);
  return roots.filter(root => root !== null);
}

export async function resolveCodexLocalHistoryRoots(params: LocalHistorySource): Promise<readonly string[]> {
  return [...new Set((await codexHistoryRootMappings(params)).map(root => root.path))];
}

function ownsRolloutPath(path: string, id: string): boolean {
  const filename = parseCodexRolloutFilename(path);
  return isMatchingCodexRolloutIdentity(filename?.threadId ?? filename?.sessionId, id);
}

async function observeCodexLocalHistoryPath(
  locator: string,
  roots: readonly CodexHistoryRootMapping[],
  id: string,
) {
  if (!isAbsolute(locator) || !ownsRolloutPath(locator, id)) return null;
  const root = roots.find(entry => isCanonicalAbsolutePathInsideRoot(entry.alias, locator)
    || isCanonicalAbsolutePathInsideRoot(entry.path, locator));
  if (!root) return null;
  const logical = resolveCodexLogicalRolloutPath(locator);
  const alternatePath = logical === locator ? `${logical}.zst` : logical;
  for (const path of [locator, alternatePath]) {
    try {
      const metadata = await lstat(path);
      if (!metadata.isFile()) return null;
      const physical = await realpath(path);
      if (!isCanonicalAbsolutePathInsideRoot(root.path, physical) || !ownsRolloutPath(physical, id)) return null;
      return { physical, metadata };
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  return undefined;
}

const CODEX_LOCAL_HISTORY_IO_CONCURRENCY = 8;

export async function findCodexLocalHistoryCandidates(params: LocalHistorySource & Readonly<{ paths: readonly string[] }>) {
  const roots = await codexHistoryRootMappings(params);
  const candidatePaths: Array<Readonly<{ path: string; id: string; key: string }>> = [];
  for (const path of new Set(params.paths)) {
    const filename = parseCodexRolloutFilename(path);
    if (!filename) continue;
    candidatePaths.push({
      path,
      id: filename.threadId ?? filename.sessionId,
      key: filename.threadId?.toLowerCase() ?? filename.sessionId,
    });
  }
  const observed = await mapCodexExternalSessionWorkWithConcurrency(
    candidatePaths,
    CODEX_LOCAL_HISTORY_IO_CONCURRENCY,
    async (entry) => ({
      key: entry.key,
      matched: Boolean(await observeCodexLocalHistoryPath(entry.path, roots, entry.id)),
    }),
    params,
  );
  const logFactIds = new Set<string>();
  for (const entry of observed) {
    if (entry.matched) logFactIds.add(entry.key);
  }
  if (logFactIds.size === 0) return [];
  // File names prove continuation ownership without reading any unrelated log.
  const { candidates } = await listCodexLocalHistoryCandidates({
    ...params, limit: Number.MAX_SAFE_INTEGER, logFactIds, rootMappings: roots,
  });
  return candidates;
}

export async function describeCodexLocalHistoryLogs(params: LocalHistorySource & Pick<
  Parameters<AgentLocalHistoryContribution['describeLogs']>[0], 'candidates'
>): Promise<readonly LocalHistoryLog[] | null> {
  const roots = await codexHistoryRootMappings(params);
  const validated: Array<Readonly<{ id: string; locators: readonly string[] }>> = [];
  for (const candidate of params.candidates) {
    const id = readExactCodexProviderSessionId(candidate.remoteSessionId);
    if (!id || !candidate.paths?.length) return null;
    validated.push({ id, locators: [...new Set(candidate.paths)] });
  }
  const tasks: Array<Readonly<{ candidateIndex: number; id: string; locator: string }>> = [];
  for (let candidateIndex = 0; candidateIndex < validated.length; candidateIndex += 1) {
    const entry = validated[candidateIndex]!;
    for (const locator of entry.locators) {
      tasks.push({ candidateIndex, id: entry.id, locator });
    }
  }
  let invalidPath = false;
  const observed = await mapCodexExternalSessionWorkWithConcurrency(
    tasks,
    CODEX_LOCAL_HISTORY_IO_CONCURRENCY,
    async (task) => {
      if (invalidPath) return undefined;
      const file = await observeCodexLocalHistoryPath(task.locator, roots, task.id);
      if (file === null) {
        invalidPath = true;
        return null;
      }
      return file;
    },
    params,
  );
  if (invalidPath) return null;
  const filesByCandidate = Array.from(
    { length: validated.length },
    () => new Map<string, Readonly<{ size: number; mtimeMs: number }>>(),
  );
  for (let i = 0; i < tasks.length; i += 1) {
    const file = observed[i];
    if (file === null) return null;
    if (file) {
      filesByCandidate[tasks[i]!.candidateIndex]!.set(file.physical, file.metadata);
    }
  }
  const logs: LocalHistoryLog[] = validated.map((entry, index) => {
    const files = filesByCandidate[index]!;
    let sizeBytes = 0;
    let mtimeMs: number | null = null;
    for (const file of files.values()) {
      sizeBytes += file.size;
      mtimeMs = mtimeMs === null ? file.mtimeMs : Math.max(mtimeMs, file.mtimeMs);
    }
    return {
      remoteSessionId: entry.id,
      exists: files.size > 0,
      sizeBytes: files.size ? sizeBytes : null,
      subagentTranscripts: null,
      paths: [...files.keys()],
      mtimeMs: mtimeMs === null ? null : Math.trunc(mtimeMs),
    };
  });
  throwIfCodexExternalSessionInvocationStopped(params);
  return logs;
}
