import * as React from 'react';
import { isSavedConnectionTarget } from '../../targetIdentity.js';
import type { DatabaseOperationResultV1, DatabaseStatementResultV1 } from '@happier-dev/plugin-sdk/database';
import { formatUsageCost } from '@happier-dev/plugin-sdk/usage';
import {
  ContentInset,
  Action,
  Button,
  ErrorState,
  Item,
  List,
  Menu,
  PageHeader,
  PropertyListRow,
  Row,
  ScrollArea,
  Select,
  Stack,
  Text,
  usePluginTranslation,
  useSurfaceContext,
  type MenuGroup,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import {
  CodeEditor,
  Collection,
  HAPPIER_PAGE_METRICS,
  formatHappierDuration,
  useHappierCollection,
  useHappierCollectionLayout,
  useHappierPageChrome,
  type CodeEditorHandle,
} from '@happier-dev/plugin-ui/components';
import { projectPluginActionRejectionV1, useHostDatabaseWorkbench, useHostPeopleDirectory, usePluginHostApi, type PluginActionExecution } from '@happier-dev/plugin-ui/hostApi';
import { useDatabaseAccess, useDatabaseConsole, useDatabaseConsoleEditor, useDatabaseConsoleParameters, useDatabaseMachineDisplayName, useDatabaseSavedQuery, useWorkbenchInstance } from '../hooks.js';
import { SaveQueryFlow, ShareSavedQuery, savedQueryBadgeWord, savedQueryRevisionLabel, useSavedQueryMenu } from './SavedQueries.js';
import { savedQueryRowKey, type SavedQuery, type SavedQueryTeam } from '../savedQueries.js';
import { hasPricedDatabaseStatements, type ConsoleExecution } from '../console.js';
import type { ConsoleHistoryEntry } from '../consoleState.js';
import { formatCount } from './sizes.js';
import { projectColumn } from '../projections.js';
import { CellText, presentCell, previewCellText } from './cells.js';
import { InspectedValue } from './InspectedValue.js';
import { RowsExportChooser, useRowsExportController } from './RowsExport.js';
import { ConsoleParameters, ConsoleParametersLead } from './ConsoleParameters.js';
import { ExplainResult } from './ExplainResult.js';
import { GRID_MIN_TABLE_WIDTH, gridRowKey, isIdentifierColumn, useGridAnatomy, type GridColumn, type GridRow } from './grid.js';
import { databaseWriteAccessReason } from './databaseAccessCopy.js';
import { isDatabaseWritePolicyRefusal, renderWorkbenchWriteSetup } from './writeSetup.js';
import { useWorkbenchReadRecovery } from './readRecovery.js';
import { ConnectDatabaseSheet } from './DatabaseConnection.js';
import type { WorktreeScope } from './oneTimeConnection.js';

const EMPTY_SET: ReadonlySet<string> = new Set();
const NO_PEOPLE_SCOPE = Object.freeze({ serverId: '', accountId: '' });
const historyClock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function ResultRowDetail(props: Readonly<{
  row: GridRow;
  columns: readonly GridColumn[];
  translate: PluginTranslate;
}>) {
  return (
    <ScrollArea>
      <Stack gap="small">
        {props.columns.map((column, index) => {
          const cell = props.row.cells[index];
          const identifier = isIdentifierColumn(column);
          const display = presentCell(cell, props.translate, { identifier });
          const preview = previewCellText(display.text);
          const clipped = preview !== display.text;
          const inspect = cell?.type === 'json' || cell?.type === 'partial' || clipped;
          return (
            <PropertyListRow key={index} label={column.name} typeLabel={column.typeLabel} valueBelow={inspect || cell?.type === 'text'}>
              {inspect ? <InspectedValue
                rowKey={props.row.rowKey}
                column={column.name}
                loaded={display.text}
                {...(clipped ? { preview } : {})}
                translate={props.translate}
                json={display.code}
                {...(cell?.type === 'partial' ? { range: cell.range } : {})}
              /> : <Text value={display.text} tone={display.tone} variant={display.code ? 'code' : 'body'} />}
            </PropertyListRow>
          );
        })}
      </Stack>
    </ScrollArea>
  );
}

const ResultRows = React.memo(function ResultRows(
  props: Readonly<{
    result: DatabaseStatementResultV1;
    rowOffset: number;
    translate: PluginTranslate;
  }>,
) {
  const columns = React.useMemo(
    () => props.result.columns.map((column) => projectColumn(column)),
    [props.result.columns],
  );
  const rows = React.useMemo<readonly GridRow[]>(
    () =>
      props.result.rows.map((row, index) => ({
        rowKey: String(index),
        cells: row.cells,
      })),
    [props.result.rows],
  );
  const renderCell = React.useCallback(
    (row: GridRow, column: GridColumn, index: number) => (
      <CellText cell={row.cells[index]} translate={props.translate} identifier={isIdentifierColumn(column)} />
    ),
    [props.translate],
  );
  const widthSource = React.useMemo(() => ({ rows }), [rows]);
  const anatomy = useGridAnatomy(columns, props.translate, renderCell, false, widthSource, 'database-result-row');
  const [selection, setSelection] = React.useState<Readonly<{ result: DatabaseStatementResultV1; key: string | null }>>({
    result: props.result,
    key: null,
  });
  // A later Run or Next page can reuse row positions, but it never reuses their open state.
  if (selection.result !== props.result) setSelection({ result: props.result, key: null });
  const result = props.result;
  const openRow = React.useCallback((key: string | null) => setSelection({ result, key }), [result]);
  const model = useHappierCollection({
    items: rows,
    keyOf: gridRowKey,
    openKey: selection.result === result ? selection.key : null,
    onOpenChange: openRow,
  });
  const resultLabel = props.translate('plugins.database.console.result', 'Result');
  return (
    <Collection
      testID="database-result"
      accessibilityLabel={resultLabel}
      model={model}
      anatomy={anatomy}
      presentation="table"
      detailOpenIntent="explicit"
      detailBackLabel={resultLabel}
      detailHeader={key => ({
        title: props.translate('plugins.database.console.resultRow', 'Result row {number}', { number: String(props.rowOffset + Number(key) + 1) }),
      })}
      renderDetail={key => {
        const row = rows[Number(key)];
        return row ? <ResultRowDetail key={key} row={row} columns={columns} translate={props.translate} /> : null;
      }}
      collapsedGroups={EMPTY_SET}
      minListWidth={GRID_MIN_TABLE_WIDTH}
      minDetailWidth={320}
      preferredListRatio={0.66}
      empty={
        <ContentInset>
          <Text
            tone="secondary"
            value={props.translate('plugins.database.console.noRows', 'No rows')}
          />
        </ContentInset>
      }
      footer={
        // The run's outcome in one quiet line on the page's text edge: how many rows came back, or that only the first
        // ones did.
        <ContentInset><Row gap="small" align="center" justify="space-between"><RunSummary
          translate={props.translate}
          durationMs={props.result.durationMs}
          label={props.rowOffset > 0
            ? props.translate('plugins.database.rows.rangeOpen', 'Showing {from}–{to}',
              { from: String(props.rowOffset + 1), to: String(props.rowOffset + rows.length) })
            : props.result.completeness.complete
            ? rows.length === 1
              ? props.translate('plugins.database.console.oneRow', '1 row')
              : props.translate('plugins.database.console.rowCount', '{count} rows', { count: String(rows.length) })
            : props.translate(
              'plugins.database.console.partial',
              'Showing the first {count} rows',
              { count: String(rows.length) },
            )}
        />{rows.length > 0 ? <ResultExport result={props.result} rowOffset={props.rowOffset} translate={props.translate} /> : null}</Row></ContentInset>
      }
    />
  );
});

/** The rows of this result, through the table's own chooser: what is on screen is what the file holds. */
function ResultExport(props: Readonly<{ result: DatabaseStatementResultV1; rowOffset: number; translate: PluginTranslate }>) {
  const { result, translate } = props;
  const controller = useRowsExportController();
  const exportInput = React.useCallback((_scope: unknown, format: 'csv' | 'json') => ({ format, result }), [result]);
  return <RowsExportChooser controller={controller} exportInput={exportInput} rowOffset={props.rowOffset}
    partialLabel={count => translate('plugins.database.export.partialResult', '{count} loaded · not the whole result', { count })} />;
}

/** A run's outcome and its time, in the one duration format (`formatHappierDuration`). */
function RunSummary(props: Readonly<{ label: string; durationMs: number | undefined; translate: PluginTranslate }>) {
  const { locale } = useSurfaceContext();
  return <Text tone="secondary" variant="meta" value={props.durationMs === undefined ? props.label
    : props.translate('plugins.database.console.timedResult', '{label} · {duration}', {
      label: props.label, duration: formatHappierDuration(props.durationMs, locale),
    })} />;
}

function ConsoleResult(
  props: Readonly<{
    result: DatabaseOperationResultV1 | undefined;
    rowOffset?: number;
    translate: PluginTranslate;
    running?: boolean;
  }>,
) {
  const result = props.result;
  // Before the first run the answer's place says what will fill it (review D-5b), never a blank pane.
  if (!result && !props.running) {
    return (
      <ContentInset>
        <Text tone="secondary" value={props.translate('plugins.database.console.empty', 'Run a statement to see its rows here.')} />
      </ContentInset>
    );
  }
  if (!result || !result.ok) return null;
  if (result.operation === 'statement.explain') return <ExplainResult result={result} translate={props.translate} />;
  if (result.operation !== 'statement.run') return null;
  const last = result.results[result.results.length - 1];
  if (!last && result.cost) return null;
  if (!last)
    return (
      <ContentInset>
        <Text
          tone="secondary"
          value={props.translate('plugins.database.console.done', 'Done')}
        />
      </ContentInset>
    );
  if (last.columns.length === 0) {
    const counts = result.results.flatMap(({ affectedRows }) => affectedRows === undefined ? [] : [BigInt(affectedRows)]);
    const changed = counts.length ? String(counts.reduce((total, count) => total + count)) : undefined;
    return (
      <ContentInset>
        <RunSummary
          translate={props.translate}
          durationMs={last.durationMs}
          label={
            changed === '1'
              ? props.translate('plugins.database.console.affectedOne', '1 row changed')
              : changed !== undefined
              ? props.translate(
                  'plugins.database.console.affected',
                  '{count} rows changed',
                  { count: changed },
                )
              : props.translate('plugins.database.console.done', 'Done')
          }
        />
      </ContentInset>
    );
  }
  return <ResultRows result={last} rowOffset={props.rowOffset ?? 0} translate={props.translate} />;
}

const HistoryMenu = React.memo(function HistoryMenu(
  props: Readonly<{
    history: readonly ConsoleHistoryEntry[];
    onPick: (sql: string) => void;
    clearHistory: () => Promise<void>;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** A folded desktop header opens it through its navigation action. */
    folded: boolean;
    inRunBar: boolean;
  }>,
) {
  const translate = usePluginTranslation();
  const host = usePluginHostApi();
  const { open, onOpenChange: setOpen } = props;
  const [execution, setExecution] = React.useState<PluginActionExecution>({ status: 'idle' });
  const clearing = React.useRef(false);
  const label = translate('plugins.database.console.history', 'History');
  const pending = execution.status === 'pending';
  const groups = React.useMemo<readonly MenuGroup[]>(() => open ? [{
    id: 'statements',
    accessibilityLabel: translate('plugins.database.console.historyScope', 'On this device · statements only'),
    showLabel: true,
    items: props.history.map((entry, index) => {
      const subtitle = describeHistoryEntry(entry, translate);
      return { id: String(index), label: entry.sql, identifier: true, ...(subtitle === undefined ? {} : { subtitle }) };
    }).reverse(),
  }, {
    id: 'history-actions',
    accessibilityLabel: label,
    showLabel: false,
    items: [{ id: 'clear', label: translate('plugins.database.console.clearHistory', 'Clear history'),
      destructive: true, disabled: pending, keepMenuOpen: true }],
  }] : [], [label, open, pending, props.history, translate]);
  const clearHistory = async () => {
    if (clearing.current) return;
    clearing.current = true;
    setExecution({ status: 'pending' });
    try {
      if (await host.confirm(translate(
        'plugins.database.console.clearHistoryConfirmBody',
        "This removes the list of past queries on this device. Your data and your current draft don't change.",
      ), { title: translate('plugins.database.console.clearHistoryConfirmTitle', 'Clear database history?') })) {
        await props.clearHistory();
        setOpen(false);
      }
      setExecution({ status: 'idle' });
    } catch (error) {
      setExecution(projectPluginActionRejectionV1(error, translate));
    } finally {
      clearing.current = false;
    }
  };
  if (props.history.length === 0) return props.inRunBar
    ? <Button title={translate('plugins.database.console.historyNone', 'No history yet')} variant="secondary" disabled
        onPress={() => setOpen(true)} />
    : null;
  return <Menu
    open={open}
    onOpenChange={next => {
      setOpen(next);
      setExecution({ status: 'idle' });
    }}
    trigger={label}
    triggerAccessibilityLabel={label}
    triggerAppearance="control"
    triggerSize="normal"
    triggerDisclosure={!props.inRunBar}
    triggerHidden={props.folded}
    groups={groups}
    onSelect={id => {
      if (id === 'clear') {
        void clearHistory();
        return;
      }
      const entry = props.history[Number(id)];
      if (entry !== undefined) props.onPick(entry.sql);
    }}
    sheet={{ title: label, ...(execution.status !== 'error' && execution.status !== 'outcomeUnknown' ? {} : {
      footer: <ErrorState layout="line"
        title={translate('plugins.database.console.clearHistoryUnavailable', "Couldn't clear your history. Try again.")} />,
    }) }}
  />;
});

function describeHistoryEntry({ finishedAt, rowCount, failed }: ConsoleHistoryEntry, translate: PluginTranslate) {
  return [
    finishedAt === undefined ? undefined : historyClock.format(finishedAt),
    failed ? translate('plugins.database.console.historyFailed', 'Failed') : undefined,
    rowCount === undefined ? undefined : rowCount === '1'
      ? translate('plugins.database.console.historyOneRow', '1 row')
      : translate('plugins.database.console.historyRows', '{count} rows', { count: formatCount(rowCount, { full: true }) ?? rowCount }),
  ].filter(Boolean).join(' · ') || undefined;
}

function editorPosition(document: string, offset: number) {
  const lines = document.slice(0, offset).split(/\r\n|\r|\n/);
  return { line: lines.length, character: lines[lines.length - 1]!.length };
}

const EDITOR_MIN_ROWS = 3;

/** The statement's rows at this width, long lines wrapped, with one more to type into. */
function editorHeight(document: string, width: number): number {
  const { lineHeightPx, characterWidthPx, gutterPx } = EDITOR_METRICS;
  const columns = width > 0 ? Math.max(1, Math.floor((width - gutterPx) / characterWidthPx)) : Infinity;
  const rows = document.split(/\r\n|\r|\n/).reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / columns)), 1);
  return Math.max(EDITOR_MIN_ROWS, rows) * lineHeightPx;
}

