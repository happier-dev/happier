import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { listWorkflowBlockOrdinalsV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import type { WorkflowInvocationPathV1, WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowPinnedOutput } from '@/sync/domains/workflows/workflowPinnedOutputs';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { t } from '@/text';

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
import { WORKFLOW_BLOCK_KIND_GLYPH } from '../../presentation/workflowBlockKindGlyph';
import { resolveWorkflowStepAgentId } from '../WorkflowBlockSummary';
import { WorkflowValueReferenceEditor } from '../WorkflowStepDataEditor';
import { useWorkflowTriggerSetupNote } from '../WorkflowEventValueContext';
import { useWorkflowInputProducerProgress } from '../useWorkflowTestRunPresentation';
import { WorkflowStepIoPaneHeading, WorkflowStepIoPaneNote, WorkflowStepIoReadFailure } from './WorkflowStepIoPane';
import {
  readWorkflowOccurrenceValue,
  resolveWorkflowStepOccurrencePath,
} from './workflowStepOccurrence';

type InputMode = 'schema' | 'values';
const ALL_INPUTS = 'all';
const producerFilterId = (blockId: string): string => `step:${blockId}`;

/** Where a value comes from: its step for a result this block can read, otherwise its group in the one value list. */
type InputSection = Readonly<{
  key: string;
  title: string;
  /** The group it belongs to, so a group filter still finds it. */
  group: string;
  blockId?: string;
  kind: WorkflowValueReference['kind'];
  unavailable: boolean;
}>;

function sectionOf(option: WorkflowConditionValueOption): InputSection {
  const source = { group: option.group, kind: option.reference.kind, unavailable: option.unavailableReason !== undefined };
  return option.reference.kind === 'result' && option.unavailableReason === undefined
    ? { key: JSON.stringify(option.reference.producer), title: option.category, ...source, blockId: option.reference.producer.blockId }
    : { key: `group:${option.group}`, title: option.group, ...source };
}

/** Nearest first (lab `inputSources`): what this round holds, then the steps from the last one back, then every other source. */
function sourceRank(source: Readonly<{ kind: WorkflowValueReference['kind']; blockId?: string }>): number {
  if (source.blockId !== undefined) return 1;
  return source.kind === 'item' || source.kind === 'iteration' ? 0 : 2;
}

/** A value's type at a glance (lab `io-*` type marks); the type's words stand on the row's right. */
function typeGlyph(option: WorkflowConditionValueOption): string {
  switch (option.facts.type) {
    case 'number': return '#';
    case 'boolean': return '\u2713';
    case 'list': return '[ ]';
    case 'unknown': return '{ }';
    default: return 'Aa';
  }
}

export function sameWorkflowCodeInputReference(left: WorkflowValueReference, right: WorkflowValueReference): boolean {
  if (left.kind === 'input' && right.kind === 'input' && !left.path?.length && !right.path?.length) {
    return left.name === right.name;
  }
  return sameStrictJsonValue(left, right);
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
    /** The compact frame has already surfaced this Run read failure. */
    runReadFailureShown?: boolean;
    runLifetime?: ServerAccountScopeLifetime | null;
    occurrencePath?: WorkflowInvocationPathV1;
    /** An editable block's input action. */
    onInsert?: (option: WorkflowConditionValueOption) => void;
    onEditCodeInput?: (index: number, reference?: WorkflowValueReference) => void;
    readInputIssues?: (draft: WorkflowEditorDraft) => Readonly<Record<string, string>>;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const { testIDPrefix } = props;
  const draft = useWorkflowReferenceDraft(props.draftStore);
  const block = findWorkflowBlock(draft, props.blockId);
  const codeInputs = block?.kind === 'code' ? block.input : undefined;
  const allowStructuredTriggerEvent = codeInputs !== undefined;
  const [mode, setMode] = React.useState<InputMode>('schema');
  const codeIssues = mode === 'schema' && props.onEditCodeInput !== undefined ? props.readInputIssues?.(draft) : undefined;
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
    allowStructuredTriggerEvent,
  }).filter(option => !option.opensPath), [allowStructuredTriggerEvent, draft, props.blockId, props.valueContext]);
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
  /** The sections the person opened or closed; the others follow `openSections`. */
  const [toggled, setToggled] = React.useState<ReadonlyMap<string, boolean>>(() => new Map());
  const triggerSetupNote = useWorkflowTriggerSetupNote();
  const groups = React.useMemo(
    () => [...new Set(options.map((option) => option.group))],
    [options],
  );
  const sections = React.useMemo(() => {
    const byKey = new Map<string, InputSection>();
    for (const option of options) {
      const section = sectionOf(option);
      if (!byKey.has(section.key)) byKey.set(section.key, section);
    }
    const all = [...byKey.values()];
    return [...all.filter((section) => sourceRank(section) === 0), ...all.filter((section) => sourceRank(section) === 1).reverse(),
      ...all.filter((section) => sourceRank(section) === 2)];
  }, [options]);
  const ordinals = React.useMemo(() => optionsDraft === null ? null
    : listWorkflowBlockOrdinalsV1(workflowDefinitionInvocationBlocksV1(optionsDraft)), [optionsDraft]);
  const filters = React.useMemo(() => {
    const producers = new Map<string, Readonly<{ title: string; id: string; testIdSuffix: string }>>();
    for (const option of options) {
      if (option.reference.kind !== 'result' || option.unavailableReason !== undefined) continue;
      const { blockId, scope } = option.reference.producer;
      const id = producerFilterId(blockId);
      if (scope.kind === 'previous_iteration' && producers.has(id)) continue;
      const ordinal = ordinals?.get(blockId);
      const title = ordinal == null || option.category.startsWith(`${ordinal} `) ? option.category : `${ordinal} ${option.category}`;
      producers.set(id, { id, title, testIdSuffix: id });
    }
    // As the sections stand (lab `io-*`): what this block cannot read is no filter.
    const sources = groups.flatMap((title, index) => {
      const source = options.find(option => option.group === title
        && option.reference.kind !== 'result' && option.unavailableReason === undefined);
      return source === undefined ? [] : [{ id: `group:${title}`, title, testIdSuffix: String(index), rank: sourceRank(source.reference) }];
    });
    return [
      { id: ALL_INPUTS, title: t('common.all'), testIdSuffix: 'all' },
      ...sources.filter(({ rank }) => rank === 0),
      ...[...producers.values()].reverse(),
      ...sources.filter(({ rank }) => rank !== 0),
    ];
  }, [groups, options, ordinals]);
  const activeFilter = filters.find(filter => filter.id === filterId) ?? filters[0]!;
  const scopedOptions = React.useMemo(() => {
    if (activeFilter.id === ALL_INPUTS) return options;
    return options.filter(option =>
      `group:${option.group}` === activeFilter.id
      || (option.reference.kind === 'result' && option.unavailableReason === undefined
        && producerFilterId(option.reference.producer.blockId) === activeFilter.id));
  }, [activeFilter.id, options]);
  // The nearest source and the workflow's inputs are open (lab `io-*`), and so is what a filter asks for; the rest
  // waits for its caret, and what this block cannot read always does.
  const openSections = React.useMemo(() => new Set(sections.filter((section, index) => toggled.get(section.key)
    ?? (!section.unavailable && (activeFilter.id !== ALL_INPUTS || index === 0 || section.kind === 'input')))
    .map(({ key }) => key)), [activeFilter.id, sections, toggled]);
  const { pins } = props;
  const runDetail = props.runDetail ?? null;
  const search = query.trim().toLocaleLowerCase();
  const searchingValues = mode === 'values' && search.length > 0;
  const visitProducerPaths = React.useCallback((readProducerProgress: (path: WorkflowInvocationPathV1) => WorkflowProgressEnvelopeV1 | undefined) => {
    if (mode !== 'values' || valuesDraft === null) return;
    for (const option of scopedOptions) {
      const { reference } = option;
      if (option.unavailableReason !== undefined) continue;
      // Values search can match the body of a row in a folded group.
      if (!searchingValues && !openSections.has(sectionOf(option).key)) continue;
      // Use the same occurrence and pin rules when requesting and displaying a value.
      readWorkflowOccurrenceValue({
        draft: valuesDraft, reference, consumerOccurrencePath, pins, readProducerProgress, inputs: runDetail?.acceptedContext.inputs, triggerEventValues: runDetail?.triggerEventValues,
      });
    }
  }, [consumerOccurrencePath, openSections, mode, pins, runDetail, scopedOptions, searchingValues, valuesDraft]);
  const producerProgress = useWorkflowInputProducerProgress({
    enabled: mode === 'values',
    runId: props.runId ?? null,
    definition: props.runDefinition ?? null,
    history: props.runHistory,
    lifetime: props.runLifetime,
    visitProducerPaths,
  });
  const readValue = (reference: WorkflowValueReference) => valuesDraft === null ? undefined : readWorkflowOccurrenceValue({
    draft: valuesDraft, reference, consumerOccurrencePath, pins, inputs: runDetail?.acceptedContext.inputs, triggerEventValues: runDetail?.triggerEventValues,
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
        note={t('workflows.run.stepIo.canRead')}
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
        return <View key={index} style={styles.codeInput}>
          <Text style={styles.noteText}>{label}</Text>
          <WorkflowValueReferenceEditor reference={reference} index={index} label={label}
            draft={draft} stepId={props.blockId} testIDPrefix={`${testIDPrefix}-code`}
            allowStructuredTriggerEvent
            onChange={value => props.onEditCodeInput?.(index, value)}
            onRemove={() => props.onEditCodeInput?.(index)} />
          {codeIssues?.[index] === undefined ? null : <Text accessibilityRole="alert" style={styles.noteText}
            testID={`${testIDPrefix}-code-${index}-issue`}>{codeIssues[index]}</Text>}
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
          <SelectionListFilterChips
            placement="wrap"
            testID={`${testIDPrefix}-input-filter`}
            filters={filters.map(({ id, title, testIdSuffix }) => ({
              id,
              label: title,
              selected: id === activeFilter.id,
              muted: id !== activeFilter.id,
              onToggle: () => {
                setFilterId(id);
                // Choosing a source shows its values, also where the person had folded it.
                setToggled((current) => new Map([...current].filter(([, open]) => open)));
              },
              testID: `${testIDPrefix}-input-filter-${testIdSuffix}`,
            }))}
          />
        ) : null}
      </View>
      {mode === 'values' && selectedRun && recordedDraft === null ? (
        props.runHistory && props.runHistory.failure !== null ? (
          props.runReadFailureShown ? null : (
            <WorkflowStepIoReadFailure failure={props.runHistory.failure} retry={props.runHistory.retry} />
          )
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
        sections.map((section, index) => {
          const rows = visible.filter((option) => sectionOf(option).key === section.key);
          if (rows.length === 0) return null;
          // A search opens the values it found; otherwise a section keeps the state it was left in.
          const isFolded = !openSections.has(section.key) && (search.length === 0 || rows[0]!.unavailableReason !== undefined);
          const ordinal = section.blockId === undefined ? undefined : ordinals?.get(section.blockId);
          return (
            <View key={section.key}>
              <InputSectionHead
                title={section.title}
                {...(ordinal == null || section.title.startsWith(`${ordinal} `) ? {} : { note: t('workflows.run.stepNumber', { ordinal: String(ordinal) }) })}
                leading={<InputSectionGlyph section={section} draft={optionsDraft} reference={rows[0]!.reference}
                  unavailable={rows[0]!.unavailableReason !== undefined} />}
                count={rows.length}
                expanded={!isFolded}
                onPress={() =>
                  setToggled((current) => new Map(current).set(section.key, isFolded))
                }
                testID={`${testIDPrefix}-input-group-${index}-toggle`}
              />
              {isFolded ? null : <View style={styles.sectionRows}><ItemGroup header="none" accessibilityLabel={section.title}>
                {rows.map((option) => {
                    const label = formatWorkflowValueOptionLabel(option);
                    // Its section already names the step a result comes from; the row's name for a screen reader keeps both.
                    const title = option.reference.kind === 'result' ? option.title : label;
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
                        title={title}
                        titleStyle={styles.valueName}
                        accessibilityLabel={label}
                        icon={<Text style={styles.typeGlyph} aria-hidden>{typeGlyph(option)}</Text>}
                        iconBoxSize={TYPE_GLYPH_WIDTH}
                        {...(detail === undefined ? {} : { detail })}
                        detailStyle={styles.valueDetail}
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
              </ItemGroup></View>}
            </View>
          );
        })
      )}
      {props.onInsert === undefined || codeInputs !== undefined || visible.length === 0 ? null : (
        <Text style={styles.insertHint}>{t('workflows.run.stepIo.insertHint')}</Text>
      )}
    </View>
  );
}

/** A source's line: fold caret, its mark, its name, then how many values it holds (lab `io-*` `.insh`). */
function InputSectionHead(props: Readonly<{
  title: string;
  note?: string;
  leading: React.ReactNode;
  count: number;
  expanded: boolean;
  onPress: () => void;
  testID: string;
}>) {
  const { theme } = useUnistyles();
  return (
    <HappierPressable
      testID={props.testID}
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.title}
      expanded={props.expanded}
      style={(state) => [
        styles.sectionHead,
        state.hovered ? styles.sectionHeadHovered : null,
        state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
        focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
      ]}
    >
      <DisclosureCaret expanded={props.expanded} density="compact" />
      {props.leading}
      <Text style={styles.sectionTitle} numberOfLines={1}>{props.title}</Text>
      {props.note === undefined ? null : <Text style={styles.sectionNote} numberOfLines={1}>{props.note}</Text>}
      <View style={styles.sectionRoom} />
      <Text style={styles.sectionCount}>{props.count}</Text>
    </HappierPressable>
  );
}

function InputSectionGlyph(props: Readonly<{
  section: InputSection;
  draft: WorkflowEditorDraft | null;
  reference: WorkflowValueReference;
  unavailable: boolean;
}>) {
  const { theme } = useUnistyles();
  const block = props.section.blockId === undefined || props.draft === null ? null : findWorkflowBlock(props.draft, props.section.blockId);
  if (block?.kind === 'step' && props.draft !== null) {
    return <AgentMarkGlyph agentId={resolveWorkflowStepAgentId(props.draft.defaults, block, undefined)}
      iconName={WORKFLOW_BLOCK_KIND_GLYPH.step} size={ICON_SIZE.sm} />;
  }
  const name = block !== null ? WORKFLOW_BLOCK_KIND_GLYPH[block.kind]
    : props.unavailable ? 'lock' : SOURCE_GLYPH[props.reference.kind] ?? 'brackets-curly';
  return <Icon name={name} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
}

/** The mark of a source that is no step; the workflow's own inputs are the braces. */
const SOURCE_GLYPH: Readonly<Partial<Record<WorkflowValueReference['kind'], IconName>>> = {
  trigger_event: 'lightning',
  step_failure: 'warning',
  item: 'repeat',
  iteration: 'repeat',
  workspace: 'folder',
};

/** The type mark's box, as wide as its widest mark. */
const TYPE_GLYPH_WIDTH = 22;

const styles = StyleSheet.create((theme) => ({
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    minHeight: 36,
    marginHorizontal: theme.space.s8,
    paddingHorizontal: theme.space.s8,
    borderRadius: 8,
  },
  sectionHeadHovered: { backgroundColor: theme.colors.surface.pressed },
  sectionTitle: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary, flexShrink: 1 },
  sectionNote: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 2 },
  sectionRoom: { flex: 1 },
  // Under the section's own mark, past its caret.
  sectionRows: { paddingStart: theme.space.s20 },
  valueDetail: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
  sectionCount: {
    ...Typography.variant('micro', 'medium'),
    ...Typography.tabular(),
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s8,
    paddingVertical: theme.space.s2,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: theme.colors.surface.pressed,
  },
  typeGlyph: {
    ...Typography.mono(),
    width: TYPE_GLYPH_WIDTH,
    fontSize: 10.5,
    lineHeight: 18,
    textAlign: 'center',
    borderRadius: 5,
    overflow: 'hidden',
    color: theme.colors.text.secondary,
    backgroundColor: theme.colors.surface.pressed,
  },
  // The value reads as something to take: its name in the outlined chip the prompt then shows it in.
  valueName: {
    ...Typography.variant('meta', 'semiBold'),
    alignSelf: 'flex-start',
    maxWidth: '100%',
    paddingHorizontal: theme.space.s8,
    paddingVertical: theme.space.s4,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: theme.colors.border.strong,
    backgroundColor: theme.colors.surface.base,
    color: theme.colors.text.primary,
  },
  root: { gap: theme.space.s8, paddingBottom: theme.space.s16 },
  codeInput: { paddingHorizontal: theme.space.s16, gap: theme.space.s4 },
  tools: {
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingBottom: theme.space.s4,
  },
  note: {
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s12,
  },
  insertHint: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    paddingHorizontal: theme.space.s20,
    paddingTop: theme.space.s8,
  },
  noteText: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
}));
