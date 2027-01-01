import * as React from 'react';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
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
 * answered, so what the Machine offers isn't known. Its Home's reachability owner drives each repeated read.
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
        const ask = async (signal: AbortSignal) => {
            const capability = await machineCapabilitiesDescribe(machineId, {
                serverId: scope.serverId, accountId: scope.accountId, signal,
            });
            const result = readExecutionRunProtocolV2Support(capability, {
                detachedScope: true, startAndWait: false, exactInputResults: true,
                runScopedAgentBindings: false, secretReferenceOverlay: false,
            }, signal);
            return { machineId, scope, capability, result, lost: !capability.supported && capability.lost === true };
        };
        void (async () => {
            const first = await ask(controller.signal);
            if (controller.signal.aborted) return;
            setObservation(first);
            if (!first.lost) return;
            const settled = await readAgainWhenHomeAnswers(scope, controller.signal, ask, reply => reply.lost).catch(() => null);
            if (settled && !controller.signal.aborted) setObservation(settled);
        })();
        return () => controller.abort();
    }, [machineId, revision, scope]);

    const current = observation?.machineId === machineId && observation.scope === scope ? observation : null;
    return React.useMemo(() => current && { ...current, refresh }, [current]);
}
