import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowValuePathV1, type WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { SessionAuthoringFieldSelectTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringFieldSelectTrigger';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
  findWorkflowPinnedOutput,
  type WorkflowPinnedOutput,
} from '@/sync/domains/workflows/workflowPinnedOutputs';
import { t } from '@/text';

import {
  formatWorkflowValueOptionLabel,
  listWorkflowConditionValueOptions,
  type WorkflowConditionValueOption,
  type WorkflowValueContext,
} from '../workflowConditionValueOptions';
import {
  type WorkflowEditorDraftStore,
  useWorkflowEditorSelector,
} from '../workflowEditorDraftStore';
import { useWorkflowInputProducerOutputs } from '../useWorkflowTestRunPresentation';
import {
  resolveWorkflowProducerOccurrencePath,
  resolveWorkflowStepOccurrencePath,
} from './workflowStepOccurrence';

type InputMode = 'schema' | 'values';
const ALL_GROUPS = 'all';

const readDraft = (draft: WorkflowEditorDraft) => draft;

/**
 * Resolve an input value for the inspected occurrence: explicit device pins override upstream
 * producer results for testing; otherwise captured Run inputs, workspace, loop item/iteration,
 * and lazily hydrated Run producer outputs supply the real observed values.
 */
function readInputValue(params: Readonly<{
  draft: WorkflowEditorDraft;
  reference: WorkflowValueReference;
  consumerOccurrencePath: WorkflowInvocationPathV1;
  pins: readonly WorkflowPinnedOutput[];
  producerOutputs: ReadonlyMap<string, JsonValue>;
  runDetail: WorkflowRunGetResultV1 | null;
}>): JsonValue | undefined {
  const { draft, reference, consumerOccurrencePath, pins, producerOutputs, runDetail } = params;
  switch (reference.kind) {
    case 'literal':
      return reference.value;
    case 'input': {
      const value = runDetail?.acceptedContext.inputs[reference.name];
      if (value === undefined) return undefined;
      return reference.path && reference.path.length > 0
        ? readWorkflowValuePathV1(value, reference.path)
        : value;
    }
    case 'result': {
      const producerPath = resolveWorkflowProducerOccurrencePath(
        draft,
        reference.producer.blockId,
        consumerOccurrencePath,
      );
      const pin = findWorkflowPinnedOutput(pins, producerPath);
      const base = pin !== null ? pin.output : producerOutputs.get(JSON.stringify(producerPath));
      if (base === undefined) return undefined;
      return reference.path.length > 0 ? readWorkflowValuePathV1(base, reference.path) : base;
    }
    case 'item': {
      const marker = [...consumerOccurrencePath.scope]
        .reverse()
        .find((entry): entry is Extract<typeof entry, { kind: 'iteration' }> => entry.kind === 'iteration');
      if (!marker) return undefined;
      const loop = findWorkflowBlock(draft, marker.blockId);
      const items = loop?.kind === 'loop' && loop.repetition.kind === 'items'
        ? readInputValue({ ...params, reference: loop.repetition.items })
        : undefined;
      if (reference.field === 'index') return marker.index;
      if (reference.field === 'position') return marker.index + 1;
      if (reference.field === 'count') return Array.isArray(items) ? items.length : undefined;
      if (!Array.isArray(items) || marker.index < 0 || marker.index >= items.length) return undefined;
      const itemValue = items[marker.index];
      if (itemValue === undefined) return undefined;
      return reference.path && reference.path.length > 0
        ? readWorkflowValuePathV1(itemValue, reference.path)
        : itemValue;
    }
    case 'iteration': {
      const marker = [...consumerOccurrencePath.scope]
        .reverse()
        .find((entry): entry is Extract<typeof entry, { kind: 'iteration' }> => entry.kind === 'iteration');
      if (!marker) return undefined;
      if (reference.field === 'index') return marker.index;
      if (reference.field === 'position') return marker.index + 1;
      if (reference.field === 'stopReason') return null;
      const loop = findWorkflowBlock(draft, marker.blockId);
      if (loop?.kind === 'loop' && loop.repetition.kind === 'items') {
        const items = readInputValue({ ...params, reference: loop.repetition.items });
        return Array.isArray(items) ? items.length : undefined;
      }
      if (loop?.kind === 'loop' && loop.repetition.kind === 'count') {
        const count = readInputValue({ ...params, reference: loop.repetition.count });
        return typeof count === 'number' ? count : undefined;
      }
      return undefined;
    }
    case 'workspace': {
      const project = runDetail?.acceptedContext.workspaceTarget.project;
      if (!project) return undefined;
      if (reference.field === 'directory') return project.directory;
      if (reference.field === 'checkoutRootPath') return project.checkoutRootPath;
      if (reference.field === 'machineId') return project.machineId;
      return undefined;
    }
    default:
      return undefined;
  }
}

