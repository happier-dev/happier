import {
  findNewestSessionFileInDir,
  listSessionFileStoreRoots,
  parseDefaultSessionHeader,
  readJsonlFileForwardLines,
  resolveSessionFileStoreDirs,
} from '@happier-dev/plugin-sdk/sessions/file-stores';
import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { lstat, realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import { OH_MY_PI_SESSION_FILE_STORE_DESCRIPTOR_V1 } from '../../../sessionFileStoreDescriptor.js';
import { resolveOhMyPiAgentDir, type OhMyPiExternalSessionSource } from './source.js';

export type OhMyPiSessionFileIdentityMetadata = Readonly<{
  dev: number | bigint;
  ino: number | bigint;
  birthtimeMs: number;
}>;

export function formatOhMyPiSessionFileGeneration(
  metadata: OhMyPiSessionFileIdentityMetadata,
): string {
  return `${String(metadata.dev)}:${String(metadata.ino)}:${Math.trunc(metadata.birthtimeMs)}`;
}

export async function listOhMyPiSessionRoots(params: Readonly<{
  source: OhMyPiExternalSessionSource;
  env?: NodeJS.ProcessEnv;
}>): Promise<string[]> {
  const sessionsRoot = await resolveOhMyPiSessionsRoot(params);
  return [...await listSessionFileStoreRoots({ sessionsRoot })];
}

export async function resolveOhMyPiSessionsRoot(params: Readonly<{
  source: OhMyPiExternalSessionSource;
  env?: NodeJS.ProcessEnv;
}>): Promise<string> {
  const agentDir = resolveOhMyPiAgentDir({ source: params.source, env: params.env });
  const resolution = await resolveSessionFileStoreDirs({
    product: OH_MY_PI_SESSION_FILE_STORE_DESCRIPTOR_V1,
    env: params.env,
    grantedRoot: {
      v: 1,
      productId: OH_MY_PI_SESSION_FILE_STORE_DESCRIPTOR_V1.productId,
      agentDir,
      grantedBy: 'host-config',
    },
  });
  return resolution.sessionsRoot;
}

/**
 * Why a session file could not be produced. A caller that collapses these into
 * "no file" cannot tell an absent or unreadable source from one whose bytes now
 * belong to a different session, and a transcript reader that cannot tell them
 * apart reports both as an authoritative empty history.
 */
export type OhMyPiSessionFileResolutionV1 =
  | Readonly<{ ok: true; filePath: string }>
  | Readonly<{ ok: false; reason: 'source_unavailable' | 'source_replaced' }>;

const FOUND_OH_MY_PI_HEADER = Symbol('FOUND_OH_MY_PI_HEADER');

async function readOhMyPiSessionHeaderId(filePath: string): Promise<string | null> {
  let sessionId: string | null = null;
  try {
    await readJsonlFileForwardLines({
      filePath,
      offsetBytes: 0,
      maxBytes: 64 * 1024,
      maxItems: 100,
      chunkBytes: 4096,
      maxOversizeLineBytes: 64 * 1024,
      onLine(line) {
        const header = parseDefaultSessionHeader(line.value);
        if (header) {
          sessionId = header.sessionId;
          throw FOUND_OH_MY_PI_HEADER;
        }
      },
    });
  } catch (error) {
    if (error === FOUND_OH_MY_PI_HEADER) return sessionId;
    return null;
  }
  return sessionId;
}

export async function authorizeOhMyPiSessionFile(sessionsRoot: string, sessionFilePath: string) {
  const canonicalSessionsRoot = await realpath(sessionsRoot).catch(() => null);
  if (!canonicalSessionsRoot) return null;
  const requestedMetadata = await lstat(sessionFilePath).catch(() => null);
  if (!requestedMetadata?.isFile() || requestedMetadata.isSymbolicLink()) {
    return null;
  }
  const requestedPath = await realpath(sessionFilePath).catch(() => null);
  if (!requestedPath) return null;
  if (!isCanonicalAbsolutePathInsideRoot(canonicalSessionsRoot, requestedPath)) {
    return null;
  }
  // Verify the file sits inside a direct non-symlink workspace directory under sessionsRoot.
  const rel = relative(canonicalSessionsRoot, requestedPath);
  const segments = rel.split(sep);
  if (segments.length < 2 || !segments[0] || segments[0] === '.' || segments[0] === '..') {
    return null;
  }
  const workspaceDir = join(canonicalSessionsRoot, segments[0]);
  const workspaceMeta = await lstat(workspaceDir).catch(() => null);
  if (
    !workspaceMeta?.isDirectory()
    || workspaceMeta.isSymbolicLink()
    || !isCanonicalAbsolutePathInsideRoot(workspaceDir, requestedPath)
  ) {
    return null;
  }
  return { path: requestedPath, metadata: requestedMetadata };
}

export async function resolveOhMyPiSessionFile(params: Readonly<{
  source: OhMyPiExternalSessionSource;
  remoteSessionId: string;
  sessionFilePath?: string | null;
  env?: NodeJS.ProcessEnv;
}>): Promise<OhMyPiSessionFileResolutionV1> {
  if (params.sessionFilePath) {
    const sessionsRoot = await resolveOhMyPiSessionsRoot({
      source: params.source,
      env: params.env,
    });
    const admitted = await authorizeOhMyPiSessionFile(sessionsRoot, params.sessionFilePath);
    if (!admitted) return { ok: false, reason: 'source_unavailable' };
    const requestedPath = admitted.path;
    const headerSessionId = await readOhMyPiSessionHeaderId(requestedPath);
    if (!headerSessionId) return { ok: false, reason: 'source_unavailable' };
    return headerSessionId === params.remoteSessionId
      ? { ok: true, filePath: requestedPath }
      : { ok: false, reason: 'source_replaced' };
  }
  const sessionRoots = await listOhMyPiSessionRoots({
    source: params.source,
    env: params.env,
  });
  if (sessionRoots.length === 0) return { ok: false, reason: 'source_unavailable' };
  const ROOT_SCAN_CONCURRENCY = 8;
  let nextIndex = 0;
  let bestMatchIndex = Number.POSITIVE_INFINITY;
  let bestMatchPath: string | null = null;
  const workerCount = Math.min(ROOT_SCAN_CONCURRENCY, sessionRoots.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex;
      if (index >= sessionRoots.length || index >= bestMatchIndex) return;
      nextIndex += 1;
      const found = await findNewestSessionFileInDir({
        sessionId: params.remoteSessionId,
        dir: sessionRoots[index]!,
      });
      if (found && index < bestMatchIndex) {
        bestMatchIndex = index;
        bestMatchPath = found;
      }
    }
  }));
  if (bestMatchPath) return { ok: true, filePath: bestMatchPath };
  return { ok: false, reason: 'source_unavailable' };
}
