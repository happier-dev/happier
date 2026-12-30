import type { ScmWorkingSnapshot } from '../../scm/index.js';
import type { SessionChangeSet, SessionWorkingTreeProjection } from './types.js';

function joinCanonicalPath(root: string, remainder: string, absolute: boolean): string {
  const segments: string[] = [];
  for (const segment of remainder.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') {
        segments.pop();
        continue;
      }
      if (!absolute) {
        segments.push('..');
      }
      continue;
    }
    segments.push(segment);
  }

  if (segments.length === 0) {
    return root;
  }

  if (!root) {
    return segments.join('/');
  }

  if (root === '/') {
    return `/${segments.join('/')}`;
  }

  const separator = root.endsWith('/') ? '' : '/';
  return `${root}${separator}${segments.join('/')}`;
}

function canonicalizePath(path: string): string {
  const uncMatch = path.match(/^(\/\/[^/]+\/[^/]+)(?:\/(.*))?$/);
  if (uncMatch) {
    return joinCanonicalPath(uncMatch[1], uncMatch[2] ?? '', true);
  }

  const driveMatch = path.match(/^([a-z]:\/)(.*)$/i);
  if (driveMatch) {
    return joinCanonicalPath(`${driveMatch[1].charAt(0).toLowerCase()}${driveMatch[1].slice(1)}`, driveMatch[2], true);
  }

  if (path.startsWith('/')) {
    return joinCanonicalPath('/', path.slice(1), true);
  }

  return joinCanonicalPath('', path, false);
}

function stripTrailingPathSeparator(path: string): string {
  if (path === '/') return path;
  if (/^[a-z]:\/$/i.test(path)) return path;
  if (/^\/\/[^/]+\/[^/]+$/u.test(path)) return path;
  return path.replace(/\/+$/, '');
}

function normalizePathToken(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const withForwardSlashes = trimmed.replace(/\\/g, '/');
  const normalizedDrivePrefix = /^[A-Z]:/.test(withForwardSlashes)
    ? `${withForwardSlashes.charAt(0).toLowerCase()}${withForwardSlashes.slice(1)}`
    : withForwardSlashes;
  return stripTrailingPathSeparator(canonicalizePath(normalizedDrivePrefix));
}

