import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { CollectionRowSelectionScope } from '@/components/ui/lists/collection/CollectionRowSelectionScope';
import { ApiTokenListSelection, useApiTokenListSelection } from '@/components/settings/apiTokens/ApiTokenListSelection';
import { SelectionActionBarReserve } from '@/components/ui/selection/SelectionActionBar';
import { usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { CollectionList, CollectionListGroupLabel, CollectionNavigationRow, collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { t } from '@/text';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { ApiTokenRow } from '../ApiTokenRow';
import type { ApiTokenSettingsToken } from '../apiTokenSettingsController';
import { useApiTokenGrantNames, useApiTokenGrantProfileNames } from '../grant/useApiTokenGrantCatalogs';
import { useApiTokenOperations } from '../useApiTokenOperations';
import { useApiTokenExpiryRefresh } from '../useApiTokenExpiryRefresh';
import { useApiTokenSettingsControllerState } from '../useApiTokenSettingsControllerState';
import { API_TOKENS_CONNECT_PATH, apiTokenRowHref, resolveSelectedApiTokenId } from './apiTokensCollection';
import { useApiTokenSettingsScopeController } from './ApiTokenSettingsScope';

/**
 * The API tokens rail beside a token's detail: Connect an assistant, then every root token with its access line, "+" to create
 * one, and the collection's one rare operation (revoke all) at its foot. Embed-backed rows open
 * Settings → Embeds instead of a detail here.
 */
export const ApiTokensCollectionRail = React.memo(function ApiTokensCollectionRail() {
    const controller = useApiTokenSettingsScopeController();
    const state = useApiTokenSettingsControllerState(controller);
    const selection = useApiTokenListSelection(state.tokens);
    const router = useRouter();
    const { theme } = useUnistyles();
    const pathname = usePathname().replace(/\/+$/, '');
    const selectedId = resolveSelectedApiTokenId(pathname);
    const names = useApiTokenGrantNames(state.tokens.some(token => token.grant.automationIds?.length === 1));
    const profileNameOf = useApiTokenGrantProfileNames(state.tokens.map(token => token.grant));
    const nowMs = useApiTokenExpiryRefresh(state.tokens, useHostActivelyViewed(), controller);
    const operations = useApiTokenOperations(controller);
    const busy = state.phase === 'loading' || state.createPending || state.operation !== null;

    usePublishPageCreateAction(busy ? null : { label: t('settingsApiTokens.create.button'), testID: 'settings-api-tokens-rail-create', onPress: operations.create });
    const open = React.useCallback((token: ApiTokenSettingsToken) => {
        const href = apiTokenRowHref(token);
        // Switching tokens replaces the open detail; an embed opens in its own collection.
        if (token.embedConfig === null) {
            const result = runGuardedNavigation(() => router.replace(href));
            if (result !== true) fireAndForget(result, { tag: 'ApiTokensCollectionRail.open' });
        } else {
            router.push(href);
        }
    }, [router]);
    const openConnect = React.useCallback(() => {
        const result = runGuardedNavigation(() => router.replace(API_TOKENS_CONNECT_PATH));
        if (result !== true) fireAndForget(result, { tag: 'ApiTokensCollectionRail.openConnect' });
    }, [router]);

    return (
        <CollectionRowSelectionScope store={selection}>
        <CollectionList
            testID="settings-api-tokens-rail"
            title={t('settingsApiTokens.title')}
            count={state.phase === 'ready' ? state.tokens.length : null}
            headerAction={(
                <IconButton
                    testID="settings-api-tokens-rail-create"
                    shortcutCommandId="session.new"
                    iconName="plus"
                    variant="plain"
                    accessibilityLabel={t('settingsApiTokens.create.button')}
                    tooltip={t('settingsApiTokens.create.button')}
                    disabled={busy}
                    onPress={operations.create}
                />
            )}
            footer={state.tokens.length > 0 ? (
                <Item
                    testID="settings-api-tokens-rail-revoke-all"
                    title={t('settingsApiTokens.revokeAll.railAction')}
                    titleStyle={collectionListStyles.dimmedTitle}
                    density="compact"
                    showChevron={false}
                    pressableStyle={collectionListStyles.row}
                    disabled={busy}
                    loading={state.operation === 'revokeAll'}
                    onPress={() => void operations.revokeAll()}
                />
            ) : undefined}
        >
            <CollectionNavigationRow
                testID="settings-api-tokens-rail-connect"
                surface="page"
                title={t('connectAssistant.title')}
                icon={<Icon name="link" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
                selected={pathname === API_TOKENS_CONNECT_PATH}
                onPress={openConnect}
            />
            <CollectionListGroupLabel title={t('settingsApiTokens.tokens')} />
            {state.tokens.length === 0 && (state.phase === 'idle' || state.phase === 'loading') ? (
                <ItemLoadStateRows
                    testID="settings-api-tokens-rail-loading"
                    state={{ kind: 'loading' }}
                    rows={3}
                    accessibilityLabel={t('settingsApiTokens.tokens')}
                />
            ) : null}
            {state.tokens.map((token) => (
                <ApiTokenRow
                    key={token.tokenId}
                    token={token}
                                    multiSelection={selection}
                    names={names}
                    profileName={profileNameOf(token.grant)}
                    nowMs={nowMs}
                    variant="rail"
                    selected={selectedId === token.tokenId}
                    onPress={open}
                />
            ))}
            <SelectionActionBarReserve store={selection} />
        </CollectionList>
        <ApiTokenListSelection controller={controller} store={selection} tokens={state.tokens} testID="settings-api-tokens-selection" />
        </CollectionRowSelectionScope>
    );
});
