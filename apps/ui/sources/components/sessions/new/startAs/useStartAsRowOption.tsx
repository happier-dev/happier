import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { SelectionListOption } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { startAsChoiceKey, type StartAsListRow } from './startAsPickerTypes';

/** The Start as row presentation shared by Session setup and single-agent participant pickers. */
export function useStartAsRowOption() {
    const { theme } = useUnistyles();
    // Inferred on purpose: a picker adds its own onSelect, which the open-a-step form of an option refuses.
    return React.useCallback((row: StartAsListRow) => ({
      id: startAsChoiceKey(row),
      testID: `start-as-row:${startAsChoiceKey(row)}`,
      label: row.title,
      subtitle: row.unavailable ? row.unavailable.reason : row.summary,
      ...(row.unavailable && !row.unavailable.pending
        ? {
            subtitleLeading: (
              <Icon
                name="warning-circle"
                size={ICON_SIZE.xs}
                color={theme.colors.state.attention.foreground}
              />
            ),
          }
        : {}),
      ...(row.tag
        ? { titleAccessory: <Text style={stylesheet.tag}>{row.tag}</Text> }
        : {}),
      icon: row.mark,
      disabled: row.unavailable !== undefined,
      ...(row.searchText ? { searchText: row.searchText } : {}),
    }) satisfies SelectionListOption, [theme.colors.state.attention.foreground]);
}

const stylesheet = StyleSheet.create((theme) => ({
    tag: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
}));
