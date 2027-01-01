import { readEffectiveAgentSessionCompactionCapability } from '@happier-dev/agents';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentSessionGoalControl, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginAgentContributionV2 } from '@happier-dev/protocol';

export type AgentSessionCapabilities = NonNullable<
    Extract<PluginAgentContributionV2, Readonly<{ primary: 'sessions' }>>['capabilities']['sessions']
>;

export type NativeAgentSessionCancellation =
    | Readonly<{ declared: false; explicitCancellationUnsupported?: true }>
    | Readonly<{
        declared: true;
        cancel: NonNullable<AgentSessionRuntime['cancel']>;
    }>;

export function resolveNativeAgentSessionCancellation(
    agentId: string,
    capabilities: AgentSessionCapabilities,
    session: AgentSessionRuntime,
): NativeAgentSessionCancellation {
    if (session.explicitTurnCancellationSupported === false) return { declared: false, explicitCancellationUnsupported: true };
    if (capabilities.cancel !== true) return { declared: false };
    const cancel = session.cancel;
    if (typeof cancel !== 'function') {
        throw new PluginError({
            code: 'agent_session_cancellation_contract_mismatch',
            message: `Native Agent '${agentId}' declares sessions.cancel but its session runtime does not implement cancel`,
        });
    }
    return {
        declared: true,
        cancel: (request, options) => cancel.call(session, request, options),
    };
}

export type NativeAgentSessionConfiguration =
    | Readonly<{ declared: false }>
    | Readonly<{
        declared: true;
        updateConfiguration: NonNullable<AgentSessionRuntime['updateConfiguration']>;
    }>;

export function resolveNativeAgentSessionConfiguration(
    agentId: string,
    capabilities: AgentSessionCapabilities,
    session: AgentSessionRuntime,
): NativeAgentSessionConfiguration {
    if (capabilities.configuration !== true) return { declared: false };
    const updateConfiguration = session.updateConfiguration;
    if (typeof updateConfiguration !== 'function') {
        throw new PluginError({
            code: 'agent_session_configuration_contract_mismatch',
            message: `Native Agent '${agentId}' declares sessions.configuration but its session runtime does not implement updateConfiguration`,
        });
    }
    return {
        declared: true,
        updateConfiguration: (request, options) => options === undefined
            ? updateConfiguration.call(session, request)
            : updateConfiguration.call(session, request, options),
    };
}

export type NativeAgentSessionCompaction = Readonly<{
    capability: import('@happier-dev/protocol/plugins/agents').AgentSessionCompactionCapability | null;
    compact?: NonNullable<AgentSessionRuntime['compact']>;
}>;

export function resolveNativeAgentSessionCompaction(
    agentId: string,
    capabilities: AgentSessionCapabilities,
    session: AgentSessionRuntime,
): NativeAgentSessionCompaction {
    const capability = readEffectiveAgentSessionCompactionCapability({
        declaredCapability: capabilities.compaction,
        publishedSessionCapabilities: session.runtimeCapabilities?.sessionCapabilities,
    });
    if (capability?.manual !== true && capability?.idle?.mode !== 'host') return { capability };
    const compact = session.compact;
    if (typeof compact !== 'function') {
        throw new PluginError({
            code: 'agent_session_manual_compaction_contract_mismatch',
            message: `Native Agent '${agentId}' publishes ${capability.manual ? 'manual' : 'host idle'} compaction support but its session runtime does not implement compact`,
        });
    }
    return { capability, compact: (request, options) => options === undefined
        ? compact.call(session, request)
        : compact.call(session, request, options) };
}

/** The opened runtime, including transport suppression, owns native Goal availability. */
export function resolveNativeAgentSessionGoals(
    session: AgentSessionRuntime,
    capabilities: AgentSessionCapabilities,
    factoryGoals?: AgentSessionGoalControl,
): AgentSessionGoalControl | undefined {
    return capabilities.goals?.active && session.nativeGoalControlsSupported !== false
        ? session.goals ?? factoryGoals
        : undefined;
}
