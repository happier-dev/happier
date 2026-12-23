import * as React from 'react';
import type { DatabaseFilterV1 } from '@happier-dev/plugin-sdk/database';
import {
  Button,
  Row,
  SheetMenu,
  Stack,
  TextField,
  usePluginTranslation,
  type MenuItem,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import { buildCollectionConditionValueChoices, CollectionConditionTokens } from '@happier-dev/plugin-ui/components';
import {
  readConsoleParameter,
  type ConsoleParameterInput,
} from '../consoleParameters.js';
import type { GridColumn } from './grid.js';

type Operator =
  | 'eq'
  | 'ne'
  | 'lt'
  | 'lte'
  | 'gt'
  | 'gte'
  | 'contains'
  | 'empty'
  | 'notEmpty';

/** The page's conditions as the leaves the toolbar shows; anything richer stays one token. */
export function filterLeaves(
  filter: DatabaseFilterV1 | undefined,
): readonly DatabaseFilterV1[] {
  if (!filter) return [];
  return filter.kind === 'and' ? filter.filters : [filter];
}
function combine(
  leaves: readonly DatabaseFilterV1[],
): DatabaseFilterV1 | undefined {
  return leaves.length === 0
    ? undefined
    : leaves.length === 1
      ? leaves[0]
      : { kind: 'and', filters: [...leaves] };
}

/** Which comparisons a column's kind of value supports (D27 #3); JSON and bytes only test for a value. */
function operatorsFor(
  column: GridColumn,
  translate: PluginTranslate,
): readonly Readonly<{ value: Operator; label: string }>[] {
  const empty = [
    {
      value: 'empty' as const,
      label: translate('plugins.database.filter.empty', 'is empty'),
    },
    {
      value: 'notEmpty' as const,
      label: translate('plugins.database.filter.notEmpty', 'is not empty'),
    },
  ];
  const is = {
    value: 'eq' as const,
    label: translate('plugins.database.filter.is', 'is'),
  };
  const isNot = {
    value: 'ne' as const,
    label: translate('plugins.database.filter.isNot', 'is not'),
  };
  if (column.allowedValues?.length) return [is, isNot, ...empty];
  switch (column.kind) {
    case 'text':
      return [
        is,
        isNot,
        {
          value: 'contains',
          label: translate('plugins.database.filter.contains', 'contains'),
        },
        ...empty,
      ];
    case 'number':
      return [
        is,
        isNot,
        { value: 'lt', label: '<' },
        { value: 'lte', label: '≤' },
        { value: 'gt', label: '>' },
        { value: 'gte', label: '≥' },
        ...empty,
      ];
    case 'time':
      return [
        is,
        {
          value: 'lt',
          label: translate('plugins.database.filter.before', 'is before'),
        },
        {
          value: 'gt',
          label: translate('plugins.database.filter.after', 'is after'),
        },
        ...empty,
      ];
    case 'bool':
      return [is, ...empty];
    default:
      return empty;
  }
}

/** The typed value a comparison binds; parsing is the Console parameter owner's, so both stay one rule. */
function valueInput(column: GridColumn, text: string): ConsoleParameterInput {
  switch (column.kind) {
    case 'number':
      return { type: 'decimal', text };
    case 'bool':
      return { type: 'boolean', text };
    case 'time':
      return { type: 'temporal', text, nativeType: column.typeLabel };
    default:
      return { type: 'text', text };
  }
}

/** The column and texts of "is any of these" for one column; anything richer stays a custom condition. */
function anyOf(leaf: DatabaseFilterV1): Readonly<{ column: string; values: readonly string[] }> | null {
  if (leaf.kind !== 'or') return null;
  const values: string[] = [];
  let column: string | undefined;
  for (const filter of leaf.filters) {
    if (filter.kind !== 'comparison' || filter.operator !== 'eq' || filter.value.type !== 'text') return null;
    if (column !== undefined && column !== filter.column) return null;
    column = filter.column;
    values.push(filter.value.value);
  }
  return column === undefined ? null : { column, values };
}

/** A condition's three parts on its token: the column, the typed operator's words and the value (none for a NULL test). */
function leafParts(leaf: DatabaseFilterV1, translate: PluginTranslate): Readonly<{ column: string; operator: string; value: string }> {
  if (leaf.kind === 'null')
    return { column: leaf.column, value: '', operator: leaf.isNull ? translate('plugins.database.filter.empty', 'is empty') : translate('plugins.database.filter.notEmpty', 'is not empty') };
  const text = (value: string) => value || translate('plugins.database.filter.emptyString', 'Empty string');
  const several = anyOf(leaf);
  if (several)
    return { column: several.column, operator: translate('plugins.database.filter.is', 'is'), value: several.values.map(text).join(', ') };
  if (leaf.kind !== 'comparison')
    return { column: translate('plugins.database.filter.custom', 'Custom condition'), operator: '', value: '' };
  const words: Readonly<
    Record<Extract<DatabaseFilterV1, { kind: 'comparison' }>['operator'], string>
  > = {
    eq: translate('plugins.database.filter.is', 'is'),
    ne: translate('plugins.database.filter.isNot', 'is not'),
    lt: '<',
    lte: '≤',
    gt: '>',
    gte: '≥',
    contains: translate('plugins.database.filter.contains', 'contains'),
  };
  return { column: leaf.column, operator: words[leaf.operator], value: leaf.value.type === 'null' ? 'NULL' : text(String(leaf.value.value)) };
}

/** Conditions in force as removable tokens, then Filter to add one. Every change reads from the first row again. */
export function RowFilters(
  props: Readonly<{
    columns: readonly GridColumn[];
    conditions: DatabaseFilterV1 | undefined;
    onChange: (conditions: DatabaseFilterV1 | undefined) => void;
  }>,
) {
  const translate = usePluginTranslation();
  const leaves = React.useMemo(() => filterLeaves(props.conditions), [props.conditions]);
  const tokens = React.useMemo(
    () =>
      leaves.map((leaf, index) => {
        const parts = leafParts(leaf, translate);
        return {
          rowId: String(index), fieldId: parts.column, field: parts.column, whole: false,
          operator: parts.operator, operatorChoices: [], value: parts.value, unknown: false, removable: true,
        };
      }),
    [leaves, translate],
  );
  return (
    <Row gap="small" align="center" wrap>
      {tokens.length > 0 ? (
        <CollectionConditionTokens
          testIDPrefix="database-filter"
          tokens={tokens}
          onRemove={(id) =>
            props.onChange(
              combine(leaves.filter((_leaf, index) => String(index) !== id)),
            )
          }
          removeLabel={(field) =>
            translate('plugins.database.filter.remove', 'Remove {field} filter', { field })}
        />
      ) : null}
      <FilterAdder
        columns={props.columns}
        onAdd={(leaf) => props.onChange(combine([...leaves, leaf]))}
      />
    </Row>
  );
}

/**
 * Filter (lab dbBrowse/filter): one menu of the columns, each opening its own typed conditions beside it (pushed into
 * the same sheet on a phone). A test that needs no value applies in one press; one that compares opens its value field
 * in place. The shared menu owner draws it, as every list's filter menu.
 */
function FilterAdder(
  props: Readonly<{
    columns: readonly GridColumn[];
    onAdd: (leaf: DatabaseFilterV1) => void;
  }>,
) {
  const translate = usePluginTranslation();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  // The declared values checked for one column, until Add filter applies them together.
  const [checked, setChecked] = React.useState<CheckedValues | null>(null);
  const { columns, onAdd } = props;
  const setMenuOpen = React.useCallback((next: boolean) => {
    // The host closes the menu before it hands over Add filter, so the checks last until the menu opens again.
    if (next) setChecked(null);
    else setQuery('');
    setOpen(next);
  }, []);
  // Closed, the menu holds nothing: no column's conditions are built until Filter opens.
  const items = React.useMemo<readonly MenuItem[]>(() => !open ? NO_MENU_ITEMS : columns.map((column) => ({
    id: `column:${column.name}`,
    label: column.name,
    meta: column.typeLabel,
    submenu: {
      title: `${column.name} · ${column.typeLabel}`,
      items: operatorsFor(column, translate).map(({ value, label }): MenuItem => {
        if (value === 'empty' || value === 'notEmpty') return { id: conditionId(column.name, value), label };
        const choices = column.allowedValues?.map(value => ({
          value,
          ...(value === '' ? { label: translate('plugins.database.filter.emptyString', 'Empty string') } : {}),
        }));
        if (choices?.length && (value === 'eq' || value === 'ne')) return {
          id: conditionId(column.name, value),
          label: `${label}…`,
          submenu: {
            title: `${column.name} ${label}`,
            inPlace: true,
            items: value === 'ne'
              ? buildCollectionConditionValueChoices(choices, choice => enumChoiceId(column.name, value, choice.value))
              : [
                ...buildCollectionConditionValueChoices(choices, choice => choice.value).map(({ id, label }): MenuItem => ({
                  id: enumChoiceId(column.name, value, id), label, kind: 'checkbox',
                  checked: checked?.column === column.name && checked.values.has(id),
                })),
                { id: ENUM_APPLY_PREFIX + column.name, label: translate('plugins.database.filter.apply', 'Add filter'),
                  disabled: checked?.column !== column.name || checked.values.size === 0 },
              ],
          },
        };
        return {
          id: conditionId(column.name, value),
          label: `${label}…`,
          submenu: {
            title: `${column.name} ${label}`,
            items: NO_MENU_ITEMS,
            content: ({ close }) => (
              <FilterValue column={column} operator={value} onAdd={(leaf) => {
                onAdd(leaf);
                close();
                setMenuOpen(false);
              }} />
            ),
          },
        };
      }),
    },
  })), [checked, columns, onAdd, open, setMenuOpen, translate]);
  const onSelect = React.useCallback((id: string) => {
    const choice = readEnumChoice(id);
    if (choice?.operator === 'eq') {
      setChecked(held => {
        const values = new Set(held?.column === choice.column ? held.values : []);
        if (!values.delete(choice.text)) values.add(choice.text);
        return { column: choice.column, values };
      });
      return;
    }
    if (choice || id.startsWith(ENUM_APPLY_PREFIX)) {
      const picked = choice ? [choice] : (columns.find(column => column.name === checked?.column)?.allowedValues ?? [])
        .filter(text => checked?.values.has(text)).map(text => ({ column: checked!.column, operator: 'eq' as const, text }));
      const filters = picked.map(({ column, operator, text }): DatabaseFilterV1 =>
        ({ kind: 'comparison', column, operator, value: { type: 'text', value: text } }));
      if (filters.length === 0) return;
      onAdd(filters.length === 1 ? filters[0]! : { kind: 'or', filters });
      setMenuOpen(false);
      return;
    }
    const picked = readValueFreeConditionId(id);
    if (picked === null) return;
    onAdd({ kind: 'null', column: picked.column, isNull: picked.operator === 'empty' });
    setMenuOpen(false);
  }, [checked, columns, onAdd, setMenuOpen]);
  const label = translate('plugins.database.filter.add', 'Filter');
  return (
    <SheetMenu
      open={open}
      onOpenChange={setMenuOpen}
      trigger={label}
      triggerAccessibilityLabel={label}
      triggerIcon="filter"
      // A bordered control keeps the word beside the glyph; a text trigger with a glyph draws the glyph alone.
      triggerAppearance="control"
      triggerSize="small"
      placement="bottom"
      sheet={{ title: label }}
      items={items}
      search={{ value: query, onValueChange: setQuery, when: 'long', placeholder: translate('plugins.database.filter.column', 'Column') }}
      onSelect={onSelect}
    />
  );
}

const NO_MENU_ITEMS: readonly MenuItem[] = Object.freeze([]);
const CONDITION_PREFIX = 'condition:';
const ENUM_CHOICE_PREFIX = 'enum:';
// A menu's row ids are unique across all its columns, so each column's Add filter names its own.
const ENUM_APPLY_PREFIX = 'enum-apply:';
type CheckedValues = Readonly<{ column: string; values: ReadonlySet<string> }>;
function enumChoiceId(column: string, operator: 'eq' | 'ne', text: string) {
  return ENUM_CHOICE_PREFIX + JSON.stringify([column, operator, text]);
}
function readEnumChoice(id: string): Readonly<{ column: string; operator: 'eq' | 'ne'; text: string }> | null {
  if (!id.startsWith(ENUM_CHOICE_PREFIX)) return null;
  try {
    const choice: unknown = JSON.parse(id.slice(ENUM_CHOICE_PREFIX.length));
    if (!Array.isArray(choice)) return null;
    const [column, operator, text] = choice;
    if (typeof column !== 'string' || (operator !== 'eq' && operator !== 'ne') || typeof text !== 'string') return null;
    return { column, operator, text };
  } catch {
    return null;
  }
}
/** A condition row's id: its operator and its column, the column last so any name round-trips whole. */
function conditionId(column: string, operator: Operator): string {
  return `${CONDITION_PREFIX}${operator}:${column}`;
}
/** The value-free tests a condition row applies in one press; a comparison opens its value form instead. */
function readValueFreeConditionId(id: string): Readonly<{ column: string; operator: 'empty' | 'notEmpty' }> | null {
  if (!id.startsWith(CONDITION_PREFIX)) return null;
  const rest = id.slice(CONDITION_PREFIX.length);
  const at = rest.indexOf(':');
  const operator = rest.slice(0, at);
  return at < 0 || (operator !== 'empty' && operator !== 'notEmpty') ? null : { operator, column: rest.slice(at + 1) };
}

/** The value a comparison needs, typed for its column (the Console parameter owner parses it). */
function FilterValue(
  props: Readonly<{
    column: GridColumn;
    operator: Exclude<Operator, 'empty' | 'notEmpty'>;
    onAdd: (leaf: DatabaseFilterV1) => void;
  }>,
) {
  const translate = usePluginTranslation();
  const [text, setText] = React.useState('');
  const value = readConsoleParameter(valueInput(props.column, text));
  const add = () => {
    if (value) props.onAdd({ kind: 'comparison', column: props.column.name, operator: props.operator, value });
  };
  return (
    <Stack gap="small">
      <TextField
        label={translate('plugins.database.filter.value', 'Value')}
        presentation="field"
        placeholder={translate('plugins.database.filter.value', 'Value')}
        value={text}
        onChange={setText}
        autoCorrect={false}
        autoCapitalize="none"
        onSubmitEditing={add}
      />
      <Button
        size="small"
        title={translate('plugins.database.filter.apply', 'Add filter')}
        disabled={value === undefined}
        onPress={add}
      />
    </Stack>
  );
}
