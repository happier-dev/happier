import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
    DEVIN_CLOUD_CREDENTIAL_PURPOSE, formatDevinCloudEnvironment,
    readDevinCloudDescriptor, readDevinCloudEnvironment,
} from '@happier-dev/plugins-devin/agent';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { AgentCloudEnvironmentProps, AgentCloudUi } from '../agentCloudUi';

function DevinCloudEnvironmentField({ value, onChange }: AgentCloudEnvironmentProps) {
    const saved = readDevinCloudEnvironment(value);
    const [organizationId, setOrganizationId] = React.useState(saved?.organizationId ?? '');
    const [repo, setRepo] = React.useState(saved?.repo ?? '');
    const organizationLabel = t('newSession.devinCloud.organization');
    const repoLabel = t('newSession.devinCloud.repository');
    return (
        <View style={styles.section}>
            <Text variant="label">{organizationLabel}</Text>
            <FieldTextInput
                testID="new-session-devin-cloud-organization"
                value={organizationId}
                accessibilityLabel={organizationLabel}
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={next => {
                    setOrganizationId(next);
                    onChange(formatDevinCloudEnvironment({ organizationId: next.trim(), repo: repo.trim() }));
                }}
            />
            <Text variant="label">{repoLabel}</Text>
            <FieldTextInput
                testID="new-session-devin-cloud-repository"
                value={repo}
                accessibilityLabel={repoLabel}
                placeholder="owner/repository"
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={next => {
                    setRepo(next);
                    onChange(formatDevinCloudEnvironment({ organizationId: organizationId.trim(), repo: next.trim() }));
                }}
            />
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    section: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, gap: theme.space.s8 },
}));

export const devinCloudUi: AgentCloudUi = {
    label: () => t('newSession.devinCloud.inCloud'),
    title: () => 'Devin Cloud',
    environmentRequired: () => t('newSession.devinCloud.environmentRequired'),
    textOnlyReason: () => t('newSession.devinCloud.textOnly'),
    consequence: () => t('newSession.devinCloud.consequence'),
    Environment: DevinCloudEnvironmentField,
    credentialPurpose: DEVIN_CLOUD_CREDENTIAL_PURPOSE,
    Readiness: props => {
        const { credentialReadiness } = props;
        const observed = credentialReadiness?.status === 'observed' ? credentialReadiness.fact : null;
        const message = credentialReadiness?.status === 'checking' ? t('newSession.devinCloud.checking')
            : observed?.kind === 'personal' && observed.usable === false ? t('newSession.devinCloud.connectKey')
                : observed?.kind === 'personal' && observed.usable === true ? t('newSession.devinCloud.ready')
                    : t('newSession.devinCloud.readinessUnknown');
        return <View style={styles.section} testID="new-session-devin-cloud-readiness">
            <Text variant="meta" accessibilityLiveRegion="polite">{message}</Text>
        </View>;
    },
    readHeader(descriptor, providerSessionId) {
        if (!readDevinCloudDescriptor(descriptor) || !providerSessionId) return null;
        return {
            navigation: { label: t('newSession.devinCloud.open'), url: `https://app.devin.ai/sessions/${encodeURIComponent(providerSessionId)}` },
            copy: [],
            waiting: t('newSession.devinCloud.waiting'),
            paused: () => t('newSession.devinCloud.paused'),
        };
    },
};
