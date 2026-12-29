import { useState, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import type { EntityFilterConditionOperatorV1 } from '@happier-dev/plugin-sdk/ui';
import type { JsonValue } from '@happier-dev/plugin-sdk';

import { HappierPressable } from '../interaction/Pressable.js';
import type { HappierIconName } from '../content/Icon.js';
import type { HappierMarkColor } from '../semantics.js';
import type {
  CollectionConditionEdit,
  CollectionConditionField,
  CollectionConditionModel,
  CollectionConditionRow,
  CollectionConditionValueCountRequest,
  CollectionConditionValueOption,
} from './conditionModel.js';
import {
  collectionConditionOptionValues,
  collectionConditionValueLabels,
  isCollectionConditionOptionPicked,
} from './conditionModel.js';
import type { HappierLocalDateTimeFieldProps } from '../form/LocalDateTimeField.js';
import { parseHappierLocalDateTime, toHappierLocalDateTimeDraft } from '../form/localDateTimeValue.js';

/**
 * The one filter for every collection (polish lab `filters:menu|tokens|operator`, owner 2026-11-30). A filter is a
 * list of conditions over the shared condition model; this module is its one owner and decides, for every surface:
 *
 * - **the menu** (`buildCollectionConditionMenu`): "Add filter…" search, the properties with their glyphs, each opening
 *   its values (its own search, checked values first, each value's mark), a check applying at once. The host's shared
 *   menu draws it (submenus beside on a wide page, pushed into the same sheet on a phone); the saved Views end it.
 * - **the tokens** (`buildCollectionConditionTokens`): what is on, one quiet line `[Property][is][Value][×]`, each
 *   segment opening the same choices in place.
 * - **every edit** (`resolveCollectionConditionMenuSelection`, `resolveCollectionConditionOperatorEdit`): one
 *   {@link CollectionConditionEdit} the list applies through its registry, so the filter keeps a single writer and
 *   re-opening a property from the menu or from its token edits the same condition.
 *
 * Nothing here reads data. The closed menu builds nothing; a property's values are asked for only while its submenu
 * is presented (`onValuePickerChange`), and the token line reads only the condition rows.
 */

export type HappierCollectionConditionEditorLabels = Readonly<{
  /** Enables absolute time authoring when the host supplies its date/time field. */
  dateTime?: Readonly<{ date: string; time: string; from: string; to: string; apply: string }>;
  /** The filter's name ("Filters"): the funnel's, the menu's and the phone sheet's. */
  title: string;
  /** The menu's search ("Add filter…"), and the name of the + that ends the token line. */
  add: string;
  /** A property's own search ("Status…"). */
  valueSearch: (field: string) => string;
  /** Joins two values of one condition ("To do, In progress"). */
  or: string;
  operators: Readonly<Record<EntityFilterConditionOperatorV1 | 'unavailable', string>>;
  remove: (field: string) => string;
  /** A property with no values to offer ("No labels yet"). */
  noValues: (field: string) => string;
  /** A token whose value no longer exists ("Unknown label"): kept, so it can still be removed. */
  unknownValue: (field: string) => string;
  /** The quiet row under a property's last-known values while its values arrive. */
  loadingValues: string;
  /** The menu's last section. */
  views: string;
  /** The Views section's last row. */
  saveView: string;
  /** The end of the token line, while the filters differ from the applied view. */
  saveAsView: string;
}>;

/** A host-drawn picker for a field whose values need more than one flat list (nested or paged choices). */
export type HappierCollectionConditionValuePicker = (
  input: Readonly<{
    field: CollectionConditionField;
    row: CollectionConditionRow | null;
    operator: EntityFilterConditionOperatorV1;
    values: readonly JsonValue[];
    onChange: (values: readonly JsonValue[]) => void;
    close: () => void;
    maxHeight?: number;
  }>,
) => ReactNode | null;

/** One row of the filter menu, in the shared menu's vocabulary (`Menu`'s `MenuItem`). */
export type CollectionConditionMenuItem = Readonly<{
  id: string;
  label: string;
  subtitle?: string;
  /** A quiet fact at the row's end: how many held rows carry this value. */
  meta?: string;
  treeDepth?: number;
  icon?: HappierIconName;
  swatch?: HappierMarkColor;
  person?: string;
  disabled?: boolean;
} & (
  | Readonly<{ kind: 'checkbox'; checked: boolean; submenu?: never }>
  | Readonly<{ kind?: 'action'; checked?: never; submenu?: CollectionConditionMenuSubmenu }>
)>;

type CollectionConditionValueMenuItem = CollectionConditionMenuItem & Readonly<{ submenu?: never }>;

export type CollectionConditionMenuSubmenu = Readonly<{
  title: string;
  items: readonly CollectionConditionMenuItem[];
  readChoices?: () => readonly CollectionConditionValueMenuItem[];
  search?: Readonly<{ placeholder: string }>;
  emptyLabel?: string;
  onOpen?: () => void;
  content?: (controls: Readonly<{ close: () => void; maxHeight: number }>) => ReactNode;
}>;

export type CollectionConditionMenuGroup = Readonly<{ id: string; title: string; items: readonly CollectionConditionMenuItem[] }>;

/** What a list gives its filter: the model and how its conditions read. Shared by the menu and the tokens. */
export type CollectionConditionSource = Readonly<{
  model: CollectionConditionModel;
  labels: HappierCollectionConditionEditorLabels;
  onChange: (edit: CollectionConditionEdit) => void;
  /** Rows equal to the list's own base: never tokens; the menu still edits them. */
  hiddenFieldIds?: ReadonlySet<string>;
  hiddenRowIds?: ReadonlySet<string>;
  /** Rows the list starts from (Sessions' Whose): tokens without ×. */
  lockedFieldIds?: ReadonlySet<string>;
  /** Fields a control on the page already states (a kind segment): one indicator, so no token. */
  statedFieldIds?: ReadonlySet<string>;
  /** Properties the menu offers; defaults to every field the model makes available. */
  addableFieldIds?: ReadonlySet<string>;
  /** The visible value picker stays available when its choices settle empty. */
  openFieldId?: string;
  /** The menu's sections and their order; fields outside every group follow ungrouped. */
  fieldGroups?: readonly Readonly<{ id: string; title: string; fieldIds: readonly string[] }>[];
  /** The words for a value without a bound option label. */
  formatValue?: (field: CollectionConditionField, value: JsonValue) => string;
  /** Words for a whole condition when its values read as fewer choices (a status group stored as its states). */
  summarizeValues?: (field: CollectionConditionField, values: readonly JsonValue[]) => readonly string[] | null;
  /** Fields whose values are a host picker (paged audiences), drawn in their submenu's surface. */
  renderValuePicker?: HappierCollectionConditionValuePicker;
  /** Demand only while a property's values are presented; null once the menu closes. Never asks for a read itself. */
  onValuePickerChange?: (request: CollectionConditionValueCountRequest | null) => void;
}>;

/** The shared single-choice Whose field. Each collection supplies the audience it can actually read. */
export function buildCollectionWhoseField(label: string, valueOptions: readonly CollectionConditionValueOption[]): CollectionConditionField {
  return { id: 'scope', label, icon: 'assigned', kind: 'domain', operators: ['is'], valueOptions };
}

const ID_PREFIX = 'collection-filter:';
type MenuId =
  | readonly ['field', string]
  | readonly ['value' | 'search-value', string, string, string | null];

function fastJsonString(value: string): string {
  let out = '"';
  let segmentStart = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || (code >= 0xd800 && code <= 0xdfff)) {
      return JSON.stringify(value);
    }
    if (code === 0x22 || code === 0x5c) {
      if (i > segmentStart) out += value.slice(segmentStart, i);
      out += code === 0x22 ? '\\"' : '\\\\';
      segmentStart = i + 1;
    }
  }
  if (segmentStart === 0) return `"${value}"`;
  if (segmentStart < value.length) out += value.slice(segmentStart);
  return `${out}"`;
}

