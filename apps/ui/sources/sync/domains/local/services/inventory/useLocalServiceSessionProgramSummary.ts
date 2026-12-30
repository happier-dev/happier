import * as React from 'react';
import type { LocalServiceSessionProgramSummaryV1 } from '@happier-dev/protocol/local/services/inventory/v1';

import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { subscribeMachineRpcRecovery } from '@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

import { watchLocalServiceSessionProgramSummaryViaMachineRpc } from './machineRpc';

export function useLocalServiceSessionProgramSummary(input: Readonly<{
    serverId: string | null;
    machineId: string | null;
    sessionId: string;
    enabled: boolean;
    includePrograms?: boolean;
}>): LocalServiceSessionProgramSummaryV1 | null {
    const { serverId, machineId, sessionId, enabled, includePrograms } = input;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const presentation = useLayoutPresentationSignal();
    const scope = React.useMemo(() => serverId && machineId && binding?.isCurrent()
        ? { serverId, machineId, sessionId, binding } : null, [serverId, machineId, sessionId, binding]);
    const [held, setHeld] = React.useState<{
        scope: NonNullable<typeof scope>;
        summary: LocalServiceSessionProgramSummaryV1;
    } | null>(null);
    const latest = React.useRef(held);

    useHostActivelyViewedEffect(viewed => {
        if (!viewed || !enabled || !scope) return;
        return followSignal(presentation, presented => {
            if (!presented || !scope.binding.isCurrent()) return;
            const address = scope;
            const { binding, serverId, machineId, sessionId } = address;
            let watch: AbortController | undefined;
            function observe() {
                if (!binding.isCurrent()) return;
                watch?.abort();
                const controller = new AbortController();
                watch = controller;
                const { signal } = controller;
                void (async () => {
                    let current = latest.current?.scope === address ? latest.current.summary : undefined;
                    while (!signal.aborted) {
                        const summary = await watchLocalServiceSessionProgramSummaryViaMachineRpc({
                            serverId, machineId, accountId: binding.accountId,
                            projection: { sessionId, ...(includePrograms ? { includePrograms: true } : {}),
                                ...(current ? { held: current } : {}) }, signal,
                        });
                        if (!summary || signal.aborted || !binding.isCurrent()) return;
                        current = summary;
                        const next = { scope: address, summary };
                        latest.current = next;
                        setHeld(next);
                    }
                })();
            }
            observe();
            const release = subscribeMachineRpcRecovery({ serverId, machineId, expectedAccountId: binding.accountId }, observe);
            const retirement = binding.onRetire(() => { watch?.abort(); release(); setHeld(null); });
            return () => { watch?.abort(); release(); retirement.dispose(); };
        });
    }, [enabled, includePrograms, presentation, scope]);

    return held && held.scope === scope && held.scope.binding.isCurrent() ? held.summary : null;
}
