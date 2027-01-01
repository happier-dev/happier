import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

import type { ResolvedAgentContribution } from '@/plugins/projection/registry/types';
import { readSuppressedConnectedServiceKeys } from '@/providers/spawn/authorize';

export type ProviderAuthIsolation = Readonly<{
    suppressConnectedServiceIds: readonly string[];
    ownedEnvKeys: readonly string[];
}>;

type SessionConnectedAccounts = NonNullable<AgentSessionOpenRequest['connectedAccounts']>;

/**
 * The accounts the Provider in use replaces. A start never gets them; a Session that changes to the Provider while
 * it runs still has them from its own start, and gets them back when it leaves the Provider.
 */
function replacesAccountOf(authIsolation: ProviderAuthIsolation | undefined): (service: SessionConnectedAccounts[number]['account']['service']) => boolean {
    const replaced = readSuppressedConnectedServiceKeys(
        authIsolation?.suppressConnectedServiceIds ?? []);
    return service => replaced.has(buildQualifiedPluginContributionKey(service));
}

export async function omitAccountsReplacedByProvider(input: Readonly<{
    authIsolation: ProviderAuthIsolation | undefined;
    accounts: SessionConnectedAccounts | undefined;
    agent: Pick<ResolvedAgentContribution, 'catalogEntry'>;
}>): Promise<Readonly<{ accounts: SessionConnectedAccounts | undefined; environmentKeys: readonly string[] }>> {
    const replaces = replacesAccountOf(input.authIsolation);
    const replaced = new Set(input.accounts?.filter(({ account }) => replaces(account.service)).map(({ purpose }) => purpose));
    if (replaced.size === 0) return { accounts: input.accounts, environmentKeys: [] };
    const rawEntry = input.agent.catalogEntry;
    const entry = rawEntry
        && !rawEntry.connectedAccountEnvironmentUses
        && !rawEntry.connectedAccountFileEnvironmentUses
        && rawEntry.resolveConnectedAccountLaunchCatalogEntry
        ? (await rawEntry.resolveConnectedAccountLaunchCatalogEntry()) ?? rawEntry
        : rawEntry;
    // The Provider's own names were set from its overlay.
    const owned = new Set(input.authIsolation?.ownedEnvKeys);
    return {
        accounts: input.accounts?.filter(({ purpose }) => !replaced.has(purpose)),
        environmentKeys: [...entry?.connectedAccountEnvironmentUses ?? [], ...entry?.connectedAccountFileEnvironmentUses ?? []]
            .filter(use => replaced.has(use.purpose) && !owned.has(use.environmentKey)).map(use => use.environmentKey),
    };
}

/** The daemon answers for the accounts of the Session's start, so the Agent's own question gets the same answer as above. */
export function withoutAccountsReplacedByProvider(services: PluginServices, authIsolation: ProviderAuthIsolation | undefined): PluginServices {
    const replaces = replacesAccountOf(authIsolation);
    const accounts = services.connectedAccounts;
    const { resolveSelection } = accounts;
    const replacedPurposes = new Set<string>();
    const available: PluginServices['connectedAccounts'] = {
        ...accounts,
        async getBinding(...args: Parameters<typeof accounts.getBinding>) {
            const binding = await accounts.getBinding(...args);
            if (!binding || !replaces(binding.service)) return binding;
            replacedPurposes.add(args[0]);
            return null;
        },
        // A change of an account the Agent doesn't use gives it no reason to start again.
        watch: (purpose, listener) => accounts.watch(purpose, event =>
            listener(replacedPurposes.has(purpose) ? { ...event, authorityChanged: false } : event)),
        ...(resolveSelection ? { async resolveSelection(...args: Parameters<typeof resolveSelection>) {
            const selection = await resolveSelection.apply(accounts, args);
            return selection.credentialSource === 'connectedAccount' && replaces(selection.binding.service)
                ? { credentialSource: 'machineLogin' as const } : selection;
        } } : {}),
    };
    return Object.freeze({ ...services, connectedAccounts: Object.freeze(available) });
}