function encodeId(id: MenuId): string {
  if (id[0] === 'field') return `${ID_PREFIX}["field",${fastJsonString(id[1])}]`;
  const [kind, field, value, rowId] = id;
  return `${ID_PREFIX}["${kind}",${fastJsonString(field)},${fastJsonString(value)},${rowId === null ? 'null' : fastJsonString(rowId)}]`;
}
function decodeId(id: string): MenuId | null {
  if (!id.startsWith(ID_PREFIX)) return null;
  try {
    const parsed: unknown = JSON.parse(id.slice(ID_PREFIX.length));
    if (!Array.isArray(parsed)) return null;
    if (parsed[0] === 'field' && typeof parsed[1] === 'string') return ['field', parsed[1]];
    const [kind, field, value, rowId] = parsed;
    if ((kind === 'value' || kind === 'search-value') && typeof field === 'string' && typeof value === 'string'
      && (rowId === null || typeof rowId === 'string')) return [kind, field, value, rowId];
  } catch { /* not ours */ }
  return null;
}

/** Whether a menu id is the filter's own (a property or a value), as opposed to a host section's (a view). */
export function isCollectionConditionMenuId(id: string): boolean {
  return decodeId(id) !== null;
}

function valueKey(value: JsonValue): string {
  if (typeof value === 'string') return fastJsonString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value === null) return 'null';
  return JSON.stringify(value);
}
function buildValueKeySet(values: readonly JsonValue[]): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const value of values) keys.add(valueKey(value));
  return keys;
}
function isOptionPickedInKeySet(
  rowValueKeys: ReadonlySet<string>,
  option: CollectionConditionValueOption,
  primaryKey?: string,
): boolean {
  if (option.values === undefined) {
    return rowValueKeys.has(primaryKey ?? valueKey(option.value));
  }
  for (const value of option.values) {
    if (!rowValueKeys.has(valueKey(value))) return false;
  }
  return true;
}
const isMultiValue = (field: CollectionConditionField) => field.kind === 'set';
const liveRow = (row: CollectionConditionRow | null | undefined) =>
  row && row.operator !== 'unavailable' ? row : null;

