import * as React from 'react';
import { useAppShellPluginUiPageProjection, useAppShellPluginUiProjection, type AppShellPluginUiPageProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { AddressedHomePluginUi } from './AddressedHomePluginUi';
import { ScopedPluginUiOriginPublicationContext, useScopedPluginUiPublicationProjection } from './useScopedPluginUiProjection';

type HomePluginsContent = (projection: AppShellPluginUiPageProjection) => React.ReactNode;

/** The plugins of the Home something belongs to: the shell's while that Home has focus, else those its page already reads. */
export function HomePluginUi(props: Readonly<{ serverId: string; children: HomePluginsContent }>) {
  const shellLifetime = useAppShellPluginUiProjection(value => value.accountLifetime);
  const page = React.useContext(ScopedPluginUiOriginPublicationContext);
  const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
  if (!binding?.isCurrent() || areServerAccountScopesEqual(binding.scope, shellLifetime?.scope ?? null)) {
    return <FocusedHomePlugins>{props.children}</FocusedHomePlugins>;
  }
  return page && areServerAccountScopesEqual(page.accountLifetime.scope, binding.scope)
    ? <AddressedPagePlugins page={page}>{props.children}</AddressedPagePlugins>
    : <AddressedHomePluginUi accountLifetime={binding}>{props.children}</AddressedHomePluginUi>;
}

function FocusedHomePlugins(props: Readonly<{ children: HomePluginsContent }>) {
  return <>{props.children(useAppShellPluginUiPageProjection())}</>;
}

function AddressedPagePlugins(props: Readonly<{
  page: Parameters<typeof useScopedPluginUiPublicationProjection>[0]; children: HomePluginsContent;
}>) {
  return <>{props.children(useScopedPluginUiPublicationProjection(props.page).projection)}</>;
}
