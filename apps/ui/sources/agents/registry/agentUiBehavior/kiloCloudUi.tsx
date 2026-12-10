import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { NativeCloudControllerReadiness } from '@/components/sessions/new/placement/NativeCloudControllerReadiness';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { AgentCloudRepositoryProps, AgentCloudUi } from '../agentCloudUi';

function KiloCloudRepository({ value, onChange }: AgentCloudRepositoryProps) {
    const [draft, setDraft] = React.useState(() => value ?? { repo: '', branch: '' });
    function change(next: typeof draft) {
        setDraft(next);
        onChange(next);
    }
    const repository = t('newSession.kiloCloud.repository');
    const branch = t('newSession.kiloCloud.branch');
    return (
        <View style={styles.section}>
            <Text variant="label">{repository}</Text>
            <FieldTextInput testID="new-session-kilo-cloud-repository" accessibilityLabel={repository}
                placeholder="owner/repository" value={draft.repo} onChangeText={repo => change({ ...draft, repo })}
                autoCapitalize="none" monospace />
            <Text variant="label">{branch}</Text>
            <FieldTextInput testID="new-session-kilo-cloud-branch" accessibilityLabel={branch}
                value={draft.branch} onChangeText={branch => change({ ...draft, branch })}
                autoCapitalize="none" monospace />
        </View>
    );
}

export const kiloCloudUi: AgentCloudUi = {
    label: () => t('newSession.kiloCloud.inCloud'),
    title: () => 'Kilo Cloud',
    environmentRequired: () => t('newSession.kiloCloud.repositoryRequired'),
    consequence: () => t('newSession.kiloCloud.consequence'),
    Repository: KiloCloudRepository,
    requiresLocalAgent: true,
    Readiness: props => <NativeCloudControllerReadiness {...props}
        testID="new-session-kilo-cloud-readiness"
        readyLabel={t('newSession.kiloCloud.ready')}
        installLabel={t('newSession.kiloCloud.installRequired')}
        updateLabel={t('newSession.kiloCloud.updateRequired')}
        signInLabel={t('newSession.kiloCloud.signInRequired')}
        payerLabel={scope => t(`newSession.kiloCloud.${scope ?? 'payerUnavailable'}`)}
    />,
    readHeader: () => null,
};

const styles = StyleSheet.create(theme => ({
    section: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, gap: theme.space.s8 },
}));
