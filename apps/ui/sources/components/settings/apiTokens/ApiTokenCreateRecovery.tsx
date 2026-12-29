import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { ApiTokenSettingsController, ApiTokenSettingsState } from './apiTokenSettingsController';
import { resolveApiTokenOperationErrorMessageKey } from './apiTokenSettingsPresentation';
import { useApiTokenSettingsControllerSelector } from './useApiTokenSettingsControllerState';

function selectRecoveryError(state: ApiTokenSettingsState) {
    return state.recoveryTokenId !== null && state.recoveryTokenId === state.operationTokenId
        ? state.operationError
        : null;
}

const styles = StyleSheet.create((theme) => ({
    recovery: { gap: theme.space.s10 },
    guidance: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    selector: { ...Typography.mono(), color: theme.colors.text.primary },
    error: { ...Typography.variant('body'), color: theme.colors.state.danger.textForeground },
}));

export function ApiTokenCreateRecovery({ controller, tokenId }: Readonly<{
    controller: ApiTokenSettingsController;
    tokenId: string | null;
}>) {
    const error = useApiTokenSettingsControllerSelector(controller, selectRecoveryError);
    if (!tokenId) return null;
    return (
        <View testID="settings-api-tokens-create-recovery" style={styles.recovery}>
            <Text accessibilityLiveRegion="polite" style={styles.guidance}>{t('settingsApiTokens.encryption.outcomeUnknown')}</Text>
            <Text selectable style={styles.selector}>{tokenId}</Text>
            <RoundButton size="normal" display="inverted" title={t('common.refresh')}
                testID="settings-api-tokens-create-recovery-refresh" action={controller.refresh} />
            <RoundButton size="normal" display="inverted" title={t('settingsApiTokens.revoke.confirm')}
                action={async () => {
                    if (controller.getState().recoveryTokenId === tokenId) await controller.revokeToken(tokenId);
                }} />
            {error ? (
                <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.error}>
                    {t(resolveApiTokenOperationErrorMessageKey(error))}
                </Text>
            ) : null}
        </View>
    );
}
