import * as React from 'react';
import {
  Action,
  Button,
  List,
  Row,
  Popover,
  Select,
  Stack,
  Text,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  useListMultiSelectionStoreSnapshot,
  type ListMultiSelectionStore,
} from '@happier-dev/plugin-ui/components';
import { useWorkbenchInstance, type useRelationPage } from '../hooks.js';
import { exportSelectedRows } from '../../selectedExport.js';
import { countLabel } from './sizes.js';

type Page = ReturnType<typeof useRelationPage>;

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
  const translate = usePluginTranslation();
  const [open, setOpen] = React.useState(false);
  const [format, setFormat] = React.useState<'csv' | 'json'>('csv');
  const [scope, setScope] = React.useState<'selected' | 'loaded'>('selected');
  const { page } = props;
  const instance = useWorkbenchInstance();
  const [saving, setSaving] = React.useState<'idle' | 'saving' | 'failed'>('idle');
  const chosen = useListMultiSelectionStoreSnapshot(props.selection);
  const selectedKeys = React.useMemo(
    () => page.rows.filter((row) => chosen.selectedKeys.has(row.rowKey)).map((row) => row.rowKey),
    [page.rows, chosen.selectedKeys],
  );
  const exportsSelected = scope === 'selected' && selectedKeys.length > 0;
  const exported = React.useMemo(() => {
    if (!open || !page.exportInput || page.rows.length === 0) return null;
    return exportSelectedRows(
      page.exportInput(exportsSelected ? selectedKeys : page.rows.map((row) => row.rowKey), format),
    );
  }, [open, page, format, exportsSelected, selectedKeys]);
  const save = () => {
    if (!page.exportInput) return;
    const input = page.exportInput(exportsSelected ? selectedKeys : page.rows.map((row) => row.rowKey), format);
    setSaving('saving');
    // The host owns the destination, the transfer and its completion notice; a refusal or cancel is not a failure.
    instance.client.saveExport(input).then(
      (result) => setSaving(result.success || result.status === 'cancelled' ? 'idle' : 'failed'),
      () => setSaving('failed'),
    );
  };
  if (page.rows.length === 0 || !page.exportInput) return props.children({ trigger: null, selectionBar: null });
  const label =
    selectedKeys.length > 0
      ? translate('plugins.database.export.titleSelected', 'Export {count} selected…', { count: String(selectedKeys.length) })
      : translate('plugins.database.export.title', 'Export…');
  const total = page.page.approxTotal;
  const count = String(exported?.rowCount ?? (exportsSelected ? selectedKeys.length : page.rows.length));
  // Completeness is said once: chosen rows are never "the whole table", loaded rows are unless more match.
  const completeness = exportsSelected
    ? translate('plugins.database.export.selectedLine', '{count} selected rows · every column', { count })
    : exported?.completeness.complete
      ? translate('plugins.database.export.complete', '{count} rows · the whole result', { count })
      : total
        ? props.filtered
          ? translate('plugins.database.export.partialOf', '{count} loaded rows · not the whole table: ~{total} rows match', { count, total: countLabel(total) })
          : translate('plugins.database.export.partialOfTable', '{count} loaded rows · not the whole table of ~{total}', { count, total: countLabel(total) })
        : translate('plugins.database.export.partial', '{count} loaded rows · not the whole table', { count });
  const trigger = (
    <Popover open={open} onOpenChange={setOpen} trigger={label}
      triggerHidden={chosen.isSelectionMode && chosen.count > 0}
      triggerAccessibilityLabel={label} triggerAppearance="control" triggerSize="small">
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
            value={scope}
            onChange={(value) => setScope(value === 'loaded' ? 'loaded' : 'selected')}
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
        {saving === 'failed' ? (
          <Text
            tone="danger"
            variant="meta"
            value={translate('plugins.database.export.saveFailed', 'The file wasn’t saved. Try again, or copy it instead.')}
          />
        ) : null}
        {/* The file is the outcome, so Save file leads; Copy puts the same text on the clipboard (lab p7AddNow/export). */}
        <Row gap="small" justify="flex-end" align="center">
          {exported ? (
            <Action.Copy
              value={exported.content}
              variant="plain"
              title={translate('plugins.database.export.copy', 'Copy')}
            />
          ) : null}
          <Button
            size="small"
            busy={saving === 'saving'}
            title={translate('plugins.database.export.save', 'Save file…')}
            onPress={save}
          />
        </Row>
      </Stack>
    </Popover>
  );
  return props.children({
    trigger,
    selectionBar: <List.SelectionActionBar
      actions={[{
        id: 'export',
        label: translate('plugins.database.export.selectedAction', 'Export selected…'),
        glyph: 'download',
        emphasis: 'primary',
        busy: saving === 'saving',
      }]}
      onAction={() => { setScope('selected'); setOpen(true); }}
    />,
  });
}
