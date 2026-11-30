import React from 'react';
import { Platform, View } from 'react-native';
import { useRouter } from 'expo-router';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { AcpCatalogSettingsSections } from '@/components/settings/acpCatalog/AcpCatalogSettingsSections';
import { ProviderSetupFlow } from '@/components/settings/providers/setup/ProviderSetupFlow';
import { AGENT_IDS, getAgentCore } from '@/agents/catalog/catalog';
import { useSetting, useSettingMutable } from '@/sync/domains/state/storage';
import { ReorderableList } from '@/components/ui/reorderableList/ReorderableList';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { mergeBackendTargetKeyOrder, sortItemsByBackendTargetKeyOrder } from '@/sync/domains/sessionAuthoring/backendTargetOrdering';
import { t } from '@/text';
import { buildBackendTargetKey } from '@happier-dev/protocol';

const PROVIDER_SETTINGS_AGENT_IDS = AGENT_IDS.filter((agentId) => agentId !== 'customAcp');
const PROVIDERS = PROVIDER_SETTINGS_AGENT_IDS.map((agentId) => ({
    id: buildBackendTargetKey({ kind: 'builtInAgent', agentId }),
    agentId,
}));

export default React.memo(function ProviderSettingsIndexScreen() {
    const router = useRouter();
    const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
    const [backendOrderTargetKeys, setBackendOrderTargetKeys] = useSettingMutable('backendOrderTargetKeysV1');
    const providers = React.useMemo(() => sortItemsByBackendTargetKeyOrder(
        PROVIDERS, backendOrderTargetKeys ?? [], (provider) => provider.id,
    ), [backendOrderTargetKeys]);
    const onReorderIds = React.useCallback((ids: string[]) => {
        setBackendOrderTargetKeys(mergeBackendTargetKeyOrder(backendOrderTargetKeys ?? [], ids));
        return 'applied' as const;
    }, [backendOrderTargetKeys, setBackendOrderTargetKeys]);

    return (
        <ItemList style={{ paddingTop: 0 }}>
            <ItemGroup
                title={t('settingsProviders.title')}
                footer={t('settingsProviders.footer')}
            >
                <ReorderableList
                    items={providers}
                    longPressMs={Platform.OS === 'web' ? 0 : 200}
                    onReorderIds={onReorderIds}
                    renderItem={({ item: { agentId }, index, renderDragHandle }) => {
                        const core = getAgentCore(agentId);
                        const targetKey = buildBackendTargetKey({ kind: 'builtInAgent', agentId });
                        const isEnabled = backendEnabledByTargetKey?.[targetKey] !== false;
                        const state = isEnabled ? t('settingsProviders.stateEnabled') : t('settingsProviders.stateDisabled');
                        const channel = core.availability.experimental ? t('settingsProviders.channelExperimental') : t('settingsProviders.channelStable');
                        return (
                            <Item
                                key={agentId}
                                title={t(core.displayNameKey)}
                                subtitle={`${state} • ${channel}`}
                                icon={<AgentIcon agentId={agentId} size={29} />}
                                onPress={() => router.push(`/settings/providers/${agentId}`)}
                                showDivider={index < providers.length - 1}
                                rightElementOutsidePressable
                                rightElement={renderDragHandle({
                                    testID: `provider-order-handle:${agentId}`,
                                    accessibilityLabel: `${t('common.reorder')}: ${t(core.displayNameKey)}`,
                                    children: <View style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
                                        <Icon name="dots-six-vertical" size={ICON_SIZE.md} />
                                    </View>,
                                })}
                            />
                        );
                    }}
                />
            </ItemGroup>
            <ProviderSetupFlow providerIds={PROVIDER_SETTINGS_AGENT_IDS} />
            <AcpCatalogSettingsSections />
        </ItemList>
    );
});
