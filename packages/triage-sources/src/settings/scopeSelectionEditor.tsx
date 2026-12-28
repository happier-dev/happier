import * as React from 'react';
import {
  Banner, Button, EmptyState, ErrorState, Form, LoadingState, Select, Stack,
  TextField, useExecutePluginAction, usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  TriageListScopeUnitsResultV1Schema,
  TriageSourceScopeSelectionV1Schema,
  type TriageScanContinuationV1,
  type TriageSourceScopeUnitV1,
} from '@happier-dev/triage-protocol/v1';

import { describeTriageSourceFailure, instanceKey } from './model.js';
import type { TriageSourceSettingsDraftEditorPropsV1 } from './surface.js';
import type { TriageSourceSettingsDraftFieldsPropsV1, TriageSourceSettingsScopeSelectionV1 } from './scopeSelection.js';

type Listing = Readonly<{
  pending: boolean;
  error: string | null;
  partial: boolean;
  nextCursor: TriageScanContinuationV1 | null;
}>;

/** One shared control; sources translate their tokens and supply only extra fields. */
export function TriageSourceScopeSelectionEditor({
  draft, control, busy, onSubmit, onCancel, pluginId, adapter, Fields,
}: TriageSourceSettingsDraftEditorPropsV1 & Readonly<{
  pluginId: string;
  adapter: TriageSourceSettingsScopeSelectionV1;
  Fields?: React.ComponentType<TriageSourceSettingsDraftFieldsPropsV1>;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const [initial, setInitial] = React.useState(() => adapter.readSelection(draft));
  const [mode, setMode] = React.useState(initial?.kind ?? 'all');
  const [ids, setIds] = React.useState<readonly string[]>(initial?.kind === 'selected' ? initial.unitIds : []);
  const [editedDraft, setEditedDraft] = React.useState(draft);
  const latestDraft = React.useRef(draft);
  const [queryDraft, setQueryDraft] = React.useState('');
  const [query, setQuery] = React.useState('');
  const [known, setKnown] = React.useState<ReadonlyMap<string, TriageSourceScopeUnitV1>>(new Map());
  const [visibleIds, setVisibleIds] = React.useState<readonly string[]>([]);
  const [listing, setListing] = React.useState<Listing>({ pending: false, error: null, partial: false, nextCursor: null });
  const active = React.useRef<AbortController | null>(null);
  const readCompletion = React.useRef<Promise<void>>(Promise.resolve());
  const metadataRead = React.useRef(false);
  const action = React.useMemo(() => ({ pluginId, localId: adapter.listScopeUnitsLocalActionId }), [pluginId, adapter.listScopeUnitsLocalActionId]);
  const { execute } = useExecutePluginAction(action);

  const load = React.useCallback((cursor?: TriageScanContinuationV1): Promise<void> => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setListing((previous) => cursor === undefined
      ? { pending: true, error: null, partial: false, nextCursor: null }
      : { ...previous, pending: true, error: null });
    const previous = readCompletion.current;
    const pending = (async () => {
      // The shared Action hook remains single-flight until cancellation settles.
      // A replacement directory read must wait for that call, not receive `pending`.
      await previous;
      if (controller.signal.aborted) return;
      try {
        // Retained labels come from the source's existing configuration-only read,
        // even when provider discovery fails or the selected unit is on a later page.
        if (!metadataRead.current && initial?.kind === 'selected') {
          const retained = await execute({ v: 1, draft: latestDraft.current, mode: 'configured' }, { signal: controller.signal });
          if (controller.signal.aborted) return;
          metadataRead.current = true;
          const parsed = retained.status === 'success' ? TriageListScopeUnitsResultV1Schema.safeParse(retained.result) : null;
          if (parsed?.success && parsed.data.kind === 'page') {
            const units = parsed.data.units;
            setKnown((previous) => new Map([...previous, ...units.map((unit) => [unit.id, unit] as const)]));
          }
        }
        const execution = await execute({ v: 1, draft: latestDraft.current, ...(query === '' ? {} : { query }), ...(cursor === undefined ? {} : { cursor }) }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (execution.status !== 'success') {
          setListing((previous) => ({ ...previous, pending: false, error: text('plugins.triage.sourceSettings.selection.readFailed', 'The list could not be read. Try again.') }));
          return;
        }
        const parsed = TriageListScopeUnitsResultV1Schema.safeParse(execution.result);
        if (!parsed.success) {
          setListing((previous) => ({ ...previous, pending: false, error: text('plugins.triage.sourceSettings.selection.unreadable', 'This version cannot read the selection list.') }));
          return;
        }
        const result = parsed.data;
        if (result.kind === 'failed') {
          setListing((previous) => ({ ...previous, pending: false, error: describeTriageSourceFailure(result.failure, text) }));
          return;
        }
        setKnown((previous) => new Map([...previous, ...result.units.map((unit) => [unit.id, unit] as const)]));
        setVisibleIds((previous) => [...new Set([...(cursor === undefined ? [] : previous), ...result.units.map((unit) => unit.id)])]);
        setListing({
          pending: false, partial: result.status === 'partial',
          nextCursor: result.status === 'partial' ? result.nextCursor ?? null : null,
          error: result.status === 'partial' && result.failure !== undefined ? describeTriageSourceFailure(result.failure, text) : null,
        });
      } finally {
        if (active.current === controller) active.current = null;
      }
    })();
    readCompletion.current = pending;
    return pending;
  }, [execute, initial, query, text]);

  /** Enter and the button. A search replaces a list that is still being read, and what was listed. */
  const search = () => {
    const next = queryDraft.trim();
    setVisibleIds([]);
    if (next === query) void load(); else setQuery(next);
  };

  const changeFields = (next: typeof draft) => {
    if (instanceKey(next.binding, next.localInstanceKey) !== instanceKey(editedDraft.binding, editedDraft.localInstanceKey)) {
      active.current?.abort();
      metadataRead.current = false;
      const reset = adapter.writeSelection(next, { kind: 'all' }, []) ?? next;
      setInitial(adapter.readSelection(reset));
      setMode('all'); setIds([]); setKnown(new Map()); setVisibleIds([]);
      setQueryDraft(''); setQuery('');
      setListing({ pending: false, error: null, partial: false, nextCursor: null });
      latestDraft.current = reset;
      setEditedDraft(reset);
    } else {
      latestDraft.current = next;
      setEditedDraft(next);
    }
  };

  React.useEffect(() => {
    if (mode === 'selected' && initial !== null) void load();
    return () => { active.current?.abort(); active.current = null; };
  }, [initial, load, mode]);

  const selected = TriageSourceScopeSelectionV1Schema.safeParse(mode === 'all'
    ? { kind: 'all' } : { kind: 'selected', unitIds: ids });
  const units = adapter.unitLabelKey === undefined ? adapter.unitLabel : text(adapter.unitLabelKey, adapter.unitLabel);
  const selectedUnits = ids.map((id) => known.get(id) ?? { id, label: id });
  const nextDraft = selected.success ? adapter.writeSelection(editedDraft, selected.data, selectedUnits) : null;
  const cancel = <Button title={text('plugins.triage.sourceSettings.selection.cancel', 'Cancel')} variant="plain" size="small" disabled={busy} onPress={onCancel} />;
  if (initial === null) {
    return <ErrorState layout="line" title={text('plugins.triage.sourceSettings.selection.invalid', 'This version cannot read the saved selection.')} action={cancel} />;
  }
  const options = [...new Set([...ids, ...visibleIds])].map((id) => {
    const unit = known.get(id);
    return { value: id, label: unit?.label ?? id, ...(unit?.secondaryText === undefined ? {} : { description: unit.secondaryText }) };
  });
  // One line under Save says what the selection is, or why it cannot be saved yet.
  const cannotEncode = nextDraft === null && !(mode === 'selected' && ids.length === 0);
  const footnote = cannotEncode
    ? text('plugins.triage.sourceSettings.selection.cannotEncode', 'This selection can’t be saved. Choose fewer.')
    : mode !== 'selected' ? null
      : ids.length === 0
        ? text('plugins.triage.sourceSettings.selection.chooseOne', 'Choose at least one to save.')
        : text('plugins.triage.sourceSettings.selection.count', '{count} selected', { count: ids.length });

  return <Stack gap="medium">
    <Form.Field label={text('plugins.triage.sourceSettings.selection.include', 'Include')}>
      <Select
        label={text('plugins.triage.sourceSettings.selection.include', 'Include')}
        presentation="segmented" value={mode} disabled={busy}
        options={[
          { value: 'all', label: text('plugins.triage.sourceSettings.selection.all', 'All') },
          { value: 'selected', label: text('plugins.triage.sourceSettings.selection.selected', 'Selected…') },
        ]}
        onChange={(value) => { if (value === 'all' || value === 'selected') setMode(value); }}
      />
    </Form.Field>
    {mode === 'selected' ? <Stack gap="small">
      <TextField label={text('plugins.triage.sourceSettings.selection.search', 'Search {units}', { units })}
        placeholder={text('plugins.triage.sourceSettings.selection.search', 'Search {units}', { units })}
        presentation="field" value={queryDraft} onChange={setQueryDraft} disabled={busy}
        autoCapitalize="none" autoCorrect={false}
        onSubmitEditing={search} />
      <Button title={text('plugins.triage.sourceSettings.selection.searchAction', 'Search')} variant="secondary" size="small"
        disabled={busy} onPress={search} />
      {/* A next page loads under the units already listed (Load more is busy); only a first read takes their place. */}
      {listing.pending && options.length === 0 ? <LoadingState rows={2} title={text('plugins.triage.sourceSettings.selection.loading', 'Reading {units}', { units })} /> : null}
      {options.length > 0 ? <Select label={units} multiple value={ids} options={options} disabled={busy}
        onChange={(value) => { if (Array.isArray(value)) setIds(value.filter((id): id is string => typeof id === 'string')); }} /> : null}
      {!listing.pending && listing.error === null && options.length === 0 ? <EmptyState layout="line"
        title={text('plugins.triage.sourceSettings.selection.empty', 'No matching {units}', { units })}
        description={text('plugins.triage.sourceSettings.selection.emptyHelp', 'Try another search or choose All.')} /> : null}
      {listing.error !== null ? <ErrorState layout="line" title={listing.error}
        action={<Button title={text('plugins.triage.sourceSettings.tryAgain', 'Try again')} variant="secondary" size="small"
          disabled={listing.pending || busy} onPress={() => { void load(listing.nextCursor ?? undefined); }} />} /> : null}
      {listing.partial && listing.error === null && listing.nextCursor === null ? <Banner tone="warning"
        title={text('plugins.triage.sourceSettings.selection.partial', 'More {units} may be available', { units })} /> : null}
      {listing.nextCursor !== null ? <Button title={text('plugins.triage.sourceSettings.selection.more', 'Load more')} variant="secondary" size="small"
        busy={listing.pending} disabled={listing.pending || busy} onPress={() => { void load(listing.nextCursor ?? undefined); }} /> : null}
    </Stack> : null}
    {Fields === undefined ? null : <Fields draft={nextDraft ?? editedDraft} control={control} busy={busy} scopeMode={mode} onChange={changeFields} />}
    <Form.Actions footnote={footnote} footnoteTone={cannotEncode ? 'danger' : 'secondary'}>
      <Button title={text('plugins.triage.sourceSettings.selection.save', 'Save selection')} variant="primary" size="small"
        busy={busy} disabled={busy || nextDraft === null} onPress={() => { if (!busy && nextDraft !== null) void onSubmit(nextDraft); }} />
      {cancel}
    </Form.Actions>
  </Stack>;
}
