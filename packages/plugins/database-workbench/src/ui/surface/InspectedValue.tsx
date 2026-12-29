import * as React from 'react';
import type { DatabaseValueRangeV1 } from '@happier-dev/plugin-sdk/database';
import { CodeBlock, Stack, Text, type PluginTranslate } from '@happier-dev/plugin-ui';
import {
  HappierChevron,
  HappierDisclosureToggle,
  formatHappierDataBytes,
  usePluginTheme,
} from '@happier-dev/plugin-ui/components';
import type { useRelationPage } from '../hooks.js';

export type CellInspector = NonNullable<ReturnType<typeof useRelationPage>['inspectCell']>;
type CellInspection = Awaited<ReturnType<CellInspector>>;

/** A value keeps its bounded preview until the person opens it. */
export function FullValueDisclosure(props: Readonly<{
  column: string;
  translate: PluginTranslate;
  open: boolean;
  returnedPreview?: boolean;
  onPress: () => void;
}>) {
  const theme = usePluginTheme();
  const column = { column: props.column };
  const label = props.returnedPreview
    ? props.open
      ? props.translate('plugins.database.row.hideReturnedPreview', 'Hide returned preview for {column}', column)
      : props.translate('plugins.database.row.showReturnedPreview', 'Show returned preview for {column}', column)
    : props.open
      ? props.translate('plugins.database.row.hideFullValue', 'Hide full value for {column}', column)
      : props.translate('plugins.database.row.showFullValue', 'Show full value for {column}', column);
  return <HappierDisclosureToggle
    label={label}
    open={props.open}
    caret={<HappierChevron direction={props.open ? 'up' : 'down'} color={theme.colors.secondaryText} />}
    onPress={props.onPress}
  />;
}

export function InspectedValue(
  props: Readonly<{
    rowKey: string;
    column: string;
    loaded: string;
    preview?: string;
    inspectCell?: CellInspector;
    translate: PluginTranslate;
    json: boolean;
    range?: DatabaseValueRangeV1;
    canInspect?: boolean;
    initiallyOpen?: boolean;
    renderComplete?: (value: string) => React.ReactNode;
  }>,
) {
  const { inspectCell } = props;
  const [open, setOpen] = React.useState(props.initiallyOpen ?? false);
  const [shown, setShown] = React.useState<CellInspection | null>(null);
  const partial = props.range !== undefined;
  // An arbitrary SQL result has no addressable row. Its partial value can show only the bytes already returned.
  const returnedPreview = partial && inspectCell === undefined;
  const disclosed = (partial && !returnedPreview) || props.preview !== undefined;
  const canInspect = props.canInspect !== false;
  const inspect = canInspect && inspectCell !== undefined && (partial || props.json) && (!disclosed || open);
  React.useEffect(() => {
    if (!inspect || !inspectCell) return;
    let live = true;
    inspectCell(props.rowKey, props.column).then(
      (result) => { if (live) setShown(result); },
      () => { if (live) setShown({ status: 'unavailable', reason: 'not_json' }); },
    );
    return () => { live = false; };
  }, [inspect, inspectCell, props.rowKey, props.column]);
  const complete = inspect && shown?.status === 'complete' ? shown : null;
  const note = !inspect || shown === null || shown.status === 'complete' ? null
    : shown.status === 'unavailable' && shown.reason === 'invalid_json'
      ? props.translate('plugins.database.row.jsonInvalid', 'This value isn’t valid JSON.')
      : props.json
        ? props.translate('plugins.database.row.jsonIncomplete', 'The whole value couldn’t be read, so it isn’t formatted.')
        : props.translate('plugins.database.row.valueIncomplete', 'The whole value couldn’t be read.');
  const total = props.range?.total;
  const usePreview = !(open && returnedPreview) && !complete && (partial || (!open && props.preview !== undefined));
  const code = complete?.formatted ?? (usePreview ? props.preview ?? props.loaded : props.loaded);
  const formatJson = props.json && (complete !== null || (!partial && !usePreview));
  return (
    <Stack gap="xsmall">
      {partial && !complete ? <Text tone="secondary" variant="meta" value={total !== undefined
        ? props.translate('plugins.database.row.partialSize', 'Partial · {size}', { size: formatHappierDataBytes(total, { kind: 'memory' }) })
        : props.translate('plugins.database.row.partial', 'Partial')} /> : null}
      {disclosed && canInspect ? <FullValueDisclosure column={props.column} translate={props.translate}
        open={open} returnedPreview={returnedPreview} onPress={() => { setShown(null); setOpen(!open); }} /> : null}
      {complete && props.renderComplete ? props.renderComplete(complete.value)
        : partial && !canInspect ? <Text value={code} /> : <CodeBlock
        code={code}
        {...(formatJson ? { language: 'json' } : {})}
        copyLabel={usePreview || returnedPreview ? props.translate('plugins.database.row.copyPreview', 'Copy preview')
          : props.translate('plugins.database.row.copyValue', 'Copy value')}
      />}
      {partial && inspect && shown === null ? <Text tone="secondary" variant="meta"
        value={props.translate('plugins.database.row.loadingValue', 'Loading full value…')} /> : null}
      {note ? <Text tone="secondary" variant="meta" value={note} /> : null}
    </Stack>
  );
}
