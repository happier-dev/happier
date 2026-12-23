import { createHash } from 'node:crypto';
import type { AgentSessionMcpLaunchConfig, AgentSessionMcpService } from '@happier-dev/plugin-sdk/agents/runtime';

// This marker cannot be a pass-through name, so original names cannot shadow aliases.
const ALIAS_PREFIX = 'h__';
const VALID_MCP_TOOL_NAME_RE = /^[A-Za-z0-9_-]+$/;
const MAX_ALIAS_DIGEST_CACHE_ENTRIES = 4096;
const aliasDigestCache = new Map<string, string>();

function sha256HexCached(originalName: string): string {
  const cached = aliasDigestCache.get(originalName);
  if (cached !== undefined) return cached;
  const digest = createHash('sha256').update(originalName).digest('hex');
  if (aliasDigestCache.size >= MAX_ALIAS_DIGEST_CACHE_ENTRIES) {
    const oldest = aliasDigestCache.keys().next().value;
    if (oldest !== undefined) aliasDigestCache.delete(oldest);
  }
  aliasDigestCache.set(originalName, digest);
  return digest;
}

export function isMcpToolNameAlias(name: string): boolean {
  return name.startsWith(ALIAS_PREFIX);
}

export function projectMcpToolNames(
  names: readonly string[],
  toolNameMaxLength?: number,
  publishedAliases?: ReadonlyMap<string, string>,
): readonly Readonly<{ originalName: string; projectedName: string }>[] {
  if (toolNameMaxLength !== undefined && (!Number.isSafeInteger(toolNameMaxLength) || toolNameMaxLength <= ALIAS_PREFIX.length)) {
    throw new Error('MCP tool-name budget cannot hold a transport alias');
  }
  const originalsByAlias = new Map<string, string>();
  const hashLength = toolNameMaxLength === undefined ? 0 : toolNameMaxLength - ALIAS_PREFIX.length;
  return names.map(originalName => {
    const projectedName = toolNameMaxLength === undefined
      || (originalName.length <= toolNameMaxLength && VALID_MCP_TOOL_NAME_RE.test(originalName) && !isMcpToolNameAlias(originalName))
      ? originalName
      : `${ALIAS_PREFIX}${sha256HexCached(originalName).slice(0, hashLength)}`;
    const prior = originalsByAlias.get(projectedName) ?? publishedAliases?.get(projectedName);
    if (prior !== undefined && prior !== originalName) throw new Error('MCP transport tool-name alias collision');
    originalsByAlias.set(projectedName, originalName);
    return { originalName, projectedName };
  });
}

/** A fresh read from the admitted inventory, with naming scoped to the returned stdio launch. */
export function createHappierMcpToolNamingResolver(
  launchConfig: AgentSessionMcpLaunchConfig,
  readToolNames: (signal?: AbortSignal) => Promise<readonly string[]>,
  serverName = 'happier',
): NonNullable<AgentSessionMcpService['resolveToolNaming']> {
  return async (request, options) => {
    if (request.serverName !== serverName) return null;
    options?.signal?.throwIfAborted();
    const tools = projectMcpToolNames(await readToolNames(options?.signal), request.toolNameMaxLength);
    options?.signal?.throwIfAborted();
    return {
      aliasPrefix: ALIAS_PREFIX,
      launchConfig: {
        ...launchConfig,
        args: [...(launchConfig.args ?? []), '--tool-name-max-length', String(request.toolNameMaxLength)],
      },
      tools,
    };
  };
}
