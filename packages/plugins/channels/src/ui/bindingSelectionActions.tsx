import * as React from 'react';
import {
  Action, List, Stack, Status, Text, isPluginActionConfirmationDeclined,
  projectPluginActionRejectionV1, usePluginHostApi, usePluginTranslation, type PluginActionExecution,
} from '@happier-dev/plugin-ui';

import { bindingEndpointLabel, type ChannelsBinding, type ResourcePresentation } from './conversationRows.js';
import { useExplicitFreshRereadAfterUnknownOutcome } from './useExplicitFreshRereadAfterUnknownOutcome.js';

type BindingSelectionResult = Readonly<{ binding: ChannelsBinding; execution: PluginActionExecution }>;

/** Selection only composes the same revisioned writers as an individual conversation. */
export function BindingSelectionActions(props: Readonly<{
  bindings: readonly ChannelsBinding[];
  setEnabled: (input: Readonly<{ bindingId: string; expectedRevision: number; enabled: boolean }>) => Promise<PluginActionExecution>;
  unlink?: (input: Readonly<{ bindingId: string; expectedRevision: number }>) => Promise<PluginActionExecution>;
  resource: ResourcePresentation;
  onRefresh: () => void;
  onReconciled: () => void;
}>): React.ReactElement {
  const t = usePluginTranslation();
  const host = usePluginHostApi();
  const [busy, setBusy] = React.useState(false);
  const [results, setResults] = React.useState<readonly BindingSelectionResult[]>([]);
  const [failure, setFailure] = React.useState<PluginActionExecution>({ status: 'idle' });
  const active = React.useRef(false);
  const unknown = results.some((result) => result.execution.status === 'outcomeUnknown');
  const onReconciled = React.useCallback(() => {
    setResults([]);
    props.onReconciled();
  }, [props.onReconciled]);
  const refresh = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown: unknown, resource: props.resource, onRefresh: props.onRefresh, onReconciled,
  });
  const run = async (verb: string, keys: readonly string[]) => {
    if (active.current || unknown) return;
    const selected = new Set(keys);
    const bindings = props.bindings.filter((binding) => selected.has(binding.bindingId));
    const unlink = props.unlink;
    if (bindings.length === 0 || (verb === 'unlink' && unlink === undefined)) return;
    active.current = true;
    setBusy(true);
    setFailure({ status: 'idle' });
    try {
      if (verb === 'unlink' && !await host.confirm(t(
        'plugins.channels.selection.unlinkConfirm',
        'Unlink {count} conversations? Their sessions are kept and bots stay connected.',
        { count: bindings.length },
      ), { title: t('plugins.channels.selection.unlinkTitle', 'Unlink conversations') })) return;
      setResults([]);
      const settled: BindingSelectionResult[] = [];
      // The shared Action handle admits one in-flight write at a time.
      for (const binding of bindings) {
        const input = { bindingId: binding.bindingId, expectedRevision: binding.revision };
        const execution = verb === 'unlink' && unlink !== undefined
          ? await unlink(input)
          : await props.setEnabled({ ...input, enabled: verb === 'resume' });
        settled.push({ binding, execution });
      }
      setResults(settled);
      if (settled.some((result) => result.execution.status === 'success')) props.onRefresh();
    } catch (error) {
      setFailure(projectPluginActionRejectionV1(error, (key, fallback) => t(key, fallback ?? key)));
    } finally {
      active.current = false;
      setBusy(false);
    }
  };
  const completed = results.filter((result) => result.execution.status === 'success').length;
  return <Stack gap="small">
    <List.SelectionActionBar
      testID="channels-binding-selection-actions"
      actions={[
        { id: 'pause', label: t('plugins.channels.selection.pause', 'Pause selected'), glyph: 'pause', disabled: busy || unknown, busy },
        { id: 'resume', label: t('plugins.channels.selection.resume', 'Resume selected'), glyph: 'run', disabled: busy || unknown },
        ...(props.unlink === undefined ? [] : [{ id: 'unlink', label: t('plugins.channels.selection.unlink', 'Unlink selected'), glyph: 'close' as const,
          emphasis: 'destructive' as const, disabled: busy || unknown }]),
      ]}
      status={busy ? t('plugins.channels.selection.working', 'Updating conversations…') : null}
      onAction={(verb, keys) => { void run(verb, keys); }}
    />
    <Action.Failure execution={failure} onRetry={props.onRefresh} retryLabel={t('plugins.channels.surface.refresh', 'Refresh')} />
    {completed === 0 ? null : <Status tone="secondary" label={t('plugins.channels.selection.completed', '{count} completed', { count: completed })} />}
    {results.filter(({ execution }) => execution.status === 'outcomeUnknown'
      || (execution.status === 'error' && !isPluginActionConfirmationDeclined(execution))).map(({ binding, execution }) => (
      <Stack key={binding.bindingId} gap="xsmall" testID={`channels-binding-selection-result-${binding.bindingId}`}>
        <Text value={bindingEndpointLabel(binding, t)} />
        <Action.Failure execution={execution} onRetry={refresh} retryLabel={t('plugins.channels.surface.refresh', 'Refresh')} />
      </Stack>
    ))}
  </Stack>;
}
