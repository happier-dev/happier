import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet } from 'react-native-unistyles';

import { FACTORY_CLOUD_APP_URL, FACTORY_CLOUD_QUALIFIED_PURPOSE, readFactoryWorkspace, type FactoryWorkspaceKind } from '@happier-dev/plugins-droid/cloud-identity';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { t, tLoose } from '@/text';

import type { AgentCloudEnvironmentProps, AgentCloudUi } from '../agentCloudUi';

const factoryText = (key: string) => tLoose(`newSession.factoryCloud.${key}`);

function FactoryWorkspaceField({ value, onChange }: AgentCloudEnvironmentProps) {
    const saved = readFactoryWorkspace(value);
    const [emptyKind, setEmptyKind] = React.useState<FactoryWorkspaceKind>(saved?.kind ?? 'environment');
    const kind = saved?.kind ?? emptyKind;
    const selectKind = (next: FactoryWorkspaceKind) => {
        if (next === kind) return;
        setEmptyKind(next);
        onChange('');
    };
    const label = factoryText(kind === 'environment' ? 'environmentId' : 'computerId');
    return (
        <View style={styles.section}>
            <SegmentedTabBar<FactoryWorkspaceKind>
                tabs={[{ id: 'environment', label: t('newSession.cloudWhere.environment') }, { id: 'computer', label: factoryText('computer') }]}
                role="radiogroup" testIDPrefix="new-session-factory-cloud-target" activeTabId={kind} onSelectTab={selectKind} />
            <Text variant="label">{label}</Text>
            <FieldTextInput testID="new-session-factory-cloud-workspace-id" value={saved?.id ?? ''} accessibilityLabel={label} autoCapitalize="none" monospace
                onChangeText={next => {
                    const target = `${kind}:${next.trim()}`;
                    onChange(readFactoryWorkspace(target) ? target : '');
                }} />
        </View>
    );
}

const FactoryCloudReadiness: AgentCloudUi['Readiness'] = ({ controller, awaitingWake, awaitingPreparation, credentialReadiness }) => {
    const router = useRouter();
    if (awaitingPreparation || awaitingWake) return null;
    if (controller === 'missing') return <Text variant="meta">{t('newSession.cloudWhere.controllerRequired')}</Text>;
    if (credentialReadiness?.status === 'checking') return <Text variant="meta" accessibilityLiveRegion="polite">{t('common.loading')}</Text>;
    const fact = credentialReadiness?.status === 'observed' ? credentialReadiness.fact : null;
    if (fact?.kind === 'personal' && fact.usable === true) return null;
    return (
        <View style={styles.section}>
            <Text variant="meta" accessibilityLiveRegion="polite">{fact?.kind === 'personal' ? factoryText('connect') : t('common.unavailable')}</Text>
            {fact?.kind === 'personal' ? <RoundButton size="small" display="inverted" title={t('settings.connectedServices')}
                onPress={() => router.push(SETTINGS_ROUTES.connectedServices as never)} /> : null}
        </View>
    );
};

export const droidCloudUi: AgentCloudUi = {
    label: () => factoryText('title'),
    title: () => factoryText('title'),
    environmentRequired: () => factoryText('workspaceRequired'),
    consequence: () => factoryText('consequence'),
    Environment: FactoryWorkspaceField,
    credentialPurpose: FACTORY_CLOUD_QUALIFIED_PURPOSE,
    Readiness: FactoryCloudReadiness,
    readHeader(descriptor, providerSessionId) {
        if (descriptor.agent.source !== 'cloud') return null;
        const id = providerSessionId ?? (typeof descriptor.agent.providerSessionId === 'string' ? descriptor.agent.providerSessionId : null);
        return {
            navigation: { label: factoryText('open'), url: FACTORY_CLOUD_APP_URL },
            copy: id ? [{ id: 'id', label: t('sessionInfo.copyProviderSessionId'), value: id }] : [],
            waiting: factoryText('waiting'),
            paused: () => factoryText('paused'),
        };
    },
};

const styles = StyleSheet.create(theme => ({
    section: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, gap: theme.space.s8 },
}));
