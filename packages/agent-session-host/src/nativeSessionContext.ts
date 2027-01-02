import { resolveAgentContributionQualifiedId } from '@happier-dev/agents/runtime/identity/routing';
import type { PluginInvocationContext, PluginServices } from '@happier-dev/plugin-sdk';
import type { AgentSessionHostServices, AgentSessionRuntimeContext, AgentSessionRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

type NativeAgentSessionInvocationFacts = Pick<PluginInvocationContext, 'requestId' | 'requesterAccount' | 'agentCaller' | 'authority'>;

/** Compose the same Agent Session context from each host's admitted services. */
export function composeNativeAgentSessionRuntimeContext(params: Readonly<{
    identity: Readonly<{
        pluginId: string;
        pluginVersion: string;
        agentId: string;
    }>;
    contributionId: string;
    invokedAtMs: number;
    sessionId: string;
    signal: AbortSignal;
    services: PluginServices;
    /** Long-lived runtimes read the exact active effect instead of retaining the opener's authority. */
    readInvocation?: () => NativeAgentSessionInvocationFacts | undefined;
    sessionServices: AgentSessionHostServices;
    ui: AgentSessionRuntimeContext['ui'];
    protocols: AgentSessionRuntimeContext['protocols'];
    workState: AgentSessionRuntimeContext['workState'];
    registerOpeningStop?: AgentSessionRuntimeContext['registerOpeningStop'];
}>): AgentSessionRuntimeContext {
    const { readInvocation } = params;
    const invocation = readInvocation ? {
        get requestId() { return readInvocation()?.requestId; },
        get requesterAccount() { return readInvocation()?.requesterAccount; },
        get agentCaller() { return readInvocation()?.agentCaller; },
        get authority() { return readInvocation()?.authority; },
    } : undefined;
    const context: AgentSessionRuntimeContext = {
        plugin: Object.freeze({
            id: params.identity.pluginId,
            version: params.identity.pluginVersion,
        }),
        contribution: Object.freeze({
            id: params.contributionId,
            qualifiedId: resolveAgentContributionQualifiedId({
                pluginId: params.identity.pluginId,
                localId: params.contributionId,
            }),
        }),
        surface: 'agent' as const,
        invokedAtMs: params.invokedAtMs,
        session: Object.freeze({
            id: params.sessionId,
            services: params.sessionServices,
        }),
        signal: params.signal,
        services: params.services,
        ui: params.ui,
        agent: Object.freeze({ id: params.identity.agentId }),
        protocols: params.protocols,
        workState: params.workState,
        ...(params.registerOpeningStop ? { registerOpeningStop: params.registerOpeningStop } : {}),
    };
    if (invocation) Object.defineProperties(context, Object.getOwnPropertyDescriptors(invocation));
    return Object.freeze(context);
}

/** Project the installed Agent's contribution for a selected vendor conversation or environment. */
export function resolveNativeCloudSessionSource(
    sessions: AgentSessionRuntimeFactory,
    selection: Parameters<NonNullable<AgentSessionRuntimeFactory['resolveCloudSourceDescriptor']>>[0],
) {
    const descriptor = sessions.resolveCloudSourceDescriptor?.(selection);
    if (!descriptor) return null;
    return { descriptor,
        ...(descriptor.agent.source === 'cloud' && sessions.cloudCredentialPurpose
            ? { cloudCredentialPurpose: sessions.cloudCredentialPurpose } : {}),
        ...(descriptor.agent.source === 'cloud' && sessions.cloudCliCredentialPurpose
            ? { cloudCliCredentialPurpose: sessions.cloudCliCredentialPurpose } : {}),
    };
}
