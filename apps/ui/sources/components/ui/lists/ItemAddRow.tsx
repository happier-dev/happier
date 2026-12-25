import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HappierItemAddRow, type HappierItemAddRowContentProps } from '@happier-dev/plugin-ui/presentation';

import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';

/**
 * The one "add" row of a settings sheet ("Add env var", "Add variable", "Add model", "New role"): a plus
 * glyph in the row's own leading column (it never makes its section reserve one), in the item ink, and the title in the row's own type. It opens an
 * inline form or the add flow; it never carries a chevron.
 */
export const ItemAddRow = React.memo(function ItemAddRow(
  { treeGuide, subtitleLines, ...props }: HappierItemAddRowContentProps & Readonly<{
    /** The add row closes a drawn tree, on the tree's own line. */
    treeGuide?: React.ComponentProps<typeof Item>['treeGuide'];
    /** `0` lets the line under the title wrap instead of cutting it. */
    subtitleLines?: number;
  }>,
) {
  const { theme } = useUnistyles();
  return (
    <HappierItemAddRow
      {...props}
      renderIcon={(icon) => <Icon {...icon} color={theme.colors.text.secondary} />}
      // The plus keeps to the add row's own column, so the rows it adds to keep their section's edge.
      renderRow={({ accessibilityExpanded, ...row }) => <Item {...row} treeGuide={treeGuide} subtitleLines={subtitleLines} reservesSectionLeadingColumn={false}
        {...(accessibilityExpanded === undefined ? {} : { accessibilityState: { expanded: accessibilityExpanded } })}
      />}
    />
  );
});
