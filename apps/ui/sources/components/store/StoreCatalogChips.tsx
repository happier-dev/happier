import * as React from 'react';

import type { SelectionListFilter } from '@/components/ui/selectionList';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * Which catalogs a kind page reads: every source is its own one-press chip, so switching catalogs never opens a menu
 * first (lab sharing-store-client-review-1205, store-catalog / store-shell-sources). On a phone they are one strip that
 * scrolls sideways rather than wrapping into rows above the first section (lab `hp:search`; DESIGN-ACCEPT-STORE-S10-1218 fix 6).
 */
export const StoreCatalogChips = React.memo(function StoreCatalogChips(
  props: Readonly<{
    sources: readonly Readonly<{ id: string; title: string }>[];
    sourceId: string | null;
    onSourceChange: (sourceId: string | null) => void;
    disabled?: boolean;
    testIDPrefix: string;
  }>,
): React.ReactNode {
  const { sources, sourceId, onSourceChange, disabled, testIDPrefix } = props;
  const phone = useDeviceType() === 'phone';
  const filters = React.useMemo<SelectionListFilter[]>(
    () =>
      [
        { key: 'all', id: null, title: t('capabilities.store.allCatalogs') },
        ...sources.map((source) => ({ key: source.id, id: source.id, title: source.title })),
      ].map(({ key, id, title }) => {
        // "All" has no source id, so a catalog that happens to be named `all` never shares its selection.
        return {
          id: id === null ? 'store-catalog' : `store-catalog:${key}`,
          testID: id === null ? `${testIDPrefix}:all` : `${testIDPrefix}:${key}`,
          label: title,
          valueLabel: title,
          selected: sourceId === id,
          onToggle: () => onSourceChange(id),
          ...(disabled ? { disabled: true } : {}),
        };
      }),
    [sources, sourceId, onSourceChange, disabled, testIDPrefix],
  );
  return (
    <SelectionListFilterChips
      placement={phone ? 'row' : 'wrap'}
      // The phone's strip stands under the bordered search field and scope chip, on their edge.
      edge="flush"
      filters={filters}
      testID={testIDPrefix}
    />
  );
});