function optionLabel(option: CollectionConditionValueOption): string {
  return option.label ?? (typeof option.value === 'string' ? option.value : JSON.stringify(option.value));
}

/** The row a property's values edit: the token's own, else the field's positive condition, else any of its rows. */
function rowFor(model: CollectionConditionModel, fieldId: string, rowId: string | null): CollectionConditionRow | null {
  if (rowId !== null) return model.rows.find((row) => row.id === rowId) ?? null;
  let liveFallback: CollectionConditionRow | null = null;
  let firstFallback: CollectionConditionRow | null = null;
  for (let i = 0; i < model.rows.length; i += 1) {
    const row = model.rows[i]!;
    if (row.fieldId !== fieldId) continue;
    if (row.operator === 'is') return row;
    if (liveFallback === null && row.operator !== 'unavailable') liveFallback = row;
    if (firstFallback === null) firstFallback = row;
  }
  return liveFallback ?? firstFallback;
}

function buildRowsByFieldId(model: CollectionConditionModel): Map<string, CollectionConditionRow> {
  const result = new Map<string, CollectionConditionRow>();
  for (let i = 0; i < model.rows.length; i += 1) {
    const row = model.rows[i]!;
    const existing = result.get(row.fieldId);
    if (!existing) {
      result.set(row.fieldId, row);
    } else if (existing.operator !== 'is') {
      if (row.operator === 'is' || (existing.operator === 'unavailable' && row.operator !== 'unavailable')) {
        result.set(row.fieldId, row);
      }
    }
  }
  return result;
}

function fieldFor(model: CollectionConditionModel, fieldId: string): CollectionConditionField | null {
  return model.availableFields.find((field) => field.id === fieldId)
    ?? model.rows.find((row) => row.fieldId === fieldId)?.field ?? null;
}

/** A field that is one choice, on or off ("Needs me"): the menu checks it in place instead of opening values. */
function isOneChoice(field: CollectionConditionField, source: CollectionConditionSource): boolean {
  return !isMultiValue(field) && field.kind !== 'time'
    && field.valueOptions.filter((option) => !option.disabled).length === 1
    && source.renderValuePicker?.(pickerInput(source, field, null, () => undefined)) == null;
}

function pickerInput(source: CollectionConditionSource, field: CollectionConditionField, rowId: string | null, close: () => void) {
  const row = rowFor(source.model, field.id, rowId);
  const live = liveRow(row);
  const operator = live?.operator as EntityFilterConditionOperatorV1 | undefined ?? field.operators[0]!;
  return {
    field, row, operator, values: live?.values ?? [], close,
    onChange: (values: readonly JsonValue[]) => {
      if (live && values.length === 0 && field.emptySelectionIsActive !== true) source.onChange({ type: 'remove', rowId: live.id });
      else if (values.length > 0 || field.emptySelectionIsActive === true) source.onChange(live
        ? { type: 'change', rowId: live.id, condition: { fieldId: field.id, operator, values: [...values] } }
        : { type: 'add', condition: { fieldId: field.id, operator, values: [...values] } });
    },
  };
}

