import * as React from 'react';
import {
  applyCollectionConditionEdit,
  collectionConditionValueCountsFromFacts,
  collectionConditionValueLabels,
  conditionModelFromFilter,
  CollectionConditionTokens,
  CollectionFilterMenu,
  useCollectionConditionEditorLabels,
  type CollectionConditionBindings,
  type CollectionConditionEdit,
  type CollectionConditionField,
  type CollectionConditionModel,
  type CollectionConditionRow,
  type CollectionConditionValueCountRequest,
  type CollectionConditionValueCounts,
  type CollectionFilter,
  type HappierCollectionConditionValuePicker,
  isCollectionConditionChoiceOn,
  toggleCollectionConditionValue,
} from '@happier-dev/plugin-ui/components';
import type { EntityListFilterResultV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';
import type { EntityFilterRegistryV1 } from '@happier-dev/protocol/collections/filter/fieldRegistryV1';
import {
  sameStrictJsonValue,
  type JsonValue,
} from '@happier-dev/protocol/json/strictJsonValue';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import type { HeaderFoldedChooser } from '@/components/ui/layout/NavigationHeaderActions';
import type { SelectionListFilter } from '@/components/ui/selectionList';
import { t } from '@/text';

function sameCondition(
  a: CollectionConditionRow,
  b: CollectionConditionRow,
): boolean {
  return (
    a.id === b.id &&
    sameStrictJsonValue(a.values as JsonValue, b.values as JsonValue)
  );
}

/** A list's whole filter, built in the words of the presentation scope that draws it. */
export type CollectionFilterBuilder = (labels: CollectionFilter['labels']) => CollectionFilter;
type FilterBuilder = CollectionFilterBuilder;

type ScopedFilterMenuProps = Readonly<{ build: FilterBuilder } & Omit<React.ComponentProps<typeof CollectionFilterMenu>, 'filter'>>;

/** The shared filter menu, in the core presentation scope its host menu and words come from. */
export function ScopedFilterMenu(props: ScopedFilterMenuProps) {
  return <CorePluginUiPresentationScope><FilterMenuInScope {...props} /></CorePluginUiPresentationScope>;
}

/**
 * Folded into a phone bar's "⋯", the funnel reads as one row in its own word ("Filter", with its count while on). The
 * bar keeps this same menu mounted and the row opens it (its sheet on a phone), so a choice there is the list's own.
 */
ScopedFilterMenu.happierHeaderFold = (props: ScopedFilterMenuProps): HeaderFoldedChooser<ScopedFilterMenuProps> => {
  const testID = `${props.testID ?? 'collection-filter'}.folded`;
  return {
    id: testID,
    testID,
    title: props.activeCount ? t('sessionsList.filterButtonActive', { count: props.activeCount }) : t('sessionsList.filterButton'),
    icon: 'funnel-simple',
    controlledOpen: (open, onOpenChange) => ({
      open: open || props.open === true,
      onOpenChange: (next: boolean) => { onOpenChange(next); props.onOpenChange?.(next); },
    }),
  };
};
function FilterMenuInScope(props: Readonly<{ build: FilterBuilder } & Omit<React.ComponentProps<typeof CollectionFilterMenu>, 'filter'>>) {
  const { build, ...menu } = props;
  const labels = useCollectionConditionEditorLabels();
  const filter = React.useMemo(() => build(labels), [build, labels]);
  return <CollectionFilterMenu filter={filter} {...menu} />;
}
/** The shared token line, in the same scope. */
export function ScopedFilterTokens(props: Readonly<{ build: FilterBuilder; testIDPrefix: string }>) {
  return <CorePluginUiPresentationScope><FilterTokensInScope {...props} /></CorePluginUiPresentationScope>;
}
function FilterTokensInScope(props: Readonly<{ build: FilterBuilder; testIDPrefix: string }>) {
  const labels = useCollectionConditionEditorLabels();
  const filter = React.useMemo(() => props.build(labels), [props.build, labels]);
  return <CollectionConditionTokens filter={filter} testIDPrefix={props.testIDPrefix} />;
}

export function collectionConditionValueWords(
  field: CollectionConditionField,
  values: readonly JsonValue[],
): string {
  // A field that is only on or off ("Needs you", "Unread") reads by its name alone.
  if (field.kind === 'boolean') return field.label;
  return collectionConditionValueLabels(field, values).join(field.kind === 'time' ? ' – ' : ', ');
}

/**
 * The condition half of a Collection header (polish lab `filters:menu|tokens`, owner 2026-11-30): the list's one filter
 * (`CollectionFilter`) over one entity registry, drawn as the shared filter menu from the funnel that ends its search
 * field and as the shared token line under it. Saved-space lists (Workflows, Discussions) wrap it in
 * {@link useCollectionSpaceHeader}; lists without spaces (Settings columns) use it as is, with the empty filter as their
 * base. The list keeps its loader and applies the filter to the facts it already holds.
 */
export function useCollectionConditionHeader<Filter, Facts>(
  input: Readonly<{
    /** `…-filter-open` (the funnel), `…-filter-chips` (the token line), `…-filter-token:<field>`. */
    testIDPrefix: string;
    registry: EntityFilterRegistryV1<Filter, Facts>;
    /** Each field's declaration in this list: its words, its glyph and its choices. */
    bindings: CollectionConditionBindings;
    renderValuePicker?: HappierCollectionConditionValuePicker;
    addableFieldIds?: ReadonlySet<string>;
    filters: Filter;
    setFilters: (filters: Filter) => unknown;
    /**
     * Where the list starts: a space's saved filter, or the empty filter of a list without spaces. Rows equal
     * to it are not tokens; removing a token returns its field to it. `null` while a space is still loading.
     */
    baseFilter: Filter | null;
    result?: EntityListFilterResultV1;
    /** Distinct, already-held ordinary subjects before local search/conditions; read only by an open value list. */
    readHeldFacts?: () => Iterable<Facts>;
    /** Saved-space lists end the token line with "Save as view" and the menu with "Save current filters as a view…". */
    onSaveAsSpace?: () => void;
    /** Fields a control on the page already states (a kind segment): one indicator, so no token for them. */
    statedFields?: readonly string[];
    /**
     * What people filter this list by most: each a value of a registry field, one press from on or off in the
     * list's title menu (`facetToggles`). Once on, it is a token like any other condition.
     */
    facets?: readonly Readonly<{ fieldId: string; value: JsonValue; label: string }>[];
  }>,
) {
  const { registry, bindings, testIDPrefix, filters, baseFilter, setFilters } = input;
  const [menuOpen, setMenuOpen] = React.useState(false);
  // A property's values are asked for only while its submenu is presented; the closed menu asks for nothing.
  const [valueRequest, setValueRequest] = React.useState<CollectionConditionValueCountRequest | null>(null);
  const closeEditor = React.useCallback(() => { setMenuOpen(false); setValueRequest(null); }, []);
  const openEditor = React.useCallback(() => setMenuOpen(true), []);
  const previousCounts = React.useRef<CollectionConditionValueCounts | undefined>(undefined);
  const readHeldFacts = input.readHeldFacts;
  const valueCounts = React.useMemo(() => {
    const counts = valueRequest !== null && readHeldFacts ? collectionConditionValueCountsFromFacts(
      registry, filters, valueRequest, readHeldFacts, previousCounts.current,
    ) : undefined;
    previousCounts.current = counts;
    return counts;
  }, [filters, readHeldFacts, registry, valueRequest]);
  const countedBindings = React.useMemo(() => valueCounts ? { ...bindings, valueCounts } : bindings,
    [bindings, valueCounts]);

  const model = React.useMemo<CollectionConditionModel>(
    () => conditionModelFromFilter(registry, filters, countedBindings),
    [countedBindings, registry, filters],
  );
  const baseModel = React.useMemo(
    () => baseFilter === null ? null : conditionModelFromFilter(registry, baseFilter, bindings),
    [bindings, registry, baseFilter],
  );
  // Rows equal to the base are where the list starts, not conditions on it: never tokens.
  const hiddenRowIds = React.useMemo(
    () => new Set(model.rows.filter((row) => baseModel?.rows.some((base) => sameCondition(base, row)) === true)
      .map((row) => row.id)),
    [baseModel, model.rows],
  );
  const statedFields = input.statedFields;
  const statedFieldIds = React.useMemo(() => statedFields === undefined ? undefined : new Set(statedFields), [statedFields]);
  const activeCount = model.rows.filter((row) => !hiddenRowIds.has(row.id) && !statedFieldIds?.has(row.fieldId)).length;

  const applyEdit = React.useCallback(
    (edit: CollectionConditionEdit) => {
      try {
        if (edit.type === 'remove') {
          // A saved set can have separate inclusion and exclusion conditions.
          const row = model.rows.find((candidate) => candidate.id === edit.rowId);
          const base = row ? baseModel?.rows.find((candidate) => (
            candidate.fieldId === row.fieldId && (row.field.kind !== 'set' || candidate.id === row.id)
          )) : undefined;
          if (row && base && base.operator !== 'unavailable') {
            setFilters(applyCollectionConditionEdit(registry, filters, { type: 'change', rowId: row.id,
              condition: { fieldId: row.fieldId, operator: base.operator, values: base.values } }));
            return;
          }
        }
        setFilters(applyCollectionConditionEdit(registry, filters, edit));
      } catch {
        // A stale or refused edit leaves the filter as it was; the menu redraws from the current model.
      }
    },
    [baseModel, registry, setFilters, filters, model.rows],
  );

  const facets = input.facets;
  const facetToggles = React.useMemo<readonly SelectionListFilter[]>(
    () => (facets ?? []).map((facet) => ({
      id: `${facet.fieldId}:${JSON.stringify(facet.value)}`,
      label: facet.label,
      valueLabel: facet.label,
      selected: isCollectionConditionChoiceOn(model, facet.fieldId, facet.value),
      onToggle: () => applyEdit(toggleCollectionConditionValue(model, facet.fieldId, facet.value)),
    })),
    [applyEdit, model, facets],
  );
  const { result, renderValuePicker, addableFieldIds, onSaveAsSpace } = input;
  const filterFor = React.useCallback((labels: CollectionFilter['labels']): CollectionFilter => ({
    model, labels, onChange: applyEdit, hiddenRowIds,
    ...(statedFieldIds === undefined ? {} : { statedFieldIds }),
    ...(addableFieldIds === undefined ? {} : { addableFieldIds }),
    ...(renderValuePicker === undefined ? {} : { renderValuePicker }),
    onValuePickerChange: setValueRequest,
    ...(onSaveAsSpace === undefined ? {} : { views: { items: [], radioGroups: [], selectItem: () => false,
      onSave: () => { closeEditor(); onSaveAsSpace(); }, modified: activeCount > 0 } }),
    doneLabel: result?.coverage === 'complete'
      ? t('sessionsList.filterShowCount', { count: result.matchedCount }) : t('sessionsList.filtersDone'),
    testID: `${testIDPrefix}-editor`,
  }), [activeCount, addableFieldIds, applyEdit, closeEditor, hiddenRowIds, model, onSaveAsSpace, renderValuePicker,
    result, statedFieldIds, testIDPrefix]);
  // Only what is on: no line at rest (DESIGN.md "One filter pattern").
  const tokenRow = React.useMemo(() => activeCount > 0
    ? <ScopedFilterTokens build={filterFor} testIDPrefix={`${testIDPrefix}-filter`} /> : null, [activeCount, filterFor, testIDPrefix]);
  // Kept while nothing it draws changed, so a page that hands it on doesn't redraw its whole list with every refresh.
  const filterButton = React.useMemo(() => (
    <ScopedFilterMenu build={filterFor} trigger="funnel" activeCount={activeCount}
      open={menuOpen} onOpenChange={(open) => { if (open) openEditor(); else closeEditor(); }}
      testID={`${testIDPrefix}-filter-open`} />
  ), [activeCount, closeEditor, filterFor, menuOpen, openEditor, testIDPrefix]);
  return {
    model,
    tokenRow,
    activeCount,
    facetToggles,
    filterButton,
    /**
     * A folded column search's `held`: the field ends in `filterButton`, so it stands open while the menu does, and the
     * menu opened from the title, View options or F has a visible button to hang from.
     */
    searchHeld: menuOpen,
    applyEdit,
    openEditor,
    closeEditor,
  };
}
