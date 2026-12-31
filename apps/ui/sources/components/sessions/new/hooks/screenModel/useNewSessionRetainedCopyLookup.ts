import * as React from 'react';
import type { SessionRetainedCopyLookupResultV1 } from '@happier-dev/protocol/sessions/creation/sessionRetainedCopyLookupV1';
import { SessionRetainedCopyLookupResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRetainedCopyLookupV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { scheduleNewSessionAfterFirstPaint } from './newSessionPostPaint';

const NOT_KNOWN: SessionRetainedCopyLookupResultV1 = Object.freeze({ kind: 'not_known' });

/** A single cancellable preview read for a retained copy on the selected requester-owned Machine. */
export function useNewSessionRetainedCopyLookup(input: Readonly<{
    machineId: string | null;
    binding: ServerCredentialAccountScopeBinding | null | undefined;
    sourceWorkspace: WorkspaceAddressV2 | null | undefined;
    enabled: boolean;
}>): SessionRetainedCopyLookupResultV1 {
    const { binding, machineId, sourceWorkspace, enabled } = input;
    const requesterAccountId = binding?.accountId ?? null;
    const key = JSON.stringify([binding?.scope, binding?.revision, machineId, sourceWorkspace, enabled, requesterAccountId]);
    const bindingRef = React.useRef(binding);
    bindingRef.current = binding;
    const [state, setState] = React.useState<Readonly<{ key: string; result: SessionRetainedCopyLookupResultV1 }> | null>(null);
    React.useEffect(() => {
        const activeBinding = bindingRef.current;
        if (!enabled || !requesterAccountId || !machineId || !sourceWorkspace || !activeBinding) return;
        const controller = new AbortController();
        const current = () => !controller.signal.aborted && activeBinding.isCurrent();
        const cancelSchedule = scheduleNewSessionAfterFirstPaint(() => {
            if (!current()) return;
            void machineRpcWithServerScope({ machineId, serverId: activeBinding.serverId, accountId: activeBinding.accountId,
                method: RPC_METHODS.DAEMON_SESSION_CREATION_RETAINED_COPY_LOOKUP,
                payload: { requesterAccountId, sourceWorkspace }, signal: controller.signal, operationTimeoutMs: null,
            }).then(raw => {
                if (!current()) return;
                const parsed = SessionRetainedCopyLookupResultV1Schema.safeParse(raw);
                setState({ key, result: parsed.success ? parsed.data : NOT_KNOWN });
            }, () => {
                if (current()) setState({ key, result: NOT_KNOWN });
            });
        });
        return () => {
            cancelSchedule();
            controller.abort();
        };
    }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- `key` names every lookup input
    return activeResult(binding, state, key);
}

function activeResult(binding: ServerCredentialAccountScopeBinding | null | undefined,
    state: Readonly<{ key: string; result: SessionRetainedCopyLookupResultV1 }> | null,
    key: string): SessionRetainedCopyLookupResultV1 {
    return binding?.isCurrent() && state?.key === key ? state.result : NOT_KNOWN;
}