function formatValue(value: JsonValue | undefined): string {
  if (value === undefined) return t('workflows.run.stepIo.noRunValue');
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * The Step I/O Input pane (Plan D `OD-D3`): what this block can read, from the one value owner that scopes it
 * (earlier results, the trigger's payload, inputs, the item and round), never a value that runs later or on another
 * lane. Search and a step filter narrow it; each source group folds; `Schema | Values` switches what a row says beside
 * its name: its type, or the value this device has pinned for it. Pressing a row on a prompt step inserts it as a
 * typed reference through the same binding the '@' list uses.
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
    /** A prompt step's insertion; absent where the block has no prompt or the document is read-only. */
    onInsert?: (option: WorkflowConditionValueOption) => void;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const { testIDPrefix } = props;
  const draft = useWorkflowEditorSelector(props.draftStore, readDraft);
  const consumerOccurrencePath = React.useMemo(
    () => props.occurrencePath ?? resolveWorkflowStepOccurrencePath(draft, props.blockId),
    [draft, props.blockId, props.occurrencePath],
  );
  const options = React.useMemo(
    () =>
      listWorkflowConditionValueOptions(draft, props.blockId, undefined, {
        ...props.valueContext,
      }).filter((option) => !option.opensPath),
    [draft, props.blockId, props.valueContext],
  );
  const [query, setQuery] = React.useState('');
  const [group, setGroup] = React.useState<string>(ALL_GROUPS);
  const [mode, setMode] = React.useState<InputMode>('schema');
  const producerPaths = React.useMemo(() => {
    const seen = new Set<string>();
    const paths: WorkflowInvocationPathV1[] = [];
    const addProducer = (producerBlockId: string) => {
      const path = resolveWorkflowProducerOccurrencePath(draft, producerBlockId, consumerOccurrencePath);
      const key = JSON.stringify(path);
      if (seen.has(key)) return;
      seen.add(key);
      paths.push(path);
    };
    for (const option of options) {
      if (option.reference.kind === 'result') {
        addProducer(option.reference.producer.blockId);
      }
    }
    for (const entry of consumerOccurrencePath.scope) {
      if (entry.kind !== 'iteration') continue;
      const loop = findWorkflowBlock(draft, entry.blockId);
      if (loop?.kind === 'loop' && loop.repetition.kind === 'items' && loop.repetition.items.kind === 'result') {
        addProducer(loop.repetition.items.producer.blockId);
      }
    }
    return paths;
  }, [consumerOccurrencePath, draft, options]);
  const producerOutputs = useWorkflowInputProducerOutputs({
    enabled: mode === 'values',
    runId: props.runId ?? null,
    definition: props.runDefinition ?? null,
    history: props.runHistory,
    lifetime: props.runLifetime,
    producerPaths,
  });
  const [folded, setFolded] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [filterOpen, setFilterOpen] = React.useState(false);
  const filterAnchorRef = React.useRef<React.ComponentRef<typeof View> | null>(
    null,
  );
  const groups = React.useMemo(
    () => [...new Set(options.map((option) => option.group))],
    [options],
  );
  const activeGroup =
    group === ALL_GROUPS || groups.includes(group) ? group : ALL_GROUPS;
  const search = query.trim().toLocaleLowerCase();
  const visible = options.filter(
    (option) =>
      (activeGroup === ALL_GROUPS || option.group === activeGroup) &&
      (search.length === 0 ||
        `${formatWorkflowValueOptionLabel(option)} ${option.category}`
          .toLocaleLowerCase()
          .includes(search)),
  );

  // A payloadless trigger leading the workflow gives the first step nothing: the pane is its heading and one note.
  if (options.length === 0) {
    return (
      <View style={styles.root} testID={`${testIDPrefix}-input-empty`}>
        <View style={styles.headerRow}>
          <Text style={styles.headerTitle} numberOfLines={1}>{t('workflows.run.stepIo.input')}</Text>
        </View>
        <View style={styles.note}>
          <Text style={styles.noteText}>
            {props.valueContext?.triggerEvents !== undefined &&
            props.valueContext.triggerEvents.length > 0
              ? t('workflows.run.stepIo.triggerNoPayload')
              : t('workflows.run.stepIo.noValues')}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root} testID={`${testIDPrefix}-input`}>
      <View style={styles.headerRow}>
        <Text style={styles.headerTitle} numberOfLines={1}>{t('workflows.run.stepIo.input')}</Text>
        <View style={styles.headerToggle}>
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
            testID={`${testIDPrefix}-input-mode`}
            testIDPrefix={`${testIDPrefix}-input-mode`}
          />
        </View>
      </View>
      <View style={styles.tools}>
        <CompactSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('workflows.run.stepIo.search')}
          testID={`${testIDPrefix}-input-search`}
        />
        {groups.length > 1 ? (
          <View style={styles.filter}>
            <DropdownMenu
              testID={`${testIDPrefix}-input-filter`}
              open={filterOpen}
              onOpenChange={setFilterOpen}
              selectedId={activeGroup}
              matchTriggerWidth={false}
              items={[ALL_GROUPS, ...groups].map((id) => ({
                id,
                title:
                  id === ALL_GROUPS ? t('workflows.run.stepIo.allSteps') : id,
                checked: id === activeGroup,
                testID: `${testIDPrefix}-input-filter-${id === ALL_GROUPS ? 'all' : groups.indexOf(id)}`,
              }))}
              trigger={({ toggle }) => (
                <SessionAuthoringFieldSelectTrigger
                  anchorRef={filterAnchorRef}
                  title={t('workflows.run.stepIo.allSteps')}
                  label={
                    activeGroup === ALL_GROUPS
                      ? t('workflows.run.stepIo.allSteps')
                      : activeGroup
                  }
                  open={filterOpen}
                  onPress={toggle}
                  testID={`${testIDPrefix}-input-filter-trigger`}
                />
              )}
              onSelect={(id) => {
                setFilterOpen(false);
                setGroup(id);
              }}
            />
          </View>
        ) : null}
      </View>
      {visible.length === 0 ? (
        <View style={styles.note}>
          <Text style={styles.noteText}>
            {t('workflows.run.stepIo.noMatch')}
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
                    const detail =
                      mode === 'schema'
                        ? (option.typeLabel ?? undefined)
                        : formatValue(
                            readInputValue({
                              draft,
                              reference: option.reference,
                              consumerOccurrencePath,
                              pins: props.pins,
                              producerOutputs,
                              runDetail: props.runDetail ?? null,
                            }),
                          );
                    const insert = props.onInsert;
                    return (
                      <Item
                        key={option.id}
                        title={label}
                        {...(detail === undefined ? {} : { detail })}
                        density="compact"
                        showChevron={false}
                        {...(insert === undefined
                          ? {}
                          : {
                              onPress: () => insert(option),
                              accessibilityHint: t(
                                'workflows.run.stepIo.insertValue',
                                { label },
                              ),
                            })}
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
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s16,
    paddingBottom: theme.space.s4,
  },
  headerTitle: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
  headerToggle: {
    flexShrink: 0,
  },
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
