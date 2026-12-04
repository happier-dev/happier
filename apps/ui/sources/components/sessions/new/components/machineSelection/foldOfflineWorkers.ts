import * as React from 'react';
import type { SelectionListOption, SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { rankOptionsByQuery } from '@/components/ui/selectionList/SelectionListRenderPlan';

type OfflineFoldCopy = Readonly<{
  label: (count: number) => string;
  detail: string;
  open: boolean;
  onToggle: () => void;
  icon: React.ReactNode;
  accessory: React.ReactNode;
}>;

export type LazyFoldedOfflineSection = Readonly<{
  count: number;
  resolveOptions: () => readonly SelectionListOption[];
}>;

/** Fold several offline-only Machines in place; a lone one and other refusals stay named. */
export function foldOfflineWorkers(
  sections: ReadonlyArray<SelectionListSectionDescriptor>,
  isOffline: (option: SelectionListOption) => boolean,
  copyForSection: (sectionId: string, forceOpen?: boolean) => OfflineFoldCopy,
  lazyFoldedBySectionId?: ReadonlyMap<string, LazyFoldedOfflineSection>,
): SelectionListSectionDescriptor[] {
  return sections.map((section) => {
    if (section.kind !== 'static') return section;
    const lazy = lazyFoldedBySectionId?.get(section.id);
    if (lazy && lazy.count >= 2) {
      const copy = copyForSection(section.id);
      let materialized: readonly SelectionListOption[] | null = null;
      const getFolded = () => (materialized ??= lazy.resolveOptions());
      const fold: SelectionListOption = {
        id: `offline:${section.id}`,
        label: copy.label(lazy.count),
        subtitle: copy.detail,
        icon: copy.icon,
        rightAccessory: copy.accessory,
        onSelect: copy.onToggle,
      };
      return {
        ...section,
        filterOptions: (query: string) => {
          if (!query.trim()) {
            return [...section.options, fold, ...(copy.open ? getFolded() : [])];
          }
          const folded = getFolded();
          const foldedIds = new Set(folded.map((option: SelectionListOption) => option.id));
          const allOptions = [...section.options, ...folded];
          const matches = section.filterOptions?.(query)
            ?? rankOptionsByQuery(allOptions, query, section.disableSubtitleRanking);
          const offlineMatches = matches.filter((option: SelectionListOption) => foldedIds.has(option.id));
          return [
            ...matches.filter((option: SelectionListOption) => !foldedIds.has(option.id)),
            ...(offlineMatches.length > 0 ? [
              { ...fold, rightAccessory: copyForSection(section.id, true).accessory },
              ...offlineMatches,
            ] : []),
          ];
        },
        options: [
          ...section.options,
          fold,
          ...(copy.open ? getFolded() : []),
        ],
      };
    }
    const folded = section.options.filter(isOffline);
    if (folded.length < 2) return section;
    const copy = copyForSection(section.id);
    const foldedIds = new Set(folded.map((option: SelectionListOption) => option.id));
    const fold: SelectionListOption = {
      id: `offline:${section.id}`,
      label: copy.label(folded.length),
      subtitle: copy.detail,
      icon: copy.icon,
      rightAccessory: copy.accessory,
      onSelect: copy.onToggle,
    };
    return {
      ...section,
      filterOptions: (query: string) => {
        const matches = section.filterOptions?.(query)
          ?? rankOptionsByQuery(section.options, query, section.disableSubtitleRanking);
        const offlineMatches = matches.filter((option: SelectionListOption) => foldedIds.has(option.id));
        return [
          ...matches.filter((option: SelectionListOption) => !foldedIds.has(option.id)),
          ...(offlineMatches.length > 0 ? [
            { ...fold, rightAccessory: copyForSection(section.id, true).accessory },
            ...offlineMatches,
          ] : []),
        ];
      },
      options: [
        ...section.options.filter((option: SelectionListOption) => !foldedIds.has(option.id)),
        fold,
        ...(copy.open ? folded : []),
      ],
    };
  });
}

/** Keep expansion local to its section so a lower disclosure never inserts rows above itself. */
export function useOfflineWorkerSectionState(): (sectionId: string) => Pick<OfflineFoldCopy, 'open' | 'onToggle'> {
  const [openSectionIds, setOpenSectionIds] = React.useState<ReadonlySet<string>>(() => new Set());
  return React.useCallback((sectionId: string) => ({
    open: openSectionIds.has(sectionId),
    onToggle: () => setOpenSectionIds((current) => {
      const next = new Set(current);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    }),
  }), [openSectionIds]);
}
