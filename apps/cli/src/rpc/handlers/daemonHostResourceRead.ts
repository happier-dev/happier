import { createHash } from 'node:crypto';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import type { Disposable } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ManagedServiceNativeLogResultV1Schema, type ManagedServiceNativeLogResultV1 } from '@happier-dev/protocol/local/services/nativeLogsV1';
import { MachineServicesListResultV1Schema, type MachineServicesListResultV1 } from '@happier-dev/protocol/actions/specs/machine/services';
import { DeploymentActionOutputSchemasV1, DeploymentHealthCurrentResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import { resolvePluginUiHostReadActionIdV1 } from '@happier-dev/protocol/plugins/ui/subscriptions';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { HostResourceWatchBinding, HostResourceWatchError, HostResourceWatchEmit } from '@/plugins/runtime/invocation/services/uiResourceWatch';
import type { RegisterActionSpecRpcHandlersParams } from './registerActionSpecRpcHandlers';
import { buildActionExecutorContextForRpc } from './_actionDispatchAdapter';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readRetainedVerifiedExternalActionRequester } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { isManagedControllerCodecRootV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createCoalescedAsyncPass } from '@/utils/async/createCoalescedAsyncPass';
import { logger } from '@/ui/logger';

type LogsReference = Extract<PluginUiHostReadReferenceV1, { hostRead: 'machines.services.logs' | 'machines.services.list' | 'deployments.logs' | 'deployments.health.edge' | 'database.connection' | 'telemetry.capture' | 'database.insightSource' }>;
type ReadObservation = Omit<NonNullable<NonNullable<ActionExecutorContext['machineServiceLogsResource']>['observation']>, 'emit'>
    & Readonly<{
        invalidate(digest: string): void;
        emit(result: ManagedServiceNativeLogResultV1 | MachineServicesListResultV1, delivery?: 'pages'): void | Promise<void>;
    }>;

/** Keep an Action's typed refusal inside its original invocation, including its carried native review. */
export function readDaemonHostResourceActionFailure(error: unknown): ActionExecuteFailure | null {
    if (!isPluginError(error)) return null;
    const failure = ActionExecuteFailureSchema.safeParse(error.cause);
    return failure.success && failure.data.errorCode === error.code ? failure.data : null;
}

export function createDaemonHostResourceActionFailure(result: ActionExecuteFailure): PluginError {
    return new PluginError({ code: result.errorCode, message: result.error }, { cause: result });
}

