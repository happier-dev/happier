import { composeNativeAgentSessionRuntimeContext, openNativeAgentSessionUntilAbort } from '@happier-dev/agent-session-host';
import {
    resolveNativeAgentSessionCancellation,
    resolveNativeAgentSessionCompaction,
    resolveNativeAgentSessionConfiguration,
    resolveNativeAgentSessionGoals,
} from '@happier-dev/agent-session-host/nativeSessionCapabilities';
import {
    createNativeAgentSessionOperations, type NativeAgentSessionDirectFacets,
} from '@happier-dev/agent-session-host/nativeSessionOperations';
import { createUnavailablePresentation } from '@happier-dev/agent-session-host/pluginServices';
import type { NativeSessionOperations } from '@happier-dev/agent-session-host/nativeSessionOperationTypes';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentSessionHostServices, AgentSessionOpenRequest, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';

import type { activateHomeCloudAgent } from './homeCloudAgentCatalog';
import type { createHomeCloudInvocationServices } from './homeCloudInvocationServices';

type ActivatedCloudAgent = NonNullable<Awaited<ReturnType<typeof activateHomeCloudAgent>>>;
type OperationOptions = Omit<Parameters<typeof createNativeAgentSessionOperations>[0],
    'session' | 'expectedSessionId' | 'expectedProviderSessionId' | 'directFacets' | 'initialConfiguration'
    | 'disposeRuntimeScope' | 'publications'>;
type PublisherFacets = Pick<NativeAgentSessionDirectFacets, 'createCloudTranscriptProjection'>
    & Pick<AgentSessionHostServices['transcripts'], 'publishSessionEvent'>;

function localSessionServiceUnavailable(): never {
    throw new PluginError({ code: 'plugin_host_service_unavailable', effectAttempted: false });
}

async function localSessionOperationUnavailable(): Promise<never> {
    return localSessionServiceUnavailable();
}

export function bindHomeCloudSessionServices(
    publisher: Pick<PublisherFacets, 'publishSessionEvent'>,
    features: AgentSessionHostServices['features'],
    publications: Pick<NonNullable<Parameters<typeof createNativeAgentSessionOperations>[0]['publications']>, 'services'>,
    bindTurnUsage: AgentSessionHostServices['bindTurnUsage'],
    inputFiles?: AgentSessionHostServices['inputFiles'],
): AgentSessionHostServices {
    return {
        ...publications.services,
        bindTurnUsage,
        inputFiles,
        features,
        sessionHooks: {
            observeSessionHook: localSessionOperationUnavailable,
            startServer: localSessionOperationUnavailable,
            resolveForwarderAssets: localSessionOperationUnavailable,
            createPluginDir: localSessionOperationUnavailable,
            disposePluginDir: localSessionOperationUnavailable,
            publishProviderTranscript: localSessionOperationUnavailable,
        },
        transcripts: {
            fileFollow: { follow: localSessionOperationUnavailable },
            reconcileSourceIdentities: localSessionOperationUnavailable,
            publishSessionEvent: publisher.publishSessionEvent,
        },
        accountUsage: {
            resolveSourceContext: async () => null,
            recordSnapshot: async () => ({ status: 'unavailable', reason: 'session_scope_unavailable' }),
            adoptProvisionalRecord: async () => ({ status: 'unavailable', reason: 'session_scope_unavailable' }),
        },
        mcp: { resolveServers: async () => [] },
        workflowActivity: { publishHeadlines: localSessionOperationUnavailable },
        toolExecution: { before: async () => ({ status: 'rejected', code: 'plugin_host_service_unavailable' }) },
        subagents: { observe: localSessionOperationUnavailable },
    };
}

