import type { AgentExternalSessionSource } from '@happier-dev/plugin-sdk/sessions/external';
import { canonicalizePathSync, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import { resolveSessionFileStoreDirsSync } from '@happier-dev/plugin-sdk/sessions/file-stores';

import { PI_SESSION_FILE_STORE_DESCRIPTOR_V1 } from '../sessionFileStoreDescriptor.js';

export type ResolvedPiExternalSessionSource = Readonly<{
  agentDir: string;
  sessionsRoot: string;
  source: AgentExternalSessionSource;
}>;

export function describeOpenedPiTranscriptSource(
  env: NodeJS.ProcessEnv,
  cwd: string,
  sessionFile: string,
): AgentExternalSessionSource | null {
  return resolvePiExternalSessionSource({ env, cwd, source: { kind: 'piAgentDir', sessionFile } })?.source ?? null;
}

function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Resolves the source identity every Pi external-session leaf consumes. A
 * canonicalized configured agent directory remains paired with the descriptor's
 * selected session root, which may be a legacy env or settings location rather
 * than `<agentDir>/sessions`. Resolved sources pin that physical root so replay
 * does not acquire another history scope when ambient configuration changes.
 */
export function resolvePiExternalSessionSource(params: Readonly<{
  source: AgentExternalSessionSource;
  env: NodeJS.ProcessEnv;
  cwd?: string;
}>): ResolvedPiExternalSessionSource | null {
  if (params.source.kind !== 'piAgentDir') return null;
  const configured = resolveSessionFileStoreDirsSync({
    product: PI_SESSION_FILE_STORE_DESCRIPTOR_V1,
    env: params.env,
    homeDir: resolveHomeDirFromEnvironment(params.env),
    cwd: params.cwd,
  });
  const requestedAgentDir = readOptionalString(params.source.agentDir);
  const agentDir = requestedAgentDir
    ? canonicalizePathSync(requestedAgentDir)
    : configured.agentDir;
  const requestedSessionsRoot = readOptionalString(params.source.sessionsRoot);
  const sessionsRoot = requestedSessionsRoot
    ? canonicalizePathSync(requestedSessionsRoot)
    : agentDir === configured.agentDir
      ? configured.sessionsRoot
      : resolveSessionFileStoreDirsSync({
        product: PI_SESSION_FILE_STORE_DESCRIPTOR_V1,
        grantedRoot: {
          v: 1,
          productId: PI_SESSION_FILE_STORE_DESCRIPTOR_V1.productId,
          agentDir,
          grantedBy: 'host-config',
        },
      }).sessionsRoot;
  const sessionFile = readOptionalString(params.source.sessionFile);
  const canonicalSessionFile = sessionFile ? canonicalizePathSync(sessionFile) : null;
  return {
    agentDir,
    sessionsRoot,
    source: {
      kind: 'piAgentDir',
      agentDir,
      sessionsRoot,
      ...(canonicalSessionFile ? { sessionFile: canonicalSessionFile } : {}),
    },
  };
}
