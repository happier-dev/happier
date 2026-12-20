import * as React from 'react';
import {
    readExternalSessionsAutoLinkSourcePolicyV1,
    readExternalSessionsSettingsV1,
} from '@happier-dev/protocol/sessions/external/followLifecycleV1';
import type {
    ExternalSessionsAutoLinkSourceRowV1,
    PluginSessionHookManagementDiagnosticV1,
} from '@happier-dev/protocol/sessions/external/hookManagementV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';

import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { storage } from '@/sync/domains/state/storageStore';

import type {
    ExternalSessionsAutoLinkSourceDescriptor,
    ExternalSessionsQualifiedAgent,
} from './externalSessionsIntegrationModel';

type KnownExternalSessionsAgent = Readonly<{
    agent: ExternalSessionsQualifiedAgent;
    agentTitle: string;
}>;

type ExternalSessionsAutoLinkSourceScope = Readonly<{
    machineId: string;
    agent?: ExternalSessionsQualifiedAgent;
}>;

export function useExternalSessionsAutoLinkSources(params: Readonly<{
    rawSettings: unknown;
    knownAgents: readonly KnownExternalSessionsAgent[];
    inventory?: readonly ExternalSessionsAutoLinkSourceRowV1[] | null;
    inventoryDiagnostic?: PluginSessionHookManagementDiagnosticV1;
    enabled?: boolean;
    accountOperationsAvailable?: boolean;
    scope?: ExternalSessionsAutoLinkSourceScope;
}>): readonly ExternalSessionsAutoLinkSourceDescriptor[] {
    const scopedMachineId = params.scope?.machineId;
    const scopedAgentKey = params.scope?.agent && buildQualifiedPluginContributionKey(params.scope.agent);
    const writeSetting = useSettingActionWriter();
    const agentTitleByKey = React.useMemo(
        () => new Map(params.knownAgents.map((knownAgent) => [
            buildQualifiedPluginContributionKey(knownAgent.agent),
            knownAgent.agentTitle,
        ] as const)),
        [params.knownAgents],
    );

    return React.useMemo(() => {
        if (params.enabled === false || params.inventoryDiagnostic) return [];
        const policies = readExternalSessionsSettingsV1(params.rawSettings)?.autoLinkSourcePolicies ?? [];
        const sources = params.inventory ?? [];
        const persistedOnly = policies.filter(policy => !readExternalSessionsAutoLinkSourcePolicyV1(sources, policy))
            .map(policy => ({ ...policy, agent: policy.qualifiedIdentity.agent, sourceDisplayLabel: undefined, canChange: true }));
        return [...sources, ...persistedOnly].flatMap(source => {
            const { machineId, qualifiedIdentity, sourcePolicyId, agent, sourceDisplayLabel } = source;
            const agentKey = buildQualifiedPluginContributionKey(agent);
            if ((scopedMachineId !== undefined && machineId !== scopedMachineId)
                || (scopedAgentKey !== undefined && agentKey !== scopedAgentKey)) return [];
            const identity = { machineId, qualifiedIdentity, sourcePolicyId };
            const enabled = readExternalSessionsAutoLinkSourcePolicyV1(policies, identity) !== undefined;
            const canChange = params.accountOperationsAvailable !== false && source.canChange;
            return [{
                machineId, agent, sourcePolicyId, sourceDisplayLabel, enabled, canChange,
                agentTitle: agentTitleByKey.get(agentKey) ?? `${agent.localId} (${agent.pluginId})`,
                setEnabled: async (nextEnabled: boolean) => {
                    if (!canChange || nextEnabled === enabled) return;
                    const settingsVersion = storage.getState().settingsVersion;
                    if (settingsVersion === null) throw new Error('Account settings version is unavailable');
                    requireActionSuccess(await writeSetting({ anchor: 'externalSessions.autoLinkSources' }, {
                        ...identity,
                        ...(nextEnabled ? { enabledAtMs: Date.now() } : {}),
                    }, { expectedSettingsVersion: settingsVersion }));
                },
            }];
        });
    }, [
        agentTitleByKey,
        params.accountOperationsAvailable,
        params.enabled,
        params.inventory,
        params.inventoryDiagnostic,
        params.rawSettings,
        scopedAgentKey,
        scopedMachineId,
        writeSetting,
    ]);
}
