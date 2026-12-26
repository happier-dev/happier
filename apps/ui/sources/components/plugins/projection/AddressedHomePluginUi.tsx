import * as React from 'react';
import { PluginUiProjectionMachineObservers } from '@/components/appShell/plugins/PluginUiProjectionMachineObservers';
import type { AppShellPluginUiPageProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { ScopedPluginUiOriginPublicationContext, useScopedPluginAccountUiProjection } from './useScopedPluginUiProjection';

/** An addressed Home publishes its own declarations and renderer origins. */
export function AddressedHomePluginUi(props: Readonly<{ accountLifetime: ServerAccountScopeLifetime; children: (projection: AppShellPluginUiPageProjection) => React.ReactNode }>) {
  const { binding, projection, targets } = useScopedPluginAccountUiProjection(props.accountLifetime);
  return <ScopedPluginUiOriginPublicationContext.Provider value={binding}>
    <PluginUiProjectionMachineObservers addressed accountLifetime={binding.accountLifetime}
      serverId={binding.accountLifetime.scope.serverId} targets={targets} publication={binding.publication} />
    {props.children(projection)}
  </ScopedPluginUiOriginPublicationContext.Provider>;
}
