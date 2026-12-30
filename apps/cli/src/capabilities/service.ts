import type {
    CapabilitiesDescribeResponse,
    CapabilitiesDetectRequest,
    CapabilitiesDetectResponse,
    CapabilitiesInvokeRequest,
    CapabilitiesInvokeResponse,
    CapabilityDescriptor,
    CapabilityDetectRequest,
    CapabilityDetectResult,
    CapabilityId,
    ChecklistId,
} from './types';
import { CapabilityError, readCapabilityRefusalDetails } from './errors';
import { readCapabilityInvokeFailure } from '@happier-dev/protocol/capabilities';
import { projectSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SystemTaskExecutionError } from '@happier-dev/cli-common/systemTasks';
import type { DetectCliSnapshot } from './snapshots/cliSnapshot';
import type { AgentSessionFactorySource } from '@/agent/catalog/runtimeEntry';
import type { HostManagedDependencyStatus } from '@/plugins/runtime/invocation/services/managedDependencies';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { ManagedInstallationServerOriginV1 } from '@happier-dev/protocol/machines/managed/managedInstallationV1';
/** Host-private current Machine ingress, never a capability/Action operand. */
export type MachineSystemTaskResponseContext = Readonly<{
    admission: NonNullable<import('@/api/rpc/types').RpcHandlerContext['machineAdmission']>;
    callerAuthority: import('@/api/rpc/types').RpcHandlerContext['callerAuthority'];
    verifyCurrent: NonNullable<import('@/api/rpc/types').RpcHandlerContext['verifyMachineAdmissionCurrent']>;
    signal: AbortSignal;
}>;

/** Shared transient-input admission for an already owned Machine operation. */
export async function assertMachineSystemTaskResponseCurrent(authorization: unknown, expected: Readonly<{
    admission: MachineSystemTaskResponseContext['admission'];
    verifyCurrent(): Promise<boolean>;
}>): Promise<void> {
    // The capabilities ingress supplies this private value, never the operand.
    const response = authorization && typeof authorization === 'object'
        ? authorization as Partial<MachineSystemTaskResponseContext> : null;
    const admission = response?.admission;
    if (!admission || response?.callerAuthority !== 'present_user' || admission.role !== 'manage'
        || admission.actorAccountId !== expected.admission.actorAccountId
        || admission.custodianAccountId !== expected.admission.custodianAccountId
        || admission.machineId !== expected.admission.machineId
        || admission.installationId !== expected.admission.installationId
        || admission.encryptionMode !== expected.admission.encryptionMode
        || !response.signal || response.signal.aborted || typeof response.verifyCurrent !== 'function'
        || !await response.verifyCurrent() || !await expected.verifyCurrent() || response.signal.aborted) {
        throw new SystemTaskExecutionError('permission_denied', 'Current operation Machine admission is required');
    }
}
export type CapabilitiesInvokeContext = Readonly<{ signal?: AbortSignal; managedInstallationAuthorization?: ManagedInstallationServerOriginV1;
    machineAdmission?: RpcHandlerContext['machineAdmission'];
    machineSystemTaskResponse?: MachineSystemTaskResponseContext; executeEffects?: CapabilityEffectExecution }>;

/** Host-owned effect facts, not a wire descriptor or caller-selected permission. */
export type CapabilityEffects = readonly ('private_read' | 'file_write' | 'process' | 'machine_install')[];
export type CapabilityEffectExecution = <T>(effects: CapabilityEffects, execute: (source?: AgentSessionFactorySource) => Promise<T>,
    detectRequest?: CapabilitiesDetectRequest) => Promise<T>;
const UNCLASSIFIED_EFFECTS: CapabilityEffects = ['private_read', 'file_write', 'process'];

export type CapabilitiesDetectContext = {
    memberNotPrepared?: true;
    accountId?: string;
    /** Somebody other than the computer's owner asks, and is answered from the owner's own OS user. */
    askedByGuest?: boolean;
    cliSnapshot: DetectCliSnapshot | null;
    readManagedDependencyStatus?: (dependency: PluginContributionIdentityV1, includeLatestVersion?: boolean) => Promise<HostManagedDependencyStatus>;
    dispose?: () => Promise<void>;
    /** Host-selected requester scope, never a request operand. Cold inventory
     * declares member scope without claiming a prepared native binding. */
    agentInstallExecutionScope?: 'member';
};

export type CapabilitiesDetectContextBuilder = (requests: CapabilityDetectRequest[], source?: AgentSessionFactorySource) => Promise<CapabilitiesDetectContext>;

