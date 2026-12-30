import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

import type {
  AgentConnectedAccountResumeFileCandidateV1,
  AgentConnectedAccountResumeReachabilityInputV1,
  AgentConnectedAccountResumeReachabilityResultV1,
} from '@happier-dev/plugin-sdk/agents/runtime';
import {
  parseSessionIdFromFileName,
  readSessionIdFromFileHead,
} from '@happier-dev/plugin-sdk/sessions/file-stores/identity';

import type { ConnectedServiceStateSharingDescriptor } from '@/agent/catalog/types';
import type { VerifyResumeReachableResult } from '../verifyResumeReachableTypes';
import { isSafeConnectedServiceStateSharingEntry } from './connectedServiceStateSharingManifest';

const RESUME_SESSION_FILE_NOT_FOUND_REASON = 'resume_session_file_not_found';

type VerifyResumeReachable = (
  input: AgentConnectedAccountResumeReachabilityInputV1,
) => Promise<AgentConnectedAccountResumeReachabilityResultV1>;

export type VerifyDeclaredResumeFileReachabilityResult = Exclude<VerifyResumeReachableResult, { proof: 'native_session' }>;

function isWithinRoot(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate);
  return pathFromRoot === '' || (!pathFromRoot.startsWith('..') && !isAbsolute(pathFromRoot));
}

async function realpathIfPresent(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function isLinkIfPresent(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function readCandidate(path: string, root: string, stateEntryPath: string, includeNativeSessionId: boolean): Promise<AgentConnectedAccountResumeFileCandidateV1> {
  const fileName = basename(path);
  return Object.freeze({
    fileName,
    stateEntryPath,
    relativePath: relative(root, path).split(sep).join('/'),
    nativeSessionId: includeNativeSessionId
      ? await readSessionIdFromFileHead(path, { throwOnReadError: true }) ?? parseSessionIdFromFileName(fileName)
      : null,
  });
}

async function findDeclaredCandidateInRoot(input: Readonly<{
  root: string;
  stateEntryPath: string;
  includeNativeSessionId: boolean;
  matchesCandidate(candidate: AgentConnectedAccountResumeFileCandidateV1): boolean;
}>): Promise<string | null> {
  const files: string[] = [];
  // Only the file that is used is resolved. Links never enter the walk, and a
  // match that still resolves outside the declared root is not evidence.
  const match = async (path: string, includeNativeSessionId: boolean): Promise<string | null> => {
    if (!input.matchesCandidate(await readCandidate(path, input.root, input.stateEntryPath, includeNativeSessionId))) return null;
    const canonicalPath = await realpath(path);
    return isWithinRoot(input.root, canonicalPath) ? canonicalPath : null;
  };
  const walk = async (directory: string): Promise<string | null> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        const nested = await walk(path);
        if (nested) return nested;
      } else if (entry.isFile()) {
        const found = await match(path, false);
        if (found) return found;
        if (input.includeNativeSessionId) files.push(path);
      }
    }
    return null;
  };
  const named = await walk(input.root);
  if (named) return named;
  // No name matched: an Agent that also correlates by header needs each file's first record.
  for (const path of files) {
    const found = await match(path, true);
    if (found) return found;
  }
  return null;
}

/**
 * Resolves resume evidence beneath the Agent's already-declared state-sharing
 * entries. The host owns roots, traversal, file reads, and the resolved path;
 * the Agent receives only relative-layout/filename/session-id facts for correlation.
 */
type DeclaredResumeReachabilityInput = Readonly<{
  targetMaterializedRoot: string;
  stateSharingDescriptor?: ConnectedServiceStateSharingDescriptor;
  vendorResumeId: string | null;
  candidatePersistedSessionFile?: string | null;
  runtimeDescriptorV1?: AgentConnectedAccountResumeReachabilityInputV1['runtimeDescriptorV1'];
  verifyResumeReachable: VerifyResumeReachable;
  nativeInspection?: AgentConnectedAccountResumeReachabilityInputV1['nativeInspection'];
}>;

/** File adoption retains its exact path proof and never supplies a native inspector. */
export async function verifyDeclaredResumeFileReachability(input: Omit<DeclaredResumeReachabilityInput, 'nativeInspection'> & Readonly<{
  stateSharingDescriptor: ConnectedServiceStateSharingDescriptor;
}>): Promise<VerifyDeclaredResumeFileReachabilityResult> {
  const result = await verifyDeclaredResumeReachability({ ...input, nativeInspection: undefined });
  return result.ok && result.proof === 'native_session'
    ? { ok: false, reason: RESUME_SESSION_FILE_NOT_FOUND_REASON }
    : result;
}

