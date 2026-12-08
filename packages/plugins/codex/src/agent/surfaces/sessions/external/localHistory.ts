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
import { throwIfCodexExternalSessionInvocationStopped, type CodexExternalSessionInvocationBounds } from './invocationBounds.js';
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

export async function findCodexLocalHistoryCandidates(params: LocalHistorySource & Readonly<{ paths: readonly string[] }>) {
  const roots = await codexHistoryRootMappings(params);
  const logFactIds = new Set<string>();
  for (const path of new Set(params.paths)) {
    throwIfCodexExternalSessionInvocationStopped(params);
    const filename = parseCodexRolloutFilename(path);
    if (filename && await observeCodexLocalHistoryPath(path, roots, filename.threadId ?? filename.sessionId)) {
      logFactIds.add(filename.threadId?.toLowerCase() ?? filename.sessionId);
    }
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
  const logs: LocalHistoryLog[] = [];
  for (const candidate of params.candidates) {
    const id = readExactCodexProviderSessionId(candidate.remoteSessionId);
    if (!id || !candidate.paths?.length) return null;
    const files = new Map<string, Readonly<{ size: number; mtimeMs: number }>>();
    for (const locator of new Set(candidate.paths)) {
      throwIfCodexExternalSessionInvocationStopped(params);
      const file = await observeCodexLocalHistoryPath(locator, roots, id);
      if (file === null) return null;
      if (file) files.set(file.physical, file.metadata);
    }
    let sizeBytes = 0;
    let mtimeMs: number | null = null;
    for (const file of files.values()) {
      sizeBytes += file.size;
      mtimeMs = mtimeMs === null ? file.mtimeMs : Math.max(mtimeMs, file.mtimeMs);
    }
    logs.push({
      remoteSessionId: id, exists: files.size > 0, sizeBytes: files.size ? sizeBytes : null,
      subagentTranscripts: null, paths: [...files.keys()], mtimeMs: mtimeMs === null ? null : Math.trunc(mtimeMs),
    });
  }
  throwIfCodexExternalSessionInvocationStopped(params);
  return logs;
}
