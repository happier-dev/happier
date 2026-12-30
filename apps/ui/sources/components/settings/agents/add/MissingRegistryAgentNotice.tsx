import * as React from 'react';
import { View } from 'react-native';
import { isCustomAcpAgentContributionIdentityV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { BUILT_IN_ACP_REGISTRY_SOURCE_V1, readBuiltInAcpRegistryDefinitionIdV1 } from '@happier-dev/protocol/registries/registrySourcesV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { WarningActionBanner } from '@/components/sessions/shell/view/WarningActionBanner';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import { useRegistryItem } from '@/registries/useRegistryItem';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useAcpCatalogForServer } from '@/sync/store/useAcpCatalog';
import { t } from '@/text';

import { addRegistryAgent } from './addRegistryAgent';

type RegistryAgentReference = Readonly<{
    kind: 'agent';
    sourceId: string;
    itemId: string;
    definitionId: string;
    name: string;
}>;

// Retained built-in choices carry only the definition id, before the Account has registry provenance.
const RELEASED_REGISTRY_AGENT: RegistryAgentReference = {
    kind: 'agent',
    sourceId: BUILT_IN_ACP_REGISTRY_SOURCE_V1.id,
    itemId: 'goose',
    definitionId: readBuiltInAcpRegistryDefinitionIdV1('goose'),
    name: 'Goose',
};

function MissingRegistryAgentAdd({ reference, scope }: Readonly<{
    reference: RegistryAgentReference;
    scope: ServerAccountScope;
}>) {
    const { kind, sourceId, itemId } = reference;
    const read = useRegistryItem({ kind, sourceId, itemId }, true, { scope });
    const execution = useMountedActionExecution(scope);
    const item = read.item;
    const agent = item?.payload.kind === 'agent' ? item.payload.agent : null;

    return <WarningActionBanner
        testID="missing-registry-agent"
        title={t('capabilities.agentAdd.requiredOnce', { name: agent?.name ?? reference.name })}
        body={read.error ? t('capabilities.agentAdd.detail.readFailed') : undefined}
        content={<View style={{ alignItems: 'flex-start' }}>
            <RoundButton
                testID="missing-registry-agent-add"
                title={read.error ? t('capabilities.agentAdd.detail.retry') : t('capabilities.agentAdd.addAgent')}
                size="small"
                loading={read.loading}
                disabled={!execution.ready || Boolean(item?.summary.problem)
                    || (!read.error && (!agent || read.stale))}
                action={async () => {
                    if (read.error) {
                        await read.refresh();
                        return;
                    }
                    if (!item || !agent || item.summary.problem || read.stale) return;
                    try {
                        await addRegistryAgent({
                            row: item.summary,
                            agent,
                            machines: [],
                            choice: 'firstUse',
                            execute: execution.execute,
                            isCurrent: execution.isCurrent,
                        });
                    } catch (error) {
                        if (execution.isCurrent()) Modal.alert(t('common.error'),
                            error instanceof Error ? error.message : t('capabilities.add.addFailed'));
                    }
                }}
            />
        </View>}
    />;
}

function RegistryAgentDefinitionNotice({ reference, serverId, scope }: Readonly<{
    reference: RegistryAgentReference;
    serverId?: string | null;
    scope?: ServerAccountScope | null;
}>) {
    const { snapshot, catalog } = useAcpCatalogForServer(serverId, scope);
    if (!snapshot || snapshot.stale || catalog.status !== 'ready'
        || catalog.record.definitions.some(definition => definition.id === reference.definitionId)) return null;

    return <MissingRegistryAgentAdd reference={reference} scope={snapshot.scope} />;
}

export function isRetainedRegistryAgentTarget(backendTarget: PersistedBackendTargetRefV2 | null | undefined): boolean {
    if (!backendTarget) return false;
    const definitionId = backendTarget.kind === 'backend' ? backendTarget.configuredBackendId
        : isCustomAcpAgentContributionIdentityV1(backendTarget.identity) ? backendTarget.definitionId : undefined;
    return definitionId === RELEASED_REGISTRY_AGENT.definitionId;
}

export function MissingRegistryAgentNotice({ backendTarget, serverId, scope }: Readonly<{
    backendTarget: PersistedBackendTargetRefV2 | null | undefined;
    serverId?: string | null;
    scope?: ServerAccountScope | null;
}>) {
    if (!isRetainedRegistryAgentTarget(backendTarget)) return null;
    return <RegistryAgentDefinitionNotice reference={RELEASED_REGISTRY_AGENT} serverId={serverId} scope={scope} />;
}