/** Invoke native correlation once, with file custody remaining at this owner. */
export async function verifyDeclaredResumeReachability(input: DeclaredResumeReachabilityInput): Promise<VerifyResumeReachableResult> {
  const targetMaterializedRoot = input.targetMaterializedRoot.trim();
  const validRoot = targetMaterializedRoot.length > 0 && isAbsolute(targetMaterializedRoot);
  if (!validRoot && !input.nativeInspection) {
    return { ok: false, reason: RESUME_SESSION_FILE_NOT_FOUND_REASON };
  }
  const stateEntries = validRoot ? input.stateSharingDescriptor?.state.entries ?? [] : [];
  let matchedPath: string | null = null;
  const requiredPaths = new Set<string>();
  const sqliteSnapshotPaths = new Set<string>();
  const sessionFiles = Object.freeze({
    verifyDeclaredPaths: async (request: Parameters<
      AgentConnectedAccountResumeReachabilityInputV1['sessionFiles']['verifyDeclaredPaths']
    >[0]) => {
      if (request.paths.length === 0) return Object.freeze({ found: false });
      const verifiedPaths: Array<{ path: string; snapshot: boolean }> = [];
      for (const required of request.paths) {
        if (!isSafeConnectedServiceStateSharingEntry(required.path)) return Object.freeze({ found: false });
        const candidate = resolve(targetMaterializedRoot, ...required.path.split(/[\\/]+/));
        let found = false;
        for (const entry of stateEntries) {
          if (!isSafeConnectedServiceStateSharingEntry(entry.path)) continue;
          const lexicalRoot = resolve(targetMaterializedRoot, ...entry.path.split(/[\\/]+/));
          if (!isWithinRoot(lexicalRoot, candidate)) continue;
          // Only a missing path is a miss; a store that can't be read proves nothing about the conversation.
          const declaredRoot = await realpathIfPresent(lexicalRoot);
          const canonicalPath = await realpathIfPresent(candidate);
          if (!declaredRoot || !canonicalPath || !isWithinRoot(declaredRoot, canonicalPath)) continue;
          const entryStat = await stat(canonicalPath);
          if (required.kind === 'directory' ? !entryStat.isDirectory() : !entryStat.isFile()) continue;
          if (required.kind === 'json_object') {
            const contents = parseJsonOrNull(await readFile(canonicalPath, 'utf8'));
            if (!contents || typeof contents !== 'object' || Array.isArray(contents)) continue;
          }
          found = true;
          verifiedPaths.push({ path: canonicalPath, snapshot: required.kind === 'sqlite_database' });
          break;
        }
        if (!found) return Object.freeze({ found: false });
      }
      for (const { path, snapshot } of verifiedPaths) {
        requiredPaths.add(path);
        if (snapshot) sqliteSnapshotPaths.add(path);
      }
      return Object.freeze({ found: true });
    },
    findDeclaredCandidate: async (request: Parameters<
      AgentConnectedAccountResumeReachabilityInputV1['sessionFiles']['findDeclaredCandidate']
    >[0]) => {
      const includeNativeSessionId = request.includeNativeSessionId !== false;
      const hint = input.candidatePersistedSessionFile?.trim();
      const hintedPath = hint && isAbsolute(hint) ? await realpathIfPresent(hint) : null;
      for (const entry of stateEntries) {
        if (!isSafeConnectedServiceStateSharingEntry(entry.path)) continue;
        const entryPath = resolve(targetMaterializedRoot, entry.path);
        const declaredRoot = await realpathIfPresent(entryPath);
        if (!declaredRoot) {
          // A home without its own history folder holds no conversation. A link to a shared folder that is gone,
          // or a home that is gone itself, proves nothing.
          if (entry.createIfMissing === 'directory' && (await isLinkIfPresent(entryPath) || !await realpathIfPresent(targetMaterializedRoot))) {
            throw new Error('Declared conversation folder is unavailable');
          }
          continue;
        }
        if (hintedPath && isWithinRoot(declaredRoot, hintedPath)) {
          const hintedStat = await stat(hintedPath);
          if (hintedStat.isFile() && request.matchesCandidate(await readCandidate(hintedPath, declaredRoot, entry.path, includeNativeSessionId))) {
            matchedPath = hintedPath;
            return Object.freeze({ found: true });
          }
        }
        if (entry.createIfMissing === 'file') continue;
        const found = await findDeclaredCandidateInRoot({
          root: declaredRoot,
          stateEntryPath: entry.path,
          includeNativeSessionId,
          matchesCandidate: request.matchesCandidate,
        });
        if (!found) continue;
        matchedPath = found;
        return Object.freeze({ found: true });
      }
      return Object.freeze({ found: false });
    },
  });
  const result = await input.verifyResumeReachable(Object.freeze({
    vendorResumeId: input.vendorResumeId,
    ...(input.runtimeDescriptorV1 ? { runtimeDescriptorV1: input.runtimeDescriptorV1 } : {}),
    sessionFiles,
    ...(input.nativeInspection ? { nativeInspection: input.nativeInspection } : {}),
  })).catch(() => ({ ok: false as const, reason: 'resume_reachability_check_failed' }));
  if (!result.ok) return result;
  if (result.proof === 'native_session') {
    return input.nativeInspection
      ? { ok: true, proof: 'native_session' }
      : { ok: false, reason: RESUME_SESSION_FILE_NOT_FOUND_REASON };
  }
  // Exact declared paths already carry Agent-owned native correlation. Keep
  // the candidate as primary when supplied, and preserve every companion for
  // the retained-state importer rather than copying only one trajectory.
  const resolvedPath = matchedPath ?? requiredPaths.values().next().value;
  return resolvedPath
    ? {
        ok: true, resolvedPath,
        ...(requiredPaths.size ? { requiredPaths: [...requiredPaths] } : {}),
        ...(sqliteSnapshotPaths.size ? { sqliteSnapshotPaths: [...sqliteSnapshotPaths] } : {}),
      }
    : { ok: false, reason: RESUME_SESSION_FILE_NOT_FOUND_REASON };
}
