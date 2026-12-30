import * as React from 'react';
import type { ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { useCollectionRowSelection } from '@/components/ui/lists/collection/useCollectionRowSelection';
import { ListSelectionMark } from '@/components/ui/selection/SelectionCheckGlyph';
import { useUnistyles } from 'react-native-unistyles';

import { collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { CollectionStatusGlyph } from '@/components/ui/lists/collection/CollectionStatusGlyph';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { t } from '@/text';
import { readRelativeTimeShortRefreshAtMs } from '@/utils/time/formatShortRelativeTime';

import { describeApiTokenProfileState, useApiTokenProfileState } from './profile/approvalProfileConnectionPresentation';
import { ApiTokenStatusGlyph } from './ApiTokenStatusGlyph';
import type { ApiTokenSettingsToken } from './apiTokenSettingsController';
import {
    apiTokenDisplayName,
    buildApiTokenRowPresentation,
    formatApiTokenRowSummary,
    formatApiTokenApprovalProfile,
    resolveApiTokenStatusLabel,
    type ApiTokenAccessSummaryNames,
} from './apiTokenSettingsPresentation';

/**
 * One token in the collection: its label, an icon-only status only for an expiry that needs attention, and its access
 * in one line (an embed-backed token leads it with its kind). The same row in the rail (compact, selected by route) and
 * on the list page (with a chevron).
 */
export const ApiTokenRow = React.memo(function ApiTokenRow(props: Readonly<{
    token: ApiTokenSettingsToken;
    names: ApiTokenAccessSummaryNames;
    /** The bound saved profile's name, read once by the list. */
    profileName?: string | null;
    nowMs: number;
    variant: 'rail' | 'page';
    selected?: boolean;
    multiSelection?: ListMultiSelectionStore;
    disabled?: boolean;
    onPress: (token: ApiTokenSettingsToken) => void;
}>) {
    const { theme } = useUnistyles();
    const presentation = buildApiTokenRowPresentation({ token: props.token, nowMs: props.nowMs });
    const { state: profileState } = useApiTokenProfileState(props.token);
    const profileLabel = describeApiTokenProfileState(profileState);
    const savedProfileName = props.profileName ?? null;
    const usedAtMs = props.token.lastUsedAt ? Date.parse(props.token.lastUsedAt) : null;
    const usedNowMs = useSessionListRuntimeDeadlineNowMs(
        React.useCallback((nowMs: number) => usedAtMs === null ? null : readRelativeTimeShortRefreshAtMs(usedAtMs, nowMs), [usedAtMs]),
        usedAtMs !== null,
    );
    // A key the Home refuses says so first: its usual access line would read as if it worked.
    const summary = profileLabel !== null
        ? [profileState.status === 'unavailable' ? t('approvalProfileConnections.doesNothing')
            : formatApiTokenApprovalProfile(props.token.grant, savedProfileName), profileLabel].filter(Boolean).join(' · ')
        : formatApiTokenRowSummary({
            token: props.token,
            nowMs: props.nowMs,
            usedNowMs,
            names: { ...props.names, approvalProfileName: savedProfileName },
        });
    const expiryLabel = resolveApiTokenStatusLabel(presentation);
    const stopped = profileState.status === 'out_of_date' || profileState.status === 'unavailable';
    const statusLabel = expiryLabel ?? (stopped ? profileLabel : null);
    const rail = props.variant === 'rail';
    const selection = useCollectionRowSelection(props.multiSelection, props.token.tokenId);
    const { onPress, token } = props;
    const press = React.useCallback(() => onPress(token), [onPress, token]);

    return (
        <Item
            rowRole="catalogRow"
            testID={`settings-api-tokens-row:${props.token.tokenId}`}
            title={apiTokenDisplayName(props.token)}
            titleStyle={presentation.status === 'expired' ? { color: theme.colors.text.secondary } : undefined}
            rightElement={statusLabel ? (
                expiryLabel ? <ApiTokenStatusGlyph testID={`settings-api-tokens-status:${props.token.tokenId}`} presentation={presentation} />
                    : <CollectionStatusGlyph testID={`settings-api-tokens-status:${props.token.tokenId}`} status="review" label={statusLabel} />
            ) : undefined}
            subtitle={presentation.embedBacked ? [t('settingsApiTokens.embedPill'), summary].filter(Boolean).join(' · ') : summary}
            accessibilityLabel={t('settingsApiTokens.rowAccessibilityLabel', {
                label: apiTokenDisplayName(props.token),
                state: [statusLabel ?? profileLabel ?? t('settingsApiTokens.status.active'), summary].join(', '),
            })}
            accessibilityHint={!selection.isSelectionMode && presentation.embedBacked ? t('settingsApiTokens.embedRowHint') : undefined}
            selected={selection.isSelectionMode ? selection.isSelected : rail ? props.selected === true : undefined}
            leftElement={selection.isSelectionMode ? <ListSelectionMark selected={selection.isSelected} />
                : <Icon name={token.grant.oauth ? 'browsers' : 'key'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
            {...(props.multiSelection ? { pressableRef: selection.pressableRef, onFocus: selection.onFocus, onKeyDown: selection.onKeyDown,
                onLongPress: selection.onLongPress, accessibilityRole: selection.isSelectionMode ? 'checkbox' as const : 'button' as const,
                accessibilityChecked: selection.isSelectionMode ? selection.isSelected : undefined } : {})}
            density={rail ? 'compact' : undefined}
            showChevron={!rail}
            pressableStyle={rail ? collectionListStyles.row : undefined}
            disabled={props.disabled}
            onPress={event => { if (!selection.selectOnPress(event)) press(); }}
        />
    );
});
