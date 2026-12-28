import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

export function McpPendingSignInActions({ testID, authorizationUrl, cancel }: Readonly<{
    testID?: string;
    authorizationUrl: string;
    cancel: () => Promise<void>;
}>) {
    return <View style={styles.actions}>
        <RoundButton testID={`${testID}:open`} size="small" display="secondary"
            title={t('connectedServices.oauthPaste.openAuthorizationUrl')}
            onPress={() => void openExternalUrl(authorizationUrl)} />
        <RoundButton testID={`${testID}:cancel`} size="small" display="inverted"
            title={t('capabilities.mcpSignIn.cancel')} onPress={() => void cancel()} />
    </View>;
}

const styles = StyleSheet.create(theme => ({
    actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
