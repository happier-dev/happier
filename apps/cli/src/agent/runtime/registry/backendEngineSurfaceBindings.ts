import { resolveNativeCloudSessionSource } from '@happier-dev/agent-session-host';
import type { SessionHandle } from '@happier-dev/plugin-sdk/sessions';
import { isHostProviderCliAttachSurface, type HostProviderCliAttachSurface } from '@/session/attach/providerCliAttach';
import type {
    ForkAvailabilityRequestV1 as HostForkAvailabilityRequestV1,
    ForkRequestV1 as HostForkRequestV1,
    ReplayForkChildLaunchRequestV1 as HostReplayForkChildLaunchRequestV1,
} from '@happier-dev/agents';
import { readAgentSurfaceRuntimeDescriptorV1FromSessionMetadata } from '@happier-dev/agents';
import {
    HostTerminalModelSelectionBlockedError,
    type HostTerminalOrchestration,
    type HostTerminalControlReturnReason,
    type HostTerminalLaunchRequest,
    type HostTerminalProcessTermination,
    type HostTerminalRunResult,
} from '@/agent/runtime/session/terminal/contract';
import type {
    AgentRuntime,
    AgentSessionRuntimeFactory,
    AgentTerminalControlPresentation,
    AgentTerminalLaunchPlan,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
    assertAgentAuthoredSessionStateUpdates,
} from '@/agent/runtime/state/agentAuthoredSessionStateUpdates';

import { configuration } from '@/configuration';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { logger } from '@/ui/logger';
import type { ResolvedAgentRuntimeContribution } from '../../../plugins/projection/registry/types';

import type {
    BackendExecutionSurfaces,
    EngineResolutionDiagnostic,
} from './engineRegistryTypes';
type TerminalRuntimeLaunch = NonNullable<NonNullable<BackendExecutionSurfaces['terminalRuntime']>['launch']>;
type TerminalLaunchMetadata = Parameters<
    NonNullable<NonNullable<AgentRuntime['surfaces']>['terminal']>['resolveLaunch']
>[0]['metadata'];
type TerminalRuntimeLaunchServicesResolver = (
    request: HostTerminalLaunchRequest,
) => SessionHandle | null | Promise<SessionHandle | null>;
type TerminalRuntimeLaunchSignalResolver = (
    request: HostTerminalLaunchRequest,
) => AbortSignal | undefined;
type TerminalRuntimeHostOrchestrationResolver = (
    request: HostTerminalLaunchRequest,
) => HostTerminalOrchestration | null | Promise<HostTerminalOrchestration | null>;
type AgentRuntimeSurfaceInvocationContextResolver = (
    request: Readonly<{
        cwd: string;
        /** A Happier Session id, never a vendor/provider session id. */
        happierSessionId?: string;
        /** Names the Session's own Agent home; every process of the call gets it. */
        environmentVariables?: Readonly<Record<string, string>>;
    }>,
) => Promise<PluginInvocationContext>;
type AgentRuntimeAttachSurface = NonNullable<NonNullable<AgentRuntime['surfaces']>['attach']>;
type AgentRuntimeForkSurface = NonNullable<NonNullable<AgentRuntime['surfaces']>['fork']>;
type AgentRuntimeHandoffSurface = NonNullable<NonNullable<AgentRuntime['surfaces']>['handoff']>;
type AgentRuntimeForkAvailabilityRequest = Parameters<NonNullable<AgentRuntimeForkSurface['evaluateAvailability']>>[0];
type AgentRuntimeForkRequest = Parameters<NonNullable<AgentRuntimeForkSurface['fork']>>[0];
type AgentRuntimeReplayForkChildLaunchRequest = Parameters<NonNullable<AgentRuntimeForkSurface['resolveReplayChildLaunch']>>[0];
type HostAcpSessionOperations = NonNullable<HostForkRequestV1['acp']>;
type HostAcpSessionResult = Awaited<ReturnType<HostAcpSessionOperations['loadSession']>>;
type HostAcpForkSessionResult = Awaited<ReturnType<HostAcpSessionOperations['forkSession']>>;
type AgentRuntimeAcpSessionOperations = NonNullable<AgentRuntimeForkRequest['acp']>;
type AgentRuntimeAcpSessionResult = Awaited<ReturnType<AgentRuntimeAcpSessionOperations['loadSession']>>;
type AgentRuntimeAcpForkSessionResult = Awaited<ReturnType<AgentRuntimeAcpSessionOperations['forkSession']>>;

function normalizeTerminalRuntimeLaunchRequest(request: unknown): HostTerminalLaunchRequest {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
        throw new Error('Terminal runtime launch request must be an object');
    }
    return request as HostTerminalLaunchRequest;
}

function readTerminalRuntimeLaunchSessionId(request: HostTerminalLaunchRequest): string | null {
    const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : '';
    return sessionId.length > 0 ? sessionId : null;
}

function hasTerminalRuntimeHostProjection(host: HostTerminalOrchestration): boolean {
    const projection = host.projection;
    return typeof projection?.publishControlState === 'function'
        && typeof projection.publishProviderSessionId === 'function'
        && typeof projection.publishSubagentStarted === 'function'
        && typeof projection.publishSubagentCompleted === 'function';
}

