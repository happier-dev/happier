import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CollectionListGroupLabel, collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import type { ApiTokenSettingsController } from './apiTokenSettingsController';
import { savedCredentialKey, usePrivateSavedCredentials } from './usePrivateSavedCredentials';
import { useApiTokenSettingsControllerState } from './useApiTokenSettingsControllerState';

const styles = StyleSheet.create((theme) => ({
    // Under the list header's "+", which stands one step further in than a group label's end.
    railRetry: { marginEnd: theme.space.s8 },
}));

/**
 * Revoked tokens whose access to a saved credential is not removed yet, or that this couldn't be read. Nothing while
 * all of it is removed. The list retries by itself when it opens; Retry is the same read.
 */
export const ApiTokenAccessEnding = React.memo(function ApiTokenAccessEnding(props: Readonly<{
    controller: ApiTokenSettingsController;
    variant: 'rail' | 'page';
}>) {
    const { controller } = props;
    const { listError, privateCredentialWithdrawals } = useApiTokenSettingsControllerState(controller);
    const { credentials, nameOf } = usePrivateSavedCredentials();
    const [retrying, setRetrying] = React.useState(false);
    const retry = React.useCallback(async () => {
        setRetrying(true);
        try {
            await controller.refresh({ retryPrivateCredentialWithdrawals: true });
        } finally {
            setRetrying(false);
        }
    }, [controller]);

    const pending = privateCredentialWithdrawals?.pending ?? [];
    // Where no credential is kept privately there is nothing to read; a list that failed already says so itself.
    const unread = privateCredentialWithdrawals?.status === 'unavailable' && credentials.length > 0 && listError === null;
    const rail = props.variant === 'rail';
    if (pending.length === 0) {
        if (!unread) return null;
        const line = (
            <SurfaceStateCard
                testID="settings-api-tokens-access-unread"
                kind="error"
                size="line"
                title={t('apiTokenActions.accessUnread')}
                accessibilitySemantics="status"
                action={{ label: t('common.retry'), testID: 'settings-api-tokens-access-retry', busy: retrying, onPress: retry }}
            />
        );
        return rail ? line : <ItemGroup surface="none">{line}</ItemGroup>;
    }

    const rows = pending.map(row => (
        <Item
            rowRole="catalogRow"
            key={`${row.tokenId}:${savedCredentialKey(row.ref)}`}
            testID={`settings-api-tokens-access-ending:${row.tokenId}`}
            title={row.name}
            subtitle={nameOf(row.ref)}
            leftElement={<ConnectedServiceMark legacyServiceId={null} service={row.ref.service} size="inline" />}
            density={rail ? 'compact' : undefined}
            pressableStyle={rail ? collectionListStyles.row : undefined}
            showChevron={false}
        />
    ));
    return rail ? (
        <>
            <CollectionListGroupLabel
                testID="settings-api-tokens-access-ending"
                title={t('apiTokenActions.accessEnding')}
                actions={(
                    <View style={styles.railRetry}>
                        <IconButton
                            testID="settings-api-tokens-access-retry"
                            iconName="arrow-clockwise"
                            variant="plain"
                            size={28}
                            iconSize={16}
                            accessibilityLabel={t('common.retry')}
                            tooltip={t('common.retry')}
                            busy={retrying}
                            onPress={() => void retry()}
                        />
                    </View>
                )}
            />
            {rows}
        </>
    ) : (
        <ItemGroup
            testID="settings-api-tokens-access-ending"
            title={t('apiTokenActions.accessEnding')}
            action={<RoundButton testID="settings-api-tokens-access-retry" size="small" display="secondary" title={t('common.retry')} action={retry} />}
        >
            {rows}
        </ItemGroup>
    );
});
