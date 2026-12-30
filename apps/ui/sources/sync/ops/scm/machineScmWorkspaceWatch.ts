import { isRpcMethodNotFoundResult, RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { isMachineTransferReachabilityFailureCodeV1, readMachineRequestReachabilityFailureCodeV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { ScmWorkspaceWatchResponseSchema, type ScmWorkspaceWatchRequest, type ScmWorkspaceWatchResponse,
    type ScmWorkspaceWatchUnavailable } from '@happier-dev/protocol/scm';

import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { readMachineDaemonRpcFailureEnvelope } from '@/sync/domains/machines/machineDaemonRpcErrors';
import { resolveMachineReachability, subscribeMachineRequestReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { subscribeMachineUpdates } from '@/sync/store/domains/machines';
import { captureMachineWatchAccount, subscribeMachineWatchRecovery } from './subscribeMachineWatchRecovery';

export type MachineScmWorkspaceWatch = Readonly<{ dispose(): void }>;

/** Presentation owns demand; the daemon owns native observation and revision facts. */
export function watchMachineScmWorkspaceChanges(machineId: string, options: Readonly<{
    serverId: string;
    directory: string;
    workspace?: ScmWorkspaceWatchRequest['workspace'];
    onChange(): void;
    onReady?(): void;
    onUnavailable(reason: ScmWorkspaceWatchUnavailable): void;
}>): MachineScmWorkspaceWatch {
    const controller = new AbortController();
    let disposed = false;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        controller.abort();
    };
    const unavailable = (reason: ScmWorkspaceWatchUnavailable) => {
        if (disposed) return;
        dispose();
        options.onUnavailable(reason);
    };
    async function request(input: ScmWorkspaceWatchRequest): Promise<ScmWorkspaceWatchResponse> {
        try {
            const raw = await machineRpcWithServerScope<unknown, ScmWorkspaceWatchRequest>({ machineId, serverId: options.serverId,
                method: RPC_METHODS.SCM_WORKSPACE_WATCH, payload: options.workspace ? { ...input, workspace: options.workspace } : input,
                signal: controller.signal, operationTimeoutMs: null });
            if (isRpcMethodNotFoundResult(raw)) return { status: 'unavailable', reason: {
                code: RPC_ERROR_CODES.METHOD_NOT_FOUND, message: 'Workspace watching is unavailable on this Machine' } };
            const parsed = ScmWorkspaceWatchResponseSchema.safeParse(raw);
            return parsed.success ? parsed.data : { status: 'unavailable', reason: {
                code: 'invalid_response', message: 'Invalid workspace watch response' } };
        } catch (error) {
            const failure = readMachineDaemonRpcFailureEnvelope(error);
            return { status: 'unavailable', reason: {
                code: readMachineRequestReachabilityFailureCodeV1(error) ?? readRpcErrorCode(error) ?? (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                    ? error.code : 'watch_request_failed'),
                message: error instanceof Error ? error.message : 'Workspace watch request failed',
                ...(failure?.failureCause === undefined ? {} : { failureCause: failure.failureCause }),
                ...(failure?.requestId === undefined ? {} : { requestId: failure.requestId }),
                ...(failure?.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }),
            } };
        }
    }
    // Retaining this parked request prevents a native detach/re-attach gap while
    // changed revision replies are consumed and the next read is armed.
    void request({ directory: options.directory, observationOnly: true }).then(result => {
        if (disposed) return;
        unavailable(result.status === 'unavailable' ? result.reason : {
            code: result.status === 'cancelled' ? 'cancelled' : 'invalid_response', message: 'Workspace observation ended' });
    });
    const pump = async () => {
        let sinceRevision: number | undefined;
        while (!disposed) {
            const result = await request({ directory: options.directory, ...(sinceRevision === undefined ? {} : { sinceRevision }) });
            if (disposed) return;
            if (result.status === 'unavailable') { unavailable(result.reason); return; }
            if (result.status === 'cancelled') { unavailable({ code: 'cancelled', message: 'Workspace watch cancelled' }); return; }
            const previous = sinceRevision;
            sinceRevision = result.revision;
            try {
                if (previous === undefined) options.onReady?.();
                if (result.status === 'changed' && result.revision !== previous) options.onChange();
            } catch {
                // The consuming sync owner owns callback errors and recovery.
                dispose();
            }
        }
    };
    void pump();
    return Object.freeze({ dispose });
}

/** Reports changes for as long as it is shown. After a lost connection it watches again and reports once, because a change may have been missed. */
export function followMachineScmWorkspaceChanges(machineId: string, options: Readonly<{
    serverId: string;
    directory: string;
    onChange(): void;
}>): () => void {
    const account = captureMachineWatchAccount(options.serverId);
    const readUnreachable = () => {
        const row = resolveServerScopedMachine(storage.getState(), options.serverId, machineId);
        return row !== null && row !== undefined && resolveMachineReachability(account?.scope, row) === 'unreachable';
    };
    let machineAway = readUnreachable();
    let reportedAway = machineAway;
    let watch: MachineScmWorkspaceWatch | undefined;
    /** Ready, or still being answered: nothing to open again. */
    let standing = false;
    const reportAway = () => {
        if (reportedAway) return;
        reportedAway = true;
        options.onChange();
    };
    const open = (missedChanges: boolean) => {
        if (machineAway || account?.isCurrent() === false) return;
        watch?.dispose();
        standing = true;
        watch = watchMachineScmWorkspaceChanges(machineId, { ...options,
            onReady: () => {
                const changed = missedChanges || reportedAway;
                reportedAway = false;
                if (changed) options.onChange();
            },
            onUnavailable: reason => {
                standing = false;
                if (readMachineRequestReachabilityFailureCodeV1(reason) || isMachineTransferReachabilityFailureCodeV1(reason.code)) {
                    reportAway();
                } else if (reportedAway) {
                    // The computer answered, only not with a watch: what was open can be read again.
                    reportedAway = false;
                    options.onChange();
                }
            } });
    };
    const updateReachability = () => {
        if (account?.isCurrent() === false) return;
        const nextAway = readUnreachable();
        if (nextAway === machineAway) return;
        machineAway = nextAway;
        if (!machineAway) { open(true); return; }
        watch?.dispose();
        standing = false;
        reportAway();
    };
    const stopRequests = account ? subscribeMachineRequestReachability(updateReachability, { scope: account.scope, machineId }) : undefined;
    const stopPresence = subscribeMachineUpdates((serverId, machineIds) => {
        if (machineIds.includes(machineId) && areServerProfileIdentifiersEquivalent(options.serverId, serverId)) updateReachability();
    });
    const stopRecovery = subscribeMachineWatchRecovery({ machineId, serverId: options.serverId,
        account, hasReadyWatch: () => standing }, () => { open(true); });
    open(false);
    return () => { stopRequests?.(); stopPresence(); stopRecovery(); watch?.dispose(); };
}
