import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { AgentCloudUi } from '../agentCloudUi';

export const defaultCloudUi: AgentCloudUi = {
    label: () => t('newSession.cloudWhere.inCloud'),
    title: () => t('newSession.cloudWhere.inCloud'),
    environmentRequired: () => t('newSession.cloudWhere.environmentRequired'),
    consequence: machine => machine
        ? t('newSession.cloudWhere.controller', { machine })
        : t('newSession.cloudWhere.controllerRequired'),
    Environment: ({ value, onChange }) => (
        <View style={styles.section}>
            <Text variant="label">{t('newSession.cloudWhere.environmentId')}</Text>
            <FieldTextInput
                value={value}
                onChangeText={onChange}
                accessibilityLabel={t('newSession.cloudWhere.environmentId')}
                autoCapitalize="none"
                monospace
            />
        </View>
    ),
    Readiness: () => null,
    readHeader: () => null,
};

const styles = StyleSheet.create(theme => ({
    section: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, gap: theme.space.s8 },
}));