export type Capability = {
    descriptor: CapabilityDescriptor;
    optionalMethods?: Readonly<Record<string, Readonly<{
        descriptor: { title?: string };
        isAvailable(): Promise<boolean>;
    }>>>;
    /** Empty means public data only. Unclassified definitions fail closed. */
    effects?: Readonly<{
        detect: CapabilityEffects | ((request: CapabilityDetectRequest) => CapabilityEffects);
        invoke?: Readonly<Record<string, CapabilityEffects | ((request: CapabilitiesInvokeRequest) => CapabilityEffects)>>;
    }>;
    detect: (args: { request: CapabilityDetectRequest; context: CapabilitiesDetectContext }) => Promise<unknown>;
    invoke?: (args: {
        method: string;
        params?: Record<string, unknown>;
        signal?: AbortSignal;
        managedInstallationAuthorization?: ManagedInstallationServerOriginV1;
        machineAdmission?: CapabilitiesInvokeContext['machineAdmission'];
        machineSystemTaskResponse?: MachineSystemTaskResponseContext;
    }) => Promise<CapabilitiesInvokeResponse>;
};

export type CapabilitiesService = {
    describe: (capabilityId?: CapabilityId | null) => Promise<CapabilitiesDescribeResponse>;
    detect: (data: CapabilitiesDetectRequest, custody?: Readonly<{ accountId?: string; askedByGuest?: boolean; executeEffects?: CapabilityEffectExecution }>) => Promise<CapabilitiesDetectResponse>;
    invoke: (
        data: CapabilitiesInvokeRequest,
        context?: CapabilitiesInvokeContext,
    ) => Promise<CapabilitiesInvokeResponse>;
};

function mergeOverrides(
    rawRequests: CapabilityDetectRequest[],
    overrides: CapabilitiesDetectRequest['overrides'] | undefined,
): CapabilityDetectRequest[] {
    const safeOverrides = overrides ?? {};
    return rawRequests.map((r) => {
        const overrideParams = safeOverrides[r.id]?.params;
        if (!overrideParams) return r;
        return { ...r, params: { ...(r.params ?? {}), ...overrideParams } };
    });
}

function applyTopLevelDetectParams(
    rawRequests: CapabilityDetectRequest[],
    params: Readonly<{ bypassCache?: boolean }>,
): CapabilityDetectRequest[] {
    if (params.bypassCache !== true) return rawRequests;
    return rawRequests.map((request) => ({
        ...request,
        params: {
            ...(request.params ?? {}),
            bypassCache: true,
        },
    }));
}

function selectRequestsFromChecklist(opts: {
    checklistId: ChecklistId | undefined;
    checklists: Record<ChecklistId, CapabilityDetectRequest[]>;
    requests: CapabilityDetectRequest[] | undefined;
}): CapabilityDetectRequest[] {
    if (opts.checklistId) return opts.checklists[opts.checklistId] ?? [];
    return Array.isArray(opts.requests) ? opts.requests : [];
}

