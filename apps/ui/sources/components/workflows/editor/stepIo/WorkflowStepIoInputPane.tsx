import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';

import { SessionAuthoringFieldSelectTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringFieldSelectTrigger';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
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
import { resolveWorkflowStepOccurrencePath } from './workflowStepOccurrence';

type InputMode = 'schema' | 'values';
const ALL_GROUPS = 'all';

const readDraft = (draft: WorkflowEditorDraft) => draft;

/** A pinned producer's value at the reference's path; nothing when no pin stands for it on this device. */
function readPinnedValue(
  draft: WorkflowEditorDraft,
  reference: WorkflowValueReference,
  pins: readonly WorkflowPinnedOutput[],
): JsonValue | undefined {
  if (reference.kind !== 'result') return undefined;
  const pin = findWorkflowPinnedOutput(
    pins,
    resolveWorkflowStepOccurrencePath(draft, reference.producer.blockId),
  );
  let value: JsonValue | undefined = pin?.output;
  for (const key of reference.path) {
    if (value === null || value === undefined || typeof value !== 'object')
      return undefined;
    // A field of an object or an item of a list, by the path's own key.
    value = Object.entries(value).find(([name]) => name === String(key))?.[1];
  }
  return value;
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
    /** A prompt step's insertion; absent where the block has no prompt or the document is read-only. */
    onInsert?: (option: WorkflowConditionValueOption) => void;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const { testIDPrefix } = props;
  const draft = useWorkflowEditorSelector(props.draftStore, readDraft);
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

  // A payloadless trigger leading the workflow gives the first step nothing: the pane is one narrow note.
  if (options.length === 0) {
    return (
      <View style={styles.note} testID={`${testIDPrefix}-input-empty`}>
        <Text style={styles.noteText}>
          {props.valueContext?.triggerEvents !== undefined &&
          props.valueContext.triggerEvents.length > 0
            ? t('workflows.run.stepIo.triggerNoPayload')
            : t('workflows.run.stepIo.noValues')}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.root} testID={`${testIDPrefix}-input`}>
      <View style={styles.tools}>
        <CompactSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('workflows.run.stepIo.search')}
          testID={`${testIDPrefix}-input-search`}
        />
        <View style={styles.toolRow}>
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
          <SegmentedTabBar<InputMode>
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
                            readPinnedValue(
                              draft,
                              option.reference,
                              props.pins,
                            ),
                          );
                    const insert = props.onInsert;
                    return (
                      <Item
                        key={option.id}
                        title={option.title}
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
  root: { gap: theme.space.s8 },
  tools: {
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s12,
  },
  toolRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  filter: { flex: 1, minWidth: 0 },
  note: {
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s12,
  },
  noteText: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
}));
