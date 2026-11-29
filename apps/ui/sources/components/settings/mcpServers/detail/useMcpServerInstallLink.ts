import * as React from 'react';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';

/**
 * Lazily reads the server's install link (`mcp.servers.read` → `installLink`: names, never values) when the
 * person asks to copy it, instead of firing an eager RPC on every detail open and catalog revision tick.
 */
export function useMcpServerInstallLink(
  execution: Pick<ReturnType<typeof useMountedActionExecution>, 'execute' | 'ready' | 'isCurrent' | 'binding'>,
  serverId: string,
  catalogRevision: number | 'absent' | null,
): () => Promise<string | undefined> {
  const key = JSON.stringify([serverId, catalogRevision]);
  const cacheRef = React.useRef<Readonly<{
    binding: ReturnType<typeof useMountedActionExecution>['binding'];
    key: string;
    value: string;
  }> | null>(null);
  const latest = React.useRef(execution);
  latest.current = execution;
  return React.useCallback(async (): Promise<string | undefined> => {
    const origin = latest.current;
    if (!origin.ready || !origin.binding) return undefined;
    if (cacheRef.current?.binding === origin.binding && cacheRef.current.key === key) {
      return cacheRef.current.value;
    }
    const result = await origin.execute('mcp.servers.read', { serverId });
    if (!origin.isCurrent() || latest.current.binding !== origin.binding) return undefined;
    const parsed = result.ok ? MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.read'].safeParse(result.result) : null;
    const value = parsed?.success && parsed.data.status === 'present' ? parsed.data.installLink : undefined;
    if (typeof value === 'string' && value.length > 0) {
      cacheRef.current = { binding: origin.binding, key, value };
      return value;
    }
    return undefined;
  }, [key, serverId]);
}