export function createCapabilitiesService(opts: {
    capabilities: Capability[];
    checklists: Record<ChecklistId, CapabilityDetectRequest[]>;
    buildContext: CapabilitiesDetectContextBuilder;
}): CapabilitiesService {
    const capabilityMap = new Map<CapabilityId, Capability>();
    for (const cap of opts.capabilities) {
        capabilityMap.set(cap.descriptor.id, cap);
    }

    const describe = async (capabilityId?: CapabilityId | null): Promise<CapabilitiesDescribeResponse> => {
        const selected = capabilityId ? capabilityMap.get(capabilityId) : undefined;
        const capabilities = capabilityId === undefined ? opts.capabilities : selected ? [selected] : [];
        return {
            protocolVersion: 1,
            capabilities: await Promise.all(capabilities.map(async ({ descriptor, optionalMethods }) => {
                if (!optionalMethods) return descriptor;
                const available = await Promise.all(Object.entries(optionalMethods).map(async ([name, method]) =>
                    await method.isAvailable() ? [[name, method.descriptor] as const] : []));
                return { ...descriptor, methods: { ...descriptor.methods, ...Object.fromEntries(available.flat()) } };
            })),
            checklists: capabilityId === undefined ? opts.checklists : {},
        };
    };

    const detect: CapabilitiesService['detect'] = async (data, custody) => {
        const selectedChecklistId = data?.checklistId;
        const rawRequests = selectRequestsFromChecklist({
            checklistId: selectedChecklistId,
            checklists: opts.checklists,
            requests: data?.requests,
        });

        const requests = applyTopLevelDetectParams(
            mergeOverrides(rawRequests, data?.overrides),
            { bypassCache: data?.bypassCache === true },
        );
        // Select the complete effective request before shared discovery: a mixed
        // checklist must not run its public prefix before a protected refusal.
        const parentRequests: CapabilityDetectRequest[] = [];
        const requesterRequests: CapabilityDetectRequest[] = [];
        const effects = [...new Set(requests.flatMap(request => {
            const cap = capabilityMap.get(request.id);
            const definition = cap?.effects?.detect;
            const selected = cap
                ? typeof definition === 'function' ? definition(request) : definition ?? UNCLASSIFIED_EFFECTS
                : [];
            (selected.length ? requesterRequests : parentRequests).push(request);
            return selected;
        }))];
        const execute = async (selectedRequests: CapabilityDetectRequest[], source?: AgentSessionFactorySource): Promise<CapabilitiesDetectResponse> => {
            const checkedAt = Date.now();
            const context = Object.freeze({
                ...await opts.buildContext(selectedRequests.filter(request => capabilityMap.has(request.id)), source),
                accountId: custody?.accountId,
                askedByGuest: custody?.askedByGuest,
            });

            try {
                const results: Partial<Record<CapabilityId, CapabilityDetectResult>> = {};
                const settled = await Promise.all(selectedRequests.map(async (req): Promise<readonly [CapabilityId, CapabilityDetectResult]> => {
                    const cap = capabilityMap.get(req.id);
                    if (!cap) {
                        return [req.id, { ok: false, checkedAt, error: { message: `Unknown capability: ${req.id}`, code: 'unknown-capability' } }];
                    }

                    try {
                        const dataOut = await cap.detect({ request: req, context });
                        return [req.id, { ok: true, checkedAt, data: dataOut }];
                    } catch (e) {
                        const message = e instanceof Error ? e.message : 'Detect failed';
                        const code = e instanceof CapabilityError ? e.code : 'detect-failed';
                        return [req.id, { ok: false, checkedAt, error: { message, code } }];
                    }
                }));
                for (const [id, result] of settled) {
                    results[id] = result;
                }
                return { protocolVersion: 1, results };
            } finally {
                await context.dispose?.();
            }
        };
        if (!effects.length || !custody?.executeEffects) return await execute(requests);
        // The same effect classification selects placement once. Admit the
        // physical group before any discovery, and retain public daemon facts
        // in their owning process instead of asking the requester to infer them.
        const physical = await custody.executeEffects(effects, source => execute(requesterRequests, source), { requests: requesterRequests });
        if (!parentRequests.length) return physical;
        const parent = await execute(parentRequests);
        return { protocolVersion: 1, results: { ...physical.results, ...parent.results } };
    };

    const invoke = async (
        data: CapabilitiesInvokeRequest,
        context: CapabilitiesInvokeContext = {},
    ): Promise<CapabilitiesInvokeResponse> => {
        const id = data?.id as CapabilityId | undefined;
        const method = typeof data?.method === 'string' ? data.method.trim() : '';
        if (!id || !method) {
            return { ok: false, error: { message: 'Invalid capabilities.invoke request', code: 'invalid-request' } };
        }

        const cap = capabilityMap.get(id);
        if (!cap || !cap.invoke) {
            return { ok: false, error: { message: `Unsupported capability: ${String(id)}`, code: 'unsupported-capability' } };
        }
        const optionalMethod = Object.hasOwn(cap.optionalMethods ?? {}, method) ? cap.optionalMethods?.[method] : undefined;
        if (!Object.hasOwn(cap.descriptor.methods ?? {}, method) && !await optionalMethod?.isAvailable()) {
            return { ok: false, error: { message: `Unsupported method: ${method}`, code: 'unsupported-method' } };
        }

        try {
            const definition = cap.effects?.invoke?.[method];
            const effects = typeof definition === 'function' ? definition(data) : definition ?? UNCLASSIFIED_EFFECTS;
            const execute = async () => await cap.invoke!({
                method,
                params: data?.params,
                ...(context.signal ? { signal: context.signal } : {}),
                ...(context.managedInstallationAuthorization ? { managedInstallationAuthorization: context.managedInstallationAuthorization } : {}),
                ...(context.machineAdmission ? { machineAdmission: context.machineAdmission } : {}),
                ...(context.machineSystemTaskResponse ? { machineSystemTaskResponse: context.machineSystemTaskResponse } : {}),
            });
            return effects.length && context.executeEffects
                ? await context.executeEffects(effects, execute) : await execute();
        } catch (e) {
            // Native Agent errors also carry a typed code without adopting the
            // SDK PluginError envelope. Admit only a code token, never prose.
            const failure = readCapabilityInvokeFailure(e) ?? (
                e instanceof Error && 'code' in e && typeof e.code === 'string'
                    && /^[A-Za-z][A-Za-z0-9_-]*(?![\s\S])/.test(e.code)
                    ? readCapabilityInvokeFailure({ errorCode: e.code,
                        ...('retryable' in e ? { retryable: e.retryable } : {}),
                        ...('details' in e ? { details: e.details } : {}),
                    }) : null
            );
            const details = readCapabilityRefusalDetails(e);
            const failureCause = projectSessionRuntimeFailureCause(e, 'client_start', 'capabilities.invoke');
            if (failure) return { ok: false, error: { code: failure.errorCode, message: failure.errorCode,
                ...(failure.retryable === undefined ? {} : { retryable: failure.retryable }),
                ...(details ? { details } : {}), ...(failureCause ? { failureCause } : {}) } };
            return { ok: false, error: { message: 'invoke-failed', code: 'invoke-failed',
                ...(failureCause ? { failureCause } : {}) } };
        }
    };

    return { describe, detect, invoke };
}
