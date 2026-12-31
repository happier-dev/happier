import * as React from 'react';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isDetachedExecutionRunRefusal } from '@/sync/ops/actions/executionRunDetachedSupport';
import { readAgainWhenHomeAnswers } from '@/sync/ops/reviews/reviewWalkthrough';
import { machineCapabilitiesDescribe, type MachineCapabilitiesDescribeResult } from '@/sync/ops/capabilities';
import { readExecutionRunProtocolV2Support } from '@happier-dev/protocol/execution/runs/protocolSupport';

type ProtocolSupport = Awaited<ReturnType<NonNullable<ActionExecutorDeps['executionRunCheckProtocolV2']>>>;
export type DetachedExecutionRunProtocolObservation = Readonly<{
    machineId: string;
    scope: ServerAccountScope;
    capability: MachineCapabilitiesDescribeResult;
}>;

/**
 * Read the same Describe-based support result as launch admission, only for a mounted detached draft. `lost`: nothing
 * answered, so what the Machine offers isn't known. A lost read is repeated once, when its Home answers again;
 * after that `refresh` is the person's Retry.
 */
export function useDetachedExecutionRunProtocolSupport(machineId: string | null, scope: ServerAccountScope | null) {
    const [observation, setObservation] = React.useState<(DetachedExecutionRunProtocolObservation & Readonly<{
        result: ProtocolSupport;
        lost: boolean;
    }>) | null>(null);
    const [revision, refresh] = React.useReducer((value: number) => value + 1, 0);

    React.useEffect(() => {
        if (!machineId || !scope) return;
        const controller = new AbortController();
        setObservation(previous => previous?.lost ? null : previous);
        const ask = async () => {
            const capability = await machineCapabilitiesDescribe(machineId, {
                serverId: scope.serverId, accountId: scope.accountId, signal: controller.signal,
            });
            const result = readExecutionRunProtocolV2Support(capability, {
                detachedScope: true, startAndWait: false, exactInputResults: true,
                runScopedAgentBindings: false, secretReferenceOverlay: false,
            }, controller.signal);
            const lost = !result.ok && !isDetachedExecutionRunRefusal(result);
            if (!controller.signal.aborted) setObservation({ machineId, scope, capability, result, lost });
            return lost;
        };
        void (async () => {
            if (!await ask() || controller.signal.aborted) return;
            await readAgainWhenHomeAnswers(scope, controller.signal, ask).catch(() => undefined);
        })();
        return () => controller.abort();
    }, [machineId, revision, scope]);

    const current = observation?.machineId === machineId && observation.scope === scope ? observation : null;
    return React.useMemo(() => current && { ...current, refresh }, [current]);
}
