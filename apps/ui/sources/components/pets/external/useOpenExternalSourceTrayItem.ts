import * as React from 'react';

import type { ActionExecuteResult } from '@happier-dev/protocol';
import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourceSessionOpenResponseV1Schema,
    type ExternalSourceSessionActionRequestV1,
} from '@happier-dev/protocol';

import type { PetCompanionTrayItem } from '@/components/pets/activity';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useAllMachines } from '@/sync/domains/state/storage';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

/**
 * Opens an external read-only session through the local daemon, using the
 * verified precise session URL or application fallback. The daemon clears the
 * unread marker only after the OS reports a successful open, so a failed launch
 * returns a failure result and leaves the capsule in place.
 */
export function useOpenExternalSourceTrayItem(): (item: PetCompanionTrayItem) => Promise<ActionExecuteResult> {
    const machines = useAllMachines();
    const activeServer = useActiveServerSnapshot();
    const targetMachineId = machines.find((machine) => machine.active)?.id ?? machines[0]?.id ?? '';
    const targetServerId = String(activeServer.serverId ?? '').trim();

    return React.useCallback(async (item: PetCompanionTrayItem): Promise<ActionExecuteResult> => {
        if (item.origin !== 'external' || !item.sourceId || !item.nativeSessionId) {
            return {
                ok: false,
                errorCode: 'invalid_request',
                error: 'External source session is missing its source identity.',
            };
        }
        if (!targetMachineId || !targetServerId) {
            return {
                ok: false,
                errorCode: 'no_machine_target',
                error: 'No reachable machine is available to open the external session.',
            };
        }
        const payload: ExternalSourceSessionActionRequestV1 = {
            sourceId: item.sourceId,
            sessionId: item.nativeSessionId,
            ...(item.runId ? { runId: item.runId } : {}),
        };
        try {
            const raw = await machineRpcWithServerScope<unknown, ExternalSourceSessionActionRequestV1>({
                machineId: targetMachineId,
                serverId: targetServerId,
                method: EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION,
                payload,
            });
            const parsed = ExternalSourceSessionOpenResponseV1Schema.safeParse(raw);
            if (!parsed.success) {
                return {
                    ok: false,
                    errorCode: 'invalid_response',
                    error: 'External source open returned an invalid response.',
                };
            }
            if (!parsed.data.ok) {
                return {
                    ok: false,
                    errorCode: parsed.data.errorCode,
                    error: parsed.data.error,
                };
            }
            return { ok: true, result: { opened: parsed.data.opened } };
        } catch {
            return {
                ok: false,
                errorCode: 'launch_failed',
                error: 'Unable to open the external application.',
            };
        }
    }, [targetMachineId, targetServerId]);
}
