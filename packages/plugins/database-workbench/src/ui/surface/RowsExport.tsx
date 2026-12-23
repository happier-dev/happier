import * as React from 'react';
import {
  Action,
  List,
  Popover,
  Select,
  Stack,
  Text,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  ModalCardFooterActions,
  useListMultiSelectionStoreSnapshot,
  type ListMultiSelectionStore,
} from '@happier-dev/plugin-ui/components';
import {
  isPluginActionConfirmationDeclined,
  projectPluginActionControlExecutionV1,
  projectPluginActionRejectionV1,
  type PluginActionExecution,
} from '@happier-dev/plugin-ui/hostApi';
import type { useRelationPage } from '../hooks.js';
import { exportSelectedRows } from '../../selectedExport.js';
import { countLabel } from './sizes.js';

type Page = ReturnType<typeof useRelationPage>;
type ExportScope = 'selected' | 'loaded';
type ExportUiState = Readonly<{ open: boolean; scope: ExportScope; execution: PluginActionExecution }>;

const EMPTY_KEYS: readonly string[] = Object.freeze([]);

export type RowsExportController = Readonly<{
  subscribe(listener: () => void): () => void;
  get(): ExportUiState;
  setOpen(open: boolean): void;
  setScope(scope: ExportScope): void;
  setExecution(execution: PluginActionExecution): void;
  openSelected(): void;
}>;

