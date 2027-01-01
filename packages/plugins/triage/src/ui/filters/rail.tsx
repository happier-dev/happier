import { TRIAGE_LIST_SORT_DIRECTIONS_V1, type TriageListSortFieldV1, type TriageListSortV1 } from '@happier-dev/triage-protocol/v1';
import * as React from 'react';
import {
  buildCollectionWhoseField, useCollectionConditionEditorLabels, useHappierCollectionLayout, usePluginTranslation,
  type CollectionConditionEdit, type CollectionConditionModel, type CollectionFilter, type CollectionFilterViews,
  type CollectionToolbarProps, type IconName, type MenuGroup,
} from '@happier-dev/plugin-ui';

import {
  CORPUS_SMART_PRECEDENCE_TUPLES_V1,
  type CorpusSmartPolicyV1,
} from '../../corpus/query/smartPolicy.js';
import type { TriageFilterFacetValueV1, TriageSurfaceStateV1 } from '../state/surface.js';
import type { TriageListShellStateV1, TriageTextResolverV1 } from '../shell/windowState.js';
import type { TriageFilterFacetPlanV1 } from './plan.js';
import { TRIAGE_LIST_ORDERS_V1, type SurfaceFilterSelectionV1 } from '../../projection/listWindow.js';

const ORDER_LABELS = {
  newest: ['plugins.triage.surface.order.newest', 'Newest'],
  oldest: ['plugins.triage.surface.order.oldest', 'Oldest'],
  smart: ['plugins.triage.surface.order.smart', 'Smart'],
} satisfies Record<TriageSurfaceStateV1['order'], readonly [string, string]>;
const ORDER_COPY = TRIAGE_LIST_ORDERS_V1.map(value => [value, ...ORDER_LABELS[value]] as const);

/** The same named ladders for the toolbar and the Collection's table title. */
export type TriageOrderOptionV1 = Readonly<{ label: string } & (
  | { key: TriageSurfaceStateV1['order']; sort?: undefined }
  | { key: string; sort: TriageListSortV1 }
)>;
const FIELD_ORDER_LABELS = {
 updated: ['Updated: oldest first', 'Updated: newest first'],
 created: ['Created: oldest first', 'Created: newest first'],
 status: ['Status: A to Z', 'Status: Z to A'],
 repository: ['Repository: A to Z', 'Repository: Z to A'],
 due: ['Due: earliest first', 'Due: latest first'],
} satisfies Record<TriageListSortFieldV1, readonly [string, string]>;
export function readTriageOrderSelectionV1(order: TriageSurfaceStateV1['order'], sort?: TriageListSortV1): string {
 return sort === undefined ? order : `sort:${sort.field}:${sort.direction}`;
}
export function readTriageOrderOptionsV1(text: TriageTextResolverV1, fields: readonly TriageListSortFieldV1[] = []): readonly TriageOrderOptionV1[] {
 return [...ORDER_COPY.map(([key, labelKey, fallback]) => ({ key, label: text(labelKey, fallback) })),
  ...fields.flatMap(field => TRIAGE_LIST_SORT_DIRECTIONS_V1.map((direction, index) => {
   const sort = { field, direction };
   return { key: readTriageOrderSelectionV1('smart', sort), sort,
    label: text(`plugins.triage.surface.sort.${field}.${direction}`, FIELD_ORDER_LABELS[field][index]) };
  }))];
}
/** Existing Collection column identities consume the same named-order choices as the toolbar. Rows in the person's own order don't follow Newest or Oldest. */
export function readTriageOrderColumnsV1(options: readonly TriageOrderOptionV1[], ownOrder = false): Readonly<Record<string, readonly string[]>> {
 const columns = { updated: 'age', created: null, status: 'field:status', repository: 'where', due: 'field:due' } satisfies Record<TriageListSortFieldV1, string | null>;
 const result: Record<string, string[]> = { age: ownOrder ? [] : ['newest', 'oldest'] };
 for (const option of options) {
  if (option.sort === undefined) continue;
  const column = columns[option.sort.field];
  if (column !== null) (result[column] ??= []).push(option.key);
 }
 return result;
}

