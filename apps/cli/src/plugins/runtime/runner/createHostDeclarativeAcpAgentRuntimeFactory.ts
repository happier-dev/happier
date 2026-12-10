import { createAcpAgentRuntime, type AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

import type { NormalizedPluginDeclarativeAcpRuntime } from '@/agent/acp/runtime/definition/plugin';

export function createHostDeclarativeAcpAgentRuntimeFactory(
    runtime: NormalizedPluginDeclarativeAcpRuntime,
    options: Readonly<{ executionRunContextV1: boolean; cloudFactory?: AgentRuntimeFactory }>,
): AgentRuntimeFactory {
    return async (context) => {
        const local = createAcpAgentRuntime(runtime, options);
        if (!options.cloudFactory) return local;

        const cloudSessions = (await options.cloudFactory(context)).sessions;
        if (!cloudSessions?.resolveRetainedSourceDescriptor || typeof cloudSessions.open !== 'function') {
            throw new Error('Declared Cloud Agent factory must provide Session open and descriptor resolution');
        }
        const localSessions = local.sessions!;
        const resolveCloudDescriptor = cloudSessions.resolveRetainedSourceDescriptor.bind(cloudSessions);
        const sessions: NonNullable<typeof local.sessions> = {
            ...localSessions,
            ...(cloudSessions.cloudCredentialPurpose ? { cloudCredentialPurpose: cloudSessions.cloudCredentialPurpose } : {}),
            resolveRetainedSourceDescriptor(selection) {
                if (selection.source !== 'cloud') return null;
                const descriptor = resolveCloudDescriptor(selection);
                return descriptor?.agent.source === 'cloud' ? descriptor : null;
            },
            ...(cloudSessions.resolveTerminalPresentation ? {
                async resolveTerminalPresentation(selection, services) {
                    if (selection.runtimeDescriptorV1?.agent.source !== 'cloud') return { kind: 'none' as const };
                    return await cloudSessions.resolveTerminalPresentation!(selection, services);
                },
            } : {}),
            open(request, sessionContext) {
                const owner = request.runtimeDescriptorV1?.agent.source === 'cloud' ? cloudSessions : localSessions;
                return owner.open(request, sessionContext);
            },
        };
        return Object.freeze({ ...local, sessions: Object.freeze(sessions) });
    };
}
