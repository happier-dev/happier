import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import type { ApiTokenSettingsController, ApiTokenSettingsErrorCode } from './apiTokenSettingsController';
import { resolveApiTokenOperationErrorMessageKey } from './apiTokenSettingsPresentation';

const stylesheet = StyleSheet.create((theme) => ({
    listErrorContainer: {
        paddingVertical: theme.space.s20,
    },
    retryAction: {
        alignItems: 'center',
        marginTop: theme.space.s12,
    },
}));

export function ApiTokenListRetry(props: Readonly<{
    controller: ApiTokenSettingsController;
    error: ApiTokenSettingsErrorCode | null;
    testID: string;
    retryTestID: string;
    disabled: boolean;
}>) {
    const styles = stylesheet;
    return (
        <ItemGroup>
            <View
                testID={props.testID}
                style={styles.listErrorContainer}
                accessibilityRole="alert"
                accessibilityLiveRegion="assertive"
                role="alert"
                aria-live="assertive"
            >
                <SurfaceStateCard
                    kind="error"
                    size="page"
                    title={t('settingsApiTokens.errors.listTitle')}
                    reason={t(resolveApiTokenOperationErrorMessageKey(props.error))}
                    diagnosticCode={props.error}
                />
                <View style={styles.retryAction}>
                    <RoundButton
                        size="normal"
                        title={t('common.retry')}
                        testID={props.retryTestID}
                        disabled={props.disabled}
                        action={() => props.controller.refresh()}
                    />
                </View>
            </View>
        </ItemGroup>
    );
}