async function resolveTerminalRuntimeLaunchRequestContext(params: Readonly<{
    request: HostTerminalLaunchRequest;
    resolveServices?: TerminalRuntimeLaunchServicesResolver;
    resolveSignal?: TerminalRuntimeLaunchSignalResolver;
    resolveHostOrchestration?: TerminalRuntimeHostOrchestrationResolver;
}>): Promise<HostTerminalLaunchRequest> {
    const sessionId = readTerminalRuntimeLaunchSessionId(params.request);
    const resolvedServices = params.resolveServices && sessionId
        ? await params.resolveServices(params.request)
        : params.request.services;
    if (params.resolveServices && sessionId && !resolvedServices) {
        throw new Error(`Terminal runtime launch for session '${sessionId}' requires session-scoped services`);
    }
    const host = params.resolveHostOrchestration && sessionId
        ? await params.resolveHostOrchestration(params.request)
        : params.request.host;
    if (params.resolveHostOrchestration && sessionId && !host) {
        throw new Error(`Terminal runtime launch for session '${sessionId}' requires terminal host orchestration`);
    }
    if (host && !hasTerminalRuntimeHostProjection(host)) {
        throw new Error(`Terminal runtime launch for session '${sessionId ?? 'unknown'}' requires terminal host projection`);
    }
    const signal = params.request.signal ?? params.resolveSignal?.(params.request);
    return {
        ...params.request,
        ...(resolvedServices ? { services: resolvedServices } : {}),
        ...(host ? { host } : {}),
        ...(signal ? { signal } : {}),
    };
}

function assertCurrentNativeAgentTerminalGeneration(params: Readonly<{
    agentId: string;
    isCurrent: () => boolean;
}>): void {
    if (!params.isCurrent()) {
        throw new Error(`Native Agent terminal launch for '${params.agentId}' belongs to a retired runtime generation`);
    }
}

function assertStringArray(value: unknown, field: string): asserts value is readonly string[] {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
        throw new Error(`Native Agent terminal launch plan '${field}' must be an array of strings`);
    }
}

