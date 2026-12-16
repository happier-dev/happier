import * as React from 'react';
import type { McpServerCatalogEntryV1, McpServersSettingsV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';

import { useReachMachines } from '@/sync/domains/capabilities/reach/useReachProjection';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';

import { aggregateMcpMachineOnline, findMcpSignInGrant, mcpSignInGrantView, type McpSignInView } from './mcpSignInGrantView';
import { useMcpSignInGrantDiagnostics } from './useMcpSignInGrantDiagnostics';

const MCP_SIGN_IN_VIEW_CONNECTED_ACCOUNTS_SCOPE: StorageSubscriptionScope = Object.freeze({
  profile: Object.freeze(['connectedAccountsV4']),
});
const selectMcpSignInViewConnectedAccountsV4 = (state: StorageState) => state.profile.connectedAccountsV4;

/**
 * Each server's sign-in, read the one way every list reads it: the Account's grants and their safe configuration
 * through `mcpSignInGrantView`. The homepage legend and the rail both take their sign-in status from this.
 */
export function useMcpSignInViewOf(
  settings: McpServersSettingsV1,
  scope: AccountSettingsScope | null | undefined,
): (serverId: string) => McpSignInView | null {
  const grants = useStorage(selectMcpSignInViewConnectedAccountsV4, MCP_SIGN_IN_VIEW_CONNECTED_ACCOUNTS_SCOPE);
  const { machines } = useReachMachines();
  const diagnostics = useMcpSignInGrantDiagnostics(
    grants,
    scope,
  );
  const serversById = React.useMemo(() => {
    const index = new Map<string, McpServerCatalogEntryV1>();
    for (const server of settings.servers) {
      index.set(server.id, server);
    }
    return index;
  }, [settings.servers]);
  return React.useMemo(() => {
    const anyMachineOnline = aggregateMcpMachineOnline(machines);
    return (serverId) => {
      const server = serversById.get(serverId);
      return server
        ? mcpSignInGrantView(server, findMcpSignInGrant(grants, serverId), anyMachineOnline, diagnostics[serverId])
        : null;
    };
  }, [diagnostics, grants, machines, serversById]);
}
