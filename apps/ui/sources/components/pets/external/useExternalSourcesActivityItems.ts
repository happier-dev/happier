import * as React from 'react';

import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourcesSnapshotResponseV1Schema,
    type ExternalSourcePresentationKindV1,
    type ExternalSourceSessionActionRequestV1,
} from '@happier-dev/protocol';

import {
    buildExternalPetTrayItems,
    type PetCompanionTrayItem,
} from '@/components/pets/activity';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useAllMachines } from '@/sync/domains/state/storage';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

export const EXTERNAL_SOURCES_POLL_INTERVAL_MS = 2000;

export type ExternalSourcesActivityItemsResult = Readonly<{
    items: PetCompanionTrayItem[];
    refresh: () => Promise<void>;
    markRead: (item: PetCompanionTrayItem) => Promise<boolean>;
}>;

async function sendExternalSessionAction(
    machineId: string,
    serverId: string,
    method: typeof EXTERNAL_SOURCES_RPC_METHODS.MARK_READ
        | typeof EXTERNAL_SOURCES_RPC_METHODS.MANUAL_END
        | typeof EXTERNAL_SOURCES_RPC_METHODS.CLEAR_MANUAL_END,
    item: PetCompanionTrayItem,
): Promise<boolean> {
    if (item.origin !== 'external' || !item.sourceId || !item.nativeSessionId) return false;
    const payload: ExternalSourceSessionActionRequestV1 = {
        sourceId: item.sourceId,
        sessionId: item.nativeSessionId,
        ...(item.runId ? { runId: item.runId } : {}),
    };
    try {
        const raw = await machineRpcWithServerScope<unknown, ExternalSourceSessionActionRequestV1>({
            machineId,
            serverId,
            method,
            payload,
        });
        return Boolean(raw && typeof raw === 'object' && (raw as { ok?: unknown }).ok === true);
    } catch {
        return false;
    }
}

/**
 * Polls the machine-local external source service and maps its read-only
 * source sessions into tray items. Failures leave the previous items alone and
 * never imply that an external task succeeded or stopped.
 */
export function useExternalSourcesActivityItems(options?: Readonly<{
    enabled?: boolean;
    dismissedTrayItemKeys?: ReadonlySet<string> | readonly string[];
}>): ExternalSourcesActivityItemsResult {
    const machines = useAllMachines();
    const activeServer = useActiveServerSnapshot();
    const targetMachineId = React.useMemo(
        () => machines.find((machine) => machine.active)?.id ?? machines[0]?.id ?? '',
        [machines],
    );
    const targetServerId = String(activeServer.serverId ?? '').trim();
    const enabled = options?.enabled !== false && Boolean(targetMachineId && targetServerId);
    const [items, setItems] = React.useState<PetCompanionTrayItem[]>([]);
    const mountedRef = React.useRef(true);
    const inFlightRef = React.useRef(false);
    const dismissedKey = options?.dismissedTrayItemKeys instanceof Set
        ? [...options.dismissedTrayItemKeys].sort().join('\u001f')
        : Array.isArray(options?.dismissedTrayItemKeys)
            ? [...options.dismissedTrayItemKeys].sort().join('\u001f')
            : '';

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const fetchSnapshot = React.useCallback(async (): Promise<void> => {
        if (!enabled || inFlightRef.current) return;
        inFlightRef.current = true;
        try {
            const raw = await machineRpcWithServerScope<unknown, Record<string, never>>({
                machineId: targetMachineId,
                serverId: targetServerId,
                method: EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT,
                payload: {},
            });
            const parsed = ExternalSourcesSnapshotResponseV1Schema.safeParse(raw);
            if (!parsed.success || !parsed.data.ok) return;
            const next = buildExternalPetTrayItems(parsed.data.sessions.map((session) => ({
                machineId: targetMachineId,
                sourceId: session.sourceId,
                sourceName: session.sourceName,
                sourceColor: session.sourceColor,
                sessionId: session.sessionId,
                runId: session.runId,
                sequence: session.sequence,
                updatedAtMs: session.updatedAtMs,
                presentation: session.presentation as ExternalSourcePresentationKindV1,
                title: session.title,
                unread: session.unread,
            })));
            if (mountedRef.current) setItems(next);
        } catch {
            // Keep the last successful snapshot. Connectivity failures are
            // represented by the daemon's connection state, not invented here.
        } finally {
            inFlightRef.current = false;
        }
    }, [enabled, targetMachineId, targetServerId]);

    React.useEffect(() => {
        if (!enabled) {
            setItems([]);
            return undefined;
        }
        void fetchSnapshot();
        const timer = setInterval(() => {
            void fetchSnapshot();
        }, EXTERNAL_SOURCES_POLL_INTERVAL_MS);
        return () => {
            clearInterval(timer);
        };
    }, [enabled, fetchSnapshot]);

    const refresh = React.useCallback(async () => {
        await fetchSnapshot();
    }, [fetchSnapshot]);

    const markRead = React.useCallback(async (item: PetCompanionTrayItem): Promise<boolean> => {
        if (!enabled) return false;
        const ok = await sendExternalSessionAction(
            targetMachineId,
            targetServerId,
            EXTERNAL_SOURCES_RPC_METHODS.MARK_READ,
            item,
        );
        if (ok) await fetchSnapshot();
        return ok;
    }, [enabled, fetchSnapshot, targetMachineId, targetServerId]);

    // Re-filtering locally mirrors the daemon's dismissed-key view between polls.
    const visibleItems = React.useMemo(() => {
        if (!dismissedKey) return items;
        const dismissed = new Set(dismissedKey.split('\u001f'));
        return items.filter((item) => !dismissed.has(item.dismissKey));
    }, [dismissedKey, items]);

    return { items: visibleItems, refresh, markRead };
}
