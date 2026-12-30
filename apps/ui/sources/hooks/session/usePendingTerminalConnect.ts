import { useRef } from 'react';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { getPendingTerminalConnect } from '@/sync/domains/pending/pendingTerminalConnect';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';

export function usePendingTerminalConnect(enabled = true, account?: ServerAccountScope | null) {
    const observeScope = enabled && account === undefined;
    const { serverId } = useActiveServerSnapshot(observeScope);
    useActiveServerAccountScope(serverId, observeScope);
    // The pending owner also expires retained custody at the next natural render.
    const pending = enabled ? getPendingTerminalConnect(account) : null;
    const retained = useRef(pending);
    retained.current = retainIfEqual(retained.current, pending);
    return retained.current;
}