function DatabaseConsoleEditor(props: Readonly<{
  targetKey: string;
  error: ConsoleExecution['error'];
}>) {
  const sql = useDatabaseConsoleEditor(props.targetKey);
  const [editor, setEditor] = React.useState<CodeEditorHandle | null>(null);
  const [width, setWidth] = React.useState(0);
  const positionedError = props.error?.positionedIn === sql.text ? props.error : undefined;
  React.useEffect(() => {
    if (!editor) return;
    if (!positionedError?.range || positionedError.positionedIn === undefined) {
      editor.setDecorations('diagnostic', []);
      return;
    }
    const start = editorPosition(positionedError.positionedIn, positionedError.range.start);
    const end = editorPosition(positionedError.positionedIn, positionedError.range.end);
    editor.setDecorations('diagnostic', [{ id: 'database-console-error', severity: 'error',
      startLine: start.line, startCharacter: start.character, endLine: end.line, endCharacter: end.character,
      message: positionedError.message }]);
  }, [editor, positionedError]);
  return (
    // As tall as its statement, so the answer takes the rest (lab dbConsole/run). Past its share of the pane it scrolls.
    <Stack onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ height: editorHeight(sql.text, width), flexShrink: 1 }}>
      <CodeEditor
        {...sql.editorProps}
        onCommit={sql.flushDraft}
        ref={setEditor}
        presentation="framed"
        showLineNumbers
      />
    </Stack>
  );
}