function assertPlainRecord(value: unknown, field: string): asserts value is Readonly<Record<string, unknown>> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Native Agent terminal launch plan '${field}' must be an object`);
    }
}

function assertOnlyKeys(value: Readonly<Record<string, unknown>>, allowed: readonly string[], field: string): void {
    const allowedKeys = new Set(allowed);
    const unexpected = Object.keys(value).find((key) => !allowedKeys.has(key));
    if (unexpected) {
        throw new Error(`Native Agent terminal launch plan '${field}' contains unsupported field '${unexpected}'`);
    }
}

function assertTerminalControlPresentation(
    value: unknown,
    field: string,
): asserts value is AgentTerminalControlPresentation {
    assertPlainRecord(value, field);
    assertOnlyKeys(value, ['target', 'reason'], field);
    if (value.target !== 'local' && value.target !== 'remote') {
        throw new Error(`Native Agent terminal launch plan '${field}.target' must be 'local' or 'remote'`);
    }
    if (value.reason !== undefined && typeof value.reason !== 'string') {
        throw new Error(`Native Agent terminal launch plan '${field}.reason' must be a string`);
    }
}

function assertNativeAgentTerminalLaunchPlan(value: unknown): asserts value is AgentTerminalLaunchPlan {
    assertPlainRecord(value, 'root');
    assertOnlyKeys(value, ['argv', 'requiredFiles', 'environment', 'process', 'presentation', 'resultMetadata'], 'root');
    assertStringArray(value.argv, 'argv');
    if (value.requiredFiles !== undefined) assertStringArray(value.requiredFiles, 'requiredFiles');
    if (value.environment !== undefined) {
        assertPlainRecord(value.environment, 'environment');
        assertOnlyKeys(value.environment, ['values', 'unset'], 'environment');
        assertPlainRecord(value.environment.values, 'environment.values');
        if (Object.values(value.environment.values).some((entry) => typeof entry !== 'string')) {
            throw new Error("Native Agent terminal launch plan 'environment.values' must contain only strings");
        }
        assertStringArray(value.environment.unset, 'environment.unset');
    }
    if (value.process !== undefined) {
        assertPlainRecord(value.process, 'process');
        assertOnlyKeys(value.process, ['stdio', 'windowsHide', 'windowsVerbatimArguments'], 'process');
        if (value.process.stdio !== undefined && value.process.stdio !== 'inherit' && value.process.stdio !== 'pipe') {
            throw new Error("Native Agent terminal launch plan 'process.stdio' must be 'inherit' or 'pipe'");
        }
        if (value.process.windowsHide !== undefined && typeof value.process.windowsHide !== 'boolean') {
            throw new Error("Native Agent terminal launch plan 'process.windowsHide' must be a boolean");
        }
        if (
            value.process.windowsVerbatimArguments !== undefined
            && typeof value.process.windowsVerbatimArguments !== 'boolean'
        ) {
            throw new Error("Native Agent terminal launch plan 'process.windowsVerbatimArguments' must be a boolean");
        }
    }
    if (value.presentation !== undefined) {
        assertPlainRecord(value.presentation, 'presentation');
        assertOnlyKeys(value.presentation, ['onLaunch', 'onExit'], 'presentation');
        if (value.presentation.onLaunch !== undefined) {
            assertTerminalControlPresentation(value.presentation.onLaunch, 'presentation.onLaunch');
        }
        if (value.presentation.onExit !== undefined) {
            assertTerminalControlPresentation(value.presentation.onExit, 'presentation.onExit');
        }
    }
    if (value.resultMetadata !== undefined) {
        assertPlainRecord(value.resultMetadata, 'resultMetadata');
        assertOnlyKeys(value.resultMetadata, ['sessionStateUpdates'], 'resultMetadata');
        if (value.resultMetadata.sessionStateUpdates !== undefined) {
            assertAgentAuthoredSessionStateUpdates(
                value.resultMetadata.sessionStateUpdates,
                'resultMetadata.sessionStateUpdates',
            );
        }
    }
}

function projectTerminalAgentLaunchMetadata(
    metadata: Readonly<Record<string, unknown>>,
): TerminalLaunchMetadata {
    const runtimeDescriptorV1 = readAgentSurfaceRuntimeDescriptorV1FromSessionMetadata(metadata);
    return Object.freeze({
        ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
    });
}

function assertCurrentNativeAgentSurfaceGeneration(params: Readonly<{
    agentId: string;
    isCurrent: () => boolean;
}>): void {
    if (!params.isCurrent()) {
        throw new Error(`Native Agent surface operation for '${params.agentId}' belongs to a retired runtime generation`);
    }
}

async function resolveNativeAgentSurfaceInvocationContext(params: Readonly<{
    agentId: string;
    isCurrent: () => boolean;
    createInvocationContext?: AgentRuntimeSurfaceInvocationContextResolver;
    cwd: string;
    happierSessionId?: string;
    environmentVariables?: Readonly<Record<string, string>>;
}>): Promise<PluginInvocationContext> {
    assertCurrentNativeAgentSurfaceGeneration(params);
    if (!params.createInvocationContext) {
        throw new Error(`Native Agent surface operation for '${params.agentId}' requires host invocation services`);
    }
    const context = await params.createInvocationContext({
        cwd: params.cwd,
        ...(params.happierSessionId ? { happierSessionId: params.happierSessionId } : {}),
        ...(params.environmentVariables ? { environmentVariables: params.environmentVariables } : {}),
    });
    assertCurrentNativeAgentSurfaceGeneration(params);
    return context;
}

function assertCurrentNativeAgentSurfaceInvocation(
    params: Readonly<{
        agentId: string;
        isCurrent: () => boolean;
    }>,
    context: PluginInvocationContext,
): void {
    assertCurrentNativeAgentSurfaceGeneration(params);
    if (context.signal.aborted) {
        throw context.signal.reason instanceof Error
            ? context.signal.reason
            : new Error(`Native Agent surface operation for '${params.agentId}' was cancelled`);
    }
}

function projectHostAcpSessionResultForAgentRuntime(
    result: HostAcpSessionResult,
): AgentRuntimeAcpSessionResult {
    if (result.ok) {
        return {
            ok: true,
            value: {
                providerSessionId: result.value.providerSessionId,
            },
        };
    }
    return {
        ok: false,
        code: result.code,
        ...(result.message !== undefined ? { message: result.message } : {}),
        ...(result.retryable !== undefined ? { retryable: result.retryable } : {}),
    };
}

function projectHostAcpForkSessionResultForAgentRuntime(
    result: HostAcpForkSessionResult,
): AgentRuntimeAcpForkSessionResult {
    if (result.ok) {
        return {
            ok: true,
            value: {
                providerSessionId: result.value.providerSessionId,
            },
        };
    }
    return {
        ok: false,
        code: result.code,
        ...(result.message !== undefined ? { message: result.message } : {}),
        ...(result.retryable !== undefined ? { retryable: result.retryable } : {}),
    };
}

function projectHostAcpSessionOperationsForAgentRuntime(params: Readonly<{
    operations: HostAcpSessionOperations;
    agentId: string;
    isCurrent: () => boolean;
    context: PluginInvocationContext;
}>): AgentRuntimeAcpSessionOperations {
    const invokeLoadSession = async (
        request: Parameters<HostAcpSessionOperations['loadSession']>[0],
    ): Promise<AgentRuntimeAcpSessionResult> => {
        assertCurrentNativeAgentSurfaceInvocation(params, params.context);
        const result = await params.operations.loadSession({
            ...request,
            signal: params.context.signal,
        });
        assertCurrentNativeAgentSurfaceInvocation(params, params.context);
        return projectHostAcpSessionResultForAgentRuntime(result);
    };
    const invokeForkSession = async (
        request: Parameters<HostAcpSessionOperations['forkSession']>[0],
    ): Promise<AgentRuntimeAcpForkSessionResult> => {
        assertCurrentNativeAgentSurfaceInvocation(params, params.context);
        const result = await params.operations.forkSession({
            ...request,
            signal: params.context.signal,
        });
        assertCurrentNativeAgentSurfaceInvocation(params, params.context);
        return projectHostAcpForkSessionResultForAgentRuntime(result);
    };
    return Object.freeze({
        loadSession: async (request) => await invokeLoadSession({
            backendId: request.backendId,
            ...(request.directory !== undefined ? { directory: request.directory } : {}),
            providerSessionId: request.providerSessionId,
        }),
        forkSession: async (request) => await invokeForkSession({
            backendId: request.backendId,
            ...(request.directory !== undefined ? { directory: request.directory } : {}),
            sourceProviderSessionId: request.sourceProviderSessionId,
        }),
    });
}

function projectHostForkAvailabilityRequestForAgentRuntime(
    request: HostForkAvailabilityRequestV1,
): AgentRuntimeForkAvailabilityRequest {
    return {
        operation: request.operation,
        parentSessionId: request.parentSessionId,
        parentMetadata: request.parentMetadata,
        directory: request.directory,
        forkPoint: request.forkPoint,
    };
}

function projectHostForkRequestForAgentRuntime(params: Readonly<{
    request: HostForkRequestV1;
    agentId: string;
    isCurrent: () => boolean;
    context: PluginInvocationContext;
}>): AgentRuntimeForkRequest {
    const { request } = params;
    return {
        parentSessionId: request.parentSessionId,
        parentMetadata: request.parentMetadata,
        directory: request.directory,
        forkPoint: request.forkPoint,
        ...(request.acp
            ? {
                acp: projectHostAcpSessionOperationsForAgentRuntime({
                    operations: request.acp,
                    agentId: params.agentId,
                    isCurrent: params.isCurrent,
                    context: params.context,
                }),
            }
            : {}),
    };
}

function projectHostReplayForkChildLaunchRequestForAgentRuntime(
    request: HostReplayForkChildLaunchRequestV1,
): AgentRuntimeReplayForkChildLaunchRequest {
    return {
        parentSessionId: request.parentSessionId,
        parentMetadata: request.parentMetadata,
        directory: request.directory,
        forkPoint: request.forkPoint,
    };
}

/**
 * Attach is a public Agent surface like fork and handoff: a retired runtime
 * generation must not have a late availability or attach result accepted after
 * its replacement is live. The generation fence is the same host-boundary one
 * fork and handoff already use, so attach owns no generation state of its own.
 */
function bindNativeAgentAttachSurface(params: Readonly<{
    runtime: AgentRuntime;
    agentId: string;
    isCurrent: () => boolean;
}>): BackendExecutionSurfaces['attach'] {
    const attach = params.runtime.surfaces?.attach;
    if (!attach) return null;
    const managedAttach = isHostProviderCliAttachSurface(attach) ? attach.attachManaged.bind(attach) : null;
    const prepareInvocation = isHostProviderCliAttachSurface(attach) ? attach.prepareInvocation.bind(attach) : null;
    return Object.freeze({
        ...(prepareInvocation ? {
            prepareInvocation: async (request: Parameters<HostProviderCliAttachSurface['prepareInvocation']>[0]) => {
                assertCurrentNativeAgentSurfaceGeneration(params);
                const result = await prepareInvocation(request);
                assertCurrentNativeAgentSurfaceGeneration(params);
                return result;
            },
        } : {}),
        ...(managedAttach ? {
            attachManaged: async (request: Parameters<HostProviderCliAttachSurface['attachManaged']>[0]) => {
                assertCurrentNativeAgentSurfaceGeneration(params);
                const result = await managedAttach({
                    ...request,
                    onAttached: async () => {
                        assertCurrentNativeAgentSurfaceGeneration(params);
                        await request.onAttached();
                        assertCurrentNativeAgentSurfaceGeneration(params);
                    },
                });
                assertCurrentNativeAgentSurfaceGeneration(params);
                return result;
            },
        } : {}),
        ...(attach.evaluateAvailability
            ? {
                evaluateAvailability: async (
                    request: Parameters<NonNullable<AgentRuntimeAttachSurface['evaluateAvailability']>>[0],
                ) => {
                    assertCurrentNativeAgentSurfaceGeneration(params);
                    const result = await attach.evaluateAvailability!(request);
                    assertCurrentNativeAgentSurfaceGeneration(params);
                    return result;
                },
            }
            : {}),
        attach: async (request: Parameters<AgentRuntimeAttachSurface['attach']>[0]) => {
            assertCurrentNativeAgentSurfaceGeneration(params);
            const result = await attach.attach(request);
            assertCurrentNativeAgentSurfaceGeneration(params);
            return result;
        },
    });
}

function bindNativeAgentForkSurface(params: Readonly<{
    runtime: AgentRuntime;
    agentId: string;
    isCurrent: () => boolean;
    createInvocationContext?: AgentRuntimeSurfaceInvocationContextResolver;
}>): BackendExecutionSurfaces['fork'] {
    const fork = params.runtime.surfaces?.fork;
    if (!fork || (!fork.evaluateAvailability && !fork.fork && !fork.resolveReplayChildLaunch)) {
        return null;
    }
    return Object.freeze({
        ...(fork.evaluateAvailability
            ? {
                evaluateAvailability: async (
                    request: HostForkAvailabilityRequestV1,
                ) => {
                    const context = await resolveNativeAgentSurfaceInvocationContext({
                        ...params,
                        cwd: request.directory,
                        happierSessionId: request.parentSessionId,
                    });
                    const result = await fork.evaluateAvailability!(
                        projectHostForkAvailabilityRequestForAgentRuntime(request),
                        context,
                    );
                    assertCurrentNativeAgentSurfaceGeneration(params);
                    return result;
                },
            }
            : {}),
        ...(fork.fork
            ? {
                fork: async (
                    request: HostForkRequestV1 & Readonly<{ signal?: AbortSignal }>,
                ) => {
                    const invocationContext = await resolveNativeAgentSurfaceInvocationContext({
                        ...params,
                        cwd: request.directory,
                        happierSessionId: request.parentSessionId,
                    });
                    const context = request.signal
                        ? { ...invocationContext, signal: AbortSignal.any([invocationContext.signal, request.signal]) }
                        : invocationContext;
                    assertCurrentNativeAgentSurfaceInvocation(params, context);
                    const result = await fork.fork!(
                        projectHostForkRequestForAgentRuntime({
                            request,
                            agentId: params.agentId,
                            isCurrent: params.isCurrent,
                            context,
                        }),
                        context,
                    );
                    assertCurrentNativeAgentSurfaceInvocation(params, context);
                    return result;
                },
            }
            : {}),
        ...(fork.resolveReplayChildLaunch
            ? {
                resolveReplayChildLaunch: async (
                    request: HostReplayForkChildLaunchRequestV1,
                ) => {
                    const context = await resolveNativeAgentSurfaceInvocationContext({
                        ...params,
                        cwd: request.directory,
                        happierSessionId: request.parentSessionId,
                    });
                    const result = await fork.resolveReplayChildLaunch!(
                        projectHostReplayForkChildLaunchRequestForAgentRuntime(request),
                        context,
                    );
                    assertCurrentNativeAgentSurfaceGeneration(params);
                    return result;
                },
            }
            : {}),
    });
}

function bindNativeAgentHandoffSurface(params: Readonly<{
    runtime: AgentRuntime;
    agentId: string;
    isCurrent: () => boolean;
    createInvocationContext?: AgentRuntimeSurfaceInvocationContextResolver;
}>): BackendExecutionSurfaces['handoff'] {
    const handoff = params.runtime.surfaces?.handoff;
    if (!handoff) return null;
    const resolveDataContext = (cwd: string, scopedEnvironment?: Readonly<Record<string, string>>) => {
        // A requester with their own Agent home uses exactly the environment admitted for it.
        // Otherwise native handoff processes use the same data root as the owner's Session.
        const xdgDataHome = scopedEnvironment === undefined ? sessionProcessEnvironment().XDG_DATA_HOME : undefined;
        return resolveNativeAgentSurfaceInvocationContext({
            ...params,
            cwd,
            environmentVariables: xdgDataHome === undefined ? scopedEnvironment : { XDG_DATA_HOME: xdgDataHome },
        });
    };
    return Object.freeze({
        ...(handoff.evaluateAvailability
            ? {
                evaluateAvailability: async (
                    request: Parameters<NonNullable<AgentRuntimeHandoffSurface['evaluateAvailability']>>[0],
                ) => {
                    const context = await resolveNativeAgentSurfaceInvocationContext({
                        ...params,
                        cwd: process.cwd(),
                    });
                    const result = await handoff.evaluateAvailability!(request, context);
                    assertCurrentNativeAgentSurfaceGeneration(params);
                    return result;
                },
            }
            : {}),
        exportBundle: async (request) => {
            const context = await resolveDataContext(request.directory, request.environmentVariables);
            const result = await handoff.exportBundle(request, context);
            assertCurrentNativeAgentSurfaceGeneration(params);
            return result;
        },
        importBundle: async (request) => {
            const context = await resolveDataContext(request.targetDirectory, request.environmentVariables);
            const result = await handoff.importBundle(request, context);
            assertCurrentNativeAgentSurfaceGeneration(params);
            return result;
        },
        ...(handoff.resolveExistingState ? {
            resolveExistingState: async (request: Parameters<NonNullable<AgentRuntimeHandoffSurface['resolveExistingState']>>[0]) => {
                const context = await resolveNativeAgentSurfaceInvocationContext({ ...params, cwd: request.targetDirectory });
                const result = await handoff.resolveExistingState!(request, context);
                assertCurrentNativeAgentSurfaceGeneration(params);
                return result;
            },
        } : {}),
        ...(handoff.extractMediaScannableRecords
            ? {
                extractMediaScannableRecords: async (
                    request: Parameters<NonNullable<AgentRuntimeHandoffSurface['extractMediaScannableRecords']>>[0],
                ) => {
                    const context = await resolveNativeAgentSurfaceInvocationContext({
                        ...params,
                        cwd: process.cwd(),
                    });
                    const result = await handoff.extractMediaScannableRecords!(request, context);
                    assertCurrentNativeAgentSurfaceGeneration(params);
                    return result;
                },
            }
            : {}),
        ...(handoff.buildRuntimeLocalMetadata
            ? {
                buildRuntimeLocalMetadata: async (
                    request: Parameters<NonNullable<AgentRuntimeHandoffSurface['buildRuntimeLocalMetadata']>>[0],
                ) => {
                    const context = await resolveNativeAgentSurfaceInvocationContext({
                        ...params,
                        cwd: process.cwd(),
                    });
                    const result = await handoff.buildRuntimeLocalMetadata!(request, context);
                    assertCurrentNativeAgentSurfaceGeneration(params);
                    return result;
                },
            }
            : {}),
        ...(handoff.resolveNativeTranscriptPathCandidate
            ? {
                resolveNativeTranscriptPathCandidate: async (
                    request: Parameters<NonNullable<AgentRuntimeHandoffSurface['resolveNativeTranscriptPathCandidate']>>[0],
                ) => {
                    const context = await resolveNativeAgentSurfaceInvocationContext({
                        ...params,
                        cwd: process.cwd(),
                    });
                    const result = await handoff.resolveNativeTranscriptPathCandidate!(request, context);
                    assertCurrentNativeAgentSurfaceGeneration(params);
                    return result;
                },
            }
            : {}),
    });
}

function mapTerminalProcessTerminationToExitCode(termination: HostTerminalProcessTermination): number {
    if (termination.type === 'exited') return termination.code;
    if (termination.type === 'missing') return 127;
    return 1;
}

async function publishNativeAgentTerminalControlPresentation(params: Readonly<{
    host: HostTerminalOrchestration;
    presentation: AgentTerminalControlPresentation | undefined;
}>): Promise<void> {
    if (!params.presentation) return;
    await Promise.resolve(params.host.projection.publishControlState(params.presentation)).catch(() => undefined);
}

export function resolveBackendExecutionSurfacesFromNativeAgentRuntime(params: Readonly<{
    backend: ResolvedAgentRuntimeContribution;
    runtime: AgentRuntime;
    hostExecutionSurfaces?: Partial<Pick<BackendExecutionSurfaces, 'attach'>>;
    agentId: string;
    isCurrent: () => boolean;
    declaredAgentSurfaceFamilies: ReadonlySet<'terminalRuntime'>;
    diagnostics: EngineResolutionDiagnostic[];
    resolveTerminalRuntimeLaunchServices?: TerminalRuntimeLaunchServicesResolver;
    resolveTerminalRuntimeLaunchSignal?: TerminalRuntimeLaunchSignalResolver;
    resolveTerminalRuntimeHostOrchestration?: TerminalRuntimeHostOrchestrationResolver;
    createAgentRuntimeSurfaceInvocationContext?: AgentRuntimeSurfaceInvocationContextResolver;
    terminalPresentationFeatures?: Parameters<NonNullable<AgentSessionRuntimeFactory['resolveTerminalPresentation']>>[1]['features'];
}>): BackendExecutionSurfaces {
    const runtimeSurfaces = params.runtime.surfaces;
    const surfaceBindingParams = {
        runtime: params.runtime,
        agentId: params.agentId,
        isCurrent: params.isCurrent,
        createInvocationContext: params.createAgentRuntimeSurfaceInvocationContext,
    };
    const fork = bindNativeAgentForkSurface(surfaceBindingParams);
    const handoff = bindNativeAgentHandoffSurface(surfaceBindingParams);
    const attach = bindNativeAgentAttachSurface({
        runtime: params.runtime,
        agentId: params.agentId,
        isCurrent: params.isCurrent,
    });
    const terminal = runtimeSurfaces?.terminal;
    const sessions = params.runtime.sessions;
    const cloudSourceBinding: Pick<BackendExecutionSurfaces, 'resolveCloudSource'> = sessions?.resolveCloudSourceDescriptor
        ? { resolveCloudSource(selection) {
            assertCurrentNativeAgentSurfaceGeneration(params);
            return resolveNativeCloudSessionSource(sessions, selection);
        } }
        : {};
    const terminalSurfaceAvailable = Boolean(
        attach || params.hostExecutionSurfaces?.attach
            || (terminal && params.declaredAgentSurfaceFamilies.has('terminalRuntime')),
    );
    const resolveTerminalPresentation: NonNullable<BackendExecutionSurfaces['resolveTerminalPresentation']> = async (selection, openAccountSettings) => {
        assertCurrentNativeAgentTerminalGeneration(params);
        const resolve = params.runtime.sessions?.resolveTerminalPresentation;
        if (!terminalSurfaceAvailable || !resolve) return { kind: 'none' };
        if (!params.createAgentRuntimeSurfaceInvocationContext || !params.terminalPresentationFeatures) {
            throw new Error('Agent terminal placement requires its admitted invocation context');
        }
        const context = await params.createAgentRuntimeSurfaceInvocationContext({ cwd: selection.cwd ?? process.cwd() });
        assertCurrentNativeAgentTerminalGeneration(params);
        const machineSettings = context.services.settings;
        const selected = await resolve(selection, {
            settings: openAccountSettings ? { forScope: scope => scope.kind === 'account'
                ? openAccountSettings(params.backend.pluginId) : machineSettings.forScope(scope) } : machineSettings,
            features: params.terminalPresentationFeatures,
            homeServerIds: async () => {
                const { activeServerId } = configuration;
                const homeId = await resolveServerProfileHomeIdentityId(activeServerId);
                return homeId ? [homeId, activeServerId] : [activeServerId];
            },
        });
        assertCurrentNativeAgentTerminalGeneration(params);
        return selected;
    };
    if (!terminal) return {
        ...cloudSourceBinding,
        resolveTerminalPresentation,
        terminalRuntime: null,
        externalSession: null,
        attach,
        handoff,
        fork,
    };
    if (!params.declaredAgentSurfaceFamilies.has('terminalRuntime')) {
        params.diagnostics.push({
            code: 'engine_plugin_backend_surface_static_mismatch',
            message: `Backend '${params.backend.id}' returned native Agent terminal launch behavior that is not declared by the Agent contribution`,
            backendId: params.backend.id,
            agentId: params.agentId,
            pluginId: params.backend.pluginId,
        });
        return {
            ...cloudSourceBinding,
            resolveTerminalPresentation,
            terminalRuntime: null,
            externalSession: null,
            attach,
            handoff,
            fork,
        };
    }

    const activeLaunchesBySessionId = new Map<string, Promise<HostTerminalRunResult>>();
    const runLaunch = async (
        normalizedRequest: HostTerminalLaunchRequest,
    ): Promise<HostTerminalRunResult> => {
        let preparedPlan = normalizedRequest.preparedLaunchPlan;
        try {
            assertCurrentNativeAgentTerminalGeneration(params);
            const request = await resolveTerminalRuntimeLaunchRequestContext({
                request: normalizedRequest,
                resolveServices: params.resolveTerminalRuntimeLaunchServices,
                resolveSignal: params.resolveTerminalRuntimeLaunchSignal,
                resolveHostOrchestration: params.resolveTerminalRuntimeHostOrchestration,
            });
            const host = request.host;
            if (!host?.process.resolveAgentCliExecutable) {
                throw new Error(`Native Agent terminal launch for '${params.agentId}' requires host Agent CLI executable resolution`);
            }
            const launchEnvironmentValues = { ...(request.env ?? {}), ...(request.isolation?.env ?? {}) };
            const launchEnvironmentUnset = [...new Set(request.isolation?.unsetEnvKeys ?? [])];
            for (const key of launchEnvironmentUnset) delete launchEnvironmentValues[key];
            const plan = request.preparedLaunchPlan ?? await terminal.resolveLaunch({
                sessionId: request.sessionId,
                cwd: request.directory,
                metadata: projectTerminalAgentLaunchMetadata(request.metadata),
                launchEnvironment: { values: launchEnvironmentValues, unset: launchEnvironmentUnset },
                ...(request.configuration ? { configuration: request.configuration } : {}),
                modelSelection: request.modelSelection,
            });
            preparedPlan = plan;
            assertNativeAgentTerminalLaunchPlan(plan);
            assertCurrentNativeAgentTerminalGeneration(params);

            const planValues = plan.environment?.values ?? {};
            const environment = {
                ...launchEnvironmentValues,
                ...planValues,
            };
            const unsetEnvKeys = [...new Set([
                ...(request.isolation?.unsetEnvKeys ?? []),
                ...(plan.environment?.unset ?? []),
            ])];
            const executable = await host.process.resolveAgentCliExecutable({
                agentId: params.agentId,
                cwd: request.directory,
                ...(Object.keys(environment).length > 0 ? { env: environment } : {}),
                signal: request.signal,
            });
            assertCurrentNativeAgentTerminalGeneration(params);

            await publishNativeAgentTerminalControlPresentation({
                host,
                presentation: plan.presentation?.onLaunch,
            });
            try {
                // Keep every awaited preparation step above this permit. Its
                // exact-current check linearizes the launch, and the first local
                // effect must be the process-owner invocation with no intervening
                // await or competing currentness decision.
                const permittedLaunch =
                    await request.runWithCurrentPublisherPermit(
                        () => host.process.launch({
                            executable: executable.executable,
                            args: [...executable.args, ...plan.argv],
                            ...(plan.requiredFiles?.length ? { requiredFiles: plan.requiredFiles } : {}),
                            cwd: request.directory,
                            ...(Object.keys(environment).length > 0 ? { env: environment } : {}),
                            ...(unsetEnvKeys.length > 0 ? { unsetEnvKeys } : {}),
                            stdio: plan.process?.stdio,
                            windowsHide: plan.process?.windowsHide,
                            windowsVerbatimArguments: plan.process?.windowsVerbatimArguments,
                            signal: request.signal,
                        }),
                    );
                if (permittedLaunch.status === 'blocked') {
                    throw new HostTerminalModelSelectionBlockedError();
                }
                const processHandle = permittedLaunch.value;
                if (!params.isCurrent()) {
                    try {
                        assertCurrentNativeAgentTerminalGeneration(params);
                    } catch (error) {
                        try {
                            await processHandle.stop();
                        } catch (cleanupError) {
                            throw new AggregateError([error, cleanupError], 'Retired terminal launch and process cleanup failed', { cause: error });
                        }
                        throw error;
                    }
                }
                const executionStarted = processHandle.pid !== null;
                if (executionStarted) await request.observeTerminalExecution?.({ kind: 'started', plan });
                // The process observer owns the outcome once the launch is accepted.
                preparedPlan = undefined;
                let requestedControlReason: HostTerminalControlReturnReason | null = null;
                let confirmedControlReason: HostTerminalControlReturnReason | null = null;
                let stopForControlPromise: Promise<void> | null = null;
                const requestControlReturn = async (
                    reason: HostTerminalControlReturnReason,
                ): Promise<void> => {
                    requestedControlReason ??= reason;
                    const stopAttempt = processHandle.stop();
                    stopForControlPromise = stopAttempt;
                    try {
                        await stopAttempt;
                    } catch (error) {
                        if (stopForControlPromise === stopAttempt) stopForControlPromise = null;
                        throw error;
                    }
                    confirmedControlReason = requestedControlReason;
                };
                const inputSubscription = host.input.subscribe(
                    async () => await requestControlReturn('pending_input'),
                );
                let switchSubscription: ReturnType<typeof host.switching.register> | null = null;
                try {
                    switchSubscription = host.switching.register(async (request) => {
                        if (request.target !== 'remote') return false;
                        try {
                            await requestControlReturn('switch_requested');
                            return true;
                        } catch {
                            return false;
                        }
                    });
                    let termination: HostTerminalProcessTermination;
                    try {
                        termination = await processHandle.waitForTermination();
                    } catch (error) {
                        try {
                            await request.observeTerminalExecution?.({ kind: executionStarted ? 'observation_lost' : 'launch_failed', plan });
                        } catch (cleanupError) {
                            throw new AggregateError([error, cleanupError], 'Terminal observation cleanup failed after execution failure', { cause: error });
                        }
                        throw error;
                    }
                    try {
                        if (!executionStarted) {
                            await request.observeTerminalExecution?.({ kind: 'launch_failed', plan });
                        } else if (executable.providerExitOwnership === 'direct'
                            && (termination.type === 'exited' || termination.type === 'signaled')) {
                            await request.observeTerminalExecution?.({ kind: 'provider_stopped', plan,
                                exitCode: termination.type === 'exited' ? termination.code : null,
                                signal: termination.type === 'signaled' ? termination.signal : null });
                        } else {
                            await request.observeTerminalExecution?.({ kind: 'observation_lost', plan });
                        }
                    } catch (error) {
                        logger.warnLocalFile('[TerminalRuntime] Terminal execution observer cleanup failed', { error });
                    }

                    const pendingControlStop = stopForControlPromise;
                    if (pendingControlStop) {
                        await pendingControlStop;
                        confirmedControlReason ??= requestedControlReason;
                    }
                    assertCurrentNativeAgentTerminalGeneration(params);
                    if (confirmedControlReason) {
                        return {
                            type: 'control_returned',
                            reason: confirmedControlReason,
                            ...(plan.resultMetadata?.sessionStateUpdates
                                ? { sessionStateUpdates: plan.resultMetadata.sessionStateUpdates }
                                : {}),
                        };
                    }
                    return {
                        type: 'process_exited',
                        exitCode: mapTerminalProcessTerminationToExitCode(termination),
                        ...(plan.resultMetadata?.sessionStateUpdates
                            ? { sessionStateUpdates: plan.resultMetadata.sessionStateUpdates }
                            : {}),
                    };
                } finally {
                    switchSubscription?.unsubscribe();
                    inputSubscription?.unsubscribe();
                }
            } finally {
                // `ES-PEP-EU2` removes the redundant readiness path now that one
                // terminal-follow barrier exists. The barrier that admits the
                // binding before launch is the same owner that releases it exactly
                // once, and it races the ready binding against this launch; a second
                // release here would dispose a binding that owner still holds.
                await publishNativeAgentTerminalControlPresentation({
                    host,
                    presentation: plan.presentation?.onExit,
                });
            }
        } catch (error) {
            if (preparedPlan) {
                try {
                    await normalizedRequest.observeTerminalExecution?.({ kind: 'launch_failed', plan: preparedPlan });
                } catch (cleanupError) {
                    throw new AggregateError([error, cleanupError], 'Terminal preparation cleanup failed after launch failure', { cause: error });
                }
            }
            throw error;
        }
    };
    const launch = (async (rawRequest: unknown): Promise<HostTerminalRunResult> => {
        const request = normalizeTerminalRuntimeLaunchRequest(rawRequest);
        const sessionId = readTerminalRuntimeLaunchSessionId(request);
        if (!sessionId) return runLaunch(request);
        assertCurrentNativeAgentTerminalGeneration(params);
        const activeLaunch = activeLaunchesBySessionId.get(sessionId);
        if (activeLaunch) return activeLaunch;

        let launchPromise: Promise<HostTerminalRunResult>;
        launchPromise = runLaunch(request).finally(() => {
            if (activeLaunchesBySessionId.get(sessionId) === launchPromise) {
                activeLaunchesBySessionId.delete(sessionId);
            }
        });
        activeLaunchesBySessionId.set(sessionId, launchPromise);
        return launchPromise;
    }) satisfies TerminalRuntimeLaunch;

    return {
        ...cloudSourceBinding,
        resolveTerminalPresentation,
        terminalRuntime: Object.freeze({ launch }),
        externalSession: null,
        attach,
        handoff,
        fork,
    };
}
