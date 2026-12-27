import * as React from 'react';
import { SESSION_LIST_KINDS_V1, type SessionListFilterV1, type SessionListKindV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { usePhoneTabNavRow } from '@/components/navigation/shell/phoneTabNavRow';
import type { View } from 'react-native';
import {
  type CollectionConditionValueCountRequest,
  type CollectionConditionValueCounts,
} from '@happier-dev/plugin-ui/components';
import { hasHappierCollectionSpacesStrip } from '@happier-dev/plugin-ui/presentation';
import type { EntityListFilterResultV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';

import { ScopedFilterMenu, ScopedFilterTokens } from '@/components/ui/lists/collection/useCollectionConditionHeader';
import { CollectionSpacesStrip } from '@/components/ui/lists/collection/CollectionSpacesStrip';
import { useCollectionSpaceEditing } from '@/components/ui/lists/collection/useCollectionSpaceEditing';
import { useKeyboardShortcutLabels } from '@/keyboard/shortcutLabels';
import type { SessionOrganizationProjection } from '@/sync/domains/session/organization/types';
import { t, usePreferredLanguage } from '@/text';

import {
  buildSessionListFilterAudienceOptions,
  buildSessionListFilterEditorLabels,
  readSessionListScopeLabel,
} from './SessionListFilterControl';
import { readWorkKindLabel } from './sessionListFilterEditorModel';
import { getMyWorkKindOptions } from './sessionListViewFilters';
import { buildSessionListFilterTagOptions } from './sessionListFilterTagOptions';
import { SessionListQueryHomeIdentityRefusal } from '../SessionListQueryHomeIdentityRefusal';
import { useSessionListFilter, type SessionListFilterEditorProps } from './SessionListFilterEditor';
import { fromStoredSessionListFilter, toStoredSessionListFilter } from './storedSessionListFilter';
import { useSessionListSpaceNavigation } from './useSessionListSpaceNavigation';
import { suggestSessionSpaceIcon } from './sessionSpaceIconSuggestion';
import { SessionSpaceTabDropZone, type SessionSpaceDrop } from './SessionSpaceTabDropZone';
import { projectSessionOrganizationSections } from '@/sync/domains/session/organization/sections';
import type { SessionListViewFilterController } from './useSessionListViewFilterController';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { SessionListConditionToken } from './SessionListFilterEditor';

const TOGGLE_FIELDS: ReadonlySet<string> = new Set(['attention', 'coordinator', 'includeInactive']);

const isToggleToken = (token: SessionListConditionToken) => TOGGLE_FIELDS.has(token.fieldId);

const summarizeConditions = (tokens: readonly SessionListConditionToken[]) =>
  tokens.map(token => isToggleToken(token) ? token.field : token.values.join(', '));

function suggestSpaceName(
  tokens: readonly SessionListConditionToken[],
  fallback: string,
): string {
  const phrase = tokens
    .map((token) =>
      isToggleToken(token)
        ? token.field
        : token.values.join(` ${t('sessionsList.conditionOr')} `),
    )
    .join(' · ');
  return phrase.trim() || fallback;
}

/**
 * The Sessions column's space chrome (lab `clspaces`, polish lab `filters:menu|tokens`): one owner for the strip, the
 * filter menu (the funnel that ends Find's field) and its open state, the token line and the save/edit form. Every
 * entry point — the title menu, View options, Find's funnel, ⌥F and the digit shortcuts — routes through it.
 */
export function useSessionListSpaceChrome(
  input: Readonly<{
    controller: SessionListViewFilterController;
    organizationProjectionsByServerId: Readonly<
      Record<string, SessionOrganizationProjection>
    >;
    /** The list owner's Add to space, assigned once the list's drag owner exists; read only during a carry. */
    spaceDropRef: React.RefObject<SessionSpaceDrop | null>;
    /** Distinct matched work and its coverage, from the canonical visible projection (the phone sheet's way back). */
    filterResult?: EntityListFilterResultV1;
    /** Kinds held by the list owner before the kind selection narrows it. Absent while unknown. */
    availableKinds?: readonly SessionListKindV1[];
    conditionValueCounts?: CollectionConditionValueCounts;
    onConditionValueCountRequest?: (request: CollectionConditionValueCountRequest | null) => void;
    /** Opens the archived list; the active corpus passes it so Archived sits under Whose. */
    onOpenArchived?: () => void;
  }>,
) {
  const { controller } = input;
  const navigation = useSessionListSpaceNavigation(controller);
  const anchorRef = React.useRef<View | null>(null);
  const [filterOpen, setFilterOpen] = React.useState(false);
  React.useEffect(() => {
    if (!navigation.filterOpenRequested) return;
    setFilterOpen(true);
    navigation.acknowledgeFilterOpenRequest();
  }, [navigation]);

  const closeFilter = React.useCallback(() => setFilterOpen(false), []);
  const storedFilter = React.useMemo(() => toStoredSessionListFilter(controller.filters), [controller.filters]);
  const organizationProjections = input.organizationProjectionsByServerId;
  const suggestedIcon = React.useMemo(() => suggestSessionSpaceIcon(controller.filters, (section) => {
    const projection = organizationProjections[section.serverId];
    if (!projection) return null;
    const held = projectSessionOrganizationSections(section.serverId, projection)
      .find((candidate) => candidate.address.sectionId === section.sectionId);
    return held?.display.status === 'available' ? held.display.value.icon : null;
  }), [controller.filters, organizationProjections]);
  const onSaveAsSpace = useEventCallback(() => editing.openSaveAs());

  const { homeOptions, viewContext } = controller;
  const audienceOptions = React.useMemo(
    () => buildSessionListFilterAudienceOptions(homeOptions, viewContext),
    [homeOptions, viewContext],
  );
  const tagOptions = React.useMemo(() => buildSessionListFilterTagOptions({
    homeOptions,
    organizationProjectionsByServerId: organizationProjections,
  }), [homeOptions, organizationProjections]);
  // The Session words follow the reader's language.
  const language = usePreferredLanguage();
  const labels = React.useMemo(() => buildSessionListFilterEditorLabels(), [language]);
  const openArchivedFromFilter = input.onOpenArchived;
  // Leaving for the archived list closes the filter first.
  const onOpenArchived = React.useMemo(() => openArchivedFromFilter ? () => {
    setFilterOpen(false);
    openArchivedFromFilter();
  } : undefined, [openArchivedFromFilter]);
  const library = viewContext.kind === 'sessionsLibrary';
  const titleMode = !library && controller.fixedShow !== 'runs';
  const selectableKinds = getMyWorkKindOptions(controller) ?? SESSION_LIST_KINDS_V1;
  const editorProps = React.useMemo((): SessionListFilterEditorProps => ({
    conditionValueCounts: input.conditionValueCounts,
    onConditionValueCountRequest: input.onConditionValueCountRequest,
    result: input.filterResult,
    filters: controller.filters,
    includeInactive: controller.includeInactive,
    inactiveVisibilityAvailable: !library && controller.corpusStorage === 'active',
    queryEnabled: controller.queryEnabled,
    followingAvailable: controller.followingAvailable,
    sourceAvailable: controller.sourceAvailable,
    homes: homeOptions,
    audiences: audienceOptions,
    teamAudienceContext: viewContext,
    tags: tagOptions,
    organizationProjectionsByServerId: organizationProjections,
    labels,
    fixedHomeServerIds: controller.fixedHomeServerIds,
    fixedAudienceKeys: controller.fixedAudienceKeys,
    fixedShow: controller.fixedShow,
    kinds: selectableKinds,
    updateFilters: controller.updateFilters,
    removeAuthoritativelyDeletedSelections: controller.removeAuthoritativelyDeletedSelections,
    setIncludeInactive: controller.setIncludeInactive,
    setSource: controller.setSource,
    resetFilters: controller.resetFilters,
    onOpenArchived,
    // The context's own defaults (a Team's, a Project's) are where its filter starts, as the editor and the
    // token line measured before the shared menu: removing a token returns that field to them.
    baseFilters: controller.contextDefaultFilters,
    baseIncludeInactive: controller.contextDefaultFilters.includeInactive ?? true,
    ...(titleMode ? { onSaveAsSpace } : {}),
  }), [audienceOptions, controller, homeOptions, input.conditionValueCounts, input.filterResult,
    input.onConditionValueCountRequest, labels, library, onOpenArchived, onSaveAsSpace, organizationProjections, selectableKinds, tagOptions, titleMode, viewContext]);
  const filter = useSessionListFilter(editorProps, filterOpen);
  const allTokens = filter.tokens;
  const suggestion = React.useMemo(() => ({
    name: suggestSpaceName(allTokens, t('sessionsList.spacesNew')),
    icon: suggestedIcon,
  }), [allTokens, suggestedIcon]);
  /** What narrows the list beyond its space, one word or value list per condition. */
  const conditionWords = React.useMemo(
    () => summarizeConditions(allTokens),
    [allTokens],
  );
  const summary = React.useMemo(() => [
    readSessionListScopeLabel(controller.filters.scope),
    ...conditionWords,
  ], [conditionWords, controller.filters.scope]);
  const { describeConditions } = filter;
  const mountedHomeIds = controller.contextDefaultFilters.homeServerIds;
  const summarizeSavedFilter = React.useCallback((savedFilter: SessionListFilterV1) => {
    const saved = fromStoredSessionListFilter(savedFilter, mountedHomeIds);
    return [readSessionListScopeLabel(saved.scope), ...summarizeConditions(describeConditions(saved))];
  }, [describeConditions, mountedHomeIds]);
  const editing = useCollectionSpaceEditing({
    entityKind: 'sessionWork',
    testIDPrefix: 'session-list-space',
    scope: controller.spaceSettingsScope,
    spaces: controller.spaces,
    selectedSpace: controller.activeSpace,
    currentFilter: storedFilter,
    suggestion,
    summary,
    summarizeSavedFilter,
    everywhereChoice: true,
    anchorRef,
    onWillOpenForm: closeFilter,
  });
  const { openSaveAs, openEdit, saveChanges, formOverlay: overlays } = editing;
  const stripReorder = React.useMemo(() => ({ entityKind: 'sessionWork' as const, invoke: editing.invoke }), [editing.invoke]);

  const shortcutLabels = useKeyboardShortcutLabels();
  const stripItems = React.useMemo(
    () =>
      controller.spaces.map((space, index) => ({
        id: space.id,
        name: space.name,
        icon: space.icon,
        shortcut:
          index < 9
            ? shortcutLabels[
                `sessionList.space.select${index + 1}` as keyof typeof shortcutLabels
              ]
            : undefined,
      })),
    [controller.spaces, shortcutLabels],
  );
  const editSpace = React.useCallback((spaceId: string) => {
    if (spaceId !== controller.selectedSpaceId) void navigation.selectSpace(spaceId);
    openEdit(spaceId);
  }, [controller.selectedSpaceId, navigation, openEdit]);
  const spaceDropRef = input.spaceDropRef;
  const readSpaceDrop = React.useCallback(() => spaceDropRef.current, [spaceDropRef]);
  const wrapTabTarget = React.useCallback((spaceId: string, tab: React.ReactElement) => (
    <SessionSpaceTabDropZone spaceId={spaceId} spaceDrop={readSpaceDrop} testID={`session-list-spaces-drop:${spaceId}`}>
      {tab}
    </SessionSpaceTabDropZone>
  ), [readSpaceDrop]);
  const strip = React.useMemo(() =>
    controller.fixedShow === 'runs' || !controller.spacesEnabled || !hasHappierCollectionSpacesStrip(stripItems.length) ? null : (
      <CollectionSpacesStrip
        testIDPrefix="session-list-spaces"
        accessibilityLabel={t('sessionsList.spacesTitle')}
        items={stripItems}
        selectedId={controller.selectedSpaceId}
        onSelect={(spaceId) => {
          void navigation.selectSpace(spaceId);
        }}
        // New view is in the title menu (owner 2026-12-10: one New per header, no "+" on the strip).
        reorder={stripReorder}
        onEditSpace={editSpace}
        wrapTabTarget={wrapTabTarget}
      />
    ), [controller.fixedShow, controller.spacesEnabled, controller.selectedSpaceId, stripItems, navigation, stripReorder, editSpace, wrapTabTarget]);

  // The funnel that ends Find's field: the one filter menu, opened by every entry point through `filterOpen`.
  const filterMenu = React.useMemo((): React.ReactNode => (
    <ScopedFilterMenu build={filter.build} trigger="funnel" activeCount={filter.activeCount}
      open={filterOpen} onOpenChange={setFilterOpen} testID="session-list-filter-open" />
  ), [filter.activeCount, filter.build, filterOpen]);
  const availableKinds = input.availableKinds;
  const allKinds = availableKinds ?? selectableKinds;
  const kinds = React.useMemo(() => [{ id: 'all', label: t('common.all') },
    ...(availableKinds ?? []).map(kind => ({ id: kind, label: readWorkKindLabel(kind, labels) }))], [availableKinds, labels]);
  const selectKind = React.useCallback((kind: string) => {
    controller.updateFilters(current => ({ ...current,
      show: kind === 'all' ? allKinds : allKinds.filter(value => value === kind),
    }));
  }, [allKinds, controller.updateFilters]);
  const showKinds = (availableKinds?.length ?? 0) > 1;
  // The desktop column's Kinds are its compact filter words, so all five stand in it (lab `.kinds`); with larger text
  // the ones that no longer fit move, whole, behind More (the bar's measured fit), so a pointer never scrolls sideways
  // for a kind. A phone's keep the page tabs' size and scroll.
  const compactKinds = usePhoneTabNavRow() === null;
  const selectedKind = allKinds.every(kind => controller.filters.show.includes(kind))
    ? 'all' : controller.filters.show.length === 1 ? controller.filters.show[0] : null;
  // The words and the editor write the same in-memory draft for this space. Words on the column's plane with the ink
  // selection fill (lab A-30, BUILD-MAP row 13), each under its whole name.
  const { identityConflictHomeIds } = controller;
  const filterTokens = React.useMemo(() => !showKinds && filter.activeCount === 0 && !identityConflictHomeIds?.length ? null : <>
    {identityConflictHomeIds?.map(serverId => <SessionListQueryHomeIdentityRefusal key={serverId}
      serverId={serverId} testID={`session-list-filter-home-identity:${serverId}`} />)}
    {showKinds ? <SegmentedTabBar tabs={kinds} activeTabId={selectedKind} onSelectTab={selectKind} presentation="plain" plainDensity={compactKinds ? 'compact' : 'default'}
      overflow={compactKinds ? { label: t('common.more') } : 'scroll'} testIDPrefix="session-list-kinds" accessibilityLabel={t('sessionsList.conditionKinds')} /> : null}
    {filter.activeCount === 0 ? null : <ScopedFilterTokens build={filter.build} testIDPrefix="session-list-filter" />}
  </>, [compactKinds, filter.activeCount, filter.build, identityConflictHomeIds, kinds, selectKind, selectedKind, showKinds]);

  const selectedIndex = controller.spaces.findIndex((space) => space.id === controller.selectedSpaceId);
  const spaceCount = controller.spaces.length;
  const selectRelative = navigation.selectRelative;
  const spaceSwipe = React.useMemo(() => controller.fixedShow === 'runs' || !controller.spacesEnabled ? undefined : {
    canPrevious: selectedIndex > 0,
    canNext: selectedIndex >= 0 && selectedIndex < spaceCount - 1,
    previousLabel: selectedIndex > 0 ? controller.spaces[selectedIndex - 1]?.name ?? null : null,
    nextLabel: selectedIndex >= 0 ? controller.spaces[selectedIndex + 1]?.name ?? null : null,
    onCommit: (direction: -1 | 1) => { selectRelative(direction); },
  }, [controller.fixedShow, controller.spaces, controller.spacesEnabled, selectRelative, selectedIndex, spaceCount]);

  return React.useMemo(() => ({
    navigation,
    /** The header's bottom edge, where the save form hangs. */
    anchorRef,
    filterOpen,
    setFilterOpen,
    activeCount: filter.activeCount,
    filterMenu,
    strip,
    filterTokens,
    conditionWords,
    overlays,
    openSaveAs,
    openEdit,
    saveChanges,
    spaceSwipe,
  }), [spaceSwipe, anchorRef, conditionWords, filter.activeCount, filterMenu, filterOpen, filterTokens, navigation, openEdit,
    openSaveAs, overlays, saveChanges, strip]);
}

export type SessionListSpaceChrome = ReturnType<
  typeof useSessionListSpaceChrome
>;
