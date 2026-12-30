import { HOME_CHANNEL_APP_PLUGIN_IDS_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

/** What the provider's approval came back with, on its way from the return address to the page that finishes it. */
export type HomeChannelAppReturn = Readonly<{ pluginId: string; /** Who asked, when this browser knows. */ requestedBy?: ServerAccountScope }
    & ({ installation: string } | { error: string })>;

let returned: HomeChannelAppReturn | null = null;
const listeners = new Set<() => void>();

/** One-shot and process-local: the approval is never stored, and only the Account that asked can finish it. */
export function recordHomeChannelAppReturn(value: HomeChannelAppReturn | null): void {
    returned = value;
    for (const listener of [...listeners]) listener();
}

export function readHomeChannelAppReturn(): HomeChannelAppReturn | null {
    return returned;
}

/** Another Account of this App leaves the return for the one that asked. */
export function isHomeChannelAppReturnFor(value: HomeChannelAppReturn, scope: ServerAccountScope | null | undefined): boolean {
    return !value.requestedBy || (scope?.accountId === value.requestedBy.accountId
        && areServerProfileIdentifiersEquivalent(scope.serverId, value.requestedBy.serverId));
}

export function subscribeHomeChannelAppReturn(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** The page that finishes an approval when this browser doesn't know which page started it. */
export function homeChannelAppReturnHref(pluginId: string): string {
    return pluginId === HOME_CHANNEL_APP_PLUGIN_IDS_V1.github ? '/settings/plugins/webhooks' : '/settings/plugins/happier.channels/connections';
}

/** Reads the return address of a Home channel app's approval; null when it is another kind of return. */
export function readHomeChannelAppReturnParams(
    provider: string, installation: string | null, error: string | null,
): HomeChannelAppReturn | null {
    const pluginId = Object.entries(HOME_CHANNEL_APP_PLUGIN_IDS_V1).find(([name]) => name === provider)?.[1];
    if (!pluginId) return null;
    if (error) return { pluginId, error };
    return installation ? { pluginId, installation } : null;
}
