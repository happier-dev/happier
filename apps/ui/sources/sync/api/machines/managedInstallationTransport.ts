import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { uiRequestOrigin } from '@/sync/http/requestOrigin';
import { dispatchDemoRpc } from '@/sync/runtime/demoDispatchSlots';
import { callSocketRpc } from '@happier-dev/sync-client';
import type { ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import { ManagedInstallationResponseV1Schema, type ManagedInstallationResponseV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createEphemeralServerSocketClient } from '@/sync/runtime/orchestration/serverScopedRpc/createEphemeralServerSocketClient';
import { createScopedSocketConnectParams } from '@/sync/runtime/orchestration/serverScopedRpc/createScopedSocketConnectParams';
import { resolveServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import { DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { parseCapabilitiesInvokeResponse, type CapabilitiesInvokeRequest, type CapabilitiesInvokeResponse } from '@/sync/api/capabilities/capabilitiesProtocol';
import { homeTransportFields } from '@/sync/runtime/homeCarrier';

/** Transient exact installer purpose over the captured Account socket. No controller key or Machine grant is acquired. */
export async function invokeManagedInstallationResponse(params: Readonly<{
    account: LazyActionAccountContext; input: ManagedInstallationResponseV1; signal?: AbortSignal;
}>): Promise<CapabilitiesInvokeResponse> {
    const { account } = params;
    const input = ManagedInstallationResponseV1Schema.parse(params.input);
    const controller = input.controller;
    const local = dispatchDemoRpc<CapabilitiesInvokeResponse>({
        target: { kind: 'machine', id: controller?.machineId ?? '' }, method: RPC_METHODS.CAPABILITIES_INVOKE,
        payload: { id: 'tool.systemTasks', method: 'respond', params: input }, signal: params.signal,
    });
    if (local) return local;
    account.assertCurrent();
    if (!controller || account.credentialAuthorityKind !== 'account' || !account.credentials || account.serverIdentityId !== input.homeId) {
        return { ok: false, error: { code: 'permission_denied', message: 'Managed installation purpose is unavailable' } };
    }
    const { credentials, assertCurrent, resolveHomeTarget } = account;
    return withActionAccountRequestSignal(account, params.signal, signal => withAccountInstallationCapability({
        credentials, assertCurrent, resolveHomeTarget, homeId: input.homeId, machineId: controller.machineId, signal,
    }, async invoke => await invoke({ id: 'tool.systemTasks', method: 'respond', params: input }) ?? { ok: false,
        error: { code: 'managed_response_invalid', message: 'Managed installation response is unavailable' } }));
}

/** The captured Account socket carries an exact-purpose capability without a Machine content key. */
export async function withAccountInstallationCapability<T>(input: Readonly<{
    credentials: AuthCredentials;
    assertCurrent: () => void;
    resolveHomeTarget: () => Promise<ResolvedHomeTarget>;
    homeId: string;
    machineId: string;
    signal?: AbortSignal;
}>, use: (invoke: (request: CapabilitiesInvokeRequest) => Promise<CapabilitiesInvokeResponse | null>) => Promise<T>): Promise<T> {
    const { credentials, assertCurrent, signal } = input;
    assertCurrent();
    signal?.throwIfAborted();
    const home = await input.resolveHomeTarget();
    assertCurrent();
    const transport = await resolveServerScopedTransport({ credentials, signal,
        profile: { serverUrl: home.canonicalAuthUrl, ...(home.descriptor ? { homeConnectionDescriptor: home.descriptor } : {}) } });
    let transferred = false;
    try {
        const socket = await createEphemeralServerSocketClient({ ...createScopedSocketConnectParams({
            targetServerId: input.homeId, targetServerUrl: transport.canonicalServerUrl,
            carrier: transport.carrier, ...homeTransportFields(transport),
            token: credentials.token, timeoutMs: DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS,
        }, () => { transferred = true; return transport.release; }), signal });
        try {
            return await use(async request => {
                assertCurrent();
                const raw = await callSocketRpc<unknown>({ origin: uiRequestOrigin(), randomBytes: getRandomBytes, socket,
                    target: { kind: 'machine', id: input.machineId }, method: RPC_METHODS.CAPABILITIES_INVOKE,
                    params: request, content: { mode: 'plain' }, timeoutMs: null, signal, onIssued: assertCurrent });
                assertCurrent();
                return parseCapabilitiesInvokeResponse(raw);
            });
        } finally { socket.disconnect(); }
    } finally { if (!transferred) await releaseCompletedServerRequest(transport); }
}
