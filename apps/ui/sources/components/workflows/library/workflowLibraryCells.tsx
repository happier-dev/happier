import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  CollectionCellText,
  type CollectionAnatomy,
  type CollectionField,
} from '@happier-dev/plugin-ui';
import { countWorkflowStepsV1 } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { workflowDefinitionPreviewAgentsV1, workflowDefinitionPreviewStepsV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';

import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { WorkflowRunStateMark } from '../presentation/WorkflowLifecycleStatus';
import { describeWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import { useWorkflowRunComputerStart } from '../presentation/useWorkflowRunComputerStart';
import { useStorage, useWorkflowRun } from '@/sync/domains/state/storage';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';
import { t } from '@/text';
import { workflowRunWaitingWord } from '@/components/work/status/workflowWorkStatusFacts';

import {
  readWorkflowStartMarks,
  WorkflowMarks,
  type WorkflowMark,
} from '../presentation/WorkflowMarks';
import { WorkflowSentencePreview } from '../sentence/WorkflowSentencePreview';
import { formatNextScheduledRun, type TriggerSummarySource } from '../triggers/formatTriggerSummary';
import { resolveTriggerEventGroup } from '../triggers/triggerEventGroups';
import type { WorkflowLibraryRow } from './useWorkflowLibraryView';
import type { WorkflowLibraryRecordRowState } from './workflowLibraryCollection';
import {
  describeWorkflowLastTestStop,
  projectWorkflowRunStrip,
  WORKFLOW_RUN_STRIP_LENGTH,
  type WorkflowRunStrip,
} from './workflowRunStrip';
import { WorkflowRunStripView } from './WorkflowRunStripView';

/** The rows of "Your workflows": saved, Account, shared and plugin workflows (Built-in keeps its own section). */
export type WorkflowLibraryItem = Exclude<
  WorkflowLibraryRow,
  Readonly<{ group: 'builtin' }>
>;

/** The one state word a row says (scene 8): needs you speaks in amber; off and unavailable stay quiet; healthy says nothing. */
export type WorkflowLibraryRowState = WorkflowLibraryRecordRowState;

export function readWorkflowLibraryStateWord(state: WorkflowLibraryRowState): string | null {
  switch (state) {
    case 'needsYou': return t('workflows.destination.sections.needsYou');
    case 'running': return t('workflows.destination.sections.running');
    case 'queued': return t('workflows.runState.queued');
    case 'waiting': return workflowRunWaitingWord();
    case 'off': return t('workflows.destination.off');
    case 'unavailable': return t('common.unavailable');
    case null: return null;
  }
}

/**
 * While a Run waits to start, hide the occurrence line unless it tells the person future starts are off.
 */
export function readWorkflowLibraryLineTrigger(facts: WorkflowLibraryRowFacts): string | null {
  return facts.state === 'queued' && !facts.triggerSetOff ? null : facts.triggerLine;
}

/**
 * Everything a workflow row, table cell or card draws, read once from the row the library owner already projected
 * (definition list header, run summaries, Account trigger set). No reads: a pure reading of the row.
 */
export type WorkflowLibraryRowFacts = Readonly<{
  triggers: readonly WorkflowTriggerFact[];
  agents: readonly PluginContributionIdentityV1[];
  /** The trigger sentence ("Every day at 02:00"); null where the row has none to say (a plugin workflow). */
  triggerLine: string | null;
  triggerSetOff: boolean;
  stepCount: number | null;
  /** The authored step labels for the static Sentence view. */
  steps: readonly string[];
  lastRunAt: number | null;
  /** Null where no Run is known for the row. Account workflows report only their last Run. */
  strip: WorkflowRunStrip | null;
  /** Why a test or a suite did not pass last time; null for every other row. */
  testStop: string | null;
  state: WorkflowLibraryRowState;
  needsYouRunId: string | null;
  /** The Run behind `queued`: what its computer does says more than that it waits. */
  queuedRunId: string | null;
}>;

const EMPTY_AGENTS: readonly PluginContributionIdentityV1[] = Object.freeze([]);
const EMPTY_STEPS: readonly string[] = Object.freeze([]);
/** A trigger as the list facts carry it: the trigger owner's summary source and whether it is on. */
export type WorkflowTriggerFact = TriggerSummarySource & Readonly<{ enabled?: boolean }>;

const isAccountItem = (
  row: WorkflowLibraryItem,
): row is Extract<WorkflowLibraryItem, { accountTrigger: unknown }> =>
  'accountTrigger' in row;

function readStartedAt(startedAt: string | undefined): number | null {
  if (startedAt === undefined) return null;
  const at = Date.parse(startedAt);
  return Number.isFinite(at) ? at : null;
}

export function readWorkflowLibraryRowFacts(
  row: WorkflowLibraryItem,
): WorkflowLibraryRowFacts {
  if (isAccountItem(row)) {
    const inline = row.accountTrigger.context?.inlineDefinition;
    const lastRun = row.lastRunSummary?.lastRun ?? null;
    const lastRunNeedsYou = lastRun?.invocationAttentionRequired === true;
    return {
      triggers: row.accountTrigger.triggers,
      agents: inline ? workflowDefinitionPreviewAgentsV1(inline) : EMPTY_AGENTS,
      triggerLine: row.accountTrigger.triggers.length > 0 || (row.triggerSetOff && row.state !== 'off') ? row.triggerSummary : null,
      triggerSetOff: row.triggerSetOff,
      stepCount: inline ? countWorkflowStepsV1(inline.blocks) : null,
      steps: inline
        ? workflowDefinitionPreviewStepsV1(inline.blocks)
        : EMPTY_STEPS,
      lastRunAt: readStartedAt(lastRun?.startedAt),
      strip: lastRun === null ? null : projectWorkflowRunStrip({
        recent: [{ ...lastRun, runId: lastRun.id }],
        needsYouCount: lastRunNeedsYou ? 1 : 0,
        needsYouRunId: lastRunNeedsYou ? lastRun.id : null,
      }),
      testStop: null,
      state: row.state,
      needsYouRunId: row.reviewRequired
        ? null
        : lastRunNeedsYou
          ? (lastRun?.id ?? null)
          : null,
      queuedRunId: lastRun?.state === 'queued' ? lastRun.id : null,
    };
  }
  if (row.group === 'fromPlugins') {
    const blocks = row.plugin.definition.blocks;
    return {
      triggers: row.triggers ?? [],
      agents: workflowDefinitionPreviewAgentsV1(row.plugin.definition),
      triggerLine: null,
      triggerSetOff: false,
      stepCount: countWorkflowStepsV1(blocks),
      steps: workflowDefinitionPreviewStepsV1(blocks),
      lastRunAt: null,
      strip: null,
      testStop: null,
      state: null,
      needsYouRunId: null,
      queuedRunId: null,
    };
  }
  const { definition } = row;
  const summary = row.lastRunSummary;
  const available = definition.contentStatus === 'available';
  return {
    agents: available ? definition.previewAgents ?? EMPTY_AGENTS : EMPTY_AGENTS,
    triggers:
      definition.triggerSummaryErrorCode === undefined
        ? definition.triggers
        : [],
    triggerLine: row.triggerSummary,
    triggerSetOff: false,
    stepCount: available ? definition.stepCount : null,
    steps: available ? (definition.previewSteps ?? EMPTY_STEPS) : EMPTY_STEPS,
    lastRunAt: readStartedAt(summary?.lastRun?.startedAt),
    strip: summary === undefined ? null : projectWorkflowRunStrip(summary),
    testStop: summary === undefined ? null : describeWorkflowLastTestStop(summary.recent),
    state: row.state,
    needsYouRunId: summary?.needsYouRunId ?? null,
    queuedRunId: summary?.recent.find(run => run.state === 'queued')?.runId ?? null,
  };
}

/**
 * Lines 3 of a workflow row (scene 8 "Lines × details"): its steps and when it runs next at the start, when it last ran
 * at the end. The index's list rows and the sidebar's rows both say it from here.
 */
export function readWorkflowLineThree(
  row: WorkflowLibraryItem,
  facts: WorkflowLibraryRowFacts,
  details: Readonly<{ steps: boolean; nextRun: boolean; lastRun: boolean }>,
  nowMs: number,
): Readonly<{ start: string | null; end: string | null }> {
  const steps = details.steps && facts.stepCount !== null ? t('workflows.examples.stepCount', { count: facts.stepCount }) : null;
  const next = details.nextRun ? readWorkflowNextRunPhrase(row, facts, nowMs) : null;
  return {
    start: [steps, next].filter(Boolean).join(' · ') || null,
    end: details.lastRun ? formatLastRun(facts.lastRunAt, nowMs) : null,
  };
}

/**
 * When the Workflow runs next (scene 8 "Lines × details"): the scheduler's next time; "No next run" when it is Off (an
 * Account set can be off with its triggers on); "Runs when it happens" while an event trigger is on; "No next run" for a
 * schedule with none. Only a saved definition carries the scheduler's time, so only it can say a schedule has none.
 */
function readWorkflowNextRunPhrase(
  row: WorkflowLibraryItem,
  facts: WorkflowLibraryRowFacts,
  nowMs: number,
  surface: 'lines' | 'table' = 'lines',
): string | null {
  if (facts.triggerSetOff) return t('automations.list.noNextRun');
  const nextRunAt = isAccountItem(row) || row.group === 'fromPlugins' ? undefined : row.definition.nextRunAt;
  if (nextRunAt != null) return formatNextScheduledRun(nextRunAt, true, nowMs);
  if (surface === 'table' || facts.triggers.length === 0) return null;
  if (facts.state === 'off') return t('automations.list.noNextRun');
  if (facts.triggers.some((trigger) => trigger.kind !== 'schedule' && trigger.enabled !== false)) {
    return t('workflows.destination.runsWhenItHappens');
  }
  return nextRunAt === null ? t('automations.list.noNextRun') : null;
}

/**
 * The details a workflow row can draw (scene 8 View menu, "Row details"; the table names the same set "Columns"),
 * each with its default: the marks, the trigger and the run strip show, the rest are opt-in (Next run, owner 11-19).
 */
export const WORKFLOW_ROW_DETAILS = Object.freeze([
  { id: 'icons', defaultOn: true, card: true },
  { id: 'trigger', defaultOn: true },
  { id: 'steps', defaultOn: false },
  { id: 'lastRun', defaultOn: false },
  { id: 'nextRun', defaultOn: false },
  { id: 'recentRuns', defaultOn: true, card: true },
] as const);
export type WorkflowRowDetailId = (typeof WORKFLOW_ROW_DETAILS)[number]['id'];
export type WorkflowRowDetails = Readonly<Record<WorkflowRowDetailId, boolean>>;

/** The row details as the person set them in the one display owner, defaults filled. */
export function resolveWorkflowRowDetails(stored: Readonly<Record<string, boolean>> | undefined): WorkflowRowDetails {
  return Object.fromEntries(WORKFLOW_ROW_DETAILS.map(detail => [detail.id, stored?.[detail.id] ?? detail.defaultOn])) as WorkflowRowDetails;
}

export function workflowRowDetailTitle(id: WorkflowRowDetailId): string {
  switch (id) {
    case 'icons': return t('workflows.destination.columns.icons');
    case 'trigger': return t('workflows.destination.columns.trigger');
    case 'steps': return t('workflows.destination.columns.steps');
    case 'lastRun': return t('workflows.destination.columns.lastRun');
    case 'nextRun': return t('automations.detail.overview.nextRunTitle');
    case 'recentRuns': return t('workflows.destination.columns.recentRuns', { count: WORKFLOW_RUN_STRIP_LENGTH });
  }
}

/** One Row details choice as a View menu or phone sheet lists it: its id, its name, whether it is on. */
export type RowDetailChoice = Readonly<{ id: string; title: string; on: boolean }>;
type PluginRowDetail = Readonly<{ id: string; title: string }>;

/** A workflow row's details for every View menu and sheet: the built-ins, then the plugin details the list admits. */
export function workflowRowDetailChoices(
  stored: Readonly<Record<string, boolean>> | undefined,
  pluginDetails: readonly PluginRowDetail[],
): readonly RowDetailChoice[] {
  const resolved = resolveWorkflowRowDetails(stored);
  return [
    ...WORKFLOW_ROW_DETAILS.map(detail => ({ id: detail.id, title: workflowRowDetailTitle(detail.id), on: resolved[detail.id] })),
    ...pluginDetails.map(detail => ({ id: detail.id, title: detail.title, on: stored?.[detail.id] === true })),
  ];
}

export function workflowCardDetailChoices(
  stored: Readonly<Record<string, boolean>> | undefined,
): readonly RowDetailChoice[] {
  return WORKFLOW_ROW_DETAILS.flatMap(detail => 'card' in detail
    ? [{ id: detail.id, title: workflowRowDetailTitle(detail.id), on: stored?.[detail.id] ?? detail.defaultOn }]
    : []);
}

/**
 * The details a Run row can draw (B1 list review 2: every list kind has Lines and Row details): its subject is its
 * second line; Started by and how long it took join a third line. The table names its fields Columns instead.
 */
export const WORKFLOW_RUN_ROW_DETAILS = Object.freeze([
  { id: 'startedBy', defaultOn: false },
  { id: 'took', defaultOn: false },
] as const);
export type WorkflowRunRowDetailId = (typeof WORKFLOW_RUN_ROW_DETAILS)[number]['id'];
export type WorkflowRunRowDetails = Readonly<Record<WorkflowRunRowDetailId, boolean>>;

export function resolveWorkflowRunRowDetails(stored: Readonly<Record<string, boolean>> | undefined): WorkflowRunRowDetails {
  return Object.fromEntries(WORKFLOW_RUN_ROW_DETAILS.map(detail => [detail.id, stored?.[detail.id] ?? detail.defaultOn])) as WorkflowRunRowDetails;
}

export function workflowRunRowDetailChoices(
  stored: Readonly<Record<string, boolean>> | undefined,
  pluginDetails: readonly PluginRowDetail[],
): readonly RowDetailChoice[] {
  const resolved = resolveWorkflowRunRowDetails(stored);
  return [
    { id: 'startedBy', title: t('workflows.destination.display.startedBy'), on: resolved.startedBy },
    { id: 'took', title: t('workflows.destination.columns.took'), on: resolved.took },
    ...pluginDetails.map(detail => ({ id: detail.id, title: detail.title, on: stored?.[detail.id] === true })),
  ];
}

/**
 * The held facts a workflow list extension may read (`ui.listExtensions` `factKey`), for the page and the sidebar
 * alike, over the caller's one facts reading per row.
 */
export function workflowLibraryExtensionFacts<Row>(readFacts: (row: Row) => WorkflowLibraryRowFacts) {
  return new Map<string, (row: Row) => unknown>([
    ['stepCount', row => readFacts(row).stepCount],
    ['lastRunAt', row => readFacts(row).lastRunAt],
    ['state', row => readFacts(row).state],
  ]);
}

/** What a workflow uses, as marks: what starts it, then the Agents once the list owner carries them. */
export function readWorkflowLibraryRowMarks(
  facts: WorkflowLibraryRowFacts,
  row: WorkflowLibraryItem,
): readonly WorkflowMark[] {
  return readWorkflowStartMarks(facts.triggers, facts.agents, row.group !== 'fromPlugins' || row.triggers !== undefined);
}

/** The state word in its one place (a table's State cell, a card's top right, a phone row's line 2 lead). */
export const WorkflowLibraryStateWord = React.memo(
  function WorkflowLibraryStateWord(
    props: Readonly<{
      state: WorkflowLibraryRowState;
      needsYouRunId: string | null;
      queuedRunId?: string | null;
      /** How many lines a wait that names its computer may take. */
      lines?: number;
      onOpenRun?: (runId: string) => void;
      testID?: string;
    }>,
  ) {
    const scope = useStorage(state => state.profileScope);
    const queuedRun = useWorkflowRun(props.state === 'queued' ? props.queuedRunId : null, { scope });
    const computerStart = useWorkflowRunComputerStart(scope?.serverId, queuedRun?.summary, props.state === 'queued');
    const word = readWorkflowLibraryStateWord(props.state);
    if (word === null) return null;
    if (props.state === 'queued') {
      return <StatusPill testID={props.testID} variant="neutral" chrome="plain" label={computerStart ?? word} labelVariant="phrase" labelNumberOfLines={props.lines ?? 1}
        leading={<WorkflowRunStateMark presentation={describeWorkflowRunState('queued')} size={ICON_SIZE.xs} />} />;
    }
    if (props.state === 'needsYou') {
      const pill = (
        <StatusPill
          variant="attention"
          chrome="plain"
          label={word}
          labelVariant="phrase"
        />
      );
      const runId = props.needsYouRunId;
      if (runId === null || props.onOpenRun === undefined)
        return <View testID={props.testID}>{pill}</View>;
      const open = props.onOpenRun;
      // The run that waits is one press away: the word is its own control beside the row's press target.
      return (
        <Pressable
          testID={props.testID}
          accessibilityRole="link"
          onPress={() => open(runId)}
          style={styles.statePress}
        >
          {pill}
        </Pressable>
      );
    }
    return (
      <Text
        testID={props.testID}
        variant="meta"
        numberOfLines={1}
        style={styles.quietState}
      >
        {word}
      </Text>
    );
  },
);

function formatLastRun(at: number | null, nowMs = Date.now()): string | null {
  return at === null ? null : t('workflows.destination.lastRunStandalone', { age: formatRelativeTimeShort(at, nowMs) });
}

/**
 * The table's columns for "Your workflows" (scene 8 table). Next run is opt-in (owner 11-19).
 * Column visibility is the Columns menu's
 * (`collectionColumnPreferencesV1`); this only declares and draws.
 */
export function buildWorkflowLibraryFields(
  readFacts: (row: WorkflowLibraryItem) => WorkflowLibraryRowFacts,
  openRun: (runId: string) => void,
): readonly CollectionField<WorkflowLibraryItem>[] {
  return [
    {
      key: 'uses',
      title: t('workflows.destination.columns.uses'),
      minWidth: 76,
      maxWidth: 96,
      priority: 3,
      render: (row) => (
        <WorkflowMarks
          layout="row"
          marks={readWorkflowLibraryRowMarks(readFacts(row), row)}
        />
      ),
    },
    {
      key: 'trigger',
      title: t('workflows.destination.columns.trigger'),
      // A one-time start keeps its whole date and time, so rows with the same name stay apart.
      minWidth: 192,
      maxWidth: 320,
      priority: 6,
      render: (row) => {
        const trigger = readWorkflowLibraryLineTrigger(readFacts(row));
        return trigger === null ? null : (
          <CollectionCellText>{trigger}</CollectionCellText>
        );
      },
    },
    {
      key: 'steps',
      title: t('workflows.destination.columns.steps'),
      minWidth: 44,
      priority: 2,
      render: (row) => readFacts(row).stepCount,
    },
    {
      key: 'lastRun',
      title: t('workflows.destination.columns.lastRun'),
      minWidth: 88,
      maxWidth: 120,
      priority: 4,
      render: (row) => {
        const at = readFacts(row).lastRunAt;
        return at === null ? null : formatRelativeTimeShort(at, Date.now());
      },
    },
    {
      key: 'nextRun',
      title: t('automations.detail.overview.nextRunTitle'),
      minWidth: 112,
      priority: 0,
      defaultHidden: true,
      render: (row) => readWorkflowNextRunPhrase(row, readFacts(row), Date.now(), 'table'),
    },
    {
      key: 'recentRuns',
      title: t('workflows.destination.columns.recentRuns', {
        count: WORKFLOW_RUN_STRIP_LENGTH,
      }),
      minWidth: 76,
      priority: 5,
      render: (row) => {
        return (
          <WorkflowRunStripView
            strip={readFacts(row).strip}
            testID={`workflows-home:row:${row.key}:strip`}
          />
        );
      },
    },
    {
      key: 'state',
      title: t('workflows.destination.columns.state'),
      // A wait names its computer: two lines hold it, and it stands on one where there is room.
      minWidth: 152,
      maxWidth: 224,
      priority: 7,
      align: 'end',
      control: true,
      render: (row) => {
        const facts = readFacts(row);
        return (
          <WorkflowLibraryStateWord
            state={facts.state}
            needsYouRunId={facts.needsYouRunId}
            queuedRunId={facts.queuedRunId}
            lines={2}
            onOpenRun={openRun}
            testID={`workflows-home:row:${row.key}:${facts.state === 'needsYou' ? 'needsYou' : 'state'}`}
          />
        );
      },
    },
  ];
}

/**
 * A workflow card (scene 8 D4): the name with its state word, the static Sentence view, then the marks on the left
 * and the last run with the run strip on the right. Cards are wide only; a phone lists.
 */
export function buildWorkflowLibraryCard(
  readFacts: (row: WorkflowLibraryItem) => WorkflowLibraryRowFacts,
  openRun: (runId: string) => void,
  /** The person's Row details; the card's sentence always shows (D4), its marks and strip follow these. */
  details: WorkflowRowDetails = resolveWorkflowRowDetails(undefined),
): NonNullable<CollectionAnatomy<WorkflowLibraryItem>['card']> {
  return {
    headerRight: (row) => {
      const facts = readFacts(row);
      return (
        <WorkflowLibraryStateWord
          state={facts.state}
          needsYouRunId={facts.needsYouRunId}
          queuedRunId={facts.queuedRunId}
          onOpenRun={openRun}
          testID={`workflows-home:card:${row.key}:state`}
        />
      );
    },
    body: {
      render: (row) => {
        const facts = readFacts(row);
        const triggerLine = readWorkflowLibraryLineTrigger(facts);
        const trigger = facts.triggers[0];
        return (
          <WorkflowSentencePreview
            triggerLine={triggerLine}
            triggerGlyph={trigger && triggerLine !== null ? resolveTriggerEventGroup(trigger, triggerLine).glyph : undefined}
            steps={facts.steps}
            testID={`workflows-home:card:${row.key}:sentence`}
          />
        );
      },
    },
    facts: (row) => {
      const facts = readFacts(row);
      const lastRun = (details.recentRuns ? facts.testStop : null) ?? formatLastRun(facts.lastRunAt);
      return (
        <View style={styles.cardFoot}>
          {details.icons ? (
            <WorkflowMarks layout="row" marks={readWorkflowLibraryRowMarks(facts, row)} />
          ) : null}
          <View style={styles.cardFootSpacer} />
          {lastRun === null ? null : (
            <Text variant="meta" numberOfLines={1} style={styles.cardFootText}>
              {lastRun}
            </Text>
          )}
          {!details.recentRuns ? null : (
            <WorkflowRunStripView strip={facts.strip} />
          )}
        </View>
      );
    },
  };
}

const styles = StyleSheet.create((theme) => ({
  quietState: {
    color: theme.colors.text.tertiary,
  },
  statePress: {
    alignSelf: 'flex-end',
  },
  // The card's foot spans the card: marks at its start, "Last run …" and the strip at its end (fix 7).
  cardFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s10,
    minWidth: 0,
    alignSelf: 'stretch',
    flexGrow: 1,
    width: '100%',
  },
  cardFootSpacer: {
    flex: 1,
  },
  cardFootText: {
    color: theme.colors.text.tertiary,
    flexShrink: 1,
  },
}));
