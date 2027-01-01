import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { HappierCollectionListMark } from '@happier-dev/plugin-ui/presentation';
import { List, type CollectionRowActions } from '@happier-dev/plugin-ui/components';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { roleDisplayName, type RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { t } from '@/text';

type RowMenuSelection = Parameters<NonNullable<React.ComponentProps<typeof List.Item>['onSecondaryAction']>>[1];

/**
 * One role in Settings › Roles, the same row in the rail beside a role's detail and in the phone
 * list (lab `settings-R`): the role's mark, its name with a quiet "Edited" tag when the reader
 * changed it, and one line of what it is for. A turned-off role is dimmed. The parent supplies
 * the mark and the line so a list reads the engine catalog once, not once per row.
 */
export const RoleCollectionRow = React.memo(function RoleCollectionRow(
  props: Readonly<{
    entry: RoleCatalogEntry;
    testID: string;
    /** `rail`: a compact collection row that shows selection; `page`: a phone list row that pushes. */
    presentation: 'rail' | 'page';
    mark: React.ReactNode;
    facts: string;
    children?: React.ReactNode;
    onPress: () => void;
    /** Offers Copy to in the row's menu. */
    onCopyTo?: (selection: RowMenuSelection) => void;
  }>,
) {
  const { entry, presentation, onCopyTo } = props;
  const dimmed = !entry.role.enabled;
  const menu: CollectionRowActions = onCopyTo ? {
    secondaryActions: [{ id: 'copyTo', label: t('artifacts.browser.actions.copyTo') }],
    onSecondaryAction: (_id, selection) => onCopyTo(selection),
  } : {};
  return (
    <List.Item
      {...menu}
      rowRole="catalogRow"
      testID={props.testID}
      title={roleDisplayName(entry.role)}
      accessory={
        entry.override ? (
          <Text testID={`${props.testID}.edited`} style={styles.edited}>
            {t('roles.settings.edited')}
          </Text>
        ) : undefined
      }
      subtitle={props.facts}
      subtitleNumberOfLines={1}
      icon={
        <HappierCollectionListMark rowRole="catalogRow" dimmed={dimmed}>
          {props.mark}
        </HappierCollectionListMark>
      }
      onPress={props.onPress}
      density={presentation === 'rail' ? 'compact' : undefined}
      showChevron={presentation === 'page'}
      expanded={props.children != null}
      expandedContent={props.children ?? undefined}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  edited: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
}));