function normalizeRepositoryPathToken(value: string): string {
  const normalized = normalizePathToken(value).replace(/^\.\//, '');
  return normalized === '.' ? '' : normalized;
}

function usesWindowsPathSemantics(path: string): boolean {
  return /^[a-z]:\//i.test(path) || path.startsWith('//');
}

function comparablePath(path: string): string {
  return usesWindowsPathSemantics(path) ? path.toLowerCase() : path;
}

function deriveRepositoryRelativePath(params: Readonly<{
  filePath: string;
  repoRootPath: string | null | undefined;
}>): string | null {
  const rootPath = typeof params.repoRootPath === 'string' ? normalizePathToken(params.repoRootPath) : '';
  const filePath = normalizePathToken(params.filePath);
  if (!rootPath || !filePath) return null;

  const comparableRoot = comparablePath(rootPath);
  const comparableFile = comparablePath(filePath);
  if (comparableFile === comparableRoot) return '';

  const rootPrefix = `${comparableRoot}/`;
  if (!comparableFile.startsWith(rootPrefix)) return null;

  return normalizeRepositoryPathToken(filePath.slice(rootPath.length + 1));
}

/** Shared evidence identity: use the repository-relative path only when the root contains it. */
export function normalizeRepositoryFilePath(filePath: string, repoRootPath?: string | null): string {
  return deriveRepositoryRelativePath({ filePath, repoRootPath }) || normalizeRepositoryPathToken(filePath);
}

function buildRepositoryPathCandidates(filePath: string | null | undefined, repoRootPath?: string | null): string[] {
  if (!filePath?.trim()) return [];
  const normalized = normalizeRepositoryPathToken(filePath);
  const relative = deriveRepositoryRelativePath({ filePath, repoRootPath });
  return [...new Set([filePath.trim(), normalized, relative].filter((path): path is string => Boolean(path)))];
}

type PathMatches = {
  current?: number;
  rows: number[];
  next: number;
};

export function reconcileWithScmSnapshot(params: Readonly<{
  sessionChangeSet: SessionChangeSet;
  snapshot: ScmWorkingSnapshot | null;
}>): SessionWorkingTreeProjection {
  const repoRootPath = params.snapshot?.repo.rootPath;
  const entries = (params.snapshot?.entries ?? []).map(({ path, previousPath, kind }) => ({ path, previousPath, kind }));
  const paths = new Map<string, PathMatches>();
  function pathMatches(path: string): PathMatches {
    const existing = paths.get(path);
    if (existing) return existing;
    const matches: PathMatches = { rows: [], next: 0 };
    paths.set(path, matches);
    return matches;
  }
  entries.forEach(({ path, previousPath }, index) => {
    const matches = pathMatches(path);
    matches.current ??= index;
    matches.rows.push(index);
    if (previousPath && previousPath !== path) pathMatches(previousPath).rows.push(index);
  });

  const consumedPaths = new Set<string>();
  type SessionFile = SessionChangeSet['files'][number];
  type PendingMatch = { file: SessionFile; currentPaths: string[]; row?: number };
  const exact: PendingMatch[] = [];
  const fallback: PendingMatch[] = [];

  // Reserve all current-to-current matches before allowing rename aliases to claim rows.
  for (const file of params.sessionChangeSet.files) {
    const currentPaths = buildRepositoryPathCandidates(file.filePath, repoRootPath);
    let first = Infinity;
    let hasCurrentMatch = false;
    for (const path of currentPaths) {
      const row = paths.get(path)?.current;
      if (row === undefined) continue;
      hasCurrentMatch = true;
      if (!consumedPaths.has(path)) first = Math.min(first, row);
    }
    const match: PendingMatch = { file, currentPaths };
    if (first < Infinity) {
      consumedPaths.add(entries[first].path);
      match.row = first;
    }
    (hasCurrentMatch ? exact : fallback).push(match);
  }

  const orderedMatches = [...exact, ...fallback];
  for (const match of orderedMatches) {
    if (match.row !== undefined) continue;
    const previousPaths = buildRepositoryPathCandidates(match.file.previousFilePath, repoRootPath);
    let first = Infinity;
    for (const path of new Set([...match.currentPaths, ...previousPaths])) {
      const matches = paths.get(path);
      if (!matches) continue;
      // Each bucket is in snapshot order. A cursor only advances past rows already claimed.
      while (matches.next < matches.rows.length && consumedPaths.has(entries[matches.rows[matches.next]].path)) {
        matches.next++;
      }
      const row = matches.rows[matches.next];
      if (row !== undefined) first = Math.min(first, row);
    }
    if (first < Infinity) {
      consumedPaths.add(entries[first].path);
      match.row = first;
    }
  }

  const matchedFiles: Array<SessionWorkingTreeProjection['matchedFiles'][number]> = [];
  const unmatchedSessionFiles: Array<SessionWorkingTreeProjection['unmatchedSessionFiles'][number]> = [];
  for (const { file, row } of orderedMatches) {
    if (row === undefined) {
      unmatchedSessionFiles.push(file);
      continue;
    }
    const entry = entries[row];
    matchedFiles.push({
      filePath: file.filePath,
      repositoryPath: entry.path,
      sessionChange: file,
      repositoryEntry: entry,
    });
  }
  const repositoryOnlyFiles = entries.filter((entry) => !consumedPaths.has(entry.path));

  return {
    sessionId: params.sessionChangeSet.sessionId,
    matchedFiles,
    unmatchedSessionFiles,
    repositoryOnlyFiles,
    projectionReliability: params.sessionChangeSet.confidenceSummary.confidence === 'unavailable'
      ? 'best_effort'
      : params.sessionChangeSet.confidenceSummary.confidence,
  };
}