function DatabaseConsoleParameterFields(props: Readonly<{ targetKey: string; mode: ConsoleExecution['mode'] }>) {
  const sql = useDatabaseConsoleParameters(props.targetKey, props.mode);
  return (
    <>
      {sql.parameterSlots.length > 1 ? <ContentInset><ConsoleParametersLead /></ContentInset> : null}
      {sql.parameterSlots.map(({ slots, statementIndex, place }) => (
        <ConsoleParameters
          key={statementIndex}
          slots={slots}
          statement={place}
          inputs={sql.readStatementInputs(statementIndex, slots)}
          onChange={(inputs) => sql.setStatementInputs(statementIndex, inputs)}
        />
      ))}
    </>
  );
}

type SavedQueryFlow = Readonly<{
  kind: 'save' | 'share';
  targetKey: string;
  queryKey: string | null;
  retryTeam?: SavedQueryTeam;
}>;

/** SQL against this database: read by default, write only by choice, Explain beside Run. */
export function DatabaseConsole({ targetKey, oneTimeOrigin, databaseActions, accessStatus }: Readonly<{
  targetKey: string; oneTimeOrigin?: WorktreeScope; databaseActions?: React.ReactNode; accessStatus?: React.ReactNode;
}>) {
  const [flow, setFlow] = React.useState<SavedQueryFlow | null>(null);
  const close = React.useCallback(() => setFlow(null), []);
  const savedQuery = useDatabaseSavedQuery(targetKey);
  const { saved } = savedQuery;
  const queryKey = saved ? savedQueryRowKey(saved) : null;
  // The rail can open another query while a form is visible in the same Console pane.
  if (flow && (flow.targetKey !== targetKey || flow.queryKey !== queryKey)) {
    setFlow(null);
  } else if (flow?.kind === 'save') {
    return <SaveQueryFlow targetKey={targetKey} savedQuery={savedQuery} onClose={close} onSaved={(query, sql, from, retryTeam) => {
      if (!savedQuery.adoptSaved(query, sql, from)) return;
      setFlow(retryTeam ? { kind: 'share', targetKey, queryKey: savedQueryRowKey(query), retryTeam } : null);
    }} />;
  } else if (flow?.kind === 'share' && saved) {
    return <ShareSavedQuery query={saved} team={flow.retryTeam} step={flow.retryTeam !== undefined} onDone={close} onCancel={close} />;
  }
  return <DatabaseConsoleBody targetKey={targetKey} savedQuery={savedQuery} oneTimeOrigin={oneTimeOrigin} databaseActions={databaseActions}
    accessStatus={accessStatus} onFlow={(kind, query = saved ?? undefined) => setFlow({ kind, targetKey, queryKey: query ? savedQueryRowKey(query) : null })} />;
}

