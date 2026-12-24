import { createAcpAgentRuntime, type AgentRuntime, type AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

import type { NormalizedPluginDeclarativeAcpRuntime } from '@/agent/acp/runtime/definition/plugin';

export function createHostDeclarativeAcpAgentRuntimeFactory(
    runtime: NormalizedPluginDeclarativeAcpRuntime,
    options: Readonly<{ cloudFactory?: AgentRuntimeFactory }> = {},
): AgentRuntimeFactory {
    return async (context) => {
        if (!options.cloudFactory) return createAcpAgentRuntime(runtime);

        const cloudSessions = (await options.cloudFactory(context)).sessions;
        if (!cloudSessions?.resolveCloudSourceDescriptor || typeof cloudSessions.open !== 'function') {
            throw new Error('Declared Cloud Agent factory must provide Session open and descriptor resolution');
        }
        const resolveCloudDescriptor = cloudSessions.resolveCloudSourceDescriptor.bind(cloudSessions);
        const local = createAcpAgentRuntime(runtime, {
            openCloudSession: (request, sessionContext) => cloudSessions.open(request, sessionContext) });
        return Object.freeze({ sessions: Object.freeze({
            ...local.sessions!,
            ...(cloudSessions.cloudCredentialPurpose ? { cloudCredentialPurpose: cloudSessions.cloudCredentialPurpose } : {}),
            resolveCloudSourceDescriptor(selection) {
                const descriptor = resolveCloudDescriptor(selection);
                return descriptor?.agent.source === 'cloud' ? descriptor : null;
            },
            ...(cloudSessions.resolveTerminalPresentation ? {
                async resolveTerminalPresentation(selection, services) {
                    if (selection.runtimeDescriptorV1?.agent.source !== 'cloud') return { kind: 'none' as const };
                    return await cloudSessions.resolveTerminalPresentation!(selection, services);
                },
            } : {}),
        } satisfies NonNullable<AgentRuntime['sessions']>) });
    };
}
