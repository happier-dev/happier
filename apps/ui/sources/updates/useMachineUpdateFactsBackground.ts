import * as React from 'react';
import { ensureMachineUpdateFactsBackground } from '@/capabilities/ensureAgentInstallablesBackground';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { subscribeMachineContributionRegistryProjectionInvalidation } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { subscribeMachineUpdateFactsInputs } from './machineUpdateFacts';

/** Each Machine keeps its reader while unrelated fleet members arrive or leave. */
export function useMachineUpdateFactsBackground(input: Readonly<{
    serverId: string;
    accountLifetime: ServerAccountScopeLifetime | null;
    machineIds: readonly string[];
}>): void {
    const { serverId, accountLifetime, machineIds } = input;
    const [readers] = React.useState(() => ({ current: new Map<string, { dispose(): void }>() }));
    React.useEffect(() => {
        const clear = () => {
            for (const reader of readers.current.values()) reader.dispose();
            readers.current.clear();
        };
        const retirement = accountLifetime?.onRetire(clear);
        return () => { retirement?.dispose(); clear(); };
    }, [accountLifetime, serverId]);
    React.useEffect(() => {
        if (!accountLifetime) return;
        const ids = new Set(machineIds);
        for (const [id, reader] of readers.current) {
            if (ids.has(id)) continue;
            reader.dispose();
            readers.current.delete(id);
        }
        for (const id of ids) {
            if (readers.current.has(id)) continue;
            const controller = new AbortController();
            const start = () => {
                void ensureMachineUpdateFactsBackground({ serverId, machineIds: [id], signal: controller.signal, accountLifetime });
            };
            const unsubscribe = subscribeMachineContributionRegistryProjectionInvalidation({ serverId, machineId: id }, start);
            const unsubscribeInputs = subscribeMachineUpdateFactsInputs({ serverId, machineId: id,
                accountId: accountLifetime.scope.accountId }, start);
            readers.current.set(id, { dispose: () => { unsubscribe(); unsubscribeInputs(); controller.abort(); } });
            start();
        }
    }, [accountLifetime, machineIds, serverId]);
}
