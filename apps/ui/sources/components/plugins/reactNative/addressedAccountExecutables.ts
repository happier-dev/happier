import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import {
    areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, serverAccountScopeKeySuffix, type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import type { PluginContributionClientPlatform } from '@happier-dev/protocol/plugins/contributions/catalog';

import { reconcileProjectedPluginUiClientExecutables } from './clientExecutableActivation';
import { getPluginUiClientExecutableComposition, publishAddressedAccountExecutables } from './clientExecutableContributions';
import { createPluginUiExecutableModuleHost, type PluginUiExecutableModuleHost } from './executableModuleHost';
import { createInstalledPluginUiReactNativeRuntimeProjectionSource, type PluginUiReactNativeRuntimeProjectionSource } from './projectionInvalidation';

type AddressedAccount = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    host: PluginUiExecutableModuleHost;
    /** Declares this Account's Artifacts to the shared byte cache, as AppShell does for the focused one. */
    artifacts: PluginUiReactNativeRuntimeProjectionSource;
}>;

const addressedAccounts = new Map<string, AddressedAccount>();

function openAddressedAccount(lifetime: ServerAccountScopeLifetime): AddressedAccount {
    const key = serverAccountScopeKeySuffix(lifetime.scope);
    const existing = addressedAccounts.get(key);
    if (existing?.lifetime.isCurrent()) return existing;
    const host = createPluginUiExecutableModuleHost();
    const composition = getPluginUiClientExecutableComposition(host);
    const opened: AddressedAccount = { lifetime, host, artifacts: createInstalledPluginUiReactNativeRuntimeProjectionSource() };
    addressedAccounts.set(key, opened);
    const withdraw = publishAddressedAccountExecutables(lifetime.scope, composition);
    lifetime.onRetire(() => {
        withdraw();
        opened.artifacts.dispose();
        if (addressedAccounts.get(key) === opened) addressedAccounts.delete(key);
        void composition.unload();
    });
    return opened;
}

/**
 * AppShell activates the Account code of the focused Home only. An Action addressed to a Home open beside it
 * (a GIF search in a Discussion of another Home) registers that Account's code here on its first use, and keeps
 * it until the Account's lifetime ends. The focused Account stays with AppShell.
 */
export async function activateAddressedAccountExecutables(input: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    platform: PluginContributionClientPlatform;
}>): Promise<void> {
    // The code outlives the reader that first needed it, not the Account.
    const accountLifetime = readServerAccountScopeOwnerLifetime(input.accountLifetime);
    if (!accountLifetime.isCurrent() || areServerAccountScopesEqual(getActiveServerAccountScope(), accountLifetime.scope)) return;
    const reader = readPluginAccountAvailability(accountLifetime.scope);
    const projection = reader.readAccountUiProjection();
    if (!projection) return;
    const account = openAddressedAccount(accountLifetime);
    account.artifacts.update({ projection, accountLifetime: account.lifetime, isCurrent: () => account.lifetime.isCurrent() });
    await reconcileProjectedPluginUiClientExecutables({
        // Only Account code: it loads its bytes on first use, and no page of that Home mounts its client code here.
        actionProjection: { projection: {
            ...projection,
            actionsById: Object.fromEntries(Object.entries(projection.actionsById)
                .filter(([, action]) => action.execution.target === 'account')),
        } },
        platform: input.platform,
        executableHost: account.host,
        reader,
        accountLifetime: account.lifetime,
        isCurrent: () => account.lifetime.isCurrent(),
        retainCommittedActivation: true,
    });
}