/**
 * The two closed Smart ladders, named by what the reader actually gets.
 *
 * The stored value is a precedence tuple, and its first predicate names the
 * whole ladder — so these are two options over one canonical vocabulary rather
 * than a policy editor.
 */
const SMART_PRECEDENCE_LABELS = {
  attention: ['plugins.triage.surface.smartPolicy.attentionFirst', 'What needs you first'],
  activity: ['plugins.triage.surface.smartPolicy.activityFirst', 'Most recent activity first'],
} satisfies Record<CorpusSmartPolicyV1['precedence'][number], readonly [string, string]>;
const SMART_PRECEDENCE_COPY = CORPUS_SMART_PRECEDENCE_TUPLES_V1.map(([value]) =>
  [value, ...SMART_PRECEDENCE_LABELS[value]] as const);

const ORDER_ROW_PREFIX = 'triage-order:';
const SMART_ROW_PREFIX = 'triage-smart:';

/**
 * Order (and Smart order beside Smart) as the folded toolbar's ⋯ radio groups: the wide row's two pickers, carrying
 * the current choice, where a phone keeps its rare list actions.
 */
export function readTriageOrderChoicesV1(props: Readonly<{
  order: TriageSurfaceStateV1['order'];
  sort?: TriageListSortV1;
  /** The rows stand as the person arranged them, so none of the orders is the current one. */
  ownOrder?: boolean;
  sortFields?: readonly TriageListSortFieldV1[];
  onChangeSort?: (sort: TriageListSortV1) => void;
  smartPolicy: CorpusSmartPolicyV1;
  text: TriageTextResolverV1;
  onChangeOrder: (order: TriageSurfaceStateV1['order']) => void;
  onChangeSmartPolicy: (smartPolicy: CorpusSmartPolicyV1) => void;
}>): NonNullable<NonNullable<CollectionToolbarProps['refine']>['foldedChoices']> {
  const { order, sort, smartPolicy, text } = props;
  const options = readTriageOrderOptionsV1(text, props.sortFields);
  const orderLabel = text('plugins.triage.surface.order', 'Order');
  const smartLabel = text('plugins.triage.surface.smartPolicy', 'Smart order');
  const groups: MenuGroup[] = [
    {
      id: 'order',
      accessibilityLabel: orderLabel,
      items: options.map(({ key, label }) => ({
        id: `${ORDER_ROW_PREFIX}${key}`, label, kind: 'radio' as const, radioGroupId: 'order',
      })),
    },
    ...(order === 'smart' && sort === undefined ? [{
      id: 'smart',
      accessibilityLabel: smartLabel,
      items: SMART_PRECEDENCE_COPY.map(([value, key, fallback]) => ({
        id: `${SMART_ROW_PREFIX}${value}`, label: text(key, fallback), kind: 'radio' as const, radioGroupId: 'smart',
      })),
    }] : []),
  ];
  return {
    groups,
    radioGroups: [
      { id: 'order', accessibilityLabel: orderLabel, selectedId: props.ownOrder === true ? null : `${ORDER_ROW_PREFIX}${readTriageOrderSelectionV1(order, sort)}` },
      ...(order === 'smart' && sort === undefined
        ? [{ id: 'smart', accessibilityLabel: smartLabel, selectedId: `${SMART_ROW_PREFIX}${smartPolicy.precedence[0]}` }]
        : []),
    ],
    onSelect: (id) => {
      const match = options.find(option => `${ORDER_ROW_PREFIX}${option.key}` === id);
      if (match !== undefined) {
        if (match.sort === undefined) props.onChangeOrder(match.key);
        else props.onChangeSort?.(match.sort);
        return;
      }
      const tuple = CORPUS_SMART_PRECEDENCE_TUPLES_V1.find((candidate) => `${SMART_ROW_PREFIX}${candidate[0]}` === id);
      if (tuple !== undefined) props.onChangeSmartPolicy({ v: 1, precedence: tuple });
    },
  };
}

/**
 * The phone sheet's one way back to the list, saying what it shows. Coverage is the window owner's fact, including
 * a cold/unavailable window: filtering never turns a loaded subset into an authoritative total.
 */
