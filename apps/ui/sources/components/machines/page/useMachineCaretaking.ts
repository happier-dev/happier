import * as React from 'react';
import type { MachineCaretakingObservationV1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';

import { readMachineCaretaking } from '@/sync/api/machines/machineRowsApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureActionAccountTransport, withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

/** What the Home last said about a Machine it looks after, and when this device heard it. */
export type MachineCaretakingRead = Readonly<{ observation: MachineCaretakingObservationV1; readAt: number }>;

/**
 * How the Home's watch over one Machine goes. The Home owns every fact; this reads them again when the Home says the
 * Machine changed and when it comes or goes. Null for an older Home, or while the Home has not answered yet.
 */
export function useMachineCaretaking(input: Readonly<{
    scope: ServerAccountScope | null;
    machineId: string;
    online: boolean | null;
    enabled: boolean;
}>): MachineCaretakingRead | null {
    const { scope, machineId, online, enabled } = input;
    const [read, setRead] = React.useState<(MachineCaretakingRead & Readonly<{ scope: ServerAccountScope; machineId: string }>) | null>(null);
    React.useEffect(() => {
        if (!enabled || !scope) return;
        let reading: AbortController | null = null;
        const reload = async () => {
            reading?.abort();
            const current = reading = new AbortController();
            try {
                const account = await captureActionAccountTransport(scope, current.signal);
                try {
                    const observation = await withActionAccountRequestSignal(account, current.signal,
                        signal => readMachineCaretaking({ request: account.request, machineId, signal }));
                    if (!current.signal.aborted) setRead(observation && { observation, readAt: Date.now(), scope, machineId });
                } finally {
                    account.dispose();
                }
            } catch {
                // The page keeps what the Home said last; its next change, or the Machine's, reads again.
            }
        };
        void reload();
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (event.changeKinds && !event.changeKinds.includes('machine')) return;
            if (event.entityIds && !event.entityIds.includes(machineId)) return;
            void reload();
        }, { serverIds: [scope.serverId], includeCatchUpPending: 'recovery' });
        return () => {
            unsubscribe();
            reading?.abort();
        };
    }, [enabled, machineId, online, scope]);
    return enabled && read?.scope === scope && read.machineId === machineId ? read : null;
}
