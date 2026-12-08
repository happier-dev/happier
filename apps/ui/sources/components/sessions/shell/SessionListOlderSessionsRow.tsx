import * as React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { resolveHappierCollectionRowIdentityMetrics } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import {
  CollectionRowContent,
  CollectionRowTitle,
  useTouchCompactRow,
} from '@/components/ui/lists/collection/CollectionRowContent';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { resolveCollectionRowDensity, SESSION_LIST_ROW_SELECTION_RADIUS } from './resolveSessionListDensityViewState';
import { SESSION_LIST_SHEET_INSET_PX } from './sessionListStyles';

const ROW_DENSITY = resolveCollectionRowDensity('minimal');

/**
 * The group's older-work disclosure, drawn as one of the list's own rows (lab session-orchestration `list-FOLD`):
 * a quiet caret in the identity column and "Show 6 older" on the titles' edge, in the row rhythm and hover the
 * Sessions around it use, so it reads as part of the list rather than a settings row.
 */
export const SessionListOlderSessionsRow = React.memo(
  function SessionListOlderSessionsRow(
    props: Readonly<{
      groupKey: string;
      count: number;
      expanded: boolean;
      onToggle: (groupKey: string) => void;
    }>,
  ) {
    const { theme } = useUnistyles();
    const touchCompact = useTouchCompactRow(true);
    const uiFontScale = useLocalSetting('uiFontScale');
    const [hovered, setHovered] = React.useState(false);
    const identitySlot = resolveHappierCollectionRowIdentityMetrics(ROW_DENSITY, touchCompact).slotSize;
    const { groupKey, onToggle } = props;
    const toggle = React.useCallback(
      () => onToggle(groupKey),
      [groupKey, onToggle],
    );
    const label = props.expanded
      ? t('sessionWork.hideOlderSessions')
      : t('sessionWork.showOlderSessions', { count: props.count });
    return (
      // In the column's gutter, as every Session row stands (`sessionItemContainer`).
      <View style={styles.container}>
      <CollectionRowContent
        density={ROW_DENSITY}
        touchCompact={touchCompact}
        textScale={typeof uiFontScale === 'number' ? uiFontScale : undefined}
        hovered={hovered}
        identity={
          // The caret sits in a Session's identity slot, so the label starts on the titles' edge.
          <View style={[styles.caretSlot, { width: identitySlot }]}>
            <Icon
              name={props.expanded ? 'caret-down' : 'caret-right'}
              size={12}
              color={theme.colors.text.tertiary}
            />
          </View>
        }
        title={
          <CollectionRowTitle
            density={ROW_DENSITY}
            touchCompact={touchCompact}
            textScale={
              typeof uiFontScale === 'number' ? uiFontScale : undefined
            }
            color={theme.colors.text.secondary}
          >
            {label}
          </CollectionRowTitle>
        }
        renderContainer={(content, rowStyle) => (
          <Pressable
            testID="session-list-older-sessions"
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ expanded: props.expanded }}
            onPress={toggle}
            onHoverIn={() => setHovered(true)}
            onHoverOut={() => setHovered(false)}
            style={rowStyle}
          >
            {content}
          </Pressable>
        )}
      />
      </View>
    );
  },
);

const styles = StyleSheet.create({
  container: {
    marginHorizontal: SESSION_LIST_SHEET_INSET_PX,
    borderRadius: SESSION_LIST_ROW_SELECTION_RADIUS,
    overflow: 'hidden',
  },
  caretSlot: { alignItems: 'center', justifyContent: 'center' },
});
