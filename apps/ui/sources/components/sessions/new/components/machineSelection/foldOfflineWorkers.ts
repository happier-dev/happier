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

/** The fold over a search's offline matches: open, and counting the rows under it, as its section's title does. */
function searchFold(fold: SelectionListOption, copy: OfflineFoldCopy, openCopy: OfflineFoldCopy, shown: number): SelectionListOption {
  return { ...fold, label: copy.label(shown), rightAccessory: openCopy.accessory };
}

/** Fold several offline-only Machines in place; a lone one and other refusals stay named. */
export function foldOfflineWorkers(
  sections: ReadonlyArray<SelectionListSectionDescriptor>,
  isOffline: (option: SelectionListOption) => boolean,
  copyForSection: (sectionId: string, forceOpen?: boolean) => OfflineFoldCopy,
  lazyFoldedBySectionId?: ReadonlyMap<string, LazyFoldedOfflineSection>,
  /**
   * What a header shows in place of its column names while its section is one closed fold ("3 machines offline"):
   * names stand over rows that draw columns (machine-pick-1204 p-cols-scrolled). Absent, headers are left alone.
   */
  closedFoldHeaderAccessory?: SelectionListSectionDescriptor['rightAccessory'],
): SelectionListSectionDescriptor[] {
  const overClosedFold = (section: SelectionListSectionDescriptor, shownRows: number, open: boolean) =>
    closedFoldHeaderAccessory !== undefined && section.rightAccessory !== undefined && shownRows === 0 && !open
      ? { rightAccessory: closedFoldHeaderAccessory } : {};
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
        ...overClosedFold(section, section.options.length, copy.open),
        countMatches: (matched) => matched.filter((option) => option.id !== fold.id).length,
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
              searchFold(fold, copy, copyForSection(section.id, true), offlineMatches.length),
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
    const shown = section.options.length - folded.length;
    return {
      ...section,
      ...overClosedFold(section, shown, copy.open),
      countMatches: (matched) => matched.filter((option) => option.id !== fold.id).length,
      filterOptions: (query: string) => {
        const matches = section.filterOptions?.(query)
          ?? rankOptionsByQuery(section.options, query, section.disableSubtitleRanking);
        const offlineMatches = matches.filter((option: SelectionListOption) => foldedIds.has(option.id));
        return [
          ...matches.filter((option: SelectionListOption) => !foldedIds.has(option.id)),
          ...(offlineMatches.length > 0 ? [
            searchFold(fold, copy, copyForSection(section.id, true), offlineMatches.length),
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