function SaveOneTimeConnection({ scope, name }: Readonly<{ scope: WorktreeScope; name: string }>) {
  const t = usePluginTranslation();
  const [open, setOpen] = React.useState(false);
  const close = () => setOpen(false);
  return <>
    <Button variant="secondary" title={t('plugins.database.connect.save', 'Save connection')} onPress={() => setOpen(true)} />
    <ConnectDatabaseSheet open={open} scope={scope} save={{ name }} onConnected={close} onCancel={close} />
  </>;
}

function DatabaseConsoleBody(props: Readonly<{
  targetKey: string;
  savedQuery: ReturnType<typeof useDatabaseSavedQuery>;
  oneTimeOrigin?: WorktreeScope;
  databaseActions?: React.ReactNode;
  accessStatus?: React.ReactNode;
  onFlow(flow: 'save' | 'share', query?: SavedQuery): void;
}>) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const sql = useDatabaseConsole(props.targetKey);
  const host = useHostDatabaseWorkbench();
  const error = sql.error;
  const cause = error?.cause;
  const nativeErrorCode = cause?.code;
  const descriptor = instance.target(props.targetKey);
  // The host stops waiting immediately. The provider may still be processing cancellation.
  const stoppedWaiting = (error?.code === 'aborted' && !error.sentAsWrite)
    || (cause?.source === 'transport' && cause.code === 'database_query_stopped_waiting');
  // What the Workbench refuses before the server sees it arrives as a reason, not as words.
  const refusedReason = sql.result?.ok === false && sql.result.code === 'unsupported_action' ? sql.result.reason : undefined;
  const readModeRefusal = refusedReason === 'statement_changes_database' || (error?.sentAsAnalyze || sql.mode === 'read') && !error?.sentAsWrite && cause?.source === 'engine' && (
    nativeErrorCode === '25006' || nativeErrorCode === 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION' ||
    (descriptor.engine === 'sqlite' && (nativeErrorCode === 'SQLITE_READONLY' || (Number(nativeErrorCode) & 0xff) === 8))
  );
  const recoverWriteAccess = error?.sentAsWrite === true && isDatabaseWritePolicyRefusal(error.code);
  const access = useDatabaseAccess(props.targetKey,
    recoverWriteAccess && 'environment' in descriptor.target && Boolean(host?.renderEnvironmentAccessSettings));
  // An edited statement's missing value is found here, a saved question's by the Action that holds its defaults.
  const valueMissing = error?.code === 'database_saved_query_parameter_missing'
    || error?.code === 'invalid_parameters' && error.message === 'missing_parameter_value';
  const errorMessage = readModeRefusal
    ? error?.sentAsAnalyze
      ? translate('plugins.database.console.analyzeReadOnly', 'Analyze runs read-only.')
      : access.canWrite
        ? translate('plugins.database.console.readModeChooseWrite', 'This statement changes the database. Choose Write to run it.')
        : translate('plugins.database.console.readModeRefusal', 'Read mode only runs statements that leave the database unchanged.')
    : refusedReason?.endsWith('_transaction_control')
      ? translate('plugins.database.console.ownTransaction', 'The Console runs every statement in a transaction of its own, so this one can’t run here.')
    : refusedReason === 'incomplete_sql_input'
      ? translate('plugins.database.console.incompleteSql', 'This SQL isn’t complete. Look for an open quote or comment.')
    : valueMissing
      ? translate('plugins.database.console.parameterMissing', 'Fill in every value first, or choose NULL for an empty one.')
    : error?.code === 'invalid_parameters'
      ? translate('plugins.database.console.parameterMismatch', 'A value doesn’t fit the type chosen for it.')
    // The answer was lost: a read changed nothing, a write may have. The cause itself stays in the details.
    : error?.outcomeUnknown ? error.sentAsWrite
      ? translate('plugins.database.failure.database_outcome_unknown',
        'Workbench could not confirm the result, so check what changed in the database before trying again.')
      : translate('plugins.database.console.answerLost', 'The connection dropped before the answer came back. Run it again.')
    : error?.message;
  const { savedQuery } = props;
  const { accountScope } = useSurfaceContext();
  const verifierId = savedQuery.badge === 'verified' ? savedQuery.saved?.verifiedByAccountId : undefined;
  const directory = useHostPeopleDirectory({
    scope: accountScope ?? NO_PEOPLE_SCOPE,
    enabled: accountScope !== undefined && verifierId !== undefined,
  });
  const verifier = verifierId === undefined || directory?.status !== 'ready'
    ? undefined : directory.people.find(person => person.accountId === verifierId);
  // A phone's header folds its actions into "…": History and the saved query's actions are its rows and open what they
  // name, never a second menu inside the first (as Browse's New row and Export…).
  const folded = useHappierPageChrome()?.showsTitle === true;
  const savedQueryMenu = useSavedQueryMenu({ targetKey: props.targetKey, savedQuery, onShare: () => props.onFlow('share'),
    onEditDefaults: (query) => props.onFlow('save', query), folded });
  const dismissReadRefusal = () => {
    if (error) sql.dismissError(error);
  };
  const readRecovery = useWorkbenchReadRecovery(descriptor.target, error, dismissReadRefusal, dismissReadRefusal);
  const machineLabel = useDatabaseMachineDisplayName(props.targetKey);
  const writeUnavailableReason = access.canWrite ? undefined
    : databaseWriteAccessReason(translate, access.summary?.reason, access.environmentTarget !== null);
  const writeSetup = error
    ? renderWorkbenchWriteSetup(host, access.environmentTarget, error.code, () => sql.dismissError(error))
    : null;
  const run = sql.run();
  const priced = hasPricedDatabaseStatements(instance.target(props.targetKey));
  const explain = sql.explain();
  const analyze = sql.explain('analyze');
  const modes = React.useMemo(
    () => [
      {
        value: 'read',
        label: translate('plugins.database.console.read', 'Read'),
      },
      {
        value: 'write',
        label: translate('plugins.database.console.write', 'Write'),
        disabled: !access.canWrite,
        ...(writeUnavailableReason ? { unavailableReason: writeUnavailableReason } : {}),
      },
    ],
    [access.canWrite, writeUnavailableReason, translate],
  );
  // A phone (the split pushed) recomposes as lab dbConsole/consolep: the mode under the title, the statement and its
  // answer in the middle, and Explain and Run at the pane's end, where a thumb reaches them.
  const stacked = useHappierCollectionLayout()?.mode === 'stacked';
  // Open for one database's Console; another database's starts closed.
  const [historyOpenFor, setHistoryOpenFor] = React.useState<string | null>(null);
  const setHistoryOpen = React.useCallback((open: boolean) => setHistoryOpenFor(open ? props.targetKey : null), [props.targetKey]);
  const modeControl = (
    <Select
      label={translate('plugins.database.console.mode', 'Mode')}
      presentation="segmented"
      options={modes}
      value={sql.mode}
      onChange={(value) => sql.setMode(value === 'write' ? 'write' : 'read')}
    />
  );
  const pricingControl = priced && sql.mode === 'read' ? (
    <Action.Control
      {...sql.estimate()}
      title={translate('plugins.database.console.estimate', 'Estimate bytes')}
      variant="secondary"
      disabled={sql.running}
    />
  ) : null;
  const cost = sql.result?.ok && sql.result.operation === 'statement.run' ? sql.result.cost : undefined;
  const qualifyEstimate = (amount: string) => {
    if (cost?.estimatedBytesAccuracy === 'upper_bound') {
      return translate('plugins.database.console.estimateAtMost', 'at most {amount}', { amount });
    }
    if (cost?.estimatedBytesAccuracy === 'precise') {
      return translate('plugins.database.console.estimateAbout', 'about {amount}', { amount });
    }
    return amount;
  };
  const runControl = (
    <Action.Control
      key="run"
      {...run}
      title={translate('plugins.database.console.run', 'Run')}
      variant={writeSetup != null ? 'secondary' : 'primary'}
      disabled={sql.running || (sql.mode === 'write' && !access.canWrite)}
    />
  );
  const stopControl = sql.running ? (
    <Button key="stop" variant="secondary" title={translate('plugins.database.console.stop', 'Stop')} onPress={() => void sql.cancel()} />
  ) : null;
  const explainControl = (
    <Action.Control
      key="explain"
      {...explain}
      title={translate('plugins.database.console.explain', 'Explain')}
      variant="secondary"
      disabled={sql.running}
    />
  );
  const analyzeControl = (
    <Action.Control
      key="analyze"
      {...analyze}
      title={translate('plugins.database.console.analyze', 'Analyze')}
      variant="secondary"
      disabled={sql.running}
    />
  );
  const engineIsMysql = descriptor.engine === 'mysql';
  // Wide, the run bar sits between what is sent and what comes back: statement, its parameters, then Run (lab p7AddNow/params).
  // The editor and the result share the pane's height: the editor needs a bounded box to draw in at all.
  const history = (
    <HistoryMenu
      key={props.targetKey}
      history={sql.history}
      onPick={sql.setText}
      clearHistory={sql.clearHistory}
      open={historyOpenFor === props.targetKey}
      onOpenChange={setHistoryOpen}
      folded={folded && !stacked}
      inRunBar={stacked}
    />
  );
  return (
    <Stack gap="medium" grow>
      <PageHeader
        // A saved query names the page and says its trust (lab data-views v1); otherwise it is the Console.
        title={savedQuery.saved?.label ?? translate('plugins.database.console.title', 'Console')}
        // Which database and where it runs: the statement runs on that Machine (lab dbConsole), from the workbench's
        // projected target facts.
        meta={[
          { key: 'database', text: descriptor.label },
          ...(machineLabel ? [{ key: 'machine', text: translate('plugins.database.console.runsOn', 'runs on {machine}', { machine: machineLabel }) }] : []),
          ...(savedQuery.saved && savedQuery.badge ? [{ key: 'trust', text: savedQuery.badge === 'edited'
            ? savedQueryBadgeWord(translate, 'edited')
            : verifier && !verifier.nameIsFallback
              ? translate('plugins.database.savedQuery.verifiedByLine', 'Verified by {name} · revision {revision}', {
                name: verifier.name, revision: String(savedQuery.saved.revision),
              })
              : savedQueryRevisionLabel(translate, savedQuery.saved),
            ...(savedQuery.badge === 'verified' ? { icon: 'shield' as const } : {}) }] : []),
        ]}
        actions={
          <Row gap="small" align="center" wrap={props.databaseActions !== undefined}>
            {props.databaseActions}
            {stacked ? null : folded ? (
              <Button variant="secondary" disabled={sql.history.length === 0} onPress={() => setHistoryOpen(true)}
                title={sql.history.length === 0
                  ? translate('plugins.database.console.historyNone', 'No history yet')
                  : translate('plugins.database.console.history', 'History')} />
            ) : history}
            {props.oneTimeOrigin ? <SaveOneTimeConnection scope={props.oneTimeOrigin} name={descriptor.label} /> : null}
            {isSavedConnectionTarget(descriptor.target) && (!savedQuery.saved || savedQuery.badge === 'edited') ? (
              <Button variant="secondary" title={translate('plugins.database.savedQuery.save', 'Save query')}
                onPress={() => props.onFlow('save')} />
            ) : null}
            {savedQueryMenu.header}
          </Row>
        }
      />
      {sql.mode === 'write' && engineIsMysql ? (
        // D22: MySQL commits schema statements as it goes, so a failed batch can leave earlier changes in place.
        <ContentInset>
          <Text
            tone="attention"
            variant="meta"
            value={translate(
              'plugins.database.console.mysqlNote',
              'MySQL applies schema changes immediately. If a later statement fails, earlier ones stay.',
            )}
          />
        </ContentInset>
      ) : null}
      {stacked || folded ? (
        <ContentInset>
          {stacked ? (props.accessStatus ? (
            <Row gap="small" align="center" wrap>{modeControl}{props.accessStatus}</Row>
          ) : modeControl) : null}
          {folded && !stacked ? history : null}
        </ContentInset>
      ) : null}
      {/* The View form keeps its place when the navigation bar takes the header actions. */}
      {savedQueryMenu.body}
      {/* A blur can publish pending SQL during a Run press. Keep parameter changes inside the editor pane so they cannot move the toolbar under the pointer. */}
      <Stack gap="medium" style={EDITOR_PANE_STYLE}>
        <DatabaseConsoleEditor targetKey={props.targetKey} error={sql.error} />
        <DatabaseConsoleParameterFields targetKey={props.targetKey} mode={sql.mode} />
      </Stack>
      {stacked ? null : (
        // Wraps so Run and Explain stay on screen when large text widens the mode control.
        <ContentInset>
          <Row gap="small" align="center" wrap>
            {modeControl}
            {pricingControl}
            {runControl}
            {explainControl}
            {analyzeControl}
            {/* Last, so nothing under the pointer moves while a statement runs. */}
            {stopControl}
          </Row>
        </ContentInset>
      )}
      {/* The answer is what the person came for: it takes the pane under the run bar, at rest too, so Run never moves
          when one arrives (lab dbConsole/run and explain show the statement short and the answer long). */}
      <Stack grow>
        {stoppedWaiting ? (
          // This endpoint cannot cancel: the wait ended, the query may not have.
          <ContentInset>
            <Text
              tone="secondary"
              value={translate('plugins.database.console.stoppedWaiting', 'Stopped waiting. This query may still finish on {provider}.',
                { provider: descriptor.origin.label })}
            />
          </ContentInset>
        ) : sql.error?.code === 'database_cancelled' ? (
          // Stopping is the person's own choice, not a failure: one quiet line.
          <ContentInset>
            <Text
              tone="secondary"
              value={sql.result?.ok === false && sql.result.status === 'cancelled' && sql.result.reason
                ? sql.result.reason
                : translate('plugins.database.console.stopped', 'Stopped.')}
            />
          </ContentInset>
        ) : writeSetup ?? readRecovery.render({ size: 'pane', retryLabel: translate('plugins.database.console.dismiss', 'Dismiss') }) ?? (sql.error?.refusal && !valueMissing ? (
          <Stack gap="xsmall">
            <Action.Failure execution={sql.error.refusal} />
            <ContentInset><Text tone="secondary" value={translate('plugins.database.console.nothingChanged', 'Nothing was changed.')} /></ContentInset>
          </Stack>
        ) : sql.error ? (
          <ErrorState
            layout="line"
            kind="error"
            // A positioned engine error leads with the line it points at, as the editor marks it (lab dbConsole/error).
            title={sql.error.range && sql.error.positionedIn !== undefined
              ? translate('plugins.database.console.errorAtLine', 'Line {line}: {message}', {
                line: String(editorPosition(sql.error.positionedIn, sql.error.range.start).line), message: errorMessage ?? sql.error.message })
              : errorMessage ?? sql.error.message}
            details={[sql.error.outcomeUnknown ? sql.error.message : undefined, sql.error.code, nativeErrorCode === sql.error.code ? undefined : nativeErrorCode,
              sql.error.phase, sql.error.requestId].filter(Boolean).join(' · ') || undefined}
            description={[sql.error.hint, sql.error.transactionNotCommitted
              ? translate('plugins.database.console.transactionNotCommitted', 'The transaction did not commit.') : null,
              recoverWriteAccess ? translate('plugins.database.console.nothingChanged', 'Nothing was changed.') : null]
              .filter(Boolean).join('\n') || undefined}
          />
        ) : null)}
        {recoverWriteAccess && access.status === 'ready' && access.environmentTarget && access.value?.setBy === 'environment'
          ? host?.renderEnvironmentAccessSettings?.({ target: access.environmentTarget, policy: access.value }) : null}
        {sql.result?.ok || !sql.error ? (
          <>
            {cost ? (
              <ContentInset>
                {cost.estimatedBytes !== undefined ? (
                  <Text value={translate('plugins.database.console.estimatedBytes', 'Estimated bytes: {count}', { count: qualifyEstimate(cost.estimatedBytes) })} />
                ) : null}
                {cost.estimatedUsd !== undefined ? (
                  <Text value={translate('plugins.database.console.estimatedCost', 'Estimated cost: {amount}',
                    { amount: qualifyEstimate(formatUsageCost(cost.estimatedUsd, 'USD')) })} />
                ) : null}
                {cost.maximumBytesBilled !== undefined ? (
                  <Text value={translate('plugins.database.console.ceilingBytes', 'Maximum billed bytes: {count}', { count: cost.maximumBytesBilled })} />
                ) : null}
                {cost.billedBytes !== undefined ? (
                  <Text value={translate('plugins.database.console.billedBytes', 'Billed bytes: {count}', { count: cost.billedBytes })} />
                ) : null}
                {cost.billedUsd !== undefined ? (
                  <Text value={translate('plugins.database.console.billedCost', 'Billed cost: {amount}',
                    { amount: formatUsageCost(cost.billedUsd, 'USD') })} />
                ) : null}
              </ContentInset>
            ) : null}
            <ConsoleResult result={sql.result} {...(sql.rowOffset ? { rowOffset: sql.rowOffset } : {})} translate={translate} running={sql.running} />
            {sql.canContinue ? (
              <ContentInset>
                <Row justify="flex-end">
                  <Action.Control
                    {...sql.next()}
                    title={translate('plugins.database.console.nextPage', 'Next page')}
                    variant="secondary"
                    disabled={sql.running}
                  />
                </Row>
              </ContentInset>
            ) : null}
          </>
        ) : null}
      </Stack>
      {stacked ? (
        <ContentInset>
          <Stack gap="small">
            <Row gap="small" align="center" wrap>
              {analyzeControl}
              {stopControl}
            </Row>
            <Row gap="small" align="center" wrap testID="database-console-run-bar">
              {history}
              {explainControl}
              {pricingControl}
              <Stack grow align="stretch">{runControl}</Stack>
            </Row>
          </Stack>
        </ContentInset>
      ) : null}
    </Stack>
  );
}

/** At most this share of the pane, so a long statement still leaves its answer the larger part. */
const EDITOR_PANE_STYLE = { flexShrink: 1, minHeight: 0, maxHeight: '40%' } as const;
/** The shared code editor's line, character and number-gutter sizes at the default text size. */
const EDITOR_METRICS = { lineHeightPx: 22, characterWidthPx: 8, gutterPx: 64 } as const;
