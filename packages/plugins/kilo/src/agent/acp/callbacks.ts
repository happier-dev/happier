import { formatMcpToolWireNameV1, sanitizeOpenCodeStyleMcpName } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  AgentLaunchEnvironment,
  AgentPermissionIntent,
  AgentSessionOpenRequest,
  AgentAcpToolNameResolver,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { buildKiloOpenCodePermissionEnv } from '../permissions/kiloPermissionPolicy.js';

const MCP_TOOL_SUFFIX_REGEX = /^[a-zA-Z0-9-]+$/;

export function buildKiloAcpToolNameResolver(
  request: Pick<AgentSessionOpenRequest, 'mcpServers'>,
): AgentAcpToolNameResolver {
  const entriesByHead = new Map<string, Array<Readonly<{ key: string; prefix: string }>>>();
  for (const key of Object.keys(request.mcpServers ?? {})) {
    const prefix = `${sanitizeOpenCodeStyleMcpName(key)}_`;
    const head = prefix.slice(0, prefix.indexOf('_'));
    let bucket = entriesByHead.get(head);
    if (!bucket) {
      bucket = [];
      entriesByHead.set(head, bucket);
    }
    bucket.push({ key, prefix });
  }
  return ({ toolName, input }) => {
    const acp = input._acp !== null && typeof input._acp === 'object' ? input._acp as Readonly<Record<string, unknown>> : undefined;
    for (const name of [toolName, acp?.title]) {
      if (typeof name !== 'string') continue;
      const sep = name.indexOf('_');
      if (sep < 0) continue;
      const bucket = entriesByHead.get(name.slice(0, sep));
      if (!bucket) continue;
      let matched: Readonly<{ key: string; prefix: string }> | undefined;
      for (const entry of bucket) {
        if (!name.startsWith(entry.prefix)) continue;
        if (matched !== undefined) throw new Error('Kilo MCP server identity is ambiguous');
        matched = entry;
      }
      if (!matched) continue;
      // Happier binding names are fixed by its Action owner, which already
      // recognizes the native prefix without treating it as third-party policy.
      if (matched.key === 'happier') return name;
      const suffix = name.slice(matched.prefix.length);
      // A native underscore could be a raw underscore, dot, slash or another
      // replaced character. A birth policy is not a complete tool inventory.
      if (!MCP_TOOL_SUFFIX_REGEX.test(suffix)) throw new Error('Kilo MCP tool identity is lossy');
      return formatMcpToolWireNameV1(matched.key, suffix);
    }
    return toolName;
  };
}

export function buildKiloAcpEnv(params: Readonly<{
  launchEnvironment?: AgentLaunchEnvironment;
  permissionIntent: AgentPermissionIntent | null;
  mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
  mcpServers?: AgentSessionOpenRequest['mcpServers'];
  toolPolicy?: AgentSessionOpenRequest['configuration'];
}>): Readonly<Record<string, string>> {
  return {
    ...buildKiloOpenCodePermissionEnv({
      env: params.launchEnvironment?.values,
      permissionIntent: params.permissionIntent,
      mcpToolPolicy: params.mcpToolPolicy,
      mcpServers: params.mcpServers,
      toolPolicy: params.toolPolicy,
    }),
    // Kilo 7.8.27 excludes offline recovery from its default retry budget and
    // omits offline status over ACP. Use its minimum supported positive limit
    // (zero is ignored) so repeated connection refusals return a native error.
    KILO_SESSION_RETRY_LIMIT: '1',
  };
}