export function readTriageFilterDoneLabelV1(props: Readonly<{
  text: TriageTextResolverV1;
  resultCount: number;
  windowState: TriageListShellStateV1;
}>): string {
  const { text } = props;
  return props.windowState.kind === 'initial'
    ? text('plugins.triage.surface.filters.showUnsynchronized', 'Show results · Not yet synchronized')
    : props.windowState.kind === 'unavailable' || props.windowState.kind === 'sourcesUnreachable' || props.windowState.kind === 'readFailed'
      ? text('plugins.triage.surface.filters.showUnavailable', 'Show results · Unavailable')
      : props.windowState.kind === 'window' && props.windowState.body.coverage !== 'complete'
        ? props.resultCount === 1
          ? text('plugins.triage.surface.filters.showPartialResult', 'Show 1 result so far')
          : text('plugins.triage.surface.filters.showPartialResults', 'Show {count} results so far').replace('{count}', String(props.resultCount))
        : props.resultCount === 1
          ? text('plugins.triage.surface.filters.showResult', 'Show 1 result')
          : text('plugins.triage.surface.filters.showResults', 'Show {count} results').replace('{count}', String(props.resultCount));
}

/**
 * The facets as the shared condition editor's model: one `set` field per facet ("State is Open or Done"), its
 * options keyed by the plan's opaque option key, so an edit maps back to the planned facet value and nothing is
 * parsed out of a key. A facet's notice (its scopes could not be read) stays a disabled choice under that field.
 */
export function readTriageFilterConditionModelV1(facets: readonly TriageFilterFacetPlanV1[]): CollectionConditionModel {
  const shown = facets.filter((facet) => facet.options.length > 0 || (facet.notices?.length ?? 0) > 0);
  const fields = shown.map((facet) => ({
    id: facet.facet,
    label: facet.label,
    icon: TRIAGE_FACET_GLYPHS[facet.facet],
    kind: 'set' as const,
    operators: ['is' as const],
    valueOptions: [
      ...facet.options.map((option) => ({ value: option.key, label: option.label })),
      ...(facet.notices ?? []).map((label, index) => ({ value: `${facet.facet}:notice:${index}`, label, disabled: true })),
    ],
  }));
  return {
    availableFields: fields,
    rows: fields.flatMap((field) => {
      const facet = shown.find((candidate) => candidate.facet === field.id)!;
      const values = facet.options.filter((option) => option.selected).map((option) => option.key);
      return values.length === 0 ? [] : [{
        id: JSON.stringify([field.id, 'is']), fieldId: field.id, field, operator: 'is' as const, values, available: true,
      }];
    }),
  };
}

/** Each facet's glyph in the filter menu and on its token (its declaration, beside its label). */
const TRIAGE_FACET_GLYPHS = {
  sources: 'list', types: 'board', scopes: 'target', states: 'neutral', attention: 'attention', labels: 'tag', ready: 'check',
} as const satisfies Record<TriageFilterFacetPlanV1['facet'], IconName>;

/** One editor edit as the reducer actions it means: the option values it adds or drops, a facet emptied, or all. */
function applyTriageFilterEdit(
  facets: readonly TriageFilterFacetPlanV1[],
  edit: CollectionConditionEdit,
  actions: Pick<TriageFilterEditorPropsV1, 'onToggleFilterValue' | 'onClearFacet' | 'onClearFilters'>,
): void {
  if (edit.type === 'clear') { actions.onClearFilters(); return; }
  if (edit.type === 'remove') {
    const facet = facets.find((candidate) => JSON.stringify([candidate.facet, 'is']) === edit.rowId);
    if (facet !== undefined) actions.onClearFacet(facet.facet);
    return;
  }
  const facet = facets.find((candidate) => candidate.facet === edit.condition.fieldId);
  if (facet === undefined) return;
  const wanted = new Set(edit.condition.values.filter((value): value is string => typeof value === 'string'));
  for (const option of facet.options) {
    if (option.selected !== wanted.has(option.key)) actions.onToggleFilterValue(option.selection);
  }
}

