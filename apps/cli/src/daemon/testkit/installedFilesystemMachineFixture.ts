import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import axios from 'axios';
import { onTestFinished, vi } from 'vitest';
import { ApiMachineClient, type ApiMachineClientLifecycleDependencies } from '@/api/apiMachine';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcRequest } from '@/api/rpc/types';
import { createProjectSessionRuntimeFixture } from './projectSessionRuntimeFixture';
import { MachineInstallationProofV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';

/** Real installed Machine receiver; only authenticated Home HTTP is substituted.
 * No saved exact Home descriptor is needed when the connection holds its Home. */
type ConnectMachineArguments = [ConstructorParameters<typeof ApiMachineClient>[1], undefined, ApiMachineClientLifecycleDependencies];

export async function createInstalledFilesystemMachineFixture(options: Readonly<{
    registerCleanup?: NonNullable<Parameters<typeof createProjectSessionRuntimeFixture>[0]>['registerCleanup'];
    accountSettings?: Readonly<Record<string, unknown>>;
    credentials?: NonNullable<Parameters<typeof createProjectSessionRuntimeFixture>[0]>['credentials'];
    accountId?: string;
    readAdditionalHttpResponse?: NonNullable<Parameters<typeof createProjectSessionRuntimeFixture>[0]>['readAdditionalHttpResponse'];
    machineEncryption?: Readonly<{ encryptionKey: Uint8Array; encryptionVariant: 'dataKey' }>;
    metadata?: ConstructorParameters<typeof ApiMachineClient>[1]['metadata'];
    registerSessions?: boolean;
    boundSessionId?: string;
    directTransferExport?: Parameters<ApiMachineClient['setRPCHandlers']>[0]['directTransferExport'];
    agentIsolation?: ApiMachineClientLifecycleDependencies['agentIsolation'];
    managedActivity?: ApiMachineClientLifecycleDependencies['managedActivity'];
    readWorkspaceSync?: () => ApiMachineClientLifecycleDependencies['workspaceSync'];
    createProjectFiniteRuntime?: ApiMachineClientLifecycleDependencies['createProjectFiniteRuntime'];
    /** Connect through another owner than the bare client, for example the daemon's own Machine client factory. */
    connectMachine?: (...args: ConnectMachineArguments) => Promise<ApiMachineClient>;
    machineRow?: Partial<ConstructorParameters<typeof ApiMachineClient>[1]>;
}> = {}) {
    const accountId = options.accountId ?? 'requester';
    const homeServerIdentityId = 'srv_filesystem_held_owner';
    const f = await createProjectSessionRuntimeFixture({ serverId: 'filesystem-profile',
        ...(options.registerCleanup ? { registerCleanup: options.registerCleanup } : {}),
        homeServerIdentityId, serverUrl: 'https://session-home.test',
        ...(options.credentials ? { credentials: options.credentials } : {}),
        accountId,
        ...(options.readAdditionalHttpResponse ? { readAdditionalHttpResponse: options.readAdditionalHttpResponse } : {}),
        ...(options.boundSessionId ? { boundSessionId: options.boundSessionId } : {}),
        ...(options.accountSettings ? { accountSettings: options.accountSettings } : {}) });
    let heldHome: string | null = homeServerIdentityId;
    let homeChecks = 0;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        if (!String(url).endsWith('/v1/machines/machine/admission/verify') || !body || typeof body !== 'object'
            || !('context' in body) || !('proof' in body) || !('method' in body)) throw new Error('Unexpected Home admission request');
        const context = SocketRpcMachineAdmissionContextV1Schema.parse(body.context);
        const proof = MachineInstallationProofV1Schema.parse(body.proof);
        const ok = context.custodianAccountId === accountId && verifyMachineInstallationProof({ publicKey: readInstallationMlDsa65PublicKey(f.installation), proof,
            payload: { version: 1, accountId, machineId: 'machine', installationId: f.installation.installationId,
                rpcAdmission: { context, method: String(body.method) } } });
        homeChecks++;
        return { status: ok && f.isHomeCurrent() ? 200 : 403,
            data: ok && f.isHomeCurrent() ? { v: 1, ok: true } : { error: 'access_denied' } };
    });
    const connect = options.connectMachine ?? (async (...args: ConnectMachineArguments) =>
        new ApiMachineClient(f.bootstrap.credentials.token, ...args));
    const machine = await connect({ id: 'machine',
        ...(options.machineEncryption ? { encryptionMode: 'e2ee' as const, ...options.machineEncryption } : { encryptionMode: 'plain' as const }),
        metadata: options.metadata ?? null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, ...options.machineRow } as ConstructorParameters<typeof ApiMachineClient>[1], undefined,
        { resolveCurrentServerIdentityId: () => heldHome,
            get workspaceSync() { return options.readWorkspaceSync?.(); },
            ...(options.createProjectFiniteRuntime ? { createProjectFiniteRuntime: options.createProjectFiniteRuntime } : {}),
            ...(options.agentIsolation ? { agentIsolation: options.agentIsolation } : {}),
            ...(options.managedActivity ? { managedActivity: options.managedActivity } : {}) });
    (options.registerCleanup ?? onTestFinished)(() => machine.shutdown());
    const registration = machine.setRPCHandlers({ spawnSession: async () => { throw new Error('No Session spawn expected'); },
        stopSession: async () => true, requestShutdown() {},
        ...(options.directTransferExport ? { directTransferExport: options.directTransferExport } : {}) });
    // Network transport entry: retain actual authorization and its constructed
    // currentness callback rather than calling filesystem handlers directly.
    const manager: unknown = Reflect.get(machine, 'rpcHandlerManager');
    if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed Machine RPC receiver');
    if (options.registerSessions) {
        const { registerMachineSessionRpcHandlers } = await import('@/api/machine/rpcHandlers.sessions');
        registerMachineSessionRpcHandlers({ rpcHandlerManager: manager, ...registration.sessionsRoleFamily });
    }
    return { ...f, machine, rpcHandlerManager: manager, machineId: 'machine', homeServerIdentityId,
        serverId: 'filesystem-profile', serverHttpBaseUrl: 'https://session-home.test',
        admissionChecks: () => homeChecks,
        setHeldHome: (home: string | null) => { heldHome = home; },
        receive: (request: RpcRequest) => manager.handleRequest(request),
        invoke: (method: string, params: unknown, ingress: Readonly<{
            actorAccountId?: string; callerAuthority?: RpcRequest['callerAuthority']; role?: 'use' | 'manage';
            sessionActionOrigin?: RpcRequest['sessionActionOrigin']; callerInputAuthorization?: RpcRequest['callerInputAuthorization'];
        }> = {}) => manager.handleRequest({ method: `machine:${method}`, params,
            callerAuthority: ingress.callerAuthority ?? 'present_user',
            ...(ingress.sessionActionOrigin ? { sessionActionOrigin: ingress.sessionActionOrigin } : {}),
            ...(ingress.callerInputAuthorization ? { callerInputAuthorization: ingress.callerInputAuthorization } : {}),
            machineAdmission: { actorAccountId: ingress.actorAccountId ?? accountId, custodianAccountId: accountId,
                machineId: 'machine', installationId: f.installation.installationId, role: ingress.role ?? 'manage', encryptionMode: options.machineEncryption ? 'e2ee' : 'plain' } }),
    };
}
