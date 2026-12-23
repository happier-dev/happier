import { describe, expect, it } from 'vitest';
import type { ManagedServiceNativeLogReadV1, ManagedServiceNativeLogResultV1, ManagedServiceNativeLogWatchV1 } from '@happier-dev/plugin-sdk/managed-services';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createDaemonHostResourceRead } from '@/rpc/handlers/daemonHostResourceRead';
import { createStablePluginUiResourceWatchOwner } from '@/plugins/runtime/invocation/services/uiResourceWatch';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { createCliMachineResourceActionDeps } from './machineResources';

describe('machineServiceLogsRead watch retirement classification', () => {
    const target = { serverId: 'home', machineId: 'machine' };
    const instance = { adapter: { pluginId: 'example.native', localId: 'compose' }, nativeResourceId: 'engine/project/web' };

    function createExecutor(overrides?: Parameters<typeof createCliActionExecutorHarness>[0]) {
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        return createCliActionExecutorHarness({
            token,
            credentials: { token, encryption: null },
            mode: 'plain',
            ctx: null,
            sessionId: 'cli-global',
            serverId: target.serverId,
            serverHttpBaseUrl: 'https://home.example.test',
            isCredentialCurrent: async () => true,
            machineActionDirectTargetTransport: {
                machineId: target.machineId,
                invoke: async () => { throw new Error('Local logs must not re-enter RPC'); },
            },
            ...overrides,
        });
    }

    function createLogsStub() {
        let emitLive: ((result: ManagedServiceNativeLogResultV1) => void) | undefined;
        async function handleRequest(
            request: ManagedServiceNativeLogReadV1 | ManagedServiceNativeLogWatchV1,
        ): Promise<ManagedServiceNativeLogResultV1 | Readonly<{ dispose(): Promise<void> }>> {
            if (request.kind === 'watch') {
                emitLive = request.emit;
                return { async dispose() {} };
            }
            return {
                kind: 'page' as const,
                page: { sourceRevision: 'rev-1', text: 'initial line\n', nextCursor: null, truncated: false },
            };
        }
        async function logs(_instance: typeof instance, request: ManagedServiceNativeLogReadV1): Promise<ManagedServiceNativeLogResultV1>;
        async function logs(_instance: typeof instance, request: ManagedServiceNativeLogWatchV1): Promise<Readonly<{ dispose(): Promise<void> }>>;
        async function logs(_instance: typeof instance, request: ManagedServiceNativeLogReadV1 | ManagedServiceNativeLogWatchV1) {
            return handleRequest(request);
        }
        async function projectLogs(request: ManagedServiceNativeLogReadV1): Promise<ManagedServiceNativeLogResultV1>;
        async function projectLogs(request: ManagedServiceNativeLogWatchV1): Promise<Readonly<{ dispose(): Promise<void> }>>;
        async function projectLogs(request: ManagedServiceNativeLogReadV1 | ManagedServiceNativeLogWatchV1) {
            return handleRequest(request);
        }
        return { logs, projectLogs, emit: (result: ManagedServiceNativeLogResultV1) => emitLive?.(result) };
    }

    it('classifies RPC transport cancellation as transport unavailability rather than expired_resource', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({
            controller: pluginReloadController,
            runtimeOptions: { pluginIds: [] },
        });
        const owner = fixture.registry.projectManagedServices;
        const watches = createStablePluginUiResourceWatchOwner({
            isPluginConsumerCurrent: () => false,
            readPluginOccurrenceId: () => null,
        });
        const stub = createLogsStub();
        const cancelInstance = { ...instance, nativeResourceId: 'engine/project/web-cancel' };
        let service: Awaited<ReturnType<typeof owner.superviseMachine>> | undefined;
        try {
            service = await owner.superviseMachine({
                ...target,
                watch: { v: 1, watchId: 'compose-watch-cancel', name: 'Compose web', ...cancelInstance, lifecyclePurpose: 'deployment' },
                isCurrent: () => true,
                releaseObservation: async () => {},
                lifecycle: {
                    async inspect() { return { phase: 'running', readiness: 'not_reported', endpoint: null }; },
                    async stop() { return { status: 'stopped' }; },
                    logs: stub.logs,
                },
            });
            const { executor } = createExecutor();
            const hostRead = createDaemonHostResourceRead({
                readAccountId: () => 'owner',
                resolveActionExecutor: async () => executor,
            });
            const reference = {
                hostRead: 'machines.services.logs' as const,
                input: { ...target, serviceId: service.serviceId },
                expectedGeneration: service.instanceId,
                sourceRevision: 'rev-1',
            };
            const localContext = {
                surface: 'cli' as const,
                authority: 'present_user' as const,
                serverId: target.serverId,
                runtimeAccountId: 'owner',
                machineAdmission: {
                    actorAccountId: 'owner',
                    custodianAccountId: 'owner',
                    machineId: target.machineId,
                    installationId: 'installation',
                    role: 'manage' as const,
                    encryptionMode: 'plain' as const,
                },
                verifyMachineAdmissionCurrent: async () => true,
            };
            const rpcController = new AbortController();
            const rpcContext: RpcHandlerContext = {
                signal: rpcController.signal,
                localActionContext: localContext,
                machineAdmission: localContext.machineAdmission,
            };
            await watches.openHost({
                accountId: 'owner',
                subscriptionId: 'logs-transport-cancel',
                resource: reference,
                bind: (signal, emit, end) => hostRead.observeAdmitted(reference, target.machineId, rpcContext, signal, emit, end),
            });
            rpcController.abort();
            expect(await watches.next({ hostAccountId: 'owner', subscriptionId: 'logs-transport-cancel', resource: reference })).toMatchObject({
                status: 'event',
                event: {
                    kind: 'error',
                    code: 'unavailable',
                    diagnostics: ['service_transport_unavailable'],
                },
            });
        } finally {
            watches.retire();
            await service?.dispose();
            await fixture.dispose();
        }
    });

    it('keeps genuine requester and environment read-authority withdrawal fail-closed as expired_resource', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({
            controller: pluginReloadController,
            runtimeOptions: { pluginIds: [] },
        });
        const owner = fixture.registry.projectManagedServices;
        const watches = createStablePluginUiResourceWatchOwner({
            isPluginConsumerCurrent: () => false,
            readPluginOccurrenceId: () => null,
        });
        const stub = createLogsStub();
        let notifyEnvAccessChange: ((event: { kind: 'retired' } | { kind: 'reset' } | { kind: 'changed'; environmentIds: readonly string[] }) => void) | undefined;
        const envInstance = { ...instance, nativeResourceId: 'engine/project/web-env' };
        let service: Awaited<ReturnType<typeof owner.superviseProject>> | undefined;
        try {
            service = await owner.superviseProject({
                kind: 'environment',
                ...target,
                environmentId: 'env-prod',
                environmentInstanceId: 'env-prod-machine',
                deploymentId: 'dep-1',
                composeService: 'web',
                serviceId: 'env-prod-machine/web',
                specIdentity: 'dep-1',
                nativeInstances: [envInstance],
                isCurrent: () => true,
                releaseObservation: async () => {},
                release: {
                    environmentId: 'env-prod',
                    environmentInstanceId: 'env-prod-machine',
                    deploymentId: 'dep-1',
                    machineId: target.machineId,
                    installationId: 'installation',
                    rootPath: fixture.happyHomeDir,
                    manifestFingerprint: 'fp-1',
                    assertCurrent: async () => {},
                    commit: async () => {},
                    abort: async () => {},
                },
                nativeEffects: { keys: [] },
                processSpec: {
                    mode: {
                        kind: 'native',
                        observationOnly: true,
                        builtinLifecycle: {
                            async inspect() { return { phase: 'running', readiness: 'not_reported', endpoint: null }; },
                            async stop() { return { status: 'stopped' }; },
                            logs: stub.projectLogs,
                        },
                    },
                },
            });
            const baseHarness = createExecutor();
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
            const resourceDeps = createCliMachineResourceActionDeps(
                {
                    credentials: { token, encryption: null },
                    isCredentialCurrent: async () => true,
                    token,
                    serverIdentityId: target.serverId,
                    serverHttpBaseUrl: 'https://home.example.test',
                    machineActionDirectTargetTransport: {
                        machineId: target.machineId,
                        invoke: async () => { throw new Error('Local logs must not re-enter RPC'); },
                    },
                },
                {
                    projectHomeAdmission: async () => null,
                    callMachineAction: async () => { throw new Error('Local logs must not re-enter RPC'); },
                    assertProjectRequesterCurrent: async () => {},
                    assertProjectRequesterCustodyCurrent: async () => {},
                    projectAccountAdmission: async () => null,
                    withProjectHome: fn => fn(),
                    projectHomeId: target.serverId,
                    resolveServerRequestHeaders: () => null,
                    readEnvironmentAccess: async () => ({
                        ok: true as const,
                        items: [{ environmentId: 'env-prod', deploy: false }],
                    }),
                    observeEnvironmentAccessChanges: async (_input, _context, listener) => {
                        notifyEnvAccessChange = listener;
                        return { async dispose() {} };
                    },
                    executionRunActionFailure: (code, message) => ({ ok: false as const, errorCode: code, error: message ?? code }),
                },
            );
            const executor = createActionExecutor({
                ...baseHarness.deps,
                machineServiceScope: resourceDeps.machineServiceScope,
                machineServiceLogsRead: resourceDeps.machineServiceLogsRead,
            });
            const hostRead = createDaemonHostResourceRead({
                readAccountId: () => 'owner',
                resolveActionExecutor: async () => executor,
            });
            const reference = {
                hostRead: 'machines.services.logs' as const,
                input: { ...target, serviceId: service.serviceId },
                expectedGeneration: service.instanceId,
                sourceRevision: 'rev-1',
            };
            const localContext = {
                surface: 'cli' as const,
                authority: 'present_user' as const,
                serverId: target.serverId,
                runtimeAccountId: 'owner',
                machineAdmission: {
                    actorAccountId: 'owner',
                    custodianAccountId: 'owner',
                    machineId: target.machineId,
                    installationId: 'installation',
                    role: 'manage' as const,
                    encryptionMode: 'plain' as const,
                },
                verifyMachineAdmissionCurrent: async () => true,
            };
            const rpcContext: RpcHandlerContext = {
                signal: new AbortController().signal,
                localActionContext: localContext,
                machineAdmission: localContext.machineAdmission,
            };
            // Case A: Environment read-authority revoked -> expired_resource (fail-closed)
            await watches.openHost({
                accountId: 'owner',
                subscriptionId: 'logs-env-revoked',
                resource: reference,
                bind: (signal, emit, end) => hostRead.observeAdmitted(reference, target.machineId, rpcContext, signal, emit, end),
            });
            expect(notifyEnvAccessChange).toBeDefined();
            notifyEnvAccessChange!({ kind: 'changed', environmentIds: ['env-prod'] });
            expect(await watches.next({ hostAccountId: 'owner', subscriptionId: 'logs-env-revoked', resource: reference })).toMatchObject({
                status: 'event',
                event: { kind: 'error', code: 'expired_resource' },
            });

            // Case B: Host-account access loss via retireHostAccount -> expired_resource (fail-closed)
            await watches.openHost({
                accountId: 'owner',
                subscriptionId: 'logs-account-revoked',
                resource: reference,
                bind: (signal, emit, end) => hostRead.observeAdmitted(reference, target.machineId, rpcContext, signal, emit, end),
            });
            await watches.retireHostAccount('owner');
            expect(await watches.next({ hostAccountId: 'owner', subscriptionId: 'logs-account-revoked', resource: reference })).toMatchObject({
                status: 'event',
                event: { kind: 'error', code: 'expired_resource' },
            });
        } finally {
            watches.retire();
            await service?.dispose();
            await fixture.dispose();
        }
    });

    it('classifies native service handle retirement during daemon shutdown as transport unavailability rather than expired_resource', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({
            controller: pluginReloadController,
            runtimeOptions: { pluginIds: [] },
        });
        const owner = fixture.registry.projectManagedServices;
        const watches = createStablePluginUiResourceWatchOwner({
            isPluginConsumerCurrent: () => false,
            readPluginOccurrenceId: () => null,
        });
        const stub = createLogsStub();
        const shutdownInstance = { ...instance, nativeResourceId: 'engine/project/web-shutdown' };
        try {
            const service = await owner.superviseMachine({
                ...target,
                watch: { v: 1, watchId: 'compose-watch', name: 'Compose web', ...shutdownInstance, lifecyclePurpose: 'deployment' },
                isCurrent: () => true,
                releaseObservation: async () => {},
                lifecycle: {
                    async inspect() { return { phase: 'running', readiness: 'not_reported', endpoint: null }; },
                    async stop() { return { status: 'stopped' }; },
                    logs: stub.logs,
                },
            });
            const { executor } = createExecutor();
            const hostRead = createDaemonHostResourceRead({
                readAccountId: () => 'owner',
                resolveActionExecutor: async () => executor,
            });
            const reference = {
                hostRead: 'machines.services.logs' as const,
                input: { ...target, serviceId: service.serviceId },
                expectedGeneration: service.instanceId,
                sourceRevision: 'rev-1',
            };
            const localContext = {
                surface: 'cli' as const,
                authority: 'present_user' as const,
                serverId: target.serverId,
                runtimeAccountId: 'owner',
                machineAdmission: {
                    actorAccountId: 'owner',
                    custodianAccountId: 'owner',
                    machineId: target.machineId,
                    installationId: 'installation',
                    role: 'manage' as const,
                    encryptionMode: 'plain' as const,
                },
                verifyMachineAdmissionCurrent: async () => true,
            };
            const rpcContext: RpcHandlerContext = {
                signal: new AbortController().signal,
                localActionContext: localContext,
                machineAdmission: localContext.machineAdmission,
            };
            const events: unknown[] = [];
            let opened!: () => void;
            const ready = new Promise<void>(resolve => { opened = resolve; });
            const followLifetime = new AbortController();
            const following = watches.followHost({
                accountId: 'owner',
                subscriptionId: 'logs-restart',
                resource: reference,
                signal: followLifetime.signal,
                bind: (signal, emit, end) => hostRead.observeAdmitted(reference, target.machineId, rpcContext, signal, emit, end),
                async onOpen() { opened(); },
                async onEvent(event) { events.push(event); },
            });
            await ready;
            // Simulate daemon shutdown order: projectManagedServices retires retained handles before uiResourceWatches.retire().
            await owner.retireProjectServices();
            watches.retire();
            await following;
            expect(events).toEqual([
                expect.objectContaining({
                    kind: 'error',
                    code: 'unavailable',
                    diagnostics: ['service_transport_unavailable'],
                }),
            ]);
        } finally {
            watches.retire();
            await fixture.dispose();
        }
    });
});