/** Host references borrow Action admission; this adapter owns no log source or policy. */
export function createDaemonHostResourceRead(input: Readonly<{
    resolveActionExecutor?: RegisterActionSpecRpcHandlersParams['resolveActionExecutor'];
    readAccountId?: () => string | null;
}>) {
    const current = async (context?: RpcHandlerContext) => {
        context?.signal.throwIfAborted();
    };
    const releaseAccountId = (context?: RpcHandlerContext): string => {
        // Disposal releases an existing slot, not log-read authority. Its
        // captured Home stamp remains an identity after current access retires.
        const actor = context?.machineAdmission?.actorAccountId;
        if (actor) return actor;
        const original = readRetainedVerifiedExternalActionRequester(context?.callerInputAuthorization);
        if (original) return original.authorization.binding.accountId;
        const own = context?.localActionContext ? input.readAccountId?.() : null;
        if (!own) throw new PluginError({ code: 'requester_credentials_unavailable' });
        return own;
    };
    const accountId = async (context?: RpcHandlerContext, reference?: LogsReference) => {
        const actionId = resolvePluginUiHostReadActionIdV1(reference?.hostRead ?? 'machines.services.logs');
        const refuse: (code: string) => never = (code) => {
            throw new PluginError({ code });
        };
        await current(context);
        const ownAccountId = input.readAccountId?.();
        const actorAccountId = context?.machineAdmission?.actorAccountId;
        // Generic Machine RPC is not the original logs invocation. In-process
        // host callers retain private context; remote callers need the existing
        // receiving-host requester projection, never a JSON origin assertion.
        if (context?.localActionContext && !context.callerInputAuthorization) {
            if (!ownAccountId || actorAccountId && actorAccountId !== ownAccountId)
                refuse('requester_credentials_unavailable');
            return ownAccountId;
        }
        const authorization = context?.callerInputAuthorization;
        const requester = readRequesterAccountActionContext(authorization);
        const original = readRetainedVerifiedExternalActionRequester(authorization);
        const admission = context?.machineAdmission;
        if (authorization && original && (requester || isManagedControllerCodecRootV1(authorization.binding))
            && context?.localActionContext?.externalActionExecutionAuthorization === authorization
            && authorization.binding.actionId === actionId
            && authorization.binding.target.kind === 'machine'
            && authorization.binding.target.machineId === authorization.binding.machineId
            && (!admission || authorization.binding.machineId === admission.machineId
                && authorization.binding.installationId === admission.installationId
                && authorization.binding.accountId === admission.actorAccountId
                && authorization.binding.custodianAccountId === admission.custodianAccountId)) {
            if (!await original.isCurrent() || (requester && !await requester.isCurrent())) refuse('expired_resource');
            return authorization.binding.accountId;
        }
        if (!authorization || authorization.binding.actionId !== actionId
            || authorization.binding.target.kind !== 'machine' || !admission
            || authorization.binding.target.machineId !== admission.machineId
            || authorization.binding.machineId !== admission.machineId
            || authorization.binding.installationId !== admission.installationId
            || authorization.binding.accountId !== actorAccountId
            || authorization.binding.custodianAccountId !== admission.custodianAccountId
            || !requester) {
            refuse('service_admission_unavailable');
        }
        if (!await requester.isCurrent()) refuse('expired_resource');
        if (!actorAccountId)
            refuse('requester_credentials_unavailable');
        // Original-Account custody may belong to an admitted foreign requester;
        // the daemon's own credential is only the same-process fallback above.
        return actorAccountId;
    };
    const readAdmitted = async (reference: LogsReference, machineId: string, context?: RpcHandlerContext,
        observation?: ReadObservation, homeOwnsEnvironmentWatch?: true) => {
        // Declared Resource references are unwrapped at RPC ingress.
        if (reference.hostRead === 'database.connection' || reference.hostRead === 'telemetry.capture' || reference.hostRead === 'database.insightSource')
            throw new PluginError({ code: 'plugin_resource_service_unavailable' });
        const actionId = resolvePluginUiHostReadActionIdV1(reference?.hostRead ?? 'machines.services.logs');
        const request = reference.input;
        getActionSpec(actionId).inputSchema.parse(request);
        // A compact platform log input names no Machine; an explicit selector must be the answering one.
        if (request.machineId !== undefined && request.machineId !== machineId) throw new PluginError({ code: 'machine_target_mismatch' });
        const resolver = input.resolveActionExecutor;
        const retained = context?.callerInputAuthorization?.requesterAccountExecutor;
        if (!retained && !resolver) throw new PluginError({ code: 'service_admission_unavailable' });
        const executor = retained ?? await resolver!({ actionId, method: actionId,
            isAlias: false, input: request, ...(context ? { ingress: context } : {}) });
        const result = await executor.execute(actionId, request, {
            ...buildActionExecutorContextForRpc({ ...context, actionId, serverId: request.serverId }),
            ...context?.localActionContext,
            ...(reference.hostRead === 'machines.services.logs' || reference.hostRead === 'deployments.logs' ? {
                machineServiceLogsResource: { expectedGeneration: reference.hostRead === 'deployments.logs' ? reference.sourceRevision : reference.expectedGeneration,
                    sourceRevision: reference.sourceRevision,
                    ...(observation ? { observation } : {}) },
            } : reference.hostRead === 'machines.services.list' ? { machineServicesListResource: {
                ...(observation ? { observation } : {}),
                ...(homeOwnsEnvironmentWatch ? { homeOwnsEnvironmentWatch } : {}),
            } } : {}),
        });
        await current(context);
        if (!result.ok) throw createDaemonHostResourceActionFailure(result);
        const deploymentLogs = reference.hostRead === 'deployments.logs' ? DeploymentActionOutputSchemasV1['deployments.logs.read'].parse(result.result) : null;
        if (deploymentLogs && !deploymentLogs.ok) throw new PluginError({ code: deploymentLogs.error });
        const edge = reference.hostRead === 'deployments.health.edge'
            ? DeploymentHealthCurrentResultV1Schema.parse(result.result) : null;
        if (edge && !edge.ok) throw new PluginError({ code: edge.error });
        const value = edge?.ok ? edge : deploymentLogs?.ok ? deploymentLogs.logs : reference.hostRead === 'machines.services.list'
            ? MachineServicesListResultV1Schema.parse(result.result)
            : ManagedServiceNativeLogResultV1Schema.parse(result.result);
        const bytes = Buffer.from(JSON.stringify(value), 'utf8');
        const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}` as const;
        return { value, bytes, digest };
    };
    return {
        accountId,
        releaseAccountId,
        current,
        async read(reference: LogsReference, machineId: string, context?: RpcHandlerContext) {
            await accountId(context, reference);
            return readAdmitted(reference, machineId, context);
        },
        async observeAdmitted(reference: LogsReference, machineId: string, context: RpcHandlerContext | undefined,
            signal: AbortSignal, emit: HostResourceWatchEmit, end: (error?: HostResourceWatchError) => void,
            carryInitialContent = false): Promise<HostResourceWatchBinding> {
            if (reference.hostRead === 'database.connection' || reference.hostRead === 'telemetry.capture' || reference.hostRead === 'database.insightSource')
                throw new PluginError({ code: 'plugin_resource_service_unavailable' });
            const authorization = context?.callerInputAuthorization;
            const requester = readRequesterAccountActionContext(authorization);
            const original = readRetainedVerifiedExternalActionRequester(authorization);
            const homeOwnsEnvironmentWatch = reference.hostRead === 'machines.services.list' && context?.followHostResource && original
                && original.authorization.binding.accountId !== original.authorization.binding.custodianAccountId ? true as const : undefined;
            const isAdmittedCurrent = async (): Promise<boolean> => {
                if (signal.aborted || context?.signal.aborted) return false;
                if (homeOwnsEnvironmentWatch) return true;
                if (original && !await original.isCurrent()) return false;
                if (requester && !await requester.isCurrent()) return false;
                return true;
            };
            const initialDelivery = (initial: Readonly<{ bytes: Buffer; digest: `sha256:${string}` }>) => {
                if (!carryInitialContent) return {};
                let held: Buffer | undefined = initial.bytes;
                const digest = initial.digest;
                return {
                    async readInitialContent() {
                        const bytes = held;
                        held = undefined;
                        if (!bytes || !await isAdmittedCurrent() || signal.aborted) throw new PluginError({ code: 'service_unavailable' });
                        return { contentType: 'application/json', bytesBase64: bytes.toString('base64'), digest };
                    },
                };
            };
            if (reference.hostRead === 'deployments.health.edge') {
                const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
                const projection = lease?.registry.currentDomainEdgeObservation;
                if (!lease || !projection) {
                    await lease?.release();
                    throw new PluginError({ code: 'service_unavailable' });
                }
                let lastDigest: string | undefined;
                let disposed = false;
                const pass = createCoalescedAsyncPass(async () => {
                    if (disposed || signal.aborted) return undefined;
                    try {
                        const value = await readAdmitted(reference, machineId, context);
                        if (disposed || signal.aborted) return undefined;
                        if (lastDigest !== undefined && value.digest !== lastDigest) {
                            await emit(value.digest, [{ contentType: 'application/json',
                                bytesBase64: value.bytes.toString('base64'), digest: value.digest }]);
                        }
                        lastDigest = value.digest;
                        return value;
                    } catch (error) {
                        if (lastDigest === undefined) throw error;
                        if (!disposed && !signal.aborted) end({ code: 'unavailable',
                            diagnostics: [isPluginError(error) ? error.code : 'plugin_resource_unavailable'] });
                        return undefined;
                    }
                });
                // Include changes during the baseline read in its trailing pass.
                const onChange = projection.subscribe(() => {
                    if (!signal.aborted) void pass.trigger();
                }, { environmentId: reference.input.environmentId, targetLinkId: reference.input.targetLinkId,
                    ...(reference.input.domainIds ? { domainIds: reference.input.domainIds } : {}) });
                const dispose = async () => {
                    disposed = true;
                    onChange.dispose();
                    await lease.release();
                };
                try {
                    const initial = await pass.trigger();
                    if (!initial) throw new PluginError({ code: 'service_transport_unavailable' });
                    return { digest: initial.digest, ...initialDelivery(initial), dispose };
                } catch (error) {
                    await dispose().catch(() => logger.warnLocalFile('[PLUGIN RESOURCE WATCH] Could not release the edge health binding'));
                    throw error;
                }
            }
            const unavailable = (error: unknown) => {
                if (!signal.aborted) end({ code: 'unavailable',
                    diagnostics: [isPluginError(error) ? error.code : 'plugin_resource_unavailable'] });
            };
            const retire = (error?: import('@happier-dev/protocol/plugins/errors').PluginErrorContract) => error ? unavailable(error) : end();
            let subscription: Disposable | undefined;
            const release = requester?.retain();
            const cancelled = () => unavailable(new PluginError({ code: 'service_transport_unavailable' }));
            context?.signal.addEventListener('abort', cancelled, { once: true });
            try {
                const initial = await readAdmitted(reference, machineId, context, { signal, retire,
                    invalidate(digest) {
                        if (signal.aborted) return;
                        // The producer already established the changed fact. The
                        // consumer re-enters the same admitted list Action once.
                        emit(digest);
                    },
                    async emit(value, delivery) {
                        if (signal.aborted) return;
                        // The retained admission remains local; pushed Machine
                        // access loss closes this watch through its owner.
                        try {
                            if (!await isAdmittedCurrent()) {
                                if (!signal.aborted) retire();
                                return;
                            }
                            if (signal.aborted) return;
                            const bytes = Buffer.from(JSON.stringify(value), 'utf8');
                            const digest: `sha256:${string}` = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
                            await emit(digest, delivery === 'pages'
                                ? [{ contentType: 'application/json', bytesBase64: bytes.toString('base64'), digest }] : undefined);
                        } catch (error) {
                            if (delivery === 'pages') throw error;
                            unavailable(error);
                        }
                    }, accept(value) { subscription = value; } }, homeOwnsEnvironmentWatch);
                if (!subscription || signal.aborted) throw new PluginError({ code: 'service_unavailable' });
                const held = subscription;
                return {
                    digest: initial.digest,
                    ...(reference.hostRead === 'machines.services.list' ? initialDelivery(initial) : {}),
                    async dispose() {
                        context?.signal.removeEventListener('abort', cancelled);
                        try { await held.dispose(); } finally { await release?.(); }
                    },
                };
            } catch (error) {
                context?.signal.removeEventListener('abort', cancelled);
                try { await subscription?.dispose(); } finally { await release?.(); }
                throw error;
            }
        },
    };
}
