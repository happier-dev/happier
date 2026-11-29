import * as React from 'react';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { machineCapabilitiesDescribe, type MachineCapabilitiesDescribeResult } from '@/sync/ops/capabilities';
import { readExecutionRunProtocolV2Support } from '@happier-dev/protocol/execution/runs/protocolSupport';

type ProtocolSupport = Awaited<ReturnType<NonNullable<ActionExecutorDeps['executionRunCheckProtocolV2']>>>;
export type DetachedExecutionRunProtocolObservation = Readonly<{
    machineId: string;
    scope: ServerAccountScope;
    capability: MachineCapabilitiesDescribeResult;
}>;

/** Read the same Describe-based support result as launch admission, only for a mounted detached draft. */
export function useDetachedExecutionRunProtocolSupport(machineId: string | null, scope: ServerAccountScope | null) {
    const [observation, setObservation] = React.useState<(DetachedExecutionRunProtocolObservation & Readonly<{
        result: ProtocolSupport;
    }>) | null>(null);

    React.useEffect(() => {
        if (!machineId || !scope) return;
        const controller = new AbortController();
        void (async () => {
            const capability = await machineCapabilitiesDescribe(machineId, {
                serverId: scope.serverId, accountId: scope.accountId, signal: controller.signal,
            });
            const result = readExecutionRunProtocolV2Support(capability, {
                detachedScope: true, startAndWait: false, exactInputResults: true,
                runScopedAgentBindings: false, secretReferenceOverlay: false,
            }, controller.signal);
            if (!controller.signal.aborted) setObservation({ machineId, scope, capability, result });
        })();
        return () => controller.abort();
    }, [machineId, scope]);

    return observation?.machineId === machineId && observation.scope === scope ? observation : null;
}