function uniqueConditionOptions<Option extends CollectionConditionValueOption>(options: readonly Option[]): readonly Option[] {
  const seen = new Set<string>();
  return options.filter((option) => {
    const key = valueKey(option.value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A finite value step for an owning collection with its own single-value condition type. */
export function buildCollectionConditionValueChoices<Option extends CollectionConditionValueOption>(
  options: readonly Option[],
  idFor: (option: Option) => string,
): readonly CollectionConditionMenuItem[] {
  return uniqueConditionOptions(options).map(option => ({
    id: idFor(option),
    label: optionLabel(option),
    ...(option.disabled === true ? { disabled: true } : {}),
  }));
}

type ConditionValueItemOptions = Readonly<{ rowId?: string | null; checkedAtOpen?: ReadonlySet<string>; searchResult?: boolean }>;

/** Project the token's active field, with the values checked at open leading the list. */
export function buildCollectionConditionValueItems(
  source: CollectionConditionSource,
  field: CollectionConditionField,
  options: ConditionValueItemOptions = {},
): readonly CollectionConditionValueMenuItem[] {
  return projectConditionValueItems(source, field, uniqueConditionOptions(field.valueOptions), options);
}

function projectConditionValueItems(
  source: CollectionConditionSource,
  field: CollectionConditionField,
  choices: readonly CollectionConditionValueOption[],
  options: ConditionValueItemOptions,
): CollectionConditionValueMenuItem[] {
  const rowId = options.rowId ?? null;
  const row = liveRow(rowFor(source.model, field.id, rowId));
  const rowValueKeys = row === null ? null : buildValueKeySet(row.values);
  const pinned = options.checkedAtOpen;
  const leading: CollectionConditionValueMenuItem[] = [];
  const remaining: CollectionConditionValueMenuItem[] = [];
  for (const option of choices) {
    const key = valueKey(option.value);
    const isChecked = rowValueKeys !== null && isOptionPickedInKeySet(rowValueKeys, option, key);
    const destination = (pinned === undefined ? isChecked : pinned.has(key)) ? leading : remaining;
    destination.push({
      id: encodeId([options.searchResult === true ? 'search-value' : 'value', field.id, key, rowId]),
      label: optionLabel(option),
      kind: 'checkbox',
      checked: isChecked,
      ...(options.searchResult === true ? { subtitle: field.label } : {}),
      ...(option.disabled === true ? { disabled: true } : {}),
      ...(option.treeDepth === undefined ? {} : { treeDepth: option.treeDepth }),
      ...(option.count === undefined ? {} : { meta: String(option.count) }),
      ...(option.icon === undefined ? {} : { icon: option.icon }),
      ...(option.swatch === undefined ? {} : { swatch: option.swatch }),
      ...(option.person === undefined ? {} : { person: option.person }),
    });
  }
  if (field.valuesLoading === true && options.searchResult !== true) {
    remaining.push({ id: `${ID_PREFIX}loading:${field.id}`, label: source.labels.loadingValues, disabled: true });
  }
  return leading.concat(remaining);
}

/** The values a submenu draws: a host picker or a time form in its surface, else its value rows with their search. */
function valueSubmenu(
  source: CollectionConditionSource,
  field: CollectionConditionField,
  input: Readonly<{
    rowId: string | null;
    readOptions: () => readonly CollectionConditionValueOption[];
    checkedAtOpen?: ReadonlySet<string>;
    renderTimeValues?: (field: CollectionConditionField, row: CollectionConditionRow | null, close: () => void) => ReactNode;
  }>,
): CollectionConditionMenuSubmenu {
  const { labels } = source;
  const onOpen = source.onValuePickerChange === undefined ? undefined : () => {
    source.onValuePickerChange?.({ fieldId: field.id, options: field.valueOptions.map(({ value, values }) =>
      values ? { value, values } : { value }) });
  };
  const base = { title: field.label, ...(onOpen === undefined ? {} : { onOpen }) };
  const picker = source.renderValuePicker;
  if (picker !== undefined && picker(pickerInput(source, field, input.rowId, () => undefined)) != null) {
    return { ...base, items: [], content: ({ close, maxHeight }) => picker({ ...pickerInput(source, field, input.rowId, close), maxHeight }) };
  }
  if (field.kind === 'time' && input.renderTimeValues !== undefined) {
    const render = input.renderTimeValues;
    return { ...base, items: [], content: ({ close }) => render(field, rowFor(source.model, field.id, input.rowId), close) };
  }
  return {
    ...base,
    items: [],
    readChoices: () => projectConditionValueItems(source, field, input.readOptions(), input),
    search: { placeholder: labels.valueSearch(field.label) },
    emptyLabel: labels.noValues(field.label),
  };
}

/** Available, allowed properties that have choices, can supply them, or are open. */
function menuFields(source: CollectionConditionSource, canAuthorTime: boolean): readonly CollectionConditionField[] {
  const conditioned = new Set(source.model.rows.map((row) => row.fieldId));
  const fields = [...source.model.availableFields];
  const seenFieldIds = new Set(fields.map((field) => field.id));
  for (const row of source.model.rows) {
    if (!seenFieldIds.has(row.fieldId)) {
      seenFieldIds.add(row.fieldId);
      fields.push(row.field);
    }
  }
  return fields.filter((field) => (conditioned.has(field.id) || source.addableFieldIds === undefined
      || source.addableFieldIds.has(field.id))
    && (field.id === source.openFieldId || field.valueOptions.length > 0 || field.valuesLoading === true
      || (field.kind === 'time' && canAuthorTime)
      || source.renderValuePicker?.(pickerInput(source, field, null, () => undefined)) != null));
}

type ConditionMenuOptions = Readonly<{
  /** Values checked when the menu opened, per field: they lead their list for as long as it stays open. */
  checkedAtOpen?: ReadonlyMap<string, ReadonlySet<string>>;
  renderTimeValues?: (field: CollectionConditionField, row: CollectionConditionRow | null, close: () => void) => ReactNode;
}>;

type SearchableConditionOption = Readonly<{
  option: CollectionConditionValueOption;
  key: string;
  label: string;
  lowerLabel: string;
}>;

/** The open funnel's property rows and the values it can find by their labels. */
export function prepareCollectionConditionMenu(source: CollectionConditionSource, input: ConditionMenuOptions) {
  const rowsByFieldId = buildRowsByFieldId(source.model);
  const fields = menuFields(source, input.renderTimeValues !== undefined).map((field) => {
    const icon = field.icon === undefined ? {} : { icon: field.icon };
    const oneChoice = isOneChoice(field, source);
    let options: readonly CollectionConditionValueOption[] | undefined;
    const readOptions = () => options ??= uniqueConditionOptions(field.valueOptions);
    let searchableOptions: readonly SearchableConditionOption[] | undefined;
    const readSearchableOptions = (): readonly SearchableConditionOption[] => {
      if (searchableOptions !== undefined) return searchableOptions;
      const unique = readOptions();
      const built: SearchableConditionOption[] = new Array(unique.length);
      for (let i = 0; i < unique.length; i += 1) {
        const option = unique[i]!;
        const label = optionLabel(option);
        built[i] = {
          option,
          key: valueKey(option.value),
          label,
          lowerLabel: label.toLocaleLowerCase(),
        };
      }
      searchableOptions = built;
      return built;
    };
    const checkedAtOpen = input.checkedAtOpen?.get(field.id);
    const property: CollectionConditionMenuItem = oneChoice
      ? { id: encodeId(['field', field.id]), label: field.label, kind: 'checkbox',
        checked: liveRow(rowsByFieldId.get(field.id)) !== null, ...icon }
      : { id: encodeId(['field', field.id]), label: field.label, ...icon, submenu: valueSubmenu(source, field, {
        rowId: null, readOptions,
        ...(checkedAtOpen === undefined ? {} : { checkedAtOpen }),
        ...(input.renderTimeValues === undefined ? {} : { renderTimeValues: input.renderTimeValues }) }) };
    return { field, property, oneChoice, readOptions, readSearchableOptions };
  });
  const groupsIn = source.fieldGroups ?? [];
  const grouped = new Set(groupsIn.flatMap((group) => group.fieldIds));
  const items = fields.filter(({ field }) => !grouped.has(field.id)).map(({ property }) => property);
  const propertiesByFieldId = new Map<string, CollectionConditionMenuItem[]>();
  for (const entry of fields) {
    const bucket = propertiesByFieldId.get(entry.field.id);
    if (bucket) bucket.push(entry.property);
    else propertiesByFieldId.set(entry.field.id, [entry.property]);
  }
  const groups = groupsIn.map((group) => ({
    id: group.id, title: group.title,
    items: group.fieldIds.flatMap((id) => propertiesByFieldId.get(id) ?? []),
  })).filter((group) => group.items.length > 0);
  const rowValueKeysByFieldId = new Map<string, ReadonlySet<string> | null>();
  const search = (query: string) => {
    const needle = query.trim().toLocaleLowerCase();
    if (needle === '') return items;
    // Search results can coexist with their submenu rows. Each has its own id and the same edit.
    const result: CollectionConditionMenuItem[] = [...items];
    for (let f = 0; f < fields.length; f += 1) {
      const entry = fields[f]!;
      if (entry.oneChoice) continue;
      const candidates = entry.readSearchableOptions();
      let rowValueKeys: ReadonlySet<string> | null | undefined;
      let leading: CollectionConditionValueMenuItem[] | null = null;
      let remaining: CollectionConditionValueMenuItem[] | null = null;
      for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i]!;
        if (!candidate.lowerLabel.includes(needle)) continue;
        if (rowValueKeys === undefined) {
          if (rowValueKeysByFieldId.has(entry.field.id)) {
            rowValueKeys = rowValueKeysByFieldId.get(entry.field.id) ?? null;
          } else {
            const row = liveRow(rowsByFieldId.get(entry.field.id));
            rowValueKeys = row === null ? null : buildValueKeySet(row.values);
            rowValueKeysByFieldId.set(entry.field.id, rowValueKeys);
          }
        }
        const { option, key, label } = candidate;
        const isChecked = rowValueKeys !== null && isOptionPickedInKeySet(rowValueKeys, option, key);
        const menuItem: CollectionConditionValueMenuItem = {
          id: encodeId(['search-value', entry.field.id, key, null]),
          label,
          kind: 'checkbox',
          checked: isChecked,
          subtitle: entry.field.label,
          ...(option.disabled === true ? { disabled: true } : {}),
          ...(option.treeDepth === undefined ? {} : { treeDepth: option.treeDepth }),
          ...(option.count === undefined ? {} : { meta: String(option.count) }),
          ...(option.icon === undefined ? {} : { icon: option.icon }),
          ...(option.swatch === undefined ? {} : { swatch: option.swatch }),
          ...(option.person === undefined ? {} : { person: option.person }),
        };
        if (isChecked) {
          if (leading === null) leading = [menuItem];
          else leading.push(menuItem);
        } else {
          if (remaining === null) remaining = [menuItem];
          else remaining.push(menuItem);
        }
      }
      if (leading !== null) {
        for (let i = 0; i < leading.length; i += 1) result.push(leading[i]!);
      }
      if (remaining !== null) {
        for (let i = 0; i < remaining.length; i += 1) result.push(remaining[i]!);
      }
    }
    return result;
  };
  return { groups, search };
}

/** A snapshot for callers reading descriptors directly. Submenu values are read on access. */
export function buildCollectionConditionMenu(
  source: CollectionConditionSource,
  input: ConditionMenuOptions & Readonly<{ query: string }>,
): Readonly<{ items: readonly CollectionConditionMenuItem[]; groups: readonly CollectionConditionMenuGroup[] }> {
  const menu = prepareCollectionConditionMenu(source, input);
  const snapshot = (item: CollectionConditionMenuItem): CollectionConditionMenuItem => {
    if (item.kind === 'checkbox' || item.submenu?.readChoices === undefined) return item;
    const { readChoices, ...submenu } = item.submenu;
    let items: readonly CollectionConditionValueMenuItem[] | undefined;
    return { ...item, submenu: { ...submenu, get items() { return items ??= readChoices(); } } };
  };
  return { items: menu.search(input.query).map(snapshot), groups: menu.groups.map(group => ({ ...group, items: group.items.map(snapshot) })) };
}

/** The values checked now, per field: what `buildCollectionConditionMenu` pins first while it stays open. */
export function readCollectionConditionCheckedValues(model: CollectionConditionModel): ReadonlyMap<string, ReadonlySet<string>> {
  const checked = new Map<string, Set<string>>();
  for (const row of model.rows) {
    if (row.operator === 'unavailable') continue;
    const set = checked.get(row.fieldId) ?? new Set<string>();
    const rowValueKeys = buildValueKeySet(row.values);
    for (const option of row.field.valueOptions) {
      const optionKey = valueKey(option.value);
      if (isOptionPickedInKeySet(rowValueKeys, option, optionKey)) set.add(optionKey);
    }
    checked.set(row.fieldId, set);
  }
  return checked;
}

/** The one edit a menu row means, or null for a row that is not the filter's (a view) or no longer applies. */
export function resolveCollectionConditionMenuSelection(
  source: CollectionConditionSource,
  id: string,
): CollectionConditionEdit | null {
  const decoded = decodeId(id);
  if (decoded === null) return null;
  const { model } = source;
  const field = fieldFor(model, decoded[1]);
  if (field === null) return null;
  if (decoded[0] === 'field') {
    const choice = field.valueOptions.find((option) => !option.disabled);
    if (!isOneChoice(field, source) || choice === undefined) return null;
    const live = liveRow(rowFor(model, field.id, null));
    if (live) return { type: 'remove', rowId: live.id };
    return { type: 'add', condition: { fieldId: field.id, operator: field.operators[0]!, values: [...collectionConditionOptionValues(choice)] } };
  }
  const [, , key, rowId] = decoded;
  const option = field.valueOptions.find((candidate) => valueKey(candidate.value) === key);
  if (option === undefined || option.disabled === true) return null;
  const live = liveRow(rowFor(model, field.id, rowId));
  const operator = (live?.operator as EntityFilterConditionOperatorV1 | undefined) ?? field.operators[0]!;
  const picked = collectionConditionOptionValues(option);
  if (!isMultiValue(field)) {
    const condition = { fieldId: field.id, operator, values: [...picked] };
    if (live && isCollectionConditionOptionPicked(live.values, option)) return { type: 'remove', rowId: live.id };
    return live ? { type: 'change', rowId: live.id, condition } : { type: 'add', condition };
  }
  const current = live?.values ?? [];
  const currentKeys = buildValueKeySet(current);
  const pickedKeys = buildValueKeySet(picked);
  const values = isOptionPickedInKeySet(currentKeys, option)
    ? current.filter((value) => !pickedKeys.has(valueKey(value)))
    : [...current, ...picked.filter((value) => !currentKeys.has(valueKey(value)))];
  if (live && values.length === 0 && field.emptySelectionIsActive !== true) return { type: 'remove', rowId: live.id };
  const condition = { fieldId: field.id, operator, values };
  return live ? { type: 'change', rowId: live.id, condition } : { type: 'add', condition };
}

/** One operator a token's operator segment offers, and whether this field can hold it. */
export type CollectionConditionOperatorChoice = Readonly<{ operator: 'is' | 'is_not'; available: boolean }>;

/**
 * The operators a token's operator segment offers: is and is not, always both (owner 2026-11-30, lab
 * `filters:operator`), the one its field cannot hold drawn unavailable. A time condition's operators belong to its form.
 */
export function collectionConditionOperatorChoices(row: CollectionConditionRow): readonly CollectionConditionOperatorChoice[] {
  if (row.operator !== 'is' && row.operator !== 'is_not') return [];
  return (['is', 'is_not'] as const).map((operator) => ({ operator, available: row.field.operators.includes(operator) }));
}

/** A token's operator choice as an edit of its own row; null when unchanged or when the field already holds that one. */
export function resolveCollectionConditionOperatorEdit(
  model: CollectionConditionModel,
  rowId: string,
  operator: EntityFilterConditionOperatorV1,
): CollectionConditionEdit | null {
  const row = liveRow(model.rows.find((candidate) => candidate.id === rowId));
  if (row === null || row.operator === operator || !row.field.operators.includes(operator)) return null;
  // A field holding both keeps each as its own row: the choice moves only a lone one.
  if (model.rows.some((candidate) => candidate.fieldId === row.fieldId && candidate.operator === operator)) return null;
  return { type: 'change', rowId: row.id, condition: { fieldId: row.fieldId, operator, values: row.values } };
}

/** One condition on the token line: `[Property][operator][Value][×]`, read from the condition rows alone. */
export type CollectionConditionToken = Readonly<{
  rowId: string;
  fieldId: string;
  field: string;
  icon?: HappierIconName;
  /** A field that is only on or off ("Needs you") reads by its name alone: no property or operator segment. */
  whole: boolean;
  operator: string;
  operatorChoices: readonly CollectionConditionOperatorChoice[];
  value: string;
  /** A value the field no longer offers: the token stays, said as unknown, so it can be removed. */
  unknown: boolean;
  removable: boolean;
}>;

const knownOptionKeysCache = new WeakMap<readonly CollectionConditionValueOption[], ReadonlySet<string>>();

function readKnownOptionKeys(options: readonly CollectionConditionValueOption[]): ReadonlySet<string> {
  let knownKeys = knownOptionKeysCache.get(options);
  if (knownKeys === undefined) {
    const built = new Set<string>();
    for (let i = 0; i < options.length; i += 1) {
      const option = options[i]!;
      const optionValues = collectionConditionOptionValues(option);
      for (let j = 0; j < optionValues.length; j += 1) {
        built.add(valueKey(optionValues[j]!));
      }
    }
    knownOptionKeysCache.set(options, built);
    knownKeys = built;
  }
  return knownKeys;
}

export function buildCollectionConditionTokens(source: CollectionConditionSource): readonly CollectionConditionToken[] {
  const { labels } = source;
  return source.model.rows.filter((row) => !source.hiddenRowIds?.has(row.id) && !source.hiddenFieldIds?.has(row.fieldId) && !source.statedFieldIds?.has(row.fieldId))
    .map((row) => {
      const field = row.field;
      const summary = source.summarizeValues?.(field, row.values) ?? null;
      const words = summary ?? collectionConditionValueLabels(field, row.values, source.formatValue);
      // A value no option names any more, with no words of its own from the list: an unknown value, still removable.
      let unknown = false;
      if (summary === null && source.formatValue === undefined && field.kind !== 'time'
        && field.valueOptions.length > 0 && row.values.length > 0) {
        const knownKeys = readKnownOptionKeys(field.valueOptions);
        unknown = row.values.some((value) => !knownKeys.has(valueKey(value)));
      }
      const value = row.operator === 'unavailable' ? labels.operators.unavailable
        : unknown ? labels.unknownValue(field.label)
        : words.join(row.operator === 'between' ? ' – ' : `${labels.or} `);
      return {
        rowId: row.id, fieldId: row.fieldId, field: field.label,
        ...(field.icon === undefined ? {} : { icon: field.icon }),
        whole: field.kind === 'boolean',
        operator: labels.operators[row.operator],
        operatorChoices: collectionConditionOperatorChoices(row),
        value,
        unknown,
        removable: source.lockedFieldIds?.has(row.fieldId) !== true,
      };
    });
}

/** The host's pieces for an absolute time condition, drawn in a submenu's (or a token's) surface. */
export type HappierCollectionConditionTimeHost = Readonly<{
  DateTimeField: ComponentType<Omit<HappierLocalDateTimeFieldProps, 'theme' | 'picker'>>;
  Text: ComponentType<Readonly<{ role: 'field' | 'operator'; children: ReactNode }>>;
  Button: ComponentType<Readonly<{ label: string; tone: 'primary'; disabled?: boolean; onPress: () => void; testID?: string }>>;
}>;

/** Draft absolute bounds locally; the registry remains the writer of the selected condition. */
export function HappierCollectionConditionTimeValues(props: Readonly<{
  field: CollectionConditionField;
  row: CollectionConditionRow | null;
  host: HappierCollectionConditionTimeHost;
  labels: HappierCollectionConditionEditorLabels;
  onChange: (edit: CollectionConditionEdit) => void;
  close: () => void;
}>): ReactElement | null {
  const { field, row, host, labels } = props;
  const copy = labels.dateTime;
  const original = (index: number) => {
    const value = row?.values[index];
    return typeof value === 'number' ? value : null;
  };
  const draft = (value: number | null) => value === null ? { date: '', time: '' } : toHappierLocalDateTimeDraft(new Date(value));
  const [operator, setOperator] = useState(() => row?.operator !== undefined && row.operator !== 'unavailable'
    ? row.operator : field.operators[0]!);
  const [from, setFrom] = useState(() => draft(original(0)));
  const [to, setTo] = useState(() => draft(original(1)));
  if (copy === undefined) return null;
  const instant = (value: typeof from, index: number) => {
    const saved = original(index);
    const savedDraft = draft(saved);
    return saved !== null && value.date === savedDraft.date && value.time === savedDraft.time
      ? saved : parseHappierLocalDateTime(value);
  };
  const fromMs = instant(from, 0);
  const toMs = instant(to, 1);
  const valid = fromMs !== null && (operator !== 'between' || (toMs !== null && fromMs <= toMs));
  const prefix = `collection-filter-time:${field.id}`;
  const { Text, Button, DateTimeField } = host;
  return <View testID={`collection-filter-values:${field.id}`} style={{ gap: 12, padding: 12 }}>
    <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {field.operators.map(choice => <HappierPressable key={choice} accessibilityRole="radio"
        accessibilityLabel={labels.operators[choice]} checked={operator === choice}
        testID={`${prefix}:operator:${choice}`} onPress={() => setOperator(choice)} style={{ padding: 8 }}>
        <Text role="operator">{labels.operators[choice]}</Text>
      </HappierPressable>)}
    </View>
    {operator === 'between' ? <Text role="field">{copy.from}</Text> : null}
    <DateTimeField value={from} onChange={setFrom} testIDPrefix={`${prefix}:from`}
      labels={{ date: copy.date, time: copy.time, pastInstant: '' }} />
    {operator === 'between' ? <>
      <Text role="field">{copy.to}</Text>
      <DateTimeField value={to} onChange={setTo} testIDPrefix={`${prefix}:to`}
        labels={{ date: copy.date, time: copy.time, pastInstant: '' }} />
    </> : null}
    <Button label={copy.apply} tone="primary" disabled={!valid} testID={`${prefix}:apply`} onPress={() => {
      if (!valid || fromMs === null) return;
      const condition = { fieldId: field.id, operator, values: operator === 'between' ? [fromMs, toMs!] : [fromMs] };
      const live = liveRow(row);
      props.onChange(live ? { type: 'change', rowId: live.id, condition } : { type: 'add', condition });
      props.close();
    }} />
  </View>;
}
