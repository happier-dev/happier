import * as React from 'react';

import { useAppShellPluginUiProjection, useAppShellPluginUiProjectionCurrentness } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { AddressedHomePluginUi } from '@/components/plugins/projection/AddressedHomePluginUi';
import type { PluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const AddressedWidgetAreaRuntime = React.createContext<PluginUiProjectionCurrentness | null>(null);

export function WidgetAreaPluginUi({ accountLifetime, children }: Readonly<{
    accountLifetime?: ServerAccountScopeLifetime;
    children: React.ReactNode;
}>) {
    const active = useAppShellPluginUiProjection(value => value.accountLifetime);
    if (!accountLifetime || areServerAccountScopesEqual(accountLifetime.scope, active?.scope)) return <>{children}</>;
    return <AddressedHomePluginUi accountLifetime={accountLifetime}>
        {projection => <AddressedWidgetAreaRuntime.Provider value={projection}>{children}</AddressedWidgetAreaRuntime.Provider>}
    </AddressedHomePluginUi>;
}

export function useAddressedWidgetAreaRuntime() {
    return React.useContext(AddressedWidgetAreaRuntime);
}

export function useWidgetAreaRuntime(): PluginUiProjectionCurrentness {
    const addressed = useAddressedWidgetAreaRuntime();
    const active = useAppShellPluginUiProjectionCurrentness(!addressed);
    return addressed ?? active;
}
