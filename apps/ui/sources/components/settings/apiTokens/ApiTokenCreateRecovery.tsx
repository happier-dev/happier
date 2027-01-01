import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Typography } from '@/constants/Typography';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { buildApiTokenCreateRestorePath } from './apiTokenCreateResume';
import type { ApiTokenSettingsController, ApiTokenSettingsState } from './apiTokenSettingsController';
import { resolveApiTokenOperationErrorMessageKey } from './apiTokenSettingsPresentation';
import { useApiTokenSettingsControllerSelector, useApiTokenSettingsControllerState } from './useApiTokenSettingsControllerState';

function selectRecoveryError(state: ApiTokenSettingsState) {
    return state.recoveryTokenId !== null && state.recoveryTokenId === state.operationTokenId
        ? state.operationError
        : null;
}

const styles = StyleSheet.create((theme) => ({
    recovery: { gap: theme.space.s10 },
    note: { marginTop: theme.space.s16 },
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
                testID="settings-api-tokens-create-recovery-refresh" action={() => controller.refresh()} />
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

/** Why a token was not made, under the form that asked for it, and the way on from there. */
export function ApiTokenCreateProblem({ controller, onClose }: Readonly<{ controller: ApiTokenSettingsController; onClose: () => void }>) {
    const router = useRouter();
    const scope = useActiveServerAccountScope();
    const state = useApiTokenSettingsControllerState(controller);
    const { createError } = state;
    if (!createError && !state.recoveryTokenId) return null;
    return (
        <>
            {createError && !state.recoveryTokenId ? (
                <Text accessibilityLiveRegion="assertive" style={[styles.error, styles.note]} testID="settings-api-tokens-create-error">
                    {t(resolveApiTokenOperationErrorMessageKey(createError, 'create'))}
                </Text>
            ) : null}
            <ApiTokenCreateRecovery controller={controller} tokenId={state.recoveryTokenId} />
            {(createError === 'api_token_encryption_not_ready' || createError === 'api_token_encryption_stale') && scope ? (
                <RoundButton
                    testID="settings-api-tokens-restore-encryption"
                    size="normal"
                    display="inverted"
                    title={t('navigation.restoreWithSecretKey')}
                    onPress={() => {
                        const targetServerUrl = String(getActiveServerSnapshot().serverUrl ?? '').trim();
                        if (!targetServerUrl) return;
                        onClose();
                        // The whole non-secret draft travels (a limited grant included), never a secret.
                        router.push(buildApiTokenCreateRestorePath('/settings/account/api-tokens', state.createDraft, {
                            targetServerId: scope.serverId,
                            targetServerUrl,
                            expectedAccountId: scope.accountId,
                        }));
                    }}
                />
            ) : null}
        </>
    );
}
