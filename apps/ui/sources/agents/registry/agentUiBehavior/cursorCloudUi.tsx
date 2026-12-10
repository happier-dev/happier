import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { CURSOR_CLOUD_SESSION_PURPOSE, readCursorCloudNavigation } from '@happier-dev/plugins-cursor/happier-plugin-ui/connected-account-authentication';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { AgentCloudUi } from '../agentCloudUi';

const styles = StyleSheet.create(theme => ({
    field: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, gap: theme.space.s8 },
}));

export const cursorCloudUi: AgentCloudUi = {
    label: () => t('newSession.cursorCloud.placement'),
    title: () => t('newSession.cursorCloud.title'),
    environmentRequired: () => t('newSession.cursorCloud.environmentRequired'),
    textOnlyReason: () => t('newSession.cursorCloud.textOnly'),
    consequence: () => t('newSession.cursorCloud.consequence'),
    credentialPurpose: CURSOR_CLOUD_SESSION_PURPOSE,
    Environment: ({ value, onChange }) => (
        <View style={styles.field}>
            <Text variant="label">{t('newSession.cursorCloud.environment')}</Text>
            <FieldTextInput
                testID="new-session-cursor-cloud-environment-id"
                value={value}
                onChangeText={onChange}
                accessibilityLabel={t('newSession.cursorCloud.environment')}
                autoCapitalize="none"
                monospace
            />
        </View>
    ),
    Readiness: ({ credentialReadiness }) => {
        if (credentialReadiness?.status === 'observed' && credentialReadiness.fact.kind === 'personal' && credentialReadiness.fact.usable) return null;
        const needsKey = credentialReadiness?.status === 'observed'
            && credentialReadiness.fact.kind === 'personal' && credentialReadiness.fact.usable === false;
        const message = credentialReadiness?.status === 'checking'
            ? t('newSession.cursorCloud.checking')
            : needsKey ? t('newSession.cursorCloud.needsKey') : t('newSession.cursorCloud.unknown');
        return (
            <View style={styles.field} testID="new-session-cursor-cloud-readiness">
                <Text variant="meta" accessibilityLiveRegion="polite">{message}</Text>
            </View>
        );
    },
    readHeader(descriptor, providerSessionId) {
        const nav = readCursorCloudNavigation(descriptor, providerSessionId);
        if (!nav) return null;
        return {
            ...(nav.url ? { navigation: { label: t('newSession.cursorCloud.open'), url: nav.url } } : {}),
            copy: nav.id ? [{ id: 'id', label: t('newSession.cursorCloud.copyAgentId'), value: nav.id }] : [],
            waiting: t('newSession.cursorCloud.waiting'),
            paused: () => t('newSession.cursorCloud.paused'),
        };
    },
};
