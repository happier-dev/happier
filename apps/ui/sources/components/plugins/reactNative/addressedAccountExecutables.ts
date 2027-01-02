import { acquireCurrentContributedAction, resolveDeclaredContributedAction } from '@/components/appShell/plugins/currentContributedAction';
import { readCommittedAppShellClientActionAdmission, readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginUiActionProjection } from '@/sync/domains/plugins/ui/projection';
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
    requestedClientPluginIds: Set<string>;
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
    const opened: AddressedAccount = {
        lifetime, host, requestedClientPluginIds: new Set(), artifacts: createInstalledPluginUiReactNativeRuntimeProjectionSource(),
    };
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
 * it until the Account's lifetime ends. Client code is registered for plugins requested on that Home.
 * For the focused Home, borrow AppShell's publication and activation.
 * Tells whether this copy of the Action, and not one that only a computer has, can run now.
 */
export async function ensureAccountActionExecutable(input: Readonly<{
    identity: PluginContributionIdentityV1;
    action: PluginUiActionProjection;
    accountLifetime: ServerAccountScopeLifetime;
    platform: PluginContributionClientPlatform;
    signal?: AbortSignal;
    isCurrent(): boolean;
}>): Promise<boolean> {
    // The code outlives the reader that first needed it, not the Account.
    const accountLifetime = readServerAccountScopeOwnerLifetime(input.accountLifetime);
    if (!accountLifetime.isCurrent()) return false;
    const focusedScope = getActiveServerAccountScope();
    const scope = accountLifetime.scope;
    const readProjection = () => readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true });
    // While the App names no Home as its own, what AppShell published for this Account still decides.
    if (areServerAccountScopesEqual(focusedScope, scope) || focusedScope === null && readProjection() !== null) {
        return (await acquireCurrentContributedAction({
            readProjection,
            identity: input.identity, expectedAction: input.action, waitForExpectedDeclaration: true,
            admission: readCommittedAppShellClientActionAdmission(), scope, callerLifetime: input.accountLifetime,
            signal: input.signal, isCurrent: input.isCurrent,
        }))?.kind === 'account';
    }
    const reader = readPluginAccountAvailability(accountLifetime.scope);
    const projection = reader.readAccountUiProjection();
    if (!projection) return false;
    const account = openAddressedAccount(accountLifetime);
    if (input.action.execution.target === 'client') account.requestedClientPluginIds.add(input.action.pluginId);
    account.artifacts.update({ projection, accountLifetime: account.lifetime, isCurrent: () => account.lifetime.isCurrent() });
    await reconcileProjectedPluginUiClientExecutables({
        // This projection contains only code from the admitted Account's packages.
        actionProjection: { projection: {
            ...projection,
            actionsById: Object.fromEntries(Object.entries(projection.actionsById)
                .filter(([, action]) => action.execution.target === 'account'
                    || (action.execution.target === 'client' && account.requestedClientPluginIds.has(action.pluginId)))),
        } },
        platform: input.platform,
        executableHost: account.host,
        reader,
        accountLifetime: account.lifetime,
        isCurrent: () => account.lifetime.isCurrent(),
        retainCommittedActivation: true,
    });
    return resolveDeclaredContributedAction(input.action)?.kind === 'account';
}