type TriageTaskAudience = NonNullable<SurfaceFilterSelectionV1['tasks']>;
const TASK_AUDIENCE_COPY = { mine: 'Mine', agents: 'Agents', everyone: 'Everyone' } as const;

export function readTriageTaskAudienceChoices(text: TriageTextResolverV1) {
  return (Object.keys(TASK_AUDIENCE_COPY) as TriageTaskAudience[]).map(value => ({
    value, label: text(`plugins.triage.tasks.${value}`, TASK_AUDIENCE_COPY[value]),
  }));
}

type TriageFilterEditorPropsV1 = Readonly<{
  facets: readonly TriageFilterFacetPlanV1[];
  onToggleFilterValue: (selection: TriageFilterFacetValueV1) => void;
  onClearFacet: (facet: TriageFilterFacetPlanV1['facet']) => void;
  onClearFilters: () => void;
}>;

/**
 * Triage's filter for the shared filter menu and token line: its facets as conditions (one `set` field each, with its
 * glyph), its saved views as the menu's last section, and the phone sheet's way back ("Show 9 results").
 */
export function useTriageFilterV1(props: TriageFilterEditorPropsV1 & Readonly<{
  views?: CollectionFilterViews;
  taskAudience?: TriageTaskAudience;
  onTaskAudienceChange?: (audience: TriageTaskAudience) => void;
  doneLabel: string;
}>): CollectionFilter {
  const { facets, onClearFacet, onClearFilters, onToggleFilterValue, views, doneLabel, taskAudience, onTaskAudienceChange } = props;
  const labels = useCollectionConditionEditorLabels();
  const text = usePluginTranslation();
  const whoseLabel = text('happier.plugin-ui.collection.filter.whose', 'Whose');
  const choices = React.useMemo(() => readTriageTaskAudienceChoices(text), [text]);
  const whose = React.useMemo(() => buildCollectionWhoseField(whoseLabel, choices), [whoseLabel, choices]);
  const whoseRowId = JSON.stringify([whose.id, 'is']);
  const model = React.useMemo(() => {
    const facetsModel = readTriageFilterConditionModelV1(facets);
    if (taskAudience === undefined) return facetsModel;
    return {
      availableFields: [whose, ...(facetsModel.availableFields ?? [])],
      rows: [{ id: whoseRowId, fieldId: whose.id, field: whose, operator: 'is' as const,
        values: [taskAudience], available: true }, ...facetsModel.rows],
    };
  }, [facets, taskAudience, whose, whoseRowId]);
  const hiddenFieldIds = React.useMemo(() => taskAudience === 'mine' ? new Set([whose.id]) : undefined, [taskAudience, whose.id]);
  const onChange = React.useCallback((edit: CollectionConditionEdit) => {
    if (taskAudience !== undefined) {
      if (edit.type === 'remove' && edit.rowId === whoseRowId) {
        onTaskAudienceChange?.('mine');
        return;
      }
      if ((edit.type === 'add' || edit.type === 'change') && edit.condition.fieldId === whose.id) {
        const value = choices.find(option => option.value === edit.condition.values[0])?.value;
        if (value !== undefined) onTaskAudienceChange?.(value);
        return;
      }
    }
    applyTriageFilterEdit(facets, edit, { onToggleFilterValue, onClearFacet, onClearFilters });
  }, [choices, facets, onClearFacet, onClearFilters, onTaskAudienceChange, onToggleFilterValue, taskAudience, whose.id, whoseRowId]);
  return React.useMemo(() => ({
    model, labels, onChange, doneLabel, testID: 'triage-filter',
    ...(views === undefined ? {} : { views }),
    ...(hiddenFieldIds === undefined ? {} : { hiddenFieldIds }),
  }), [doneLabel, hiddenFieldIds, labels, model, onChange, views]);
}

/**
 * Whether the Collection's table states the order in its title column ("Task · Newest"). Order then has that one
 * home, so neither the wide row nor the folded ⋯ offers it a second time.
 */
export function TriageOrderPlacement(props: Readonly<{ children: (orderedByTable: boolean) => React.ReactElement }>): React.ReactElement {
  return props.children(useHappierCollectionLayout()?.composition === 'table');
}
