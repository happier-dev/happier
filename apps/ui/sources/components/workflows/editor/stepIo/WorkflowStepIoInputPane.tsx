import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { findWorkflowBlock, findWorkflowStepFailureOwnerId } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { readWorkflowWorkspaceReferenceDescriptorV1, type WorkflowInvocationPathV1, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowValuePathV1, type WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { readWorkflowTriggerEventValueV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { SessionAuthoringFieldSelectTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringFieldSelectTrigger';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import {
  findWorkflowPinnedOutput,
  type WorkflowPinnedOutput,
} from '@/sync/domains/workflows/workflowPinnedOutputs';
import { t } from '@/text';
import { formatWorkflowProblemMessage } from '../../presentation/workflowProblemPresentation';

import {
  formatWorkflowValueOptionLabel,
  formatWorkflowValueUnavailableReason,
  listWorkflowConditionValueOptions,
  type WorkflowConditionValueOption,
  type WorkflowValueContext,
} from '../workflowConditionValueOptions';
import {
  type WorkflowEditorDraftStore,
  useWorkflowReferenceDraft,
} from '../workflowEditorDraftStore';
import { WorkflowValueReferenceEditor } from '../WorkflowStepDataEditor';
import { useWorkflowTriggerSetupNote } from '../WorkflowEventValueContext';
import { useWorkflowInputProducerProgress } from '../useWorkflowTestRunPresentation';
import { WorkflowStepIoPaneHeading, WorkflowStepIoPaneNote } from './WorkflowStepIoPane';
import {
  resolveWorkflowProducerOccurrencePath,
  resolveWorkflowStepOccurrencePath,
} from './workflowStepOccurrence';

type InputMode = 'schema' | 'values';
const ALL_INPUTS = 'all';
const producerFilterId = (blockId: string): string => `step:${blockId}`;

export function sameWorkflowCodeInputReference(left: WorkflowValueReference, right: WorkflowValueReference): boolean {
  if (left.kind === 'input' && right.kind === 'input' && !left.path?.length && !right.path?.length) {
    return left.name === right.name;
  }
  return sameStrictJsonValue(left, right);
}

function readLoopRepetitionInput(draft: WorkflowEditorDraft, blockId: string): Readonly<{
  kind: 'items' | 'count';
  reference: WorkflowValueReference;
}> | undefined {
  const loop = findWorkflowBlock(draft, blockId);
  if (loop?.kind !== 'loop') return undefined;
  const { repetition } = loop;
  if (repetition.kind === 'items') return { kind: 'items', reference: repetition.items };
  if (repetition.kind === 'count') return { kind: 'count', reference: repetition.count };
  return { kind: 'count', reference: typeof repetition.maxIterations === 'number'
    ? { kind: 'literal', value: repetition.maxIterations }
    : repetition.maxIterations };
}

/**
 * Resolve an input value for the inspected occurrence: explicit device pins override upstream
 * producer results for testing; otherwise captured Run inputs and Event fields, workspace,
 * loop item/iteration, and lazily hydrated producer outputs supply the real observed values.
 */
function readInputValue(params: Readonly<{
  draft: WorkflowEditorDraft;
  reference: WorkflowValueReference;
  consumerOccurrencePath: WorkflowInvocationPathV1;
  pins: readonly WorkflowPinnedOutput[];
  readProducerProgress: (path: WorkflowInvocationPathV1) => WorkflowProgressEnvelopeV1 | undefined;
  runDetail: WorkflowRunGetResultV1 | null;
}>): JsonValue | undefined {
  const { draft, reference, consumerOccurrencePath, pins, readProducerProgress, runDetail } = params;
  switch (reference.kind) {
    case 'literal':
      return reference.value;
    case 'trigger_event':
      return readWorkflowTriggerEventValueV1(runDetail?.triggerEventValues, reference);
    case 'input': {
      const value = runDetail?.acceptedContext.inputs[reference.name];
      if (value === undefined) return undefined;
      return reference.path && reference.path.length > 0
        ? readWorkflowValuePathV1(value, reference.path)
        : value;
    }
    case 'result': {
      const { scope } = reference.producer;
      const selectedItemIndex = scope.kind === 'item' ? readInputValue({ ...params, reference: scope.index }) : undefined;
      const producerPath = resolveWorkflowProducerOccurrencePath(
        draft,
        reference.producer,
        consumerOccurrencePath,
        selectedItemIndex,
      );
      if (producerPath === null) return undefined;
      const pin = findWorkflowPinnedOutput(pins, producerPath);
      const base = pin !== null ? pin.output : readProducerProgress(producerPath)?.result;
      if (base === undefined) return undefined;
      return reference.path.length > 0 ? readWorkflowValuePathV1(base, reference.path) : base;
    }
    case 'item':
    case 'iteration': {
      const { scope } = consumerOccurrencePath;
      for (let index = scope.length - 1; index >= 0; index--) {
        const marker = scope[index];
        if (marker?.kind !== 'iteration') continue;
        let repetition = reference.kind === 'item' ? readLoopRepetitionInput(draft, marker.blockId) : undefined;
        // A count or evaluator loop keeps the item from the nearest enclosing For each.
        if (reference.kind === 'item' && repetition?.kind !== 'items') continue;
        if (reference.field === 'index') return marker.index;
        if (reference.field === 'position') return marker.index + 1;
        if (reference.field === 'stopReason') return null;
        repetition ??= readLoopRepetitionInput(draft, marker.blockId);
        if (!repetition) return undefined;
        const input = readInputValue({
          ...params,
          reference: repetition.reference,
          consumerOccurrencePath: { blockId: marker.blockId, scope: scope.slice(0, index) },
        });
        if (repetition.kind === 'count') return typeof input === 'number' ? input : undefined;
        if (!Array.isArray(input)) return undefined;
        if (reference.field !== 'value') return input.length;
        const value = input[marker.index];
        if (value === undefined) return undefined;
        return reference.path && reference.path.length > 0 ? readWorkflowValuePathV1(value, reference.path) : value;
      }
      return undefined;
    }
    case 'workspace': {
      const producerPath = resolveWorkflowProducerOccurrencePath(draft, reference.producer, consumerOccurrencePath);
      if (producerPath === null) return undefined;
      const descriptor = readWorkflowWorkspaceReferenceDescriptorV1(readProducerProgress(producerPath));
      return descriptor?.[reference.field];
    }
    case 'step_failure': {
      const blockId = findWorkflowStepFailureOwnerId(draft, consumerOccurrencePath.blockId);
      const failedPath = blockId === undefined ? null
        : resolveWorkflowProducerOccurrencePath(draft, { blockId, scope: { kind: 'current' } }, consumerOccurrencePath);
      const reason = failedPath === null ? undefined : readProducerProgress(failedPath)?.reason;
      if (reason === undefined) return undefined;
      const cause = reason.failureCause ?? { errorCode: reason.code };
      return reference.field === 'cause' ? cause : cause.errorCode ?? reason.code;
    }
    default:
      return undefined;
  }
}

function formatValue(value: JsonValue | undefined, selectedRun = false): string {
  if (value === undefined) return selectedRun ? t('workflows.run.stepIo.notRecordedInRun') : t('workflows.run.stepIo.noRunValue');
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * The Step I/O Input pane (Plan D `OD-D3`): what this block can read, from the one value owner that scopes it
 * (earlier results, the trigger's payload, inputs, the item and round), never a value that runs later or on another
 * lane. Search and a step filter narrow it; each source group folds; `Schema | Values` switches what a row says beside
 * its name: its type, or the value this device has pinned for it. Pressing a row on a prompt step inserts it as a
 * typed reference through the same binding the '@' list uses. On a Code step it toggles that input.
 */
export function WorkflowStepIoInputPane(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    blockId: string;
    valueContext?: WorkflowValueContext;
    pins: readonly WorkflowPinnedOutput[];
    runId?: string | null;
    runDefinition?: WorkflowDefinitionV1 | null;
    runDetail?: WorkflowRunGetResultV1 | null;
    runHistory?: WorkflowRunInvocationHistoryRead;
    runLifetime?: ServerAccountScopeLifetime | null;
    occurrencePath?: WorkflowInvocationPathV1;
    /** An editable block's input action. */
    onInsert?: (option: WorkflowConditionValueOption) => void;
    onEditCodeInput?: (index: number, reference?: WorkflowValueReference) => void;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const { testIDPrefix } = props;
  const draft = useWorkflowReferenceDraft(props.draftStore);
  const block = findWorkflowBlock(draft, props.blockId);
  const codeInputs = block?.kind === 'code' ? block.input : undefined;
  const [mode, setMode] = React.useState<InputMode>('schema');
  const selectedRun = props.runId != null;
  const recordedDraft = React.useMemo(() => !selectedRun || props.runDefinition == null ? null
    : buildWorkflowEditorDraftFromDefinition({ draftId: draft.draftId, name: draft.name, definition: props.runDefinition }),
    [selectedRun, props.runDefinition, draft.draftId, draft.name]);
  const valuesDraft = selectedRun ? recordedDraft : draft;
  const consumerOccurrencePath = React.useMemo(
    () => props.occurrencePath ?? resolveWorkflowStepOccurrencePath(mode === 'values' ? valuesDraft ?? draft : draft, props.blockId),
    [draft, valuesDraft, mode, props.blockId, props.occurrencePath],
  );
  const draftOptions = React.useMemo(() => listWorkflowConditionValueOptions(draft, props.blockId, undefined, {
    ...props.valueContext,
    includeUnavailable: true,
  }).filter(option => !option.opensPath), [draft, props.blockId, props.valueContext]);
  const draftOptionIds = React.useMemo(() => new Set(draftOptions.flatMap(option =>
    option.unavailableReason === undefined ? [option.id] : [])), [draftOptions]);
  const optionsDraft = mode === 'values' ? valuesDraft : draft;
  const options = React.useMemo(
    () =>
      optionsDraft === draft ? draftOptions : optionsDraft === null || !findWorkflowBlock(optionsDraft, props.blockId) ? []
        : listWorkflowConditionValueOptions(optionsDraft, props.blockId, undefined, {
        ...props.valueContext,
        includeAuthoredItemResults: true,
        includeUnavailable: true,
        ...(props.runDefinition == null ? {} : { recordedTriggerEvents: {
          definition: props.runDefinition, values: props.runDetail?.triggerEventValues ?? [],
        } }),
      }).filter((option) => !option.opensPath),
    [optionsDraft, draft, draftOptions, props.blockId, props.valueContext, props.runDefinition, props.runDetail?.triggerEventValues],
  );
  const [query, setQuery] = React.useState('');
  const [filterId, setFilterId] = React.useState(ALL_INPUTS);
  const [folded, setFolded] = React.useState<ReadonlySet<string>>(
    () => new Set([t('workflows.workspace.title')]),
  );
  const [filterOpen, setFilterOpen] = React.useState(false);
  const filterAnchorRef = React.useRef<React.ComponentRef<typeof View> | null>(
    null,
  );
  const triggerSetupNote = useWorkflowTriggerSetupNote();
  const groups = React.useMemo(
    () => [...new Set(options.map((option) => option.group))],
    [options],
  );
  const filters = React.useMemo(() => {
    const producers = new Map<string, Readonly<{ title: string; id: string; testIdSuffix: string }>>();
    for (const option of options) {
      if (option.reference.kind !== 'result' || option.unavailableReason !== undefined) continue;
      const { blockId, scope } = option.reference.producer;
      const id = producerFilterId(blockId);
      if (scope.kind === 'previous_iteration' && producers.has(id)) continue;
      producers.set(id, { id, title: option.category, testIdSuffix: id });
    }
    return [
      { id: ALL_INPUTS, title: t('workflows.run.stepIo.allSteps'), testIdSuffix: 'all' },
      ...groups.map((title, index) => ({ id: `group:${title}`, title, testIdSuffix: String(index) })),
      ...producers.values(),
    ];
  }, [groups, options]);
  const activeFilter = filters.find(filter => filter.id === filterId) ?? filters[0]!;
  const scopedOptions = React.useMemo(() => {
    if (activeFilter.id === ALL_INPUTS) return options;
    return options.filter(option =>
      `group:${option.group}` === activeFilter.id
      || (option.reference.kind === 'result' && option.unavailableReason === undefined
        && producerFilterId(option.reference.producer.blockId) === activeFilter.id));
  }, [activeFilter.id, options]);
  const { pins } = props;
  const runDetail = props.runDetail ?? null;
  const search = query.trim().toLocaleLowerCase();
  const searchingValues = mode === 'values' && search.length > 0;
  const visitProducerPaths = React.useCallback((readProducerProgress: (path: WorkflowInvocationPathV1) => WorkflowProgressEnvelopeV1 | undefined) => {
    if (mode !== 'values' || valuesDraft === null) return;
    for (const { group: title, reference, unavailableReason } of scopedOptions) {
      if (unavailableReason !== undefined) continue;
      // Values search can match the body of a row in a folded group.
      if (!searchingValues && folded.has(title)) continue;
      // Use the same occurrence and pin rules when requesting and displaying a value.
      readInputValue({
        draft: valuesDraft, reference, consumerOccurrencePath, pins, readProducerProgress, runDetail,
      });
    }
  }, [consumerOccurrencePath, folded, mode, pins, runDetail, scopedOptions, searchingValues, valuesDraft]);
  const producerProgress = useWorkflowInputProducerProgress({
    enabled: mode === 'values',
    runId: props.runId ?? null,
    definition: props.runDefinition ?? null,
    history: props.runHistory,
    lifetime: props.runLifetime,
    visitProducerPaths,
  });
  const readValue = (reference: WorkflowValueReference) => valuesDraft === null ? undefined : readInputValue({
    draft: valuesDraft, reference, consumerOccurrencePath, pins, runDetail,
    readProducerProgress: path => producerProgress.get(JSON.stringify(path)),
  });
  const matchingValues = searchingValues ? new Map<string, string>() : null;
  const visible = scopedOptions.filter(option => {
    if (search.length === 0 || `${formatWorkflowValueOptionLabel(option)} ${option.category}`
      .toLocaleLowerCase().includes(search)) return true;
    if (matchingValues === null || option.unavailableReason !== undefined) return false;
    const value = readValue(option.reference);
    if (value === undefined) return false;
    const detail = formatValue(value, selectedRun);
    if (!detail.toLocaleLowerCase().includes(search)) return false;
    matchingValues.set(option.id, detail);
    return true;
  });

  // A payloadless trigger leading the workflow gives the first step nothing: the pane is its heading and one note.
  if (!selectedRun && draftOptions.length === 0 && !codeInputs?.length) {
    return (
      <WorkflowStepIoPaneNote
        testID={`${testIDPrefix}-input-empty`}
        title={t('workflows.run.stepIo.input')}
        note={triggerSetupNote ?? (props.valueContext?.triggerEvents !== undefined && props.valueContext.triggerEvents.length > 0
          ? t('workflows.run.stepIo.triggerNoPayload')
          : t('workflows.run.stepIo.noValues'))}
      />
    );
  }

  return (
    <View style={styles.root} testID={`${testIDPrefix}-input`}>
      <WorkflowStepIoPaneHeading
        title={t('workflows.run.stepIo.input')}
        action={
          <SegmentedTabBar<InputMode>
            compact
            segmentSizing="content"
            tabs={[
              { id: 'schema', label: t('workflows.run.stepIo.schema') },
              { id: 'values', label: t('workflows.run.stepIo.values') },
            ]}
            activeTabId={mode}
            onSelectTab={setMode}
            accessibilityLabel={t('workflows.run.stepIo.input')}
            testIDPrefix={`${testIDPrefix}-input-mode`}
          />
        }
      />
      {triggerSetupNote === undefined ? null : <WorkflowStepIoPaneNote note={triggerSetupNote} />}
      {mode === 'schema' && props.onEditCodeInput !== undefined && codeInputs?.map((reference, index) => {
        const label = codeInputs.length === 1 ? 'input' : `input[${index}]`;
        return <View key={index}>
          <Text style={styles.noteText}>{label}</Text>
          <WorkflowValueReferenceEditor reference={reference} index={index} label={label}
            draft={draft} stepId={props.blockId} testIDPrefix={`${testIDPrefix}-code`}
            onChange={value => props.onEditCodeInput?.(index, value)}
            onRemove={() => props.onEditCodeInput?.(index)} />
        </View>;
      })}
      <View style={styles.tools}>
        <CompactSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('workflows.run.stepIo.search')}
          testID={`${testIDPrefix}-input-search`}
        />
        {filters.length > 2 ? (
          <View style={styles.filter}>
            <DropdownMenu
              testID={`${testIDPrefix}-input-filter`}
              open={filterOpen}
              onOpenChange={setFilterOpen}
              selectedId={activeFilter.id}
              matchTriggerWidth={false}
              items={filters.map(({ id, title, testIdSuffix }) => ({
                id,
                title,
                checked: id === activeFilter.id,
                testID: `${testIDPrefix}-input-filter-${testIdSuffix}`,
              }))}
              trigger={({ toggle }) => (
                <SessionAuthoringFieldSelectTrigger
                  anchorRef={filterAnchorRef}
                  title={t('workflows.run.stepIo.allSteps')}
                  label={activeFilter.title}
                  open={filterOpen}
                  onPress={toggle}
                  testID={`${testIDPrefix}-input-filter-trigger`}
                />
              )}
              onSelect={(id) => {
                setFilterOpen(false);
                setFilterId(id);
              }}
            />
          </View>
        ) : null}
      </View>
      {mode === 'values' && selectedRun && recordedDraft === null ? (
        props.runHistory && props.runHistory.failure !== null ? (
          <SurfaceStateCard kind="error" size="line" title={formatWorkflowProblemMessage(props.runHistory.failure)}
            action={{ label: t('common.retry'), onPress: props.runHistory.retry }} />
        ) : <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />
      ) : visible.length === 0 ? (
        <View style={styles.note}>
          <Text style={styles.noteText}>
            {mode === 'values' && selectedRun && options.length === 0
              ? t('workflows.run.stepIo.notRecordedInRun')
              : t('workflows.run.stepIo.noMatch')}
          </Text>
        </View>
      ) : (
        groups.map((title) => {
          const rows = visible.filter((option) => option.group === title);
          if (rows.length === 0) return null;
          const isFolded = folded.has(title);
          const index = groups.indexOf(title);
          return (
            <ItemGroup
              key={title}
              title={title}
              action={
                <IconButton
                  iconName={isFolded ? 'caret-right' : 'caret-down'}
                  variant="plain"
                  accessibilityLabel={title}
                  expanded={!isFolded}
                  onPress={() =>
                    setFolded((current) => {
                      const next = new Set(current);
                      if (next.has(title)) next.delete(title);
                      else next.add(title);
                      return next;
                    })
                  }
                  testID={`${testIDPrefix}-input-group-${index}-toggle`}
                />
              }
            >
              {isFolded
                ? null
                : rows.map((option) => {
                    const label = formatWorkflowValueOptionLabel(option);
                    if (option.unavailableReason !== undefined) {
                      return <Item
                        key={option.id}
                        title={label}
                        subtitle={formatWorkflowValueUnavailableReason(option.unavailableReason)}
                        density="compact"
                        disabled
                        showChevron={false}
                        testID={`${testIDPrefix}-input-option-${option.id}`}
                      />;
                    }
                    const value = mode === 'values' ? readValue(option.reference) : undefined;
                    const valueDetail = mode === 'schema'
                      ? (option.typeLabel ?? undefined)
                      : (matchingValues?.get(option.id) ?? formatValue(value, selectedRun));
                    const detail = option.mayNotHaveRun === true && (mode === 'schema' || value === undefined)
                      ? [valueDetail, t('workflows.run.stepIo.mightNotHaveRun')].filter(Boolean).join(' · ')
                      : valueDetail;
                    const selected = codeInputs?.some(reference => sameWorkflowCodeInputReference(reference, option.reference));
                    const insert = selected === true || (mode === 'values' && !draftOptionIds.has(option.id))
                      ? undefined : props.onInsert;
                    return (
                      <Item
                        key={option.id}
                        title={label}
                        {...(detail === undefined ? {} : { detail })}
                        density="compact"
                        showChevron={false}
                        {...(selected === undefined ? {} : { selected })}
                        {...(insert === undefined ? {} : { onPress: () => insert(option) })}
                        {...(insert !== undefined
                          ? { accessibilityHint: t('workflows.run.stepIo.insertValue', { label }) }
                          : {})}
                        testID={`${testIDPrefix}-input-option-${option.id}`}
                      />
                    );
                  })}
            </ItemGroup>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { gap: theme.space.s8, paddingBottom: theme.space.s16 },
  tools: {
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingBottom: theme.space.s4,
  },
  filter: { minWidth: 0 },
  note: {
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s12,
  },
  noteText: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
}));
