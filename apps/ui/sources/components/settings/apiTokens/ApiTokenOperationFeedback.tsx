import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { ApiTokenSettingsController } from './apiTokenSettingsController';
import { resolveApiTokenOperationErrorMessageKey } from './apiTokenSettingsPresentation';
import { useApiTokenSettingsControllerSelector } from './useApiTokenSettingsControllerState';

function resolveOperationNotice(notice: 'revoked' | 'revokedAll'): string {
    return notice === 'revoked' ? t('settingsApiTokens.notices.revoked') : t('settingsApiTokens.notices.revokedAll');
}

const styles = StyleSheet.create((theme) => ({
    feedback: {
        ...Typography.variant('body'),
    },
    error: {
        color: theme.colors.state.danger.textForeground,
    },
    notice: {
        color: theme.colors.state.success.textForeground,
    },
}));

type State = ReturnType<ApiTokenSettingsController['getState']>;
const selectError = (state: State) => state.operationError;
const selectNotice = (state: State) => state.operationNotice;
const selectTokenId = (state: State) => state.operationTokenId;

export const ApiTokenOperationFeedback = React.memo(function ApiTokenOperationFeedback({
    controller, selectedTokenId,
}: Readonly<{ controller: ApiTokenSettingsController; selectedTokenId: string | null }>) {
    const { theme } = useUnistyles();
    const error = useApiTokenSettingsControllerSelector(controller, selectError);
    const notice = useApiTokenSettingsControllerSelector(controller, selectNotice);
    const tokenId = useApiTokenSettingsControllerSelector(controller, selectTokenId);
    const announcedOperationNoticeRef = React.useRef<typeof notice>(null);

    React.useEffect(() => {
        const previousNotice = announcedOperationNoticeRef.current;
        announcedOperationNoticeRef.current = notice;
        if (!notice || notice === previousNotice) return;
        announceAccessibilityMessage(resolveOperationNotice(notice));
    }, [notice]);

    React.useEffect(() => {
        if (!error && !notice) return undefined;
        const timeout = setTimeout(() => controller.clearOperationFeedback(), 5_000);
        return () => clearTimeout(timeout);
    }, [controller, error, notice]);

    const message = error && (tokenId === null || tokenId === selectedTokenId)
        ? t(resolveApiTokenOperationErrorMessageKey(error))
        : notice ? resolveOperationNotice(notice) : null;
    if (!message) return null;

    return (
        <ItemGroup>
            <Item
                mode="info"
                title={message}
                titleStyle={[styles.feedback, error ? styles.error : styles.notice]}
                accessibilityRole={error ? 'alert' : undefined}
                accessibilityLiveRegion={error ? 'assertive' : 'none'}
                webRole={error ? 'alert' : undefined}
                icon={<Icon
                    name={error ? 'warning' : 'check-circle'}
                    size={22}
                    color={error ? theme.colors.state.danger.foreground : theme.colors.state.success.foreground}
                />}
                showChevron={false}
            />
        </ItemGroup>
    );
});