/** Open the activated Cloud contribution on the host that owns its provider connection. */
export function createCloudNativeRuntimeContext(
    agent: ActivatedCloudAgent, sessionId: string, signal: AbortSignal,
    invocationServices: ReturnType<typeof createHomeCloudInvocationServices>,
    sessionServices: AgentSessionHostServices,
) {
    return composeNativeAgentSessionRuntimeContext({
        identity: agent.identity,
        contributionId: agent.localId,
        sessionId,
        invokedAtMs: Date.now(),
        signal,
        services: invocationServices.services,
        readInvocation: invocationServices.readInvocation,
        sessionServices,
        ui: createUnavailablePresentation(),
        protocols: { acp: { open: localSessionOperationUnavailable } },
        workState: { publisher: localSessionServiceUnavailable },
    });
}

/** Bind the admitted Home publisher to the same Session operations as the CLI host. */
export async function openHomeCloudNativeSession(params: Readonly<{
    agent: ActivatedCloudAgent;
    request: Extract<AgentSessionOpenRequest, { kind: 'create' | 'resume' }>;
    signal: AbortSignal;
    openSignal: AbortSignal;
    invocationServices: ReturnType<typeof createHomeCloudInvocationServices>;
    features: AgentSessionHostServices['features'];
    publications: NonNullable<Parameters<typeof createNativeAgentSessionOperations>[0]['publications']>;
    operations: OperationOptions;
    openRuntime?(request: Extract<AgentSessionOpenRequest, { kind: 'create' | 'resume' }>): AgentSessionRuntime | Promise<AgentSessionRuntime>;
    publisher: PublisherFacets;
    reportCleanupFailure(error: unknown): void;
}>): Promise<Readonly<{
    runtime: NativeSessionOperations;
    explicitTurnCancellationSupported: boolean;
    stopTargetsRun: boolean;
}>> {
    const { agent, request, publisher, publications, invocationServices } = params;
    try {
        if (request.runtimeDescriptorV1?.agent.source !== 'cloud') {
            throw new PluginError({ code: 'target_unavailable', effectAttempted: false });
        }
        const { agentId } = agent.identity;
        const capabilities = agent.capabilities.sessions;
        const context = createCloudNativeRuntimeContext(agent, request.sessionId, params.signal, invocationServices,
            bindHomeCloudSessionServices(publisher, params.features, publications,
                params.operations.usagePublisher ? read => invocationServices.bindTurnUsage(read) : undefined, invocationServices.inputFiles));
        const session = await openNativeAgentSessionUntilAbort(
            () => params.openRuntime ? Promise.resolve(params.openRuntime(request)) : agent.sessions.open(request, context),
            AbortSignal.any([params.openSignal, context.signal]),
        );
        try {
            const cancellation = resolveNativeAgentSessionCancellation(agentId, capabilities, session);
            const { operations } = createNativeAgentSessionOperations({
                ...params.operations,
                publications,
                session,
                expectedSessionId: request.sessionId,
                ...(request.kind === 'resume' ? { expectedProviderSessionId: request.providerSessionId } : {}),
                initialConfiguration: request.configuration,
                disposeRuntimeScope: agent.dispose,
                directFacets: {
                    createCloudTranscriptProjection: publisher.createCloudTranscriptProjection,
                    context,
                    cwd: request.cwd,
                    connectedAccounts: request.connectedAccounts ?? [],
                    capabilities,
                    cancellation,
                    configuration: resolveNativeAgentSessionConfiguration(agentId, capabilities, session),
                    compaction: resolveNativeAgentSessionCompaction(agentId, capabilities, session),
                    goals: resolveNativeAgentSessionGoals(session, capabilities),
                },
            });
            return {
                runtime: operations,
                explicitTurnCancellationSupported: cancellation.declared,
                stopTargetsRun: session.cloudStopTargetsRun === true,
            };
        } catch (error) {
            await Promise.resolve().then(() => session.dispose('runtime_recovery')).catch(params.reportCleanupFailure);
            throw error;
        }
    } catch (error) {
        await agent.dispose().catch(params.reportCleanupFailure);
        throw error;
    }
}
