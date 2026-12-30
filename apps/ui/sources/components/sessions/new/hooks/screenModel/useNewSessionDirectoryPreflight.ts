import * as React from 'react';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import {
    projectSessionCreationTargetPreparationFailureV1,
    projectSessionCreationTargetPreparationRpcFailureV1,
    SessionCreationTargetPreparationResultV1Schema,
    type SessionCreationTargetPreparationResultV1,
} from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';

import { presentSessionStartupFailureCause } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { scheduleNewSessionAfterFirstPaint } from './newSessionPostPaint';

type RpcFailure = NonNullable<ReturnType<typeof projectSessionCreationTargetPreparationRpcFailureV1>>;
type RpcLaunchFailure = Extract<RpcFailure, { launchError?: unknown }>;
type DirectoryFailureCode = Extract<SessionCreationTargetPreparationResultV1, { ok: false }>['code']
    | NonNullable<RpcLaunchFailure['launchError']>['code'] | 'unavailable';
export type NewSessionDirectoryPreflight = Readonly<{
    ready: boolean;
    code: DirectoryFailureCode | null;
    reason?: string;
}>;

const READY_PREFLIGHT: NewSessionDirectoryPreflight = Object.freeze({ ready: true, code: null });
const PENDING_PREFLIGHT: NewSessionDirectoryPreflight = Object.freeze({ ready: false, code: null });

function presentFailure(failure: RpcFailure | null, code?: DirectoryFailureCode): NewSessionDirectoryPreflight {
    const launchError = failure && 'launchError' in failure ? failure.launchError : undefined;
    const reason = launchError && presentSessionStartupFailureCause(launchError.code, undefined, launchError.failureCause);
    return { ready: false, code: code ?? launchError?.code ?? 'unavailable', ...(reason ? { reason } : {}) };
}

/** A finite read at the Agent's filesystem boundary, only for separated paths.
 * Folder edits cancel the previous read; there is no polling. */
export function useNewSessionDirectoryPreflight(input: Readonly<{
    machineId: string | null;
    binding: ServerCredentialAccountScopeBinding | null | undefined;
    enabled: boolean;
    requesterReady: boolean;
    path: string;
}>): NewSessionDirectoryPreflight {
    const { binding, machineId, path, enabled, requesterReady } = input;
    const key = JSON.stringify([binding?.scope, binding?.revision, machineId, path, enabled, requesterReady]);
    const bindingRef = React.useRef(binding);
    bindingRef.current = binding;
    const [state, setState] = React.useState<Readonly<{ key: string; result: NewSessionDirectoryPreflight }> | null>(null);
    React.useEffect(() => {
        const activeBinding = bindingRef.current;
        if (!enabled || !requesterReady || !machineId || !path || !activeBinding) return;
        const controller = new AbortController();
        const current = () => !controller.signal.aborted && activeBinding.isCurrent();
        const cancelSchedule = scheduleNewSessionAfterFirstPaint(() => {
            if (!current()) return;
            void machineRpcWithServerScope({ machineId, serverId: activeBinding.serverId, accountId: activeBinding.accountId,
                method: RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
                payload: { directory: { kind: 'path', path } }, signal: controller.signal, operationTimeoutMs: null,
            }).then(raw => {
                if (!current()) return;
                const result = SessionCreationTargetPreparationResultV1Schema.safeParse(raw);
                if (!result.success) {
                    setState({ key, result: presentFailure(projectSessionCreationTargetPreparationRpcFailureV1(raw)) });
                    return;
                }
                const prepared = result.data;
                setState({ key, result: prepared.ok ? READY_PREFLIGHT
                    : presentFailure(projectSessionCreationTargetPreparationFailureV1(prepared), prepared.code) });
            }, error => {
                if (current()) setState({ key, result: presentFailure(projectSessionCreationTargetPreparationRpcFailureV1(error)) });
            });
        });
        return () => {
            cancelSchedule();
            controller.abort();
        };
    }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- `key` names every input that changes the probe
    if (!enabled) return READY_PREFLIGHT;
    return binding?.isCurrent() && state?.key === key ? state.result : PENDING_PREFLIGHT;
}
