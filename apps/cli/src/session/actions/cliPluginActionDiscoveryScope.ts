import { AsyncLocalStorage } from 'node:async_hooks';

import type { PluginAccountExecutionSelectionV1 } from '@happier-dev/protocol/plugins/availability';

type PlacementRead = Readonly<{
    token: string;
    serverHttpBaseUrl: string;
    lifetime: number;
    pluginId: string;
    localId: string;
    selection: PluginAccountExecutionSelectionV1;
    machine: boolean;
}>;

const discovery = new AsyncLocalStorage<{ requestId: string; placement?: PlacementRead }>();

/** One terminal command owns its descriptor and the invocation it prepares. */
export async function runWithCliPluginActionDiscovery<T>(requestId: string, operation: () => Promise<T>): Promise<T> {
    const scope: NonNullable<ReturnType<typeof readCliPluginActionDiscovery>> = { requestId };
    try { return await discovery.run(scope, operation); }
    finally { delete scope.placement; }
}

export function readCliPluginActionDiscovery(requestId: string | null | undefined) {
    const scope = discovery.getStore();
    return scope && scope.requestId === requestId ? scope : undefined;
}
