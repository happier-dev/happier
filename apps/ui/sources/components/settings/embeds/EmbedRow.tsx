import * as React from 'react';
import type { ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { useCollectionRowSelection } from '@/components/ui/lists/collection/useCollectionRowSelection';
import { ListSelectionMark } from '@/components/ui/selection/SelectionCheckGlyph';
import type { ApiTokenSettingsToken } from '@/components/settings/apiTokens/apiTokenSettingsController';

import { ApiTokenStatusGlyph } from '@/components/settings/apiTokens/ApiTokenStatusGlyph';
import { apiTokenDisplayName, buildApiTokenRowPresentation, resolveApiTokenStatusLabel } from '@/components/settings/apiTokens/apiTokenSettingsPresentation';
import { collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';

import { listEmbedSummaryParts } from './embedDraft';
import { formatEmbedSummary, type EmbedSummaryNames } from './embedPresentation';

/**
 * One embed: its name, one line with only the facts that differ from the quiet defaults, and an
 * icon-only status only for an expiry that needs attention. The same row in the rail (compact, selected by route) and
 * on the list page (with a chevron).
 */
export const EmbedRow = React.memo(function EmbedRow(props: Readonly<{
    token: ApiTokenSettingsToken;
    names: EmbedSummaryNames;
    nowMs: number;
    variant: 'rail' | 'page';
    selected?: boolean;
    multiSelection?: ListMultiSelectionStore;
    onPress: (token: ApiTokenSettingsToken) => void;
}>) {
    const presentation = buildApiTokenRowPresentation({ token: props.token, nowMs: props.nowMs });
    const summary = formatEmbedSummary(listEmbedSummaryParts(props.token), props.names);
    const statusLabel = resolveApiTokenStatusLabel(presentation);
    const rail = props.variant === 'rail';
    const selection = useCollectionRowSelection(props.multiSelection, props.token.tokenId);
    const { onPress, token } = props;
    const press = React.useCallback(() => onPress(token), [onPress, token]);
    return (
        <Item
            rowRole="catalogRow"
            testID={`settings-embeds-row:${props.token.tokenId}`}
            title={apiTokenDisplayName(props.token)}
            rightElement={statusLabel ? <ApiTokenStatusGlyph presentation={presentation} /> : undefined}
            subtitle={summary}
            accessibilityLabel={[apiTokenDisplayName(props.token), statusLabel, summary].filter(Boolean).join(', ')}
            selected={selection.isSelectionMode ? selection.isSelected : rail ? props.selected === true : undefined}
            leftElement={selection.isSelectionMode ? <ListSelectionMark selected={selection.isSelected} /> : undefined}
            {...(props.multiSelection ? { pressableRef: selection.pressableRef, onFocus: selection.onFocus, onKeyDown: selection.onKeyDown,
                onLongPress: selection.onLongPress, accessibilityRole: selection.isSelectionMode ? 'checkbox' as const : 'button' as const,
                accessibilityChecked: selection.isSelectionMode ? selection.isSelected : undefined } : {})}
            density={rail ? 'compact' : undefined}
            showChevron={!rail}
            pressableStyle={rail ? collectionListStyles.row : undefined}
            onPress={event => { if (!selection.selectOnPress(event)) press(); }}
        />
    );
});
