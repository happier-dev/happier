import { readdirSync } from 'node:fs';
import { readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';

import { isMatchingCodexRolloutIdentity, parseCodexRolloutFilename, resolveCodexLogicalRolloutPath } from './indexData.js';
import { throwIfCodexExternalSessionInvocationStopped, type CodexExternalSessionInvocationBounds } from '../../surfaces/sessions/external/invocationBounds.js';

const CODEX_ROLLOUT_SEARCH_MAX_DEPTH = 10;

export function isMatchingCodexRolloutFileName(name: string, vendorResumeId: string): boolean {
  if (!name.startsWith('rollout-')) return false;
  const parsed = parseCodexRolloutFilename(name);
  return isMatchingCodexRolloutIdentity(parsed?.sessionId, vendorResumeId)
    || isMatchingCodexRolloutIdentity(parsed?.threadId, vendorResumeId);
}

function compareDescending(a: string, b: string): number {
  return b.localeCompare(a);
}

type CodexRolloutSearch = Readonly<{
  sessionsRoot: string;
  vendorResumeId: string;
  includeCompressed?: boolean;
  recordedFileName?: string;
}> & CodexExternalSessionInvocationBounds;

async function visitMatchingCodexRollouts(
  params: CodexRolloutSearch,
  visit: (path: string) => Promise<boolean>,
  strict: boolean,
): Promise<void> {
  async function walk(currentDir: string, depth: number): Promise<boolean> {
    throwIfCodexExternalSessionInvocationStopped(params);
    if (depth > CODEX_ROLLOUT_SEARCH_MAX_DEPTH) return false;

    const subDirectoryNames: string[] = [];
    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch (error) {
      if (strict && !(error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))) throw error;
      return false;
    }
    throwIfCodexExternalSessionInvocationStopped(params);
    const fileNames = new Set(entries.filter(entry => entry.isFile()).map(entry => String(entry.name)));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const entryName = String(entry.name);
      if (entry.isDirectory()) {
        subDirectoryNames.push(entryName);
        continue;
      }
      if (!entry.isFile()) continue;
      const plainName = resolveCodexLogicalRolloutPath(entryName);
      if (params.includeCompressed === false && entryName !== plainName) continue;
      if (params.recordedFileName && plainName !== params.recordedFileName) continue;
      if (isMatchingCodexRolloutFileName(entryName, params.vendorResumeId)
          && await visit(join(currentDir, fileNames.has(plainName) ? plainName : entryName))) return true;
    }

    subDirectoryNames.sort(compareDescending);
    for (const subDirectoryName of subDirectoryNames) {
      if (await walk(join(currentDir, subDirectoryName), depth + 1)) return true;
    }
    return false;
  }

  await walk(params.sessionsRoot, 0);
}

export async function findCodexRolloutFileById(params: CodexRolloutSearch): Promise<string | null> {
  let found: string | null = null;
  await visitMatchingCodexRollouts(params, async path => {
    found = path;
    return true;
  }, false);
  return found;
}

/** Two distinct canonical paths suffice to refuse an ambiguous single-file operation. */
export async function findDistinctCodexRolloutPathsById(
  params: Omit<CodexRolloutSearch, 'sessionsRoot' | 'recordedFileName' | 'includeCompressed'> & Readonly<{
    sessionsRoots: readonly string[];
  }>,
): Promise<readonly string[]> {
  const paths = new Set<string>();
  for (const sessionsRoot of params.sessionsRoots) {
    await visitMatchingCodexRollouts({ ...params, sessionsRoot }, async path => {
      paths.add(await realpath(path));
      return paths.size > 1;
    }, true);
    if (paths.size > 1) break;
  }
  throwIfCodexExternalSessionInvocationStopped(params);
  return [...paths];
}

export function findCodexRolloutFileByIdSync(params: Readonly<{
  sessionsRoot: string;
  vendorResumeId: string;
  includeCompressed?: boolean;
}>): string | null {
  function walk(currentDir: string, depth: number): string | null {
    if (depth > CODEX_ROLLOUT_SEARCH_MAX_DEPTH) return null;

    const subDirectoryNames: string[] = [];
    try {
      const entries = readdirSync(currentDir, { withFileTypes: true });
      const fileNames = new Set(entries.filter(entry => entry.isFile()).map(entry => String(entry.name)));
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const entryName = String(entry.name);
        if (entry.isDirectory()) {
          subDirectoryNames.push(entryName);
          continue;
        }
        if (!entry.isFile()) continue;
        if (params.includeCompressed === false && entryName !== resolveCodexLogicalRolloutPath(entryName)) continue;
        if (isMatchingCodexRolloutFileName(entryName, params.vendorResumeId)) {
          const plainName = resolveCodexLogicalRolloutPath(entryName);
          return join(currentDir, fileNames.has(plainName) ? plainName : entryName);
        }
      }
    } catch {
      return null;
    }

    subDirectoryNames.sort(compareDescending);
    for (const subDirectoryName of subDirectoryNames) {
      const found = walk(join(currentDir, subDirectoryName), depth + 1);
      if (found) return found;
    }
    return null;
  }

  return walk(params.sessionsRoot, 0);
}
