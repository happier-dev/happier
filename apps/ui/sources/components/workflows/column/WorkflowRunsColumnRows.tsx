import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';
import { useListMultiSelectionController, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { WorkflowCollectionSelection, workflowSelectionScopeKey } from '../library/WorkflowCollectionSelection';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SelectionActionBarReserve } from '@/components/ui/selection/SelectionActionBar';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import {
  CollectionListGroupLabel,
  CollectionNavigationRow,
  CollectionRowOrder,
  CollectionSkeletonRows,
} from '@/components/ui/lists/collection/CollectionList';
import { Text } from '@/components/ui/text/Text';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { WorkflowRunStateMark } from '../presentation/WorkflowLifecycleStatus';
import { describeWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import { useWorkflowRunsStartingComputer } from '../presentation/useWorkflowRunsStartingComputer';
import { useWorkflowRunComputerStart } from '../presentation/useWorkflowRunComputerStart';
import { NearViewportWindow } from '@/components/widgets/NearViewportWindow';
import { CollectionRowSelectionScope } from '@/components/ui/lists/collection/CollectionRowSelectionScope';
import { CollectionRowSelectionWindow } from '@/components/ui/lists/collection/CollectionRowSelectionWindow';
import { usePresentedValue } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { isWorkStatusNeedsYou } from '@/components/work/status/resolveWorkStatusTone';
import { t, usePreferredLanguage } from '@/text';
import { resolveWorkflowRunRowDetails, type WorkflowRunRowDetails } from '../library/workflowLibraryCells';
import { readWorkflowRunTook } from '../library/WorkflowRunsHome';
import { WorkflowRunsReadFailure } from '../library/WorkflowRunsReadFailure';

import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import type {
  WorkflowRunCollection,
  WorkflowRunCollectionRow,
  WorkflowRunNavigationFacet,
} from '../library/useWorkflowRunCollection';

/**
 * The Runs sidebar list (scene 8 Runs): the one `workflowRun` collection grouped as its Group by says
 * (Date by default), each row the run's name over where it ran, with its time at the end. Only a run that is working,
 * needs you or failed carries a mark (review 10); settled runs stay calm.
 */
export const WorkflowRunsColumnRows = React.memo(
  function WorkflowRunsColumnRows(
    props: Readonly<{
      model: WorkflowRunCollection;
      selectedRunId: string | null;
      testIDPrefix: string;
    }>,
  ) {
    const router = useRouter();
    const language = usePreferredLanguage();
    // A hidden Runs view releases its read; it keeps showing the rows it last presented (a switch never rebuilds a list).
  const model = usePresentedValue(props.model);
    // The Run display owner's Lines and Row details (B1 list review 2), read once for every row.
    const rowDisplay = React.useMemo((): RunRowDisplay => ({ lines: model.display.lines,
        details: resolveWorkflowRunRowDetails(model.display.details), readPluginDetail: model.readPluginDetail }),
    [model.display.details, model.display.lines, model.readPluginDetail]);
    const formatTime = React.useCallback(
      (at: number) => formatWithCachedDateTimeFormatter(at, undefined, { timeStyle: 'short' }),
      [language],
    );
    const sections = React.useMemo(() => {
      const byGroup = new Map<string, WorkflowRunCollectionRow[]>();
      for (const row of model.rows) {
        if (!model.filter(row)) continue;
        const key = model.groups.groupOf(row);
        const list = byGroup.get(key);
        if (list) list.push(row);
        else byGroup.set(key, [row]);
      }
      return model.groups.axis.flatMap((group) => {
        const rows = byGroup.get(group.key);
        return rows ? [{ key: group.key, title: group.title, rows }] : [];
      });
    }, [model.filter, model.groups, model.rows]);
    const visibleKeys = React.useMemo(() => sections.flatMap(section => section.rows.map(row => row.key)), [sections]);
    const eligibleKeys = React.useMemo(() => model.runs.rows.map(row => row.id), [model.runs.rows]);
    const selection = useListMultiSelectionController({
      scopeKey: workflowSelectionScopeKey('workflowRun', model.runs.accountLifetime, model.binding.selectedSpaceId),
      visibleOrderedKeys: visibleKeys, eligibleKeys,
    });
    // The list's frame, not its scroll content, holds the bar: it floats over the list's bottom while the rows scroll.
    const framed = (rows: React.ReactNode) => <View style={styles.frame}>
      <ItemList presentation="grouped" style={styles.list}>
        {rows}
        {model.runs.status === 'failed' ? <WorkflowRunsReadFailure testID={`${props.testIDPrefix}:failed`} runs={model.runs} size="line" /> : null}
        {model.window.kind === 'partial' ? model.window.continuations.map(more => <View key={more.key} style={styles.more}>
          <RoundButton testID={`${props.testIDPrefix}:${more.key}`} size="small" display="inverted" title={more.label}
            loading={more.busy} onPress={more.load} />
        </View>) : null}
        <SelectionActionBarReserve store={selection} />
      </ItemList>
      <WorkflowCollectionSelection kind="workflowRun" store={selection} rows={model.runs.rows}
        lifetime={model.runs.accountLifetime} spaceId={model.binding.selectedSpaceId} />
    </View>;
    const starting = useWorkflowRunsStartingComputer(model.runs.serverId);
    const startingRows = starting.length === 0 ? null : (
      <>
        <CollectionListGroupLabel
          testID={`${props.testIDPrefix}:group:starting-computer`}
          title={t('workflows.destination.now.newComputerTitle')}
          count={starting.length}
          first
        />
        {starting.map((run) => (
          <CollectionNavigationRow
            key={run.runId}
            testID={`${props.testIDPrefix}:starting-computer:${run.runId}`}
            href={run.route}
            title={run.title}
            subtitle={run.line}
            status={<WorkflowRunStateMark presentation={run.mark} size={ICON_SIZE.xs} />}
            accessibilityLabel={[run.title, run.line].join(', ')}
            selected={false}
            onPress={() => router.push(run.route as never)}
          />
        ))}
      </>
    );
    if (model.rows.length === 0 && model.runs.status === 'loading')
      return framed(<CollectionSkeletonRows count={3} />);
    if (model.rows.length === 0 && model.runs.status === 'failed')
      return framed(null);
    if (sections.length === 0) {
      return framed(startingRows ?? (model.noMatchTitle !== null || model.runs.status === 'loaded' ? (
        <EmptyState
          testID={`${props.testIDPrefix}:empty`}
          layout="line"
          title={model.noMatchTitle ?? t('workflows.destination.runsEmpty')}
        />
      ) : null));
    }
    let index = 0;
    return framed(
      <CollectionRowSelectionScope store={selection}>
        {startingRows}
        {sections.map((section, sectionIndex) => (
          <React.Fragment key={section.key}>
            <CollectionListGroupLabel
              testID={`${props.testIDPrefix}:group:${section.key}`}
              title={section.title}
              count={section.rows.length}
              first={sectionIndex === 0 && startingRows === null}
            />
            {section.rows.map((row, rowIndex) => {
              const at = index++;
              const selected = props.selectedRunId === row.key;
              return (
                <CollectionRowOrder
                  key={row.key}
                  followed={rowIndex < section.rows.length - 1}
                  precedesSelected={
                    section.rows[rowIndex + 1]?.key === props.selectedRunId
                  }
                >
                  <CollectionRowSelectionWindow
                    id={row.key}
                    testID={`${props.testIDPrefix}:row-window:${row.key}`}
                    pinned={selected}
                    estimatedTop={
                      at * HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight
                    }
                    estimatedHeight={
                      HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight
                    }
                  >
                    <WorkflowRunColumnRow
                      row={row}
                      serverId={model.runs.serverId}
                      selection={selection}
                      selected={selected}
                      formatTime={formatTime}
                      display={rowDisplay}
                      testID={`${props.testIDPrefix}:row:${row.key}`}
                      router={router}
                    />
                  </CollectionRowSelectionWindow>
                </CollectionRowOrder>
              );
            })}
          </React.Fragment>
        ))}
      </CollectionRowSelectionScope>
    );
  },
);

const WorkflowRunColumnRow = React.memo(function WorkflowRunColumnRow(
  props: Readonly<{
    row: WorkflowRunCollectionRow;
    serverId: string | null | undefined;
    selection: ListMultiSelectionStore;
    selected: boolean;
    formatTime: (at: number) => string;
    display: RunRowDisplay;
    testID: string;
    router: ReturnType<typeof useRouter>;
  }>,
) {
  const { row, router } = props;
  const onOpen = React.useCallback(() => router.push(row.route as never), [router, row.route]);
  const { status } = row;
  const queued = status?.state === 'queued' ? describeWorkflowRunState('queued') : null;
  const computerStart = useWorkflowRunComputerStart(props.serverId, row.run.summary, status !== null);
  const mark = queued !== null ? (
    <WorkflowRunStateMark presentation={queued} size={ICON_SIZE.xs} testID={`${props.testID}:waiting`} />
  ) : status === null || (status.tone === 'neutral' && status.bucket !== 'working') ? null : (
    <WorkStatusRowMark testIDSuffix={`workflow-run-${row.key}`} status={status} />
  );
  // The start time ends a settled row; a working run's mark speaks instead (its live timer is on its page).
  const when =
    (queued === null && status?.bucket === 'working') || row.createdAt === undefined
      ? null
      : props.formatTime(row.createdAt);
  const multiSelection = React.useMemo(() => ({ store: props.selection, key: row.key }), [props.selection, row.key]);
  // Lines 1 is the name alone; Lines 2 adds the run's subject (and a plugin's context detail); Lines 3 adds who started
  // it and how long it took when those details are on. The sidebar row has one line under its name, so they share it.
  const { lines, details, readPluginDetail } = props.display;
  const line = lines === 1 ? null : [computerStart ?? row.quietOutcome, row.setUpBy, row.subject, readPluginDetail(row, 'context')].filter(Boolean).join(' · ') || null;
  // Lines 3 is its own line under the subject (lab "Lines × details"), as the Runs page list draws it.
  const lineThree = lines === 3 ? [
    details.startedBy ? row.startedBy : null,
    details.took ? readWorkflowRunTook(row) : null,
  ].filter(Boolean).join(' · ') || null : null;
  const pluginMark = readPluginDetail(row, 'mark');
  const outcomeIsSubtitle = lines !== 1 && (computerStart !== null || row.quietOutcome !== null);
  const stateWord = outcomeIsSubtitle ? null : computerStart ?? queued?.label ?? row.quietOutcome ?? status?.word ?? row.result;
  return (
    <CollectionNavigationRow
      multiSelection={multiSelection}
      href={row.route}
      testID={props.testID}
      title={row.title}
      {...(line ? { subtitle: line } : {})}
      status={
        mark !== null || when !== null || pluginMark !== null ? (
          <View style={styles.end}>
            {mark}
            {pluginMark === null ? null : (
              <Text variant="meta" numberOfLines={1} style={styles.when}>
                {pluginMark}
              </Text>
            )}
            {when === null ? null : (
              <Text variant="meta" numberOfLines={1} style={styles.when}>
                {when}
              </Text>
            )}
          </View>
        ) : undefined
      }
      {...(lineThree === null ? {} : { lines: [{ key: 'line-3', start: lineThree }] })}
      // The Collection row already speaks its subtitle. Include only facts outside it, such as a waiting glyph's state.
      accessibilityLabel={[row.title, lines === 1 ? row.setUpBy : null, stateWord, lineThree].filter(Boolean).join(', ')}
      selected={props.selected}
      onPress={onOpen}
    />
  );
});

type RunRowDisplay = Readonly<{
  lines: 1 | 2 | 3;
  details: WorkflowRunRowDetails;
  readPluginDetail: (row: WorkflowRunCollectionRow, slot: 'context' | 'mark') => string | null;
}>;

const styles = StyleSheet.create((theme) => ({
  more: { alignItems: 'flex-start', paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset, paddingTop: HAPPIER_COLLECTION_LIST_METRICS.groupLabelFirstPaddingTop },
  frame: { flex: 1, minHeight: 0 },
  list: { backgroundColor: 'transparent' },
  // The mark and the time share the name's one line, as the Workflows rows' end does at one line.
  end: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    flexShrink: 0,
  },
  // The end's short facts (a plugin's mark, the time) never truncate; the name gives way first.
  when: {
    color: theme.colors.text.tertiary,
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
}));

/**
 * The Runs sidebar beside the Runs table (lab `queue:A:live` navigation column): the table already lists every run, so
 * the column navigates instead of repeating it. "All runs", then one row per Workflow and one per Machine that has runs
 * (Hosts & sandboxes), each narrowing the one run binding the table reads (`selectNavigation`); one row is selected at a
 * time. A row with a run waiting on the person or working carries that run's own Work status mark; counts are runs in
 * the loaded window.
 */
export const WorkflowRunsColumnNavigation = React.memo(function WorkflowRunsColumnNavigation(props: Readonly<{
  model: WorkflowRunCollection;
  testIDPrefix: string;
}>) {
  const model = usePresentedValue(props.model);
  const { selectNavigation } = model;
  const selected = readSelectedNavigation(model.binding.filters);
  const { workflows, machines } = React.useMemo(() => ({
    workflows: groupRunsBy(model.rows, (row) => typeof row.facts.workflows === 'string'
      ? { key: row.facts.workflows, title: row.workflow.title } : null),
    machines: groupRunsBy(model.rows, (row) => row.facts.machineId ? { key: row.facts.machineId, title: null } : null),
  }), [model.rows]);
  if (model.rows.length === 0 && model.runs.status === 'loading') return <CollectionSkeletonRows count={3} />;
  if (model.rows.length === 0 && model.runs.status === 'failed') return <WorkflowRunsReadFailure testID={`${props.testIDPrefix}:failed`} runs={model.runs} size="line" />;
  const serverId = model.runs.serverId ?? null;
  return (
    <>
      <CollectionNavigationRow
        testID={`${props.testIDPrefix}:all`}
        title={t('workflows.destination.allRuns')}
        count={model.rows.length > 0 ? model.rows.length : undefined}
        selected={selected === null}
        onPress={() => selectNavigation(null)}
      />
      {workflows.length > 0 ? (
        <CollectionListGroupLabel testID={`${props.testIDPrefix}:group:workflows`} title={t('workflows.title')} count={workflows.length} />
      ) : null}
      {workflows.map((entry, index) => (
        <WorkflowRunsNavigationEntry key={entry.key} entry={entry} title={entry.title ?? ''} facet="workflows"
          index={index} last={index === workflows.length - 1} nextKey={workflows[index + 1]?.key}
          selected={selected} onSelect={selectNavigation} testIDPrefix={`${props.testIDPrefix}:workflow`} />
      ))}
      {machines.length > 0 ? (
        <CollectionListGroupLabel testID={`${props.testIDPrefix}:group:machines`} title={t('workflows.destination.hostsAndSandboxes')} count={machines.length} />
      ) : null}
      {machines.map((entry, index) => (
        <WorkflowRunsMachineNavigationEntry key={entry.key} entry={entry} serverId={serverId}
          index={workflows.length + index} last={index === machines.length - 1} nextKey={machines[index + 1]?.key}
          selected={selected} onSelect={selectNavigation} testIDPrefix={`${props.testIDPrefix}:machine`} />
      ))}
      {model.runs.status === 'failed' ? <WorkflowRunsReadFailure testID={`${props.testIDPrefix}:failed`} runs={model.runs} size="line" /> : null}
    </>
  );
});

type RunNavigationGroup = { key: string; title: string | null; count: number; mark: WorkflowRunCollectionRow | null; needsYou: boolean };
type RunNavigationSelection = Readonly<{ facet: WorkflowRunNavigationFacet; key: string }> | null;
type RunNavigationEntryProps = Readonly<{
  entry: RunNavigationGroup;
  index: number;
  last: boolean;
  nextKey: string | undefined;
  selected: RunNavigationSelection;
  onSelect: (target: RunNavigationSelection) => void;
  testIDPrefix: string;
}>;

/** One Machine's sidebar row, named by the Machine label owner (an unnamed Machine reads "Machine"). */
const WorkflowRunsMachineNavigationEntry = React.memo(function WorkflowRunsMachineNavigationEntry(
  props: RunNavigationEntryProps & Readonly<{ serverId: string | null }>,
) {
  const { serverId, ...entryProps } = props;
  const name = useServerScopedMachineLabel(serverId, props.entry.key);
  return <WorkflowRunsNavigationEntry {...entryProps} facet="machineId" title={name ?? t('workflows.destination.now.unnamedMachine')} />;
});

const WorkflowRunsNavigationEntry = React.memo(function WorkflowRunsNavigationEntry(
  props: RunNavigationEntryProps & Readonly<{ facet: WorkflowRunNavigationFacet; title: string }>,
) {
  const { entry, facet, selected } = props;
  const isSelected = selected?.facet === facet && selected.key === entry.key;
  const nextSelected = selected?.facet === facet && props.nextKey !== undefined && selected.key === props.nextKey;
  return (
    <CollectionRowOrder followed={!props.last} precedesSelected={nextSelected}>
      <NearViewportWindow id={`${facet}:${entry.key}`} testID={`${props.testIDPrefix}-window:${entry.key}`}
        pinned={isSelected}
        estimatedTop={props.index * HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight}
        estimatedHeight={HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight}>
        <CollectionNavigationRow
          testID={`${props.testIDPrefix}:${entry.key}`}
          title={props.title}
          count={entry.count}
          // The row's state already stands in its status slot: the needs-you treatment alone, no second mark.
          needsYou={entry.needsYou}
          {...(entry.mark?.status ? { status: <WorkStatusRowMark testIDSuffix={`workflow-runs-nav-${facet}-${entry.key}`} status={entry.mark.status} /> } : {})}
          selected={isSelected}
          onPress={() => props.onSelect(isSelected ? null : { facet, key: entry.key })}
        />
      </NearViewportWindow>
    </CollectionRowOrder>
  );
});

/**
 * The loaded runs grouped for one sidebar facet, sorted by title (Machines by id; their rows resolve names). A run
 * waiting on the person outranks a working one for the row's mark; settled runs never mark it.
 */
function groupRunsBy(
  rows: readonly WorkflowRunCollectionRow[],
  read: (row: WorkflowRunCollectionRow) => { key: string; title: string | null } | null,
): RunNavigationGroup[] {
  const byKey = new Map<string, RunNavigationGroup>();
  for (const row of rows) {
    const facet = read(row);
    if (facet === null) continue;
    const entry = byKey.get(facet.key) ?? { key: facet.key, title: facet.title, count: 0, mark: null, needsYou: false };
    entry.count += 1;
    const status = row.status;
    const needsYou = status !== null && isWorkStatusNeedsYou(status);
    if (needsYou && !entry.needsYou) { entry.mark = row; entry.needsYou = true; }
    else if (status?.bucket === 'working' && entry.mark === null) entry.mark = row;
    byKey.set(facet.key, entry);
  }
  return [...byKey.values()].sort((a, b) => (a.title ?? a.key).localeCompare(b.title ?? b.key));
}

/** The one sidebar row the binding narrows to, or null for all runs (or a wider toolbar selection). */
function readSelectedNavigation(filters: WorkflowRunCollection['binding']['filters']): RunNavigationSelection {
  for (const facet of ['workflows', 'machineId'] as const) {
    const selection = filters[facet];
    if (selection && selection.include.length === 1 && selection.exclude.length === 0) return { facet, key: selection.include[0]! };
  }
  return null;
}
