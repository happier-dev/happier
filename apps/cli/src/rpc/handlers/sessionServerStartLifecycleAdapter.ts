import type { SessionLifecycleActionHandler } from '@/session/actions/lifecycle/sessionLifecycleTypes';
import type { SessionSpawnDirectTargetTransport } from '@/session/actions/createCliActionDeps';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import type { SpawnSessionNonceResolver } from '@/session/services/awaitSpawnedSessionId';
import type { DirectSpawnedSessionTransport } from '@/session/services/createSpawnedSession';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { MachineWorkspaceSyncRpcService } from '@/api/machine/rpcHandlers.workspaceSync';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import type { MultiProviderPoolLaunchPort } from '@/session/creation/admitMultiProviderPoolLaunchRoute';
import { SPAWN_SESSION_ERROR_CODES, projectDaemonSpawnUnavailable } from '@/session/shared/spawnSessionContract';
import { logger } from '@/ui/logger';

export type MachineSessionServerStartSpawnLifecycleTransportOptions = Readonly<{
    spawnLifecycleHandler: SessionLifecycleActionHandler;
    resolveSpawnSessionByNonce?: SpawnSessionNonceResolver;
    preparePoolRequester?: MultiProviderPoolLaunchPort['prepareRequester'];
}>;

export type MachineSessionDirectTargetTransportOptions = Readonly<{
    machineId: string;
    readMachineMetadataSnapshot?: SessionSpawnDirectTargetTransport['readMachineMetadataSnapshot'];
    multiProviderPoolLaunch?: MultiProviderPoolLaunchPort;
    spawnLifecycleHandler: SessionLifecycleActionHandler;
    resolveSpawnSessionByNonce?: SpawnSessionNonceResolver;
    /** Receiving Action custody; never reconstructed from the preparation request. */
    requesterContext?: RpcHandlerContext;
    readRequesterWorkspaceScope?: MachineWorkspaceSyncRpcService['readRequesterWorkspaceScope'];
}>;

function hasCommittedSessionIdentity(result: unknown): boolean {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
    const candidate = result as Readonly<{ type?: unknown; sessionId?: unknown }>;
    return candidate.type === 'success'
        && typeof candidate.sessionId === 'string'
        && candidate.sessionId.trim().length > 0;
}

/**
 * The server-origin receiver replaces only the exact-machine transport. The
 * canonical Session lifecycle handler remains the sole create-or-rejoin owner.
 */
export function createMachineSessionServerStartSpawnLifecycleTransport(
    options: MachineSessionServerStartSpawnLifecycleTransportOptions,
): DirectSpawnedSessionTransport {
    return {
        spawn: async (request, spawnOptions) => {
            spawnOptions?.signal?.throwIfAborted();
            const pool = spawnOptions?.multiProviderPoolLaunchAdmission;
            const custody = pool && !spawnOptions?.requesterSessionBootstrap
                ? await options.preparePoolRequester?.(pool.account.requesterAccountId, spawnOptions?.signal)
                : undefined;
            if (pool && !(spawnOptions?.requesterSessionBootstrap || custody)) {
                return projectDaemonSpawnUnavailable('requester_session_custody_unavailable', 'Requester Session credentials unavailable');
            }
            let transferred = false;
            try {
                const result = await options.spawnLifecycleHandler(request, custody
                    ? { ...spawnOptions, requesterSessionBootstrap: custody.admitted } : spawnOptions);
                const committed = hasCommittedSessionIdentity(result);
                transferred = committed || Boolean(result && typeof result === 'object' && Reflect.get(result, 'type') === 'pending');
                // Cancellation before commitment remains authoritative. A
                // committed Session keeps its identity and settles input below it.
                // The launch owner's own answer to a Stop passes through.
                if (!committed && !(result && typeof result === 'object'
                    && Reflect.get(result, 'errorCode') === SPAWN_SESSION_ERROR_CODES.CANCELLED)) spawnOptions?.signal?.throwIfAborted();
                return result;
            } finally {
                if (!transferred) await custody?.cleanupOnFailure().catch(() =>
                    logger.debug('[DAEMON] Failed to release uncommitted pool launch requester custody'));
            }
        },
        resolveSpawnSessionByNonce: async (spawnNonce, resolveOptions) => {
            resolveOptions?.signal?.throwIfAborted();
            const result = options.resolveSpawnSessionByNonce
                ? await options.resolveSpawnSessionByNonce(spawnNonce, resolveOptions?.timeoutMs)
                : { status: 'unsupported' as const };
            resolveOptions?.signal?.throwIfAborted();
            return result;
        },
    };
}

/**
 * The exact-daemon transport is shared by the server-origin receiver and
 * host-stamped local Action ingress. It replaces only the transport beneath
 * the canonical Session Action owner; target normalization and lifecycle
 * authority remain there.
 */
export function createMachineSessionDirectTargetTransport(
    options: MachineSessionDirectTargetTransportOptions,
): SessionSpawnDirectTargetTransport {
    return {
        machineId: options.machineId,
        ...(options.multiProviderPoolLaunch ? { admitMultiProviderPoolLaunchRoute: options.multiProviderPoolLaunch.admitRoute } : {}),
        ...(options.readMachineMetadataSnapshot ? { readMachineMetadataSnapshot: options.readMachineMetadataSnapshot } : {}),
        prepare: createMachineSessionTargetPreparation(options),
        spawnedSession: createMachineSessionServerStartSpawnLifecycleTransport({
            spawnLifecycleHandler: options.spawnLifecycleHandler,
            ...(options.multiProviderPoolLaunch ? { preparePoolRequester: options.multiProviderPoolLaunch.prepareRequester } : {}),
            ...(options.resolveSpawnSessionByNonce
                ? { resolveSpawnSessionByNonce: options.resolveSpawnSessionByNonce }
                : {}),
        }),
    };
}

/** The admitted receiving Action supplies native placement before predicting its cwd. */
export function createMachineSessionTargetPreparation(options: Pick<MachineSessionDirectTargetTransportOptions,
    'requesterContext' | 'readRequesterWorkspaceScope' | 'readMachineMetadataSnapshot'>): SessionSpawnDirectTargetTransport['prepare'] {
    return async (request, prepareOptions) => {
        let managedWorkspaceRoot: string | undefined;
        if (request.directory.kind !== 'path' && options.requesterContext) {
            const scope = await options.readRequesterWorkspaceScope?.(options.requesterContext);
            if (!scope || scope.kind === 'unavailable') {
                const code = scope?.kind === 'unavailable' ? scope.reason : 'agent_isolation_unavailable';
                throw createRpcCallError({ error: code, errorCode: code });
            }
            managedWorkspaceRoot = scope.workspaceRoot ?? undefined;
        }
        return await prepareSessionCreationTarget({
            request,
            ...(managedWorkspaceRoot ? { managedWorkspaceRoot } : {}),
            ...(options.readMachineMetadataSnapshot ? { readMachineMetadataSnapshot: options.readMachineMetadataSnapshot } : {}),
            ...(prepareOptions?.signal ? { signal: prepareOptions.signal } : {}),
        });
    };
}