/** Lightweight local store shared by the export trigger and selection bar so neither forces the grid to re-render. */
export function useRowsExportController(): RowsExportController {
  return React.useMemo<RowsExportController>(() => {
    let state: ExportUiState = { open: false, scope: 'selected', execution: { status: 'idle' } };
    const listeners = new Set<() => void>();
    const update = (next: ExportUiState) => {
      if (state.open === next.open && state.scope === next.scope && state.execution === next.execution) return;
      state = next;
      for (const listener of listeners) listener();
    };
    return {
      subscribe(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      get: () => state,
      setOpen: (open) => update({
        ...state,
        open,
        // The chooser's control retires on close, so its pending presentation does too.
        execution: !open && state.execution.status === 'pending' ? { status: 'idle' } : state.execution,
      }),
      setScope: (scope) => update({ ...state, scope }),
      setExecution: (execution) => update({ ...state, execution }),
      openSelected: () => update({ ...state, scope: 'selected', open: true }),
    };
  }, []);
}

export function RowsExportTrigger(
  props: Readonly<{
    controller: RowsExportController;
    page: Page;
    selection: ListMultiSelectionStore;
    /** A filter narrows the rows: the estimate is then of the rows that match, not of the table. */
    filtered: boolean;
    /** Opened from a phone's navigation actions through `controller`, so it draws no trigger of its own. */
    folded?: boolean;
  }>,
) {
  const translate = usePluginTranslation();
  const { controller, page } = props;
  const ui = React.useSyncExternalStore(controller.subscribe, controller.get, controller.get);
  const [format, setFormat] = React.useState<'csv' | 'json'>('csv');
  const chosen = useListMultiSelectionStoreSnapshot(props.selection);
  const selectedKeys = React.useMemo(
    () => (chosen.count === 0
      ? EMPTY_KEYS
      : page.rows.filter((row) => chosen.selectedKeys.has(row.rowKey)).map((row) => row.rowKey)),
    [page.rows, chosen.count, chosen.selectedKeys],
  );
  const exportsSelected = ui.scope === 'selected' && selectedKeys.length > 0;
  const exportInput = React.useMemo(() => {
    if (!ui.open || !page.exportInput || page.rows.length === 0) return null;
    return page.exportInput(exportsSelected ? selectedKeys : page.rows.map((row) => row.rowKey), format);
  }, [ui.open, page, format, exportsSelected, selectedKeys]);
  const exported = React.useMemo(
    () => (exportInput ? exportSelectedRows(exportInput) : null),
    [exportInput],
  );
  if (page.rows.length === 0 || !page.exportInput) return null;
  const label =
    selectedKeys.length === 1
      ? translate('plugins.database.export.titleSelectedOne', 'Export 1 selected…')
      : selectedKeys.length > 0
      ? translate('plugins.database.export.titleSelected', 'Export {count} selected…', { count: String(selectedKeys.length) })
      : translate('plugins.database.export.title', 'Export…');
  const total = page.page.approxTotal;
  const count = String(exported?.rowCount ?? (exportsSelected ? selectedKeys.length : page.rows.length));
  // Completeness is said once: chosen rows are never "the whole table", loaded rows are unless more match.
  const completeness = exportsSelected
    ? count === '1'
      ? translate('plugins.database.export.selectedLineOne', '1 selected row · every column')
      : translate('plugins.database.export.selectedLine', '{count} selected rows · every column', { count })
    : exported?.completeness.complete
      ? translate('plugins.database.export.complete', '{count} rows · the whole result', { count })
      : total
        ? props.filtered
          ? translate('plugins.database.export.partialOf', '{count} loaded rows · not the whole table: ~{total} rows match', { count, total: countLabel(total) })
          : translate('plugins.database.export.partialOfTable', '{count} loaded rows · not the whole table of ~{total}', { count, total: countLabel(total) })
        : translate('plugins.database.export.partial', '{count} loaded rows · not the whole table', { count });
  // The file is the outcome, so Save file leads; Copy puts the same text on the clipboard (lab p7AddNow/export).
  // They are the sheet's footer, in the shared footer's order: the phone sheet stacks them full width under the
  // choices with Save file on top, and the anchored surface ends with them in a row.
  const footer = exported && (
    <ModalCardFooterActions>
      <Action.Copy
        value={exported.content}
        variant="plain"
        title={translate('plugins.database.export.copy', 'Copy')}
      />
      <Action.Control
        action="files.save"
        variant="primary"
        title={translate('plugins.database.export.save', 'Save file…')}
        controller={{
          prepare() {
            controller.setExecution({ status: 'pending' });
            return { input: { fileName: `database-rows.${exported.format}`,
              source: { kind: 'text', text: exported.content } } };
          },
          onSettled(result) {
            const settled = projectPluginActionControlExecutionV1(result, translate);
            controller.setExecution(settled.status === 'success' || isPluginActionConfirmationDeclined(settled)
              ? { status: 'idle' } : settled);
          },
        }}
        onUnavailable={error => controller.setExecution(projectPluginActionRejectionV1(error, translate))}
      />
    </ModalCardFooterActions>
  );
  return (
    <Popover open={ui.open} onOpenChange={controller.setOpen} trigger={label}
      triggerHidden={props.folded === true || (chosen.isSelectionMode && chosen.count > 0)}
      triggerAccessibilityLabel={label} triggerAppearance="control" triggerSize="small"
      sheet={{ title: translate('plugins.database.export.sheetTitle', 'Export rows'), footer }}>
      <Stack gap="small">
        <Select
          label={translate('plugins.database.export.format', 'Format')}
          presentation="segmented"
          options={[{ value: 'csv', label: 'CSV' }, { value: 'json', label: 'JSON' }]}
          value={format}
          onChange={(value) => setFormat(value === 'json' ? 'json' : 'csv')}
        />
        {selectedKeys.length > 0 ? (
          <Select
            label={translate('plugins.database.export.scope', 'Rows')}
            presentation="segmented"
            options={[
              { value: 'selected', label: translate('plugins.database.export.scopeSelected', 'Selected') },
              { value: 'loaded', label: translate('plugins.database.export.scopeLoaded', 'Loaded') },
            ]}
            value={ui.scope}
            onChange={(value) => controller.setScope(value === 'loaded' ? 'loaded' : 'selected')}
          />
        ) : null}
        <Text value={completeness} />
        {exported && exported.partialCells.length > 0 ? (
          <Text
            tone="secondary"
            variant="meta"
            value={translate(
              'plugins.database.export.cutValues',
              '{count} values were longer than the preview and are cut in this export.',
              { count: String(exported.partialCells.length) },
            )}
          />
        ) : null}
        <Action.Failure execution={ui.execution} />
      </Stack>
    </Popover>
  );
}

export function RowsExportSelectionBar(
  props: Readonly<{
    controller: RowsExportController;
    page: Page;
  }>,
) {
  const translate = usePluginTranslation();
  const { controller, page } = props;
  const saving = React.useSyncExternalStore(
    controller.subscribe,
    () => controller.get().execution.status === 'pending',
    () => controller.get().execution.status === 'pending',
  );
  if (page.rows.length === 0 || !page.exportInput) return null;
  return (
    <List.SelectionActionBar
      actions={[{
        id: 'export',
        label: translate('plugins.database.export.selectedAction', 'Export selected…'),
        glyph: 'download',
        emphasis: 'primary',
        busy: saving,
      }]}
      onAction={controller.openSelected}
    />
  );
}

/**
 * Export of the loaded rows (D27 #8): the one serialization owner the agent Action also uses, so the file is the
 * same either way, and it says how complete it is. A whole-table export is a separate, later flow.
 */
export function RowsExport(
  props: Readonly<{
    page: Page;
    selection: ListMultiSelectionStore;
    /** A filter narrows the rows: the estimate is then of the rows that match, not of the table. */
    filtered: boolean;
    /** Both placements consume this one chooser and export operation. */
    children: (controls: Readonly<{ trigger: React.ReactNode; selectionBar: React.ReactNode }>) => React.ReactNode;
  }>,
) {
  const controller = useRowsExportController();
  return props.children({
    trigger: <RowsExportTrigger controller={controller} page={props.page} selection={props.selection} filtered={props.filtered} />,
    selectionBar: <RowsExportSelectionBar controller={controller} page={props.page} />,
  });
}
