import * as React from 'react';
import type { WorkspaceSyncRequesterAvailabilityV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';

import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachineField } from '@/sync/store/hooks';
import { readWorkspaceSyncRequesterAvailability } from '@/sync/ops/workspaceSync';
import { subscribeMachineRpcRecovery } from '@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery';

/** Read each mounted endpoint for its Account/policy and retry an unanswered read on recovery. */
export function useWorkspaceSyncRequesterAvailability(input: Readonly<{
    serverId: string;
    machineId: string | null | undefined;
}>) {
    const { binding } = useServerCredentialAccountScopeBinding(input.serverId);
    const policy = useMachineField(input.machineId ?? '', 'metadata', 'agentIsolation', {
        serverId: input.serverId, enabled: Boolean(input.machineId),
    });
    const key = JSON.stringify([binding?.scope, binding?.revision, input.machineId, policy]);
    const [state, setState] = React.useState<Readonly<{ key: string; availability: WorkspaceSyncRequesterAvailabilityV1 | null }>>({ key, availability: null });
    React.useEffect(() => {
        const machineId = input.machineId;
        if (!binding || !machineId) return;
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        const current = () => !controller.signal.aborted && binding.isCurrent();
        let unanswered = false;
        const read = async () => {
            unanswered = false;
            try {
                const availability = await readWorkspaceSyncRequesterAvailability({ controllerMachineId: machineId,
                    serverId: binding.serverId, accountId: binding.accountId, signal: controller.signal });
                if (!current()) return;
                unanswered = availability === null;
                setState({ key, availability });
            } catch {
                unanswered = true;
            }
        };
        const unsubscribeRecovery = subscribeMachineRpcRecovery({
            machineId, serverId: binding.serverId, expectedAccountId: binding.accountId,
        }, () => {
            if (unanswered && current()) void read();
        });
        void read();
        return () => { unsubscribeRecovery(); retirement.dispose(); controller.abort(); };
    }, [binding, input.machineId, key]);
    return binding?.isCurrent() && state.key === key ? state.availability : null;
}
