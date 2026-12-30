import * as React from 'react';
import { UI_DATABASE_NAVIGATE_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import type {
    DatabaseCellV1,
    DatabaseIncomingForeignKeyV1,
    DatabaseNamedCellV1,
    DatabaseRelationV1,
    DatabaseValueV1,
} from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import {
  Action,
  Button,
  ContentInset,
  EmptyState,
  IconButton,
  Icon,
  Item,
  ItemGroup,
  PropertyListRow,
  Menu,
  Row,
  ScrollArea,
  Select,
  Stack,
  Text,
  TextField,
  useExecutePluginAction,
  usePluginTranslation,
  useSurfaceContext,
  ValueChangeMark,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import {
  CodeEditor,
  Collection,
  HAPPIER_DRAWN_TEXT_CHARACTERS,
  type CodeEditorHandle,
  useHappierCollection,
  useListMultiSelectionController,
  useHappierPageChrome,
  usePluginUiFocusTarget,
  type CollectionTableCell,
  type CollectionTableColumnResize,
} from '@happier-dev/plugin-ui/components';
import {
  WorkbenchProvider,
  useRelationPage,
  useWorkbenchColumnWidths,
  useWorkbenchInstance,
  useWorkbenchLocation,
  useWorkbenchStagedCell,
  useWorkbenchStagedRow,
  useWorkbenchTargetKey,
} from '../hooks.js';
import { parameterInput, readColumnValue } from '../consoleParameters.js';
import type { WorkbenchChange } from '../models.js';
import { CellText, presentCell, presentGridCell, previewCellText, RESTING_CELL_PREVIEW_CHARACTERS } from './cells.js';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import { GRID_MIN_TABLE_WIDTH, gridRowKey, isIdentifierColumn, namingColumnIndex, useGridAnatomy } from './grid.js';
import { FullValueDisclosure, InspectedValue, type CellInspector } from './InspectedValue.js';
import { formatJson } from '../cellInspection.js';
import { NewRow } from './NewRow.js';
import { RelationHeader } from './RelationHeader.js';
import { RowFilters } from './RowFilters.js';
import { RowsExportSelectionBar, RowsExportTrigger, useRowsExportController } from './RowsExport.js';
import { countLabel, formatCount } from './sizes.js';
import { databaseWriteAccessReason } from './databaseAccessCopy.js';
import { useWorkbenchReadRecovery, workbenchReadRefusal } from './readRecovery.js';

type PageColumn = ReturnType<typeof useRelationPage>['columns'][number];
type PageRow = ReturnType<typeof useRelationPage>['rows'][number];

const EMPTY_SET: ReadonlySet<string> = new Set();
const NO_UNIQUE: readonly string[] = [];
const NO_STAGED_LENGTHS: readonly number[] = [];
const NO_INCOMING: readonly DatabaseIncomingForeignKeyV1[] = Object.freeze([]);


const StagedCell = React.memo(function StagedCell(
  props: Readonly<{
    reviewKey: string;
    rowKey: string;
    cell: DatabaseCellV1 | undefined;
    column: PageColumn;
    translate: PluginTranslate;
  }>,
) {
  const { state, staged } = useWorkbenchStagedCell(props.reviewKey, props.rowKey, props.column.name);
  const align = props.column.kind === 'number' ? 'end' : 'start';
  if (state.kind === 'edited' || state.kind === 'inserted') {
    const cell: DatabaseCellV1 | undefined =
      staged?.kind === 'value' ? staged.cell : undefined;
    // The staged value on its change's tint and bar (lab dbEdit-staged), ending in an ellipsis inside its column.
    return (
      <ValueChangeMark change={state.kind === 'inserted' ? 'added' : 'edited'} align={align}>
        {staged?.kind === 'default' ? (
          <Text
            value={props.translate('plugins.database.cell.default', 'default')}
            tone="muted"
            variant="code"
          />
        ) : (
          <CellText cell={cell} translate={props.translate} identifier={isIdentifierColumn(props.column)} />
        )}
      </ValueChangeMark>
    );
  }
  const cell = props.cell;
  if (state.kind === 'removed')
    return (
      <ValueChangeMark change="removed" align={align}>
        <Text
          value={presentGridCell(cell, props.translate).text}
          tone="danger"
          numberOfLines={1}
        />
      </ValueChangeMark>
    );
  return <CellText cell={cell} translate={props.translate} identifier={isIdentifierColumn(props.column)} />;
});

/** A loaded row with its staged change laid over it: the values it will hold, and what happens to it. */
type StagedRow = PageRow & Readonly<{ staged?: 'edited' | 'removed' }>;

/** A row reads its own staged change, so a phone's list names the row and says its values as they will be. */
function useStagedRow(row: PageRow, reviewKey: string, columns: readonly PageColumn[]): StagedRow {
  const change = useWorkbenchStagedRow(reviewKey, row.rowKey)?.change;
  return React.useMemo(() => {
    if (change === undefined || change.kind === 'insert') return row;
    if (change.kind === 'delete') return { ...row, staged: 'removed' };
    const staged = new Map(change.values.map(({ column, value }) => [column, value]));
    return { ...row, staged: 'edited', cells: row.cells.map((cell, index) => {
      const value = staged.get(columns[index]?.name ?? '');
      return value?.kind === 'value' ? value.cell : cell;
    }) };
  }, [change, columns, row]);
}

/**
 * Per column, the length of its longest staged value. Read as one string, so the grid is measured again only when a
 * column's longest staged value changes, not on every staged edit.
 */
function useStagedValueLengths(reviewKey: string, columns: readonly PageColumn[], translate: PluginTranslate): readonly number[] {
  const instance = useWorkbenchInstance();
  const subscribe = React.useCallback((listener: () => void) => instance.drafts.subscribeGroup(reviewKey, listener), [instance, reviewKey]);
  const read = React.useCallback(() => {
    const longest = new Map<string, number>();
    for (const { change } of instance.drafts.changesIn(reviewKey)) {
      if (change.kind === 'delete') continue;
      for (const { column, value } of change.values) {
        if (value.kind !== 'value') continue;
        longest.set(column, Math.max(longest.get(column) ?? 0, presentCell(value.cell, translate).text.length));
      }
    }
    return longest.size === 0 ? '' : columns.map(column => longest.get(column.name) ?? 0).join(',');
  }, [columns, instance, reviewKey, translate]);
  const lengths = React.useSyncExternalStore(subscribe, read, read);
  return React.useMemo(() => lengths === '' ? NO_STAGED_LENGTHS : lengths.split(',').map(Number), [lengths]);
}

/** The row pane: every column, so nothing the table drops is out of reach; editable cells stage locally. */
const RowDetail = React.memo(function RowDetail(
  props: Readonly<{
    row: PageRow;
    columns: readonly PageColumn[];
    relation: DatabaseRelationV1;
    /** The relation's staged-edits key: each field shows what is staged for it. */
    reviewKey: string;
    editable: boolean;
    editCell: CollectionTableCell | null;
    reason?: string;
    tools: ValueTools;
    /** The other tables whose rows point at this table (D41). */
    incoming: readonly DatabaseIncomingForeignKeyV1[];
    /** The columns a unique index makes a row's name. */
    uniqueColumns: readonly string[];
  }>,
) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const targetKey = useWorkbenchTargetKey();
  const identity = props.row.identity;
  const identityLine = rowIdentity(props.row, props.columns, props.uniqueColumns, props.relation, translate);
  // Review names a staged row by its key, then its name ("id 1002 · INV-2026-04812", lab dbEdit-review).
  const label = identityLine.reviewLabel;
  const stage = React.useCallback(
    (column: string, value: DatabaseValueV1, completeOriginal?: DatabaseValueV1) => {
      if (!identity) return;
      const base = {
        targetKey,
        relation: props.relation,
        rowKey: props.row.rowKey,
        label,
      };
      const held = instance.drafts.get(instance.draftKey(base));
      const previous = held?.change.kind === 'update' ? held.change : undefined;
      const original =
        previous?.original.find((item) => item.column === column)?.value ??
        completeOriginal ??
        props.row.cells[
          props.columns.findIndex((candidate) => candidate.name === column)
        ];
      const values = [
        ...(previous?.values.filter((item) => item.column !== column) ?? []),
        ...(!sameValue(value, original)
          ? [{ column, value: { kind: 'value' as const, cell: value } }]
          : []),
      ];
      if (values.length === 0) {
        instance.takeBackChanges(base, [base.rowKey]);
        return;
      }
      const originals: DatabaseNamedCellV1[] = [
        ...(previous?.original.filter((item) => item.column !== column) ?? []),
        ...(original && original.type !== 'partial'
          ? [{ column, value: original }]
          : []),
      ];
      const change: WorkbenchChange = {
        ...base,
        change: {
          kind: 'update',
          key: identity.key,
          values,
          original: originals,
        },
      };
      instance.drafts.stage(instance.draftKey(change), change);
    },
    [
      identity,
      instance,
      label,
      props.columns,
      props.relation,
      props.row,
      targetKey,
    ],
  );
  const remove = React.useCallback(() => {
    if (!identity) return;
    const change: WorkbenchChange = {
      targetKey,
      relation: props.relation,
      rowKey: props.row.rowKey,
      label,
      change: { kind: 'delete', key: identity.key },
    };
    instance.drafts.stage(instance.draftKey(change), change);
  }, [
    identity,
    instance,
    label,
    props.relation,
    props.row.rowKey,
    targetKey,
  ]);
  // The row's name and Close stay put; its fields scroll under them, so a long row (its JSON last) is always reachable.
  return (
    <Stack gap="medium" grow>
      <ScrollArea>
      <Stack gap="medium">
      <Stack gap="small">
        {props.columns.map((column, index) => (
          <RowField
            key={column.name}
            column={column}
            cell={props.row.cells[index]}
            editable={props.editable && identity !== undefined}
            hasIdentity={identity !== undefined}
            editRequest={props.editCell?.rowKey === props.row.rowKey &&
              (props.editCell.columnKey ?? props.columns[0]?.name) === column.name ? props.editCell : null}
            rowKey={props.row.rowKey}
            reviewKey={props.reviewKey}
            onStage={stage}
            translate={translate}
            tools={props.tools}
            foreignKey={column.foreignKey}
          />
        ))}
      </Stack>
      <ReferencedBy rowKey={props.row.rowKey} incoming={props.incoming} tools={props.tools} />
      {props.editable && identity ? (
        <Row gap="small">
          <Button
            variant="destructive"
            size="small"
            title={translate('plugins.database.row.delete', 'Delete row')}
            onPress={remove}
          />
        </Row>
      ) : (
        <Text
          tone="secondary"
          variant="meta"
          value={
            props.reason ??
            (identity
              ? translate(
                  'plugins.database.access.readOnly',
                  'Read only',
                )
              : translate(
                  'plugins.database.row.noKey',
                  'This table has no primary key, so its rows can’t be edited here.',
                ))
          }
        />
      )}
      </Stack>
      </ScrollArea>
    </Stack>
  );
});

type ForeignKey = NonNullable<PageColumn['foreignKey']>;
/** What the row pane can do with a loaded value: the page's own producers (D27 #3, #7). */
type ValueTools = Readonly<{
  inspectCell: CellInspector;
  referenceAction: (rowKey: string, constraintName: string) => (() => void) | undefined;
  /** The rows of another table that point at this row (D41): opened through the same location and Back. */
  openIncoming: (rowKey: string, reference: DatabaseIncomingForeignKeyV1) => void;
}>;
/** One reference per pointing table, the first in catalogue order. */
function firstPerTable(incoming: readonly DatabaseIncomingForeignKeyV1[]): readonly DatabaseIncomingForeignKeyV1[] {
  const seen = new Set<string>();
  return incoming.filter((reference) => {
    const table = `${reference.source.schema}.${reference.source.name}`;
    if (seen.has(table)) return false;
    seen.add(table);
    return true;
  });
}

/**
 * "Referenced by" (lab longValue): each table whose rows point at this row, one press from those rows, filtered to
 * this row's key by the existing rows read. No counts (D41): naming a table costs nothing, counting it would.
 */
function ReferencedBy(props: Readonly<{ rowKey: string; incoming: readonly DatabaseIncomingForeignKeyV1[]; tools: ValueTools }>) {
  const translate = usePluginTranslation();
  if (props.incoming.length === 0) return null;
  const counts = new Map<string, number>();
  const tables = props.incoming.map((reference) => {
    const table = `${reference.source.schema}.${reference.source.name}`;
    counts.set(table, (counts.get(table) ?? 0) + 1);
    return table;
  });
  return (
    <ItemGroup title={translate('plugins.database.row.referencedBy', 'Referenced by')}>
      {props.incoming.map((reference, index) => (
        <Item
          key={`${tables[index]}:${reference.name}`}
          title={reference.source.name}
          identifier
          icon={<Icon name="table" tone="secondary" />}
          // Two references from one table say which columns each follows.
          {...((counts.get(tables[index]!) ?? 0) > 1
            ? { subtitle: translate('plugins.database.row.referencedVia', 'by {columns}', { columns: reference.sourceColumns.join(', ') }) }
            : {})}
          showChevron
          accessibilityLabel={translate('plugins.database.row.openIncoming', 'Open {table} rows that point here', { table: reference.source.name })}
          onPress={() => props.tools.openIncoming(props.rowKey, reference)}
        />
      ))}
    </ItemGroup>
  );
}

/**
 * A value longer than this, or on several lines, reads beneath its name rather than beside it: beside, it would
 * share a 320 pt pane with a name like `amount_cents` (a timestamp with its zone already doesn't fit).
 */
const INLINE_VALUE_MAX_CHARACTERS = 20;
/** Text this long says its length on the name's line (lab longValue "78 characters"). */
const LONG_TEXT_CHARACTERS = 40;

/**
 * What the pane names the open row by (lab longValue): the worded value that tells it apart, a text column a unique
 * index covers, then where it lives and its key. Without one (a status tells no row apart) the key names it.
 */
function rowIdentity(
  row: PageRow,
  columns: readonly PageColumn[],
  uniqueColumns: readonly string[],
  relation: DatabaseRelationV1,
  translate: PluginTranslate,
): Readonly<{ title: string; subtitle: string; reviewLabel: string }> {
  // A key names its row: digits ungrouped, as the table shows it.
  const name = (cell: DatabaseCellV1 | undefined, identifier?: boolean) => previewCellText(
    presentCell(cell, translate, { identifier: identifier === true }).text,
  );
  const key = row.identity?.key.map((cell) => `${cell.column} ${name(cell.value, true)}`).join(' · ');
  const naming = namingColumnIndex(columns, uniqueColumns);
  const named = naming >= 0 && row.cells[naming]?.type === 'text' ? naming : -1;
  // A table with no key has no name for its rows: its first value stands in, never the page's internal row position.
  const unkeyed = key ?? name(row.cells[0], columns[0] ? isIdentifierColumn(columns[0]) : false);
  const title = named >= 0 ? name(row.cells[named]) : unkeyed;
  return { title, subtitle: [relation.name, named >= 0 ? key : null].filter(Boolean).join(' · '),
    reviewLabel: [unkeyed, named >= 0 ? title : null].filter(Boolean).join(' · ') };
}

/** The engine's own words for the two values. */
const BOOLEAN_OPTIONS = [{ value: 'true', label: 'true' }, { value: 'false', label: 'false' }] as const;

/** The field keeps its own draft until it commits; the row needs only the committed value. */
const ignoreDraft = () => {};

/** Whether a staged value is the loaded one again: NULL equals only NULL, text only the same text. */
function sameValue(next: DatabaseValueV1, loaded: DatabaseCellV1 | undefined): boolean {
  if (next.type === 'null') return loaded?.type === 'null';
  return loaded !== undefined && loaded.type === next.type && 'value' in loaded && loaded.value === next.value;
}

/** Beyond the text drawing budget, the editor draws only the viewport. */
function usesCodeEditor(cell: DatabaseCellV1 | undefined): boolean {
  if (cell?.type === 'partial') return cell.valueType === 'text' || cell.valueType === 'json';
  return (cell?.type === 'text' || cell?.type === 'json') && cell.value.length >= HAPPIER_DRAWN_TEXT_CHARACTERS;
}

function isEditableCell(column: PageColumn | undefined, cell: DatabaseCellV1 | undefined): boolean {
  return column !== undefined && !column.primaryKey && !column.generated && column.kind !== 'bytes'
    && cell !== undefined && cell.type !== 'binary' && (cell.type !== 'partial' || usesCodeEditor(cell));
}

function LargeCellEditor(props: Readonly<{
  value: string;
  focus: boolean;
  onStage(value: string): void;
  translate: PluginTranslate;
}>) {
  const editor = React.useRef<CodeEditorHandle | null>(null);
  const draft = React.useRef<string | undefined>(undefined);
  const [unconfirmed, setUnconfirmed] = React.useState(false);
  const stage = async () => {
    try {
      await editor.current?.flushPendingChange();
      setUnconfirmed(false);
      if (draft.current !== undefined) props.onStage(draft.current);
    } catch {
      setUnconfirmed(true);
    }
  };
  return <Stack gap="small">
    <Stack style={{ height: 224 }}>
      <CodeEditor ref={editor} resetKey="row-value" value={props.value} language={null}
        wrapLines={false} onChange={(value) => { draft.current = value; }}
        onReady={props.focus ? () => editor.current?.focus?.() : undefined} />
    </Stack>
    {unconfirmed ? <Text tone="attention" value={props.translate('plugins.database.row.valueIncomplete', 'The whole value couldn’t be read.')} /> : null}
    <Button variant="secondary" size="small" title={props.translate('plugins.database.row.stage', 'Stage row')} onPress={stage} />
  </Stack>;
}

/** The text a value is edited as: JSON is laid out to be read, everything else as the database wrote it. */
function editedText(cell: DatabaseCellV1 | undefined): string {
  if (cell === undefined || cell.type === 'partial') return '';
  return cell.type === 'json' ? formatJson(cell.value) ?? cell.value : parameterInput(cell).text;
}

const RowField = React.memo(function RowField(
  props: Readonly<{
    column: PageColumn;
    cell: DatabaseCellV1 | undefined;
    editable: boolean;
    hasIdentity: boolean;
    editRequest: CollectionTableCell | null;
    rowKey: string;
    reviewKey: string;
    onStage: (column: string, value: DatabaseValueV1, completeOriginal?: DatabaseValueV1) => void;
    translate: PluginTranslate;
    tools: ValueTools;
    foreignKey: ForeignKey | undefined;
  }>,
) {
  const { state, staged } = useWorkbenchStagedCell(props.reviewKey, props.rowKey, props.column.name);
  /** The last text left in the field did not read as the column's type; nothing was staged for it. */
  const [refused, setRefused] = React.useState(false);
  const [editorDisclosure, setEditorDisclosure] = React.useState<Readonly<{
    request: CollectionTableCell | null;
    open: boolean;
  }>>();
  const shown = presentCell(props.cell, props.translate, { identifier: isIdentifierColumn(props.column) });
  const editable = props.editable && isEditableCell(props.column, props.cell);
  // The field stands for what is staged, else what was loaded. NULL and empty text stay two values: NULL shows as the
  // field's NULL cue, empty text as an empty field, and each is staged by name, never inferred from a blank field.
  const current = state.kind === 'edited' && staged?.kind === 'value' ? staged.cell : props.cell;
  const isNull = current?.type === 'null';
  const codeEditor = editable && usesCodeEditor(current);
  const editing = React.useMemo(() => editable && !codeEditor ? editedText(current) : '', [editable, codeEditor, current]);
  const display = !editable ? shown.text : current?.type === 'json' ? codeEditor ? current.value : editing
    : current?.type === 'text' && !props.column.allowedValues ? current.value : '';
  const preview = display.length > RESTING_CELL_PREVIEW_CHARACTERS ? previewCellText(display) : undefined;
  const editorOpen = editorDisclosure?.request === props.editRequest ? editorDisclosure.open : props.editRequest !== null;
  const editorHidden = editable && preview !== undefined && !editorOpen;
  const focusTarget = usePluginUiFocusTarget();
  React.useLayoutEffect(() => {
    if (editable && !editorHidden && !codeEditor && props.editRequest !== null) focusTarget.focus();
  }, [focusTarget, props.editRequest, editable, editorHidden, codeEditor]);
  const stage = (next: DatabaseValueV1, completeOriginal?: DatabaseValueV1) =>
    props.onStage(props.column.name, next, completeOriginal);
  // The name leads; its type (and whether it is the key, or where it points) is the quiet line under it, the value
  // stands beside it or, when long, beneath (lab dbBrowse/longValue).
  const reference = props.foreignKey;
  const openReference = reference && props.tools.referenceAction(props.rowKey, reference.name);
  const typeLine = [
    props.column.typeLabel,
    props.column.primaryKey ? props.translate('plugins.database.column.key', 'key') : null,
    // In a row that can be edited, a value that can't says so.
    props.editable && !editable && !props.column.primaryKey ? props.translate('plugins.database.access.readOnly', 'Read only') : null,
  ].filter(Boolean).join(' · ') + (reference && openReference ? ` → ${reference.table}` : '');
  const text = editable && current?.type === 'json' ? preview ?? display : shown.incomplete ? `${preview ?? shown.text}${preview === undefined ? '…' : ''}` : preview ?? shown.text;
  // One rule places a value: beside its name while it is short, otherwise beneath (and, when editable, a growing field).
  const multiline = text.includes('\n');
  const long = text.length > INLINE_VALUE_MAX_CHARACTERS || multiline;
  if (!editable) {
    const json = props.column.kind === 'json' && props.cell?.type !== 'null';
    const range = props.cell?.type === 'partial' ? props.cell.range : undefined;
    const inspectedValue = range || json || preview !== undefined ? <InspectedValue
      key={props.rowKey} rowKey={props.rowKey} column={props.column.name}
      loaded={preview === undefined ? text : shown.text} {...(preview === undefined ? {} : { preview })}
      inspectCell={props.tools.inspectCell} translate={props.translate} json={json}
      {...(range ? { range } : {})} canInspect={!range || props.hasIdentity} /> : null;
    if (reference && openReference) {
      return (
        <PropertyListRow label={props.column.name} typeLabel={typeLine} valueBelow={range !== undefined || preview !== undefined}>
          <Button
            variant="plain"
            size="small"
            accessibilityLabel={props.translate('plugins.database.row.openReferenceValue', 'Open {value} in {table}', { value: text, table: reference.table })}
            onPress={openReference}
          >
            <Row gap="xsmall" align="center">
              <Text value={text} tone="info" numberOfLines={1} />
              <Icon name="external" size="small" tone="info" />
            </Row>
          </Button>
          {range || preview !== undefined ? inspectedValue : null}
        </PropertyListRow>
      );
    }
    const singleLineTemporal = props.column.kind === 'time' && props.cell?.type === 'temporal' && !multiline;
    const beneath = inspectedValue !== null || (long && !singleLineTemporal);
    const length = !range && props.column.kind === 'text' && shown.text.length > LONG_TEXT_CHARACTERS
      ? props.translate('plugins.database.row.characters', '{count} characters', { count: String(shown.text.length) })
      : undefined;
    return (
      <PropertyListRow label={props.column.name} typeLabel={typeLine} valueBelow={beneath}
        detail={length ? <Text variant="meta" tone="secondary" value={length} /> : null}>
        {inspectedValue ?? <Stack style={{ flexShrink: 1, minWidth: 0 }}>
          <Text value={text} tone={shown.tone === 'muted' ? 'muted' : 'neutral'} />
        </Stack>}
      </PropertyListRow>
    );
  }
  // SQLite can store a non-text value in a column displayed as text.
  const loaded = props.cell;
  const textColumnValue = props.column.kind === 'text' && loaded !== undefined && loaded.type !== 'null' && loaded.type !== 'partial'
    ? loaded : undefined;
  const textual = props.column.kind === 'text' && (textColumnValue === undefined || textColumnValue.type === 'text');
  const commit = (draft: string, options?: { raw: true; completeOriginal?: DatabaseValueV1 }) => {
    // Its own layout read back is the loaded JSON, not a change.
    if (!options?.raw && loaded?.type === 'json' && draft.trim() === editedText(loaded)) {
      setRefused(false);
      stage(loaded);
      return;
    }
    const next: DatabaseValueV1 | undefined = textual ? { type: 'text', value: draft }
      : readColumnValue({
        nativeType: textColumnValue?.type === 'temporal' ? textColumnValue.nativeType : props.column.typeLabel,
        semanticType: textColumnValue?.type ?? props.column.semanticType,
      }, draft.trim());
    setRefused(next === undefined);
    if (next !== undefined) stage(next, options?.completeOriginal);
  };
  const largeEditor = (value: string, completeOriginal?: DatabaseValueV1) => <LargeCellEditor
    value={value} focus={props.editRequest !== null} translate={props.translate}
    onStage={(draft) => {
      if (current !== loaded || draft !== value) commit(draft, { raw: true, completeOriginal });
    }} />;
  const canSetNull = props.column.nullable && current?.type !== 'partial';
  return (
    <PropertyListRow label={props.column.name} typeLabel={typeLine} valueBelow={long || codeEditor}
      detail={state.kind === 'edited' ? <Text variant="meta" tone="attention"
        value={props.translate('plugins.database.cell.edited', 'Edited')} /> : null}>
      <Stack gap="small" grow>
        {preview !== undefined && current?.type !== 'partial' ? <FullValueDisclosure column={props.column.name} translate={props.translate}
          open={editorOpen} onPress={() => setEditorDisclosure({ request: props.editRequest, open: !editorOpen })} /> : null}
        {current?.type === 'partial' ? <InspectedValue key={props.editRequest === null ? 'view' : 'edit'}
          rowKey={props.rowKey} column={props.column.name} loaded={shown.text} preview={previewCellText(shown.text)}
          inspectCell={props.tools.inspectCell} translate={props.translate} json={current.valueType === 'json'}
          range={current.range} canInspect={props.hasIdentity} initiallyOpen={props.editRequest !== null}
          renderComplete={(value) => largeEditor(value, { type: current.valueType === 'json' ? 'json' : 'text', value })} />
          : editorHidden ? <Text value={preview} />
          : codeEditor && (current?.type === 'text' || current?.type === 'json') ? largeEditor(current.value)
          : props.column.kind === 'bool' ? (
          <Select
            presentation="segmented"
            label={props.column.name}
            focusTarget={focusTarget}
            options={BOOLEAN_OPTIONS}
            value={current?.type === 'boolean' ? String(current.value) : ''}
            onChange={(value) => { if (typeof value === 'string') commit(value); }}
          />
        ) : props.column.allowedValues && textual ? (
          <Select
            presentation="field"
            label={props.column.name}
            focusTarget={focusTarget}
            options={[...props.column.allowedValues.map(value => ({ value, label: value || props.translate('plugins.database.cell.empty', 'empty') })),
              ...(props.column.nullable ? [{ value: null, label: props.translate('plugins.database.row.null', 'SQL NULL') }] : [])]}
            value={current?.type === 'text' ? current.value : current?.type === 'null' ? null : undefined}
            onChange={(value) => { if (typeof value === 'string') commit(value); else if (value === null) stage({ type: 'null' }); }}
          />
        ) : <TextField
          presentation="field"
          {...(long && (textual || props.column.kind === 'json') ? { multiline: true, minLines: 1 } : {})}
          label={props.column.name}
          focusTarget={focusTarget}
          value={editing}
          {...(isNull ? { placeholder: 'NULL' } : {})}
          {...(refused ? { error: props.translate('plugins.database.row.invalidValue', 'Enter a valid {type} value', { type: props.column.typeLabel }) } : {})}
          onChange={ignoreDraft}
          onCommit={commit}
          trim={false}
          autoCorrect={false}
          autoCapitalize="none"
        />}
        {codeEditor && refused ? <Text tone="attention"
          value={props.translate('plugins.database.row.invalidValue', 'Enter a valid {type} value', { type: props.column.typeLabel })} /> : null}
        {reference || (!props.column.allowedValues && ((isNull && textual) || (!isNull && canSetNull))) ? (
          <Row gap="small" wrap>
            {props.column.allowedValues ? null : isNull ? !textual ? null : (
              <Button
                variant="plain"
                size="small"
                title={props.translate('plugins.database.row.setEmpty', 'Set to empty text')}
                accessibilityLabel={props.translate('plugins.database.row.setEmptyNamed', 'Set {column} to empty text', { column: props.column.name })}
                onPress={() => stage({ type: 'text', value: '' })}
              />
            ) : canSetNull ? (
              // Unknown nullability still offers NULL: the engine refuses it at Apply and the change stays staged.
              <Button
                variant="plain"
                size="small"
                title={props.translate('plugins.database.row.setNull', 'Set to NULL')}
                accessibilityLabel={props.translate('plugins.database.row.setNullNamed', 'Set {column} to NULL', { column: props.column.name })}
                onPress={() => { setRefused(false); stage({ type: 'null' }); }}
              />
            ) : null}
            {reference && openReference ? (
              <Button
                variant="plain"
                size="small"
                title={props.translate('plugins.database.row.openReference', 'Open in {table}', { table: reference.table })}
                onPress={openReference}
              />
            ) : null}
          </Row>
        ) : null}
      </Stack>
    </PropertyListRow>
  );
});

/** The relation's rows: a table with every column a field, the row pane holding all of them. */
export function RelationData(
  props: Readonly<{ relation: DatabaseRelationV1 }>,
) {
  const translate = usePluginTranslation();
  const { mountId } = useSurfaceContext();
  const navigate = useExecutePluginAction(databaseActionLocalIdV1(UI_DATABASE_NAVIGATE_ACTION_ID_V1));
  const instance = useWorkbenchInstance();
  const location = useWorkbenchLocation();
  const page = useRelationPage(location);
  const recovery = useWorkbenchReadRecovery(instance.target(location.targetKey).target, workbenchReadRefusal(page.error), page.refresh);
  const [chosenKey, setOpenKey] = React.useState<string | null>(null);
  const [selectedCell, setSelectedCell] = React.useState<CollectionTableCell | null>(null);
  const [editCell, setEditCell] = React.useState<CollectionTableCell | null>(null);
  const openRow = React.useCallback((key: string | null) => {
    setEditCell(null);
    setOpenKey(key);
  }, []);
  const rowsByKey = React.useMemo(() => new Map(page.rows.map(row => [row.rowKey, row] as const)), [page.rows]);
  // Sorting, filtering or another page can leave the chosen row behind; the pane closes with it instead of standing empty.
  const openKey = chosenKey !== null && (page.status === 'loading' || rowsByKey.has(chosenKey)) ? chosenKey : null;
  const columnIndexByName = React.useMemo(() => {
    const map = new Map<string, number>();
    for (let index = 0; index < page.columns.length; index += 1) {
      const name = page.columns[index]!.name;
      if (!map.has(name)) map.set(name, index);
    }
    return map;
  }, [page.columns]);
  const reviewKey = React.useMemo(
    () => instance.reviewKey({ targetKey: location.targetKey, relation: props.relation }),
    [instance, location.targetKey, props.relation],
  );
  const editSelectedCell = React.useCallback(({ rowKey, columnKey }: CollectionTableCell) => {
    if (!page.capabilities.edit) return false;
    const row = rowsByKey.get(rowKey);
    const index = columnKey === null ? 0 : (columnIndexByName.get(columnKey) ?? -1);
    if (row?.identity === undefined || !isEditableCell(page.columns[index], row.cells[index])) return false;
    setEditCell({ rowKey, columnKey });
    setOpenKey(rowKey);
    return true;
  }, [page.capabilities.edit, page.columns, rowsByKey, columnIndexByName]);
  const columnWidths = useWorkbenchColumnWidths(props.relation);
  const widthMap = React.useMemo(() => {
    const widths = new Map<string | null, number>();
    page.columns.forEach((column, index) => {
      const width = columnWidths.widths[column.name];
      if (typeof width === 'number') widths.set(index === 0 ? null : column.name, width);
    });
    return widths;
  }, [columnWidths.widths, page.columns]);
  const resizeColumn = React.useCallback(({ columnKey, width }: CollectionTableColumnResize) => {
    const column = columnKey ?? page.columns[0]?.name;
    if (column !== undefined) columnWidths.commit(column, width);
  }, [columnWidths.commit, page.columns]);
  const hasPreviousPage = instance.hasPreviousRowsPage();
  const renderCell = React.useCallback((row: PageRow, column: PageColumn, index: number) => (
    <StagedCell reviewKey={reviewKey} rowKey={row.rowKey} cell={row.cells[index]} column={column} translate={translate} />
  ), [reviewKey, translate]);
  const stagedLengths = useStagedValueLengths(reviewKey, page.columns, translate);
  const gridContent = React.useMemo(
    () => ({ rows: page.rows, uniqueColumns: page.uniqueColumns ?? NO_UNIQUE, stagedLengths }),
    [page.rows, page.uniqueColumns, stagedLengths],
  );
  const grid = useGridAnatomy<PageRow, PageColumn>(page.columns, translate, renderCell, true,
    gridContent, 'database-data-row');
  // The table tints the staged cells; a phone's row says the change in words before its values (lab dbEdit/stagedp).
  const anatomy = React.useMemo(() => ({
    ...grid,
    bylineLead: ({ staged }: StagedRow) => staged === undefined ? null : staged === 'edited'
      ? <Text variant="meta" tone="attention" value={translate('plugins.database.cell.edited', 'Edited')} />
      : <Text variant="meta" tone="danger" value={translate('plugins.database.row.removed', 'Removed')} />,
  }), [grid, translate]);
  const useRowItem = React.useCallback((row: PageRow) => useStagedRow(row, reviewKey, page.columns), [page.columns, reviewKey]);
  const tools = React.useMemo<ValueTools>(() => ({
    inspectCell: async (rowKey, column) => {
      if (!page.inspectCell) throw new Error('Rows are not loaded');
      return page.inspectCell(rowKey, column);
    },
    referenceAction: (rowKey, constraintName) => {
      const target = page.foreignKey?.(rowKey, constraintName);
      if (target?.status === 'ready') return () => { void location.navigate(target.location); };
    },
    openIncoming: (rowKey, reference) => {
      const target = page.incomingForeignKey?.(rowKey, reference);
      if (target?.status === 'ready') void location.navigate(target.location);
    },
  }), [location, page]);
  const model = useHappierCollection({
    items: page.rows,
    keyOf: gridRowKey,
    openKey,
    onOpenChange: openRow,
  });
  // D27 #8: rows chosen for export; the List owns which loaded rows can be chosen.
  const selection = useListMultiSelectionController({
    scopeKey: `${props.relation.schema}.${props.relation.name}:${location.page.offset}`,
    rows: 'collection',
  });
  const exportController = useRowsExportController();
  // A phone's stack header shows the title and folds the header's actions into its band: New row and Export… go
  // there, and the toolbar keeps the view and the filter on one line (lab dbBrowse/gridp).
  const folded = useHappierPageChrome()?.showsTitle === true;
  const [newRowOpen, setNewRowOpen] = React.useState(false);
  // On a wider page the same two actions wait in the header's "…" (lab dbBrowse/grid); both open the controlled
  // New row and Export the phone fold drives, so each keeps one owner of its open state.
  const [moreOpen, setMoreOpen] = React.useState(false);
  const sortKey = location.sort[0];
  const sort = React.useMemo(
    () => ({
      key: sortKey?.column ?? '',
      direction:
        sortKey?.direction === 'desc'
          ? ('descending' as const)
          : ('ascending' as const),
      onChange: (column: string) => {
        const direction =
          sortKey?.column === column && sortKey.direction === 'asc'
            ? ('desc' as const)
            : ('asc' as const);
        void location.navigate({ sort: [{ column, direction }] });
      },
    }),
    [location, sortKey],
  );
  const completeness = 'completeness' in page ? page.completeness : undefined;
  const next = React.useCallback(() => {
    const continuation =
      completeness && !completeness.complete && (completeness.continuation?.kind === 'keyset' || completeness.continuation?.kind === 'offset')
        ? completeness.continuation
        : undefined;
    if (!continuation) return;
    void instance.nextRowsPage({
      rows: location.page.rows,
      offset: location.page.offset + page.rows.length,
      continuation,
    });
  }, [completeness, instance, location.page, page.rows.length]);
  // Pushed (a phone) or in the host pane, the band names the row; beside the table the pane names it itself.
  const detailHeader = React.useCallback((key: string) => {
    const row = rowsByKey.get(key);
    if (!row) return { title: props.relation.name };
    const { title, subtitle } = rowIdentity(row, page.columns, page.uniqueColumns ?? NO_UNIQUE, props.relation, translate);
    return { title, subtitle };
  }, [rowsByKey, page.columns, page.uniqueColumns, props.relation, translate]);
  const tableCells = React.useMemo(
    () => ({ selected: selectedCell, onSelect: setSelectedCell, onEdit: editSelectedCell }),
    [selectedCell, editSelectedCell],
  );
  const tableColumnSizing = React.useMemo(
    () => ({ widths: widthMap, onResizeEnd: resizeColumn }),
    [widthMap, resizeColumn],
  );
  const selectionProp = React.useMemo(
    () => ({ multiple: { store: selection } }),
    [selection],
  );
  if (page.status === 'unavailable') {
    return (
      <Stack gap="medium">
        <RelationHeader targetKey={location.targetKey} />
        {recovery.render({ size: 'pane' }) ?? <CatalogueReadFailure layout="centered" error={page.error} refresh={page.refresh}
          title={translate('plugins.database.rows.failed', 'Couldn’t read {relation}', { relation: props.relation.name })} />}
      </Stack>
    );
  }
  const open = openKey
    ? rowsByKey.get(openKey)
    : undefined;
  const first = location.page.offset + 1;
  const shownTo = location.page.offset + page.rows.length;
  const total = page.page.approxTotal;
  // A filter's line counts its matches from what was read (lab dbBrowse/filter "4 rows match"). The header keeps the
  // table's own size; no read counts the matches beyond the loaded pages, so those are only "more than".
  const matches = location.conditions === undefined || completeness === undefined ? null
    : completeness.complete
      ? shownTo === 1
        ? translate('plugins.database.rows.matchOne', '1 row matches')
        : translate('plugins.database.rows.match', '{count} rows match', { count: countLabel(shownTo) })
      : page.page.hasNext
        ? translate('plugins.database.rows.matchMore', 'More than {count} rows match', { count: countLabel(shownTo) })
        : null;
  const range = translate('plugins.database.rows.rangeOpen', 'Showing {from}–{to}', { from: String(first), to: String(shownTo) });
  const footer = (
    <Row gap="small" align="center" justify="space-between">
      <Text
        tone="secondary"
        variant="meta"
        value={
          page.rows.length === 0
            ? ''
            : location.conditions !== undefined
              ? matches === null ? range : first === 1 ? matches
                : translate('plugins.database.rows.matchRange', '{matches} · showing {from}–{to}', { matches, from: String(first), to: String(shownTo) })
            : total === '1'
              ? translate('plugins.database.rows.rangeOne', '1 row')
              : total
              ? translate(
                  'plugins.database.rows.range',
                  '{total} rows · showing {from}–{to}',
                  { total: formatCount(total, { approximate: true, full: true }) ?? total, from: String(first), to: String(shownTo) },
                )
              : range
        }
      />
      <Row gap="small" align="center">
      {/* One row on screen (a reference opened here): one "Referenced by" with each pointing table, at the footer's
          end before the pager (lab dbBrowse/fk). A table that points twice is named once; the row pane offers both. */}
      {page.rows.length === 1 && (page.incomingForeignKeys?.length ?? 0) > 0 ? (
        <Row gap="xsmall" align="center">
          <Icon name="forward" size="small" tone="secondary" />
          <Text tone="secondary" variant="meta" value={translate('plugins.database.rows.referencedByLead', 'Referenced by')} />
          {firstPerTable(page.incomingForeignKeys ?? NO_INCOMING).map((reference) => (
            <Button
              key={`${reference.source.schema}.${reference.source.name}`}
              variant="plain"
              size="small"
              title={reference.source.name}
              accessibilityLabel={translate('plugins.database.rows.openIncoming', 'Open {table} rows that point at this row', { table: reference.source.name })}
              onPress={() => tools.openIncoming(page.rows[0]!.rowKey, reference)}
            />
          ))}
        </Row>
      ) : null}
      {/* Paging says nothing about a table with no rows and nowhere to go back to. */}
      {page.rows.length === 0 && !hasPreviousPage ? null : <Row gap="xsmall">
        <IconButton
          accessibilityLabel={translate(
            'plugins.database.rows.previous',
            'Previous rows',
          )}
          icon={<Icon name="back" />}
          disabled={!hasPreviousPage}
          onPress={() => { void instance.previousRowsPage(); }}
        />
        <IconButton
          accessibilityLabel={translate(
            'plugins.database.rows.next',
            'Next rows',
          )}
          icon={<Icon name="forward" />}
          disabled={!page.page.hasNext}
          onPress={next}
        />
      </Row>}
      </Row>
    </Row>
  );
  return (
    <Collection
      testID="database-data"
      accessibilityLabel={props.relation.name}
      model={model}
      anatomy={anatomy}
      presentation="table"
      detail="auto"
      detailOpenIntent="explicit"
      sort={sort}
      tableCells={tableCells}
      useRowItem={useRowItem}
      tableColumnSizing={tableColumnSizing}
      selection={selectionProp}
      collapsedGroups={EMPTY_SET}
      loading={page.status === 'loading' && page.rows.length === 0}
      empty={
        // One line under the columns, with its mark: a filter that matches nothing says so (lab dbBrowse/empty).
        <EmptyState
          layout="line"
          icon="table"
          title={location.conditions
            ? translate('plugins.database.rows.noneMatch', 'No rows match this filter')
            : translate('plugins.database.rows.empty', 'This table has no rows yet')}
        />
      }
      header={
        <RelationHeader
          targetKey={location.targetKey}
          {...(page.rows.length > 0 && page.rows.every((row) => !row.identity)
            ? { unkeyed: { insert: Boolean(page.capabilities.insert && page.insertColumns) } } : {})}
          filters={
            <Stack gap="xsmall">
              {page.status === 'stale' ? recovery.render({ size: 'pane' })
                ?? <CatalogueReadFailure error={page.error} refresh={page.refresh} /> : null}
              {mountId ? <RowFilters
                columns={page.columns}
                conditions={location.conditions}
                onChange={(filters) => void navigate.execute(projectNativeJsonValueForTransport({
                  address: { mountId }, mode: 'data', relation: props.relation,
                  ...(filters ? { filters } : {}),
                }))}
              /> : null}
              <Action.Failure execution={navigate.execution} />
            </Stack>
          }
          {...(!folded && ((page.capabilities.insert && page.insertColumns) || (page.rows.length > 0 && page.exportInput)) ? { more: (
            <Menu
              open={moreOpen}
              onOpenChange={setMoreOpen}
              trigger={translate('plugins.database.savedQuery.more', 'More')}
              triggerAccessibilityLabel={translate('plugins.database.savedQuery.more', 'More')}
              triggerIcon="more"
              items={[
                ...(page.capabilities.insert && page.insertColumns
                  ? [{ id: 'new-row', label: translate('plugins.database.row.new', 'New row') }] : []),
                ...(page.rows.length > 0 && page.exportInput
                  ? [{ id: 'export', label: translate('plugins.database.export.title', 'Export…') }] : []),
              ]}
              onSelect={(id) => {
                setMoreOpen(false);
                if (id === 'new-row') setNewRowOpen(true);
                else exportController.setOpen(true);
              }}
            />
          ) } : {})}
          {...(folded ? { operations: <>
            {page.capabilities.insert && page.insertColumns
              // Secondary: both fold into the header's "…"; a phone's browse page has no primary of its own (lab gridp).
              ? <Button variant="secondary" title={translate('plugins.database.row.new', 'New row')} onPress={() => setNewRowOpen(true)} /> : null}
            {page.rows.length > 0 && page.exportInput
              ? <Button variant="secondary" title={translate('plugins.database.export.title', 'Export…')} onPress={() => exportController.setOpen(true)} />
              : null}
          </> } : {})}
          trailing={
            <Row gap="small">
              {page.capabilities.insert && page.insertColumns ? (
                <NewRow key={JSON.stringify([location.targetKey, props.relation])}
                  columns={page.insertColumns} targetKey={location.targetKey} relation={props.relation}
                  control={{ open: newRowOpen, onOpenChange: setNewRowOpen, triggerHidden: true }} />
              ) : null}
              <RowsExportTrigger
                controller={exportController}
                page={page}
                selection={selection}
                filtered={location.conditions !== undefined}
                folded
              />
            </Row>
          }
        />
      }
      footer={
        <Stack gap="small">
          <RowsExportSelectionBar controller={exportController} page={page} />
          {/* The page count and pager stand on the page's text edge with the toolbar above the rows. */}
          <ContentInset>{footer}</ContentInset>
        </Stack>
      }
      minListWidth={GRID_MIN_TABLE_WIDTH}
      minDetailWidth={320}
      preferredListRatio={0.66}
      detailBackLabel={props.relation.name}
      detailHeader={detailHeader}
      renderDetail={() =>
        open ? (
          <WorkbenchProvider instance={instance}>
            <RowDetail
              key={open.rowKey}
              row={open}
              columns={page.columns}
              relation={props.relation}
              tools={tools}
              incoming={page.incomingForeignKeys ?? NO_INCOMING}
              uniqueColumns={page.uniqueColumns ?? NO_UNIQUE}
              reviewKey={reviewKey}
              editable={page.capabilities.edit}
              editCell={editCell}
              reason={databaseWriteAccessReason(translate, page.accessReason, page.environmentAccess) ?? page.capabilities.reason}
            />
          </WorkbenchProvider>
        ) : null
      }
    />
  );
}
