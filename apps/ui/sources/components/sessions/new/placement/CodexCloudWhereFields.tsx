import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { CODEX_CLOUD_URL } from '@happier-dev/plugins-codex/protocol/runtimeDescriptorV1';
import type { AgentCloudControllerProps, AgentCloudEnvironmentProps } from '@/agents/registry/agentCloudUi';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import { NativeCloudControllerReadiness } from './NativeCloudControllerReadiness';

export function CodexCloudEnvironmentField(props: AgentCloudEnvironmentProps) {
    const [value, setValue] = React.useState(props.value);
    return (
        <View style={styles.section}>
            <Text variant="label">{t('newSession.codexCloud.environmentId')}</Text>
            <FieldTextInput
                testID="new-session-codex-cloud-environment-id"
                value={value}
                onChangeText={next => { setValue(next); props.onChange(next); }}
                accessibilityLabel={t('newSession.codexCloud.environmentId')}
                autoCapitalize="none"
                monospace
            />
            <Text variant="meta">{t('newSession.codexCloud.localFolderUnsupported')}</Text>
            <RoundButton size="small" display="inverted" title={t('newSession.codexCloud.getEnvironmentId')}
                onPress={() => { void requestOpenExternalUrl(CODEX_CLOUD_URL); }} />
        </View>
    );
}

export function CodexCloudControllerReadiness(props: AgentCloudControllerProps) {
    return <NativeCloudControllerReadiness {...props}
        testID="new-session-codex-cloud-readiness"
        readyLabel={t('newSession.codexCloud.ready')}
        installLabel={t('newSession.codexCloud.installRequired')}
        updateLabel={t('newSession.codexCloud.updateRequired')}
        signInLabel={t('newSession.codexCloud.signInRequired')}
    />;
}

const styles = StyleSheet.create(theme => ({
    section: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, gap: theme.space.s8 },
}));
