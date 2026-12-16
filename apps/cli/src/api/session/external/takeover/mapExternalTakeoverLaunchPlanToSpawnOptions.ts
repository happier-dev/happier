import type {
    AgentExternalSessionTakeoverLaunchPlan,
    AgentExternalSessionsResolvedIdentity,
} from '@happier-dev/plugin-sdk/sessions/external';
import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';

import type { ResolvedAgentContribution } from '@/plugins/projection/registry/types';
import { isSessionControlEnvKey } from '@/session/runtime/control/sessionControlEnvironment';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';

type ExternalTakeoverTargetAgent = Pick<
    ResolvedAgentContribution,
    'id' | 'identity' | 'hostAccess'
>;

function readDeclaredProcessEnvironmentKeys(
    targetAgent: ExternalTakeoverTargetAgent,
): ReadonlySet<string> {
    return new Set(
        (targetAgent.hostAccess?.required ?? []).flatMap((request) => (
            request.capability === 'process'
                ? request.scope.envKeys ?? []
                : []
        )),
    );
}

export function mapExternalTakeoverLaunchPlanToSpawnOptions(params: Readonly<{
    plan: AgentExternalSessionTakeoverLaunchPlan;
    /**
     * Host-authoritative local target selected before the durable takeover
     * request is admitted. Plugin launch plans may describe provider context,
     * but never choose the process working directory.
     */
    targetDirectory: string;
    terminal?: SpawnSessionOptions['terminal'];
    resolvedIdentity: AgentExternalSessionsResolvedIdentity;
    linkedSessionId: string;
    targetAgent: ExternalTakeoverTargetAgent;
}>): SpawnSessionOptions | null {
    const environmentVariables = params.plan.environmentVariables;
    if (environmentVariables) {
        const declaredKeys = readDeclaredProcessEnvironmentKeys(
            params.targetAgent,
        );
        if (Object.keys(environmentVariables).some((key) => (
            !declaredKeys.has(key)
            || isSessionControlEnvKey(key)
        ))) {
            return null;
        }
    }

    const agentTarget = AgentExecutionTargetV1Schema.safeParse({
        kind: 'agent',
        identity: params.targetAgent.identity,
    });
    if (!agentTarget.success) return null;

    // The descriptor is Agent-owned and already validated at the takeover
    // boundary. Generic host code carries it opaquely into canonical spawn.
    const runtimeDescriptorV1 = params.plan.runtimeDescriptorV1;

    return {
        directory: params.targetDirectory,
        agentTarget: agentTarget.data,
        existingSessionId: params.linkedSessionId,
        attachMetadataIdentityPolicy: 'replace_with_runtime_identity',
        resume: params.resolvedIdentity.remoteSessionId,
        approvedNewDirectoryCreation: true,
        ...(params.terminal ? { terminal: params.terminal } : {}),
        ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
        ...(environmentVariables
            ? { environmentVariables: { ...environmentVariables } }
            : {}),
    };
}
