import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { PieceGroupInput } from '@happier-dev/plugin-ui/components';
import type { TodoReadinessV1 } from '@happier-dev/plugin-sdk/protocol';
import { readTriageTaskDueV1 } from './taskDue.js';
import type { TriageEntryLocatorV1, TriageEntryRelationsV1, TriageEntryStateV1, TriageSourceWorkflowSubjectV1, TriageTaskCapabilitiesV1,
  TriageTaskTransitionRequiredFieldV1 } from '@happier-dev/triage-protocol/v1';
import { presentTriageStatusWordV1, projectTriageDetailFieldsV1, projectTriageDetailFieldTextV1, triageTaskStatusCategoryV1 } from '@happier-dev/triage-protocol/v1';

import { sameTriageSourceIdentity } from '../../corpus/identity/components.js';
import { CORPUS_LANE } from '../../corpus/fold/lane.js';
import { createTriageListLensMatcherV1, TRIAGE_LIST_NO_FILTERS_V1, triageEntryRowKey, triageTaskCompletionMatchesWindowV1,
  type TriageListLensV1, type TriageListRowV1 } from '../../projection/listWindow.js';
import type { TriagePinnedEntryV1 } from '../marks/pinCommand.js';
import {
  indexTriagePinsByEntry,
  projectTriagePinnedRow,
  projectTriageWindowRow,
  type TriageListDisplayRowV1,
  type TriageListRowProjectionOptionsV1,
} from '../marks/pinnedRows.js';
import type { TriageEntryDisplayTextV1 } from '../window/entryDisplay.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import { describeTriageStoppedTask, readTriageEntryAgentStatusV1, readTriageJobAgentStatusV1, readRestingTriageTaskAgentStatusV1, type TriageAgentStateV1, type TriageAgentStatusV1 } from '../detail/agentState.js';
import { INTERNAL_TASK_OWNERSHIP_SCOPE_V1, INTERNAL_TASK_SOURCE_V1, isInternalTaskReferenceV1 } from '../../internalTasks/identity.js';
import { internalTaskStateV1 } from '../../internalTasks/source.js';
import { indexTriagePersonalTaskOrderV1, type InternalTaskListProjection } from '../../internalTasks/listProjection.js';
import { TRIAGE_PR_VIEW_INVENTORY_V1 } from './viewInventory.js';

/**
 * The PRs & Issues rows and their ONE grouping axis (PLAN.md r0.41): **Needs you / With an agent / In review /
 * Everything else**, decided from facts the window already carries, never from a provider id.
 *
 * The axis is handed to the Collection model as `groups`, which cuts the window's already-ordered rows into
 * groups; it is never a second ordering, so an entry never moves within its group because it changed group.
 *
 * **Pinned leads the axis.** A pin is the reader's own durable intent and has no fact to be grouped by (a pin
 * this mount never walked has no observation at all), so pinned entries are one group ahead of the four, and a
 * pinned entry is lifted out of its fact group rather than listed twice: one entry is one row, and a reader who
 * saw their pin twice would believe they had pinned it twice.
 */
export const TRIAGE_LIST_GROUPS_V1 = Object.freeze([
  'pinned',
  'needsYou',
  'withAgent',
  'inReview',
  // The Tasks lens's bands, in the order a person works them: In progress, To do, Backlog, then Done and Canceled.
  'started', 'unstarted', 'backlog', 'completed', 'canceled',
  'everythingElse',
] as const);
export type TriageListGroupIdV1 = (typeof TRIAGE_LIST_GROUPS_V1)[number];

export function triageReviewGroupAxis(text: PluginTranslate) {
  return [
    { key: 'pinned', title: text('plugins.triage.surface.section.pinned', 'Pinned') },
    { key: 'needsYou', title: text('plugins.triage.surface.group.needsYou.title', 'Needs you') },
    { key: 'withAgent', title: text('plugins.triage.surface.group.withAgent.title', 'With an agent') },
    { key: 'inReview', title: text('plugins.triage.surface.group.inReview.title', 'In review') },
    { key: 'everythingElse', title: text('plugins.triage.surface.group.everythingElse.title', 'Everything else') },
  ] as const;
}

/** The source's status, impact count or supplementary text: the table's source-neutral Signal cell. */
export type TriageListRowSignalV1 = Readonly<{
  label: string;
  tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral';
}>;

/** One Collection item: the display row, the group it is filed under, and what its peek and signal show. */
export type TriageListItemV1 = Readonly<{
  key: string;
  row: TriageListDisplayRowV1;
  group: TriageListGroupIdV1;
  /**
   * The group its facts file it in, never `pinned`: the same as `group` for an unpinned entry. A view with no Pinned
   * group (the board, owner ruling 2026-10-31) places a pinned entry here and marks the pin on the entry itself.
   */
  statusGroup: Exclude<TriageListGroupIdV1, 'pinned'>;
  /** The source's bounded summary, for the peek. */
  summary: string | null;
  signal: TriageListRowSignalV1 | null;
  /** What the entry's linked agent is doing, from its linked Sessions' live states (the Agent column). */
  agent: TriageAgentStatusV1 | null;
  /** The canonical selected connection's locator; absent for unread or unavailable entries. */
  locator?: TriageEntryLocatorV1 | null;
  /** On the Tasks lens: the task's shared status category, the source's own status word and its live relations. */
  task?: TriageListTaskFactsV1 | null;
  issueWork?: TriageListIssueWorkV1;
}>;

type OutsideWorkFacts = Pick<InternalTaskListProjection['entries'][number], 'about' | 'outsideWorkOutcome'>;
type OutsideWorkReader = (key: string) => OutsideWorkFacts | undefined;

export function readTriageIssueWorkLabelV1(outcome: OutsideWorkFacts['outsideWorkOutcome'], text: PluginTranslate): string | null {
  if (outcome === 'merged') return text('plugins.triage.stands.merged', 'Merged');
  if (outcome === 'accepted') return text('plugins.triage.stands.accepted', 'Accepted');
  return null;
}

/** Several Tasks about one outside issue stand in one row. What changes a Task waits until the person has chosen which. */
export function readTriageRowHoldsSeveralTasksV1(item: Pick<TriageListItemV1, 'row' | 'issueWork'>): boolean {
  return isInternalTaskReferenceV1(item.row.entryRef) && (item.issueWork?.tasks.length ?? 0) > 1;
}

export type TriageListIssueWorkV1 = Readonly<{
  about: NonNullable<OutsideWorkFacts['about']>;
  tasks: readonly Readonly<{ entryRef: TriageListRowV1['entryRef']; title: string; status: string | null; jobTitle?: string }>[];
  outcome?: OutsideWorkFacts['outsideWorkOutcome'];
}>;

/** A task row's status and relation facts, read from the source's live snapshot (never stored by Happier). */
export type TriageListTaskFactsV1 = Readonly<{
  category: ReturnType<typeof triageTaskStatusCategoryV1>;
  /** Keep the active write control mounted while its displayed status changes. */
  settledCategory?: TriageListTaskFactsV1['category'];
  /** The word shown on the row; null when the source names none. */
  statusLabel: string | null;
  /** When the row shows a derived status, the workflow menu still selects the stored state. */
  /** The selected connection’s edition, used to confirm a status write. */
  version?: number;
  /** The current worker’s localized Work word. */
  stoppedWord?: string;
  /** Null is source-confirmed unassigned; omission is unknown. */
  assigneeLabel?: string | null;
  /** The assignee's Account on this Home, when the source knows it: their own face stands beside the name. */
  assigneeAccountId?: string;
  /** The source says the reader is an assignee, so the owner reads as You rather than the reader's own handle. */
  assignedToViewer?: true;
  relations: TriageEntryRelationsV1 | null;
  /** A job's Tasks through every phase, when the reader sees all of them. */
  jobProgress?: Readonly<{ completed: number; total: number }>;
  readiness?: TodoReadinessV1;
  /** Source facts only; an omitted timestamp is unknown. */
  dueDate?: string;
  completedAtMs?: number;
  /** Names an offered completed transition; activation uses the existing transition role. */
  completingTransitionId?: string;
  /** The selected connection's offered workflow (the row's status menu), each with the category it moves to. */
  transitions?: readonly Readonly<{ id: string; label: string; category: TriageListTaskFactsV1['category'];
    state?: TriageEntryStateV1; requiredFields?: readonly TriageTaskTransitionRequiredFieldV1[] }>[];
}>;

/** A retained blocker's short name; an entry outside the displayed lens stays unnamed. */
export function readTriageTaskBlockerNameV1(item: TriageListItemV1 | undefined): string | null {
  return item === undefined ? null : item.row.designation ?? item.row.title;
}

function readTaskFacts(row: TriageListRowV1 | null, declared?: TriageTaskCapabilitiesV1): TriageListTaskFactsV1 | null {
  if (row === null) return null;
  const snapshot = row.content?.outcome.snapshot;
  if (snapshot === undefined) return null;
  // Display content may come from a different connection. A write affordance
  // uses only the exact selected connection's workflow, as the detail does.
  const selected = readTriageSelectedObservationV1(row);
  const readiness = snapshot.taskReadiness;
  const capabilities = selected === null ? undefined : selected.observation.snapshot.taskCapabilities ?? declared;
  const completing = capabilities?.transitions?.find(transition => transition.id === capabilities.completingTransitionId
    && triageTaskStatusCategoryV1(transition.state) === 'completed');
  return Object.freeze({
    category: triageTaskStatusCategoryV1(snapshot.state),
    statusLabel: snapshot.state.nativeLabel ?? null,
    ...(selected?.observation.snapshot.version === undefined ? {} : { version: selected.observation.snapshot.version }),
    ...(snapshot.assigneeLabel === undefined ? {} : { assigneeLabel: snapshot.assigneeLabel }),
    ...(snapshot.assigneeAccountId === undefined ? {} : { assigneeAccountId: snapshot.assigneeAccountId }),
    ...(row?.content?.outcome.viewer.involvement.includes('assignee') === true ? { assignedToViewer: true as const } : {}),
    relations: snapshot.relations ?? null,
    ...(readiness === undefined ? {} : { readiness }),
    ...(snapshot.dueDate === undefined ? {} : { dueDate: snapshot.dueDate }),
    ...(snapshot.completedAtMs === undefined ? {} : { completedAtMs: snapshot.completedAtMs }),
    ...(completing === undefined ? {} : { completingTransitionId: completing.id }),
    ...(capabilities?.transitions === undefined || capabilities.transitions.length === 0 ? {} : {
      transitions: capabilities.transitions.map((transition) => Object.freeze({
        id: transition.id, label: transition.label, category: triageTaskStatusCategoryV1(transition.state), state: transition.state,
        ...(transition.requiredFields === undefined ? {} : { requiredFields: transition.requiredFields }),
      })),
    }),
  });
}

/**
 * Who acts next, from the facts on the row:
 * - **Needs you**: an open entry with a required-attention reason (review requested, assigned, a source's own ask);
 * - **With an agent**: a linked session is working on it;
 * - **In review**: a pull request you opened that nothing asks of you, so it waits on someone else;
 * - **Everything else**: the rest, including every finished entry.
 */
export function readTriageListGroupV1(input: Readonly<{
  row: TriageListRowV1;
  workflowSubject: TriageSourceWorkflowSubjectV1 | null;
  agentActive: boolean;
}>): Exclude<TriageListGroupIdV1, 'pinned'> {
  const open = input.row.lane === CORPUS_LANE.open;
  if (open && input.row.attention?.level === 'required') return 'needsYou';
  if (open && input.agentActive) return 'withAgent';
  const involvement = input.row.content?.outcome.viewer.involvement ?? [];
  if (open && input.workflowSubject === 'pullRequest' && involvement.includes('author')) return 'inReview';
  return 'everythingElse';
}

const NO_AGENT_STATES: readonly TriageAgentStateV1[] = Object.freeze([]);

type TriageSnapshotFactsV1 = NonNullable<TriageListRowV1['content']>['outcome']['snapshot']['facts'];

const englishText: TriageEntryDisplayTextV1 = (_key, fallback = '') => fallback;

/** The source's own primary status fact ("Regressed"): the list's Signal and the detail's lead read it here. */
export function readTriageSourceStatusSignalV1(facts: TriageSnapshotFactsV1 | undefined, text: TriageEntryDisplayTextV1 = englishText): TriageListRowSignalV1 | null {
  for (const fact of facts ?? []) {
    if (fact.importance === 'primary' && fact.value.kind === 'status') {
      return { label: presentTriageStatusWordV1(fact.value.value, text), tone: fact.value.tone };
    }
  }
  return null;
}

function readSignal(row: TriageListRowV1 | null, locale: string, say: TriageEntryDisplayTextV1 | undefined): TriageListRowSignalV1 | null {
  const facts = row?.content?.outcome.snapshot.facts ?? [];
  const status = readTriageSourceStatusSignalV1(facts, say);
  if (status !== null) return status;
  // Identity text (entry number, repository) already has its own columns. Source-declared impact and
  // supplementary text (such as labels) carry the remaining useful signal without parsing source ids.
  const fields = projectTriageDetailFieldsV1(facts);
  const impact = fields.find((field) => field.importance === 'primary' && field.kind === 'number');
  if (impact?.kind === 'number') {
    const value = projectTriageDetailFieldTextV1(impact, locale, 0);
    const label = facts.find((fact) => fact.id === impact.id)?.label;
    return { label: label === undefined ? value! : `${value} ${say === undefined ? label : presentTriageStatusWordV1(label, say)}`, tone: 'neutral' };
  }
  const text = fields.find((field) => field.importance === 'supplementary' && field.kind === 'text');
  if (text?.kind === 'text') return { label: text.value, tone: 'neutral' };
  return null;
}

export function planTriageListItemsV1(input: Readonly<{
  rows: readonly TriageListRowV1[];
  /** A pending edit changes the card's words while its action remains mounted in its original group. */
  projectDisplayedRow?: (row: TriageListRowV1) => TriageListRowV1;
  pins: readonly TriagePinnedEntryV1[];
  /**
   * Retained rows and exact detail reads outside the active window supply a pin's known facts for filtering and
   * display. They never join the window's own groups. A window row for the same entry wins.
   */
  readRows?: readonly TriageListRowV1[];
  /** Suppress these rows while deletion is held or an older list still contains them. */
  removedKeys?: readonly string[];
  lens?: Pick<TriageListLensV1, 'query' | 'filters' | 'sort'>;
  groupOf?: (item: TriageListItemV1) => TriageListGroupIdV1;
  locale?: string;
  /** The admitted source contribution's workflow subject for this kind, or `null` when none was declared. */
  workflowSubjectOf: (entryRef: TriageListRowV1['entryRef']) => TriageSourceWorkflowSubjectV1 | null;
  /**
   * The live states of the Sessions linked to a row, by row key. The shell supplies its single mounted
   * relationship/Session-fact join, shared by every row; both the "With an agent" group and the Agent
   * column are read from it, so they cannot disagree about one entry.
   */
  agentStatesOf?: (key: string) => readonly TriageAgentStateV1[];
  readStoppedTaskWorker?: (key: string, readiness: PieceGroupInput['readiness']) => TriageAgentStateV1 | undefined;
  isTaskClaimReleased?: (row: TriageListRowV1) => boolean;
  /** How the rows say the words this plugin authors, and whether the window they came from is current. */
  display?: TriageListRowProjectionOptionsV1;
  tasks?: Readonly<{
    audience: 'mine' | 'agents' | 'everyone';
    /** Home's urgency order; the full page retains its own status bands and manual order. */
    urgency?: Readonly<{ nowMs: number; locale: string; text: PluginTranslate }>;
    isTask: (entryRef: TriageListRowV1['entryRef']) => boolean;
    isGroupTask?: (key: string) => boolean;
    outsideWorkOf?: OutsideWorkReader;
    /** The row of the job a Task stands in; the everyday list says a job once and leaves its Tasks to its page. */
    jobRowOf?: (key: string) => TriageListRowV1 | null;
    /** A job's Tasks through every phase; `completed` only when the reader sees all of them. */
    jobTasksOf?: (key: string) => Readonly<{ total: number; completed?: number }> | undefined;
    hasSessions: (key: string) => boolean;
    capabilitiesOf?: (entryRef: TriageListRowV1['entryRef']) => TriageTaskCapabilitiesV1 | undefined;
    /** Caller supplies its calendar boundary. Unknown completion times cannot claim membership. */
    completedSinceMs?: number;
    /** A read of tasks.internal.list; this projection never persists order. */
    personalOrder?: readonly string[];
    personalAccountId?: string;
  }>;
}>, previous: readonly TriageListItemV1[] = []): readonly TriageListItemV1[] {
  const pinIndex = indexTriagePinsByEntry(input.pins);
  const matchesLens = input.lens === undefined ? undefined
    : createTriageListLensMatcherV1(input.lens, undefined, input.isTaskClaimReleased);
  const matchesReadyLens = input.lens?.filters.ready === true ? matchesLens : undefined;
  const sharedTaskScopes = input.tasks?.audience === 'mine' ? input.lens?.filters.scopes.filter(
    scope => sameTriageSourceIdentity(scope.source, INTERNAL_TASK_SOURCE_V1) && scope.unitId === INTERNAL_TASK_OWNERSHIP_SCOPE_V1.shared,
  ) : undefined;
  const matchesSharedTaskScope = sharedTaskScopes?.length
    ? createTriageListLensMatcherV1({ query: '', filters: { ...TRIAGE_LIST_NO_FILTERS_V1, scopes: sharedTaskScopes } })
    : undefined;
  const agentStatesOf = (key: string) => input.agentStatesOf?.(key) ?? NO_AGENT_STATES;
  const projectedByKey = new Map<string, TriageListRowV1>();
  for (const row of input.readRows ?? []) projectedByKey.set(triageEntryRowKey(row.entryRef), row);
  for (const row of input.rows) projectedByKey.set(triageEntryRowKey(row.entryRef), row);

  const included = (ref: TriageListRowV1['entryRef'], row: TriageListRowV1 | null): boolean => {
    // Personal Account tasks belong to the Tasks view. The neutral corpus
    // stays shared with the picker; both pinned and listed page rows use this
    // one view-membership decision.
    if (input.tasks === undefined) return TRIAGE_PR_VIEW_INVENTORY_V1.includesKind(ref);
    if (!input.tasks.isTask(ref)) return false;
    const snapshot = row?.content?.outcome.snapshot;
    if (snapshot !== undefined && !triageTaskCompletionMatchesWindowV1(snapshot, input.tasks.completedSinceMs)) return false;
    if (input.tasks.audience === 'everyone') return true;
    if (input.tasks.audience === 'agents') return input.tasks.hasSessions(triageEntryRowKey(ref));
    // An explicit shared-task Scope includes Team shares even without personal involvement.
    if (row !== null && matchesSharedTaskScope?.(row, [])) return true;
    return row?.observations.some((observation) => observation.outcome.kind === 'present'
      && observation.outcome.viewer.involvement.some(role => role === 'assignee' || role === 'author' || role === 'shared')) ?? false;
  };
  /** A search asks for the Tasks themselves, and a job outside this view can't speak for them. */
  const standsInListedJob = (key: string, row: TriageListRowV1): boolean => {
    if (input.tasks?.jobRowOf === undefined || input.lens?.query.trim()) return false;
    const job = input.tasks.jobRowOf(key);
    if (job !== null && input.removedKeys?.includes(triageEntryRowKey(job.entryRef))) {
      // Its own Tasks outlive the job; what stands deeper is still said by its phase.
      const parent = row.content?.outcome.snapshot.relations?.parent;
      return parent === undefined || triageEntryRowKey(parent) !== triageEntryRowKey(job.entryRef);
    }
    return job !== null && included(job.entryRef, job) && (matchesLens?.(job) ?? true);
  };
  const statusGroupOf = (row: TriageListRowV1, key: string): Exclude<TriageListGroupIdV1, 'pinned'> => (input.tasks !== undefined
    ? (row.content === null ? null : triageTaskStatusCategoryV1(row.content.outcome.snapshot.state)) ?? 'everythingElse'
    : readTriageListGroupV1({
      row,
      workflowSubject: input.workflowSubjectOf(row.entryRef),
      agentActive: agentStatesOf(key).some((state) => state.workStatus.bucket === 'working'),
    }));
  const projectTaskRow = (row: TriageListDisplayRowV1, projected: TriageListRowV1 | null, settled: TriageListRowV1 | null) => {
    const jobTasks = input.tasks?.jobTasksOf?.(row.key);
    const sessionAgent = (jobTasks === undefined ? readTriageEntryAgentStatusV1 : readTriageJobAgentStatusV1)(agentStatesOf(row.key));
    const internal = isInternalTaskReferenceV1(row.entryRef);
    if (input.tasks === undefined && !internal) return { row, agent: sessionAgent };
    const facts = readTaskFacts(projected, input.tasks?.capabilitiesOf?.(row.entryRef));
    const settledState = settled?.content?.outcome.snapshot.state;
    const read = facts === null || projected === settled || settledState === undefined ? facts
      : Object.freeze({ ...facts, settledCategory: triageTaskStatusCategoryV1(settledState) });
    const task = read === null || jobTasks === undefined ? read
      : Object.freeze({ ...read, relations: { ...read.relations, children: { total: jobTasks.total,
        ...(jobTasks.completed === undefined ? {} : { completed: jobTasks.completed, complete: true as const }) } },
        ...(jobTasks.completed === undefined ? {} : { jobProgress: { completed: jobTasks.completed, total: jobTasks.total } }) });
    if (task === null || task.category === 'completed') return { row, task, agent: sessionAgent };
    const returnedOrCanceled = task.category === 'canceled' || task.statusLabel === internalTaskStateV1('ready_for_review').nativeLabel;
    const restingAgent = returnedOrCanceled ? null : readRestingTriageTaskAgentStatusV1(sessionAgent);
    const useWorkerStop = internal && (jobTasks === undefined
      ? input.tasks?.isGroupTask?.(row.key) !== true && task.statusLabel === internalTaskStateV1('started').nativeLabel
      : !returnedOrCanceled
        // The job still speaks first for anyone at work or asking the reader.
        && (sessionAgent === null || sessionAgent.kind === 'ready' || sessionAgent.kind === 'archived'));
    const worker = useWorkerStop ? input.readStoppedTaskWorker?.(row.key, task.readiness) : undefined;
    const stopped = worker !== undefined || restingAgent !== null;
    return { row, agent: restingAgent ?? sessionAgent, task: stopped
      ? Object.freeze({ ...task, stoppedWord: describeTriageStoppedTask(worker?.workerStopWord, input.display?.text) })
      : task };
  };
  const items: TriageListItemV1[] = input.pins.filter((pin) => {
    const key = triageEntryRowKey(pin.entryRef);
    if (input.removedKeys?.includes(key)) return false;
    const projected = projectedByKey.get(key) ?? null;
    return included(pin.entryRef, projected) && (matchesLens?.(projected ?? pin) ?? true);
  }).map((pin) => {
    const projected = projectedByKey.get(triageEntryRowKey(pin.entryRef)) ?? null;
    const displayed = projected === null ? null : input.projectDisplayedRow?.(projected) ?? projected;
    const row = projectTriagePinnedRow(pin, displayed, input.display);
    const shown = projectTaskRow(row, displayed, projected);
    return Object.freeze({
      key: row.key,
      ...shown,
      group: 'pinned' as const,
      // A pin the window never walked has no facts to file it by.
      statusGroup: projected === null ? 'everythingElse' : statusGroupOf(projected, row.key),
      summary: projected?.content?.outcome.snapshot.summary ?? null,
      signal: readSignal(projected, input.locale ?? 'en', input.display?.text),
      locator: projected === null ? null : readTriageSelectedObservationV1(projected)?.observation.locator ?? null,
    });
  });
  const workInListedJobs: TriageListItemV1[] = [];
  const outsideWorkOf = input.tasks?.outsideWorkOf;
  for (const windowRow of input.rows) {
    if (!included(windowRow.entryRef, windowRow) || matchesReadyLens?.(windowRow) === false) continue;
    const displayed = input.projectDisplayedRow?.(windowRow) ?? windowRow;
    const row = projectTriageWindowRow(displayed, pinIndex, input.display);
    if (row.pinned || input.removedKeys?.includes(row.key)) continue;
    const inListedJob = standsInListedJob(row.key, windowRow);
    if (inListedJob && outsideWorkOf?.(row.key)?.about === undefined) continue;
    const shown = projectTaskRow(row, displayed, windowRow);
    const statusGroup = statusGroupOf(windowRow, row.key);
    (inListedJob ? workInListedJobs : items).push(Object.freeze({
      key: row.key,
      ...shown,
      group: statusGroup,
      statusGroup,
      summary: windowRow.content?.outcome.snapshot.summary ?? null,
      signal: readSignal(windowRow, input.locale ?? 'en', input.display?.text),
      locator: readTriageSelectedObservationV1(windowRow)?.observation.locator ?? null,
    }));
  }
  if (outsideWorkOf !== undefined) groupOutsideWork(items, workInListedJobs, outsideWorkOf, key => input.tasks?.jobRowOf?.(key));
  if (input.lens?.sort === undefined && input.tasks?.personalOrder !== undefined) {
    const rankOf = indexTriagePersonalTaskOrderV1(input.tasks.personalOrder, input.tasks.personalAccountId);
    const groups = new Map<TriageListGroupIdV1, { slots: number[]; items: { item: TriageListItemV1; rank: number }[] }>();
    for (const [index, item] of items.entries()) {
      const rank = rankOf(item.row.entryRef);
      if (rank === undefined) continue;
      const key = input.groupOf?.(item) ?? item.group;
      const group = groups.get(key) ?? { slots: [], items: [] };
      group.slots.push(index); group.items.push({ item, rank }); groups.set(key, group);
    }
    for (const group of groups.values()) {
      group.items.sort((left, right) => left.rank - right.rank);
      group.slots.forEach((slot, index) => { items[slot] = group.items[index]!.item; });
    }
  }
  if (input.tasks?.urgency !== undefined) {
    const { nowMs, locale, text } = input.tasks.urgency;
    const ranks = new Map(items.map(item => {
      const due = item.task == null ? null : readTriageTaskDueV1(item.task.dueDate, item.task.category, locale, nowMs, text);
      const needsYou = agentStatesOf(item.key).some(state => state.workStatus.bucket === 'needs_you');
      return [item.key, needsYou ? 0 : due?.tone === 'danger' ? 1 : due?.tone === 'warning' ? 2
        : item.statusGroup === 'started' ? 3 : 4] as const;
    }));
    items.sort((left, right) => ranks.get(left.key)! - ranks.get(right.key)!);
  }
  // A Session transition changes its own item/group, not every unchanged
  // display row. Retain only the preceding projection; no history is kept.
  const previousByKey = new Map(previous.map((item) => [item.key, item]));
  const retained = items.map((item) => {
    const prior = previousByKey.get(item.key);
    if (prior === undefined) return item;
    const rowKeys = Object.keys(item.row) as (keyof TriageListDisplayRowV1)[];
    const row = rowKeys.length === Object.keys(prior.row).length
      && rowKeys.every((key) => item.row[key] === prior.row[key])
      ? prior.row : item.row;
    if (row === prior.row && item.group === prior.group && item.statusGroup === prior.statusGroup && item.summary === prior.summary
      && item.locator === prior.locator
      && samePlainValue(item.issueWork, prior.issueWork)
      && sameTaskFacts(item.task, prior.task)
      && sameSignal(item.signal, prior.signal)
      && sameAgentStatus(item.agent, prior.agent)) return prior;
    return row === item.row ? item : Object.freeze({ ...item, row });
  });
  return retained.length === previous.length && retained.every((item, index) => item === previous[index])
    ? previous : Object.freeze(retained);
}

// Group the rows the current lens admitted. Hidden job members can supply choices for a
// visible issue, but do not add another row beside the job on their own.
function groupOutsideWork(
  visible: TriageListItemV1[],
  jobMembers: readonly TriageListItemV1[],
  workOf: OutsideWorkReader,
  jobOf: (key: string) => TriageListRowV1 | null | undefined,
) {
  type Work = Readonly<{ item: TriageListItemV1; facts: OutsideWorkFacts }>;
  const issueKeyByTask = new Map<string, string>();
  const workByIssue = new Map<string, { about: TriageListIssueWorkV1['about']; work: Work[] }>();
  for (const item of [...visible, ...jobMembers]) {
    const facts = workOf(item.key);
    if (facts?.about === undefined) continue;
    const issueKey = triageEntryRowKey(facts.about);
    const bucket = workByIssue.get(issueKey) ?? { about: facts.about, work: [] };
    bucket.work.push({ item, facts });
    workByIssue.set(issueKey, bucket);
    issueKeyByTask.set(item.key, issueKey);
  }
  if (workByIssue.size === 0) return;
  const itemsByKey = new Map(visible.map(item => [item.key, item] as const));
  const openGroups: readonly TriageListItemV1['statusGroup'][] = ['started', 'unstarted', 'backlog'];
  const emitted = new Set<string>();
  let write = 0;
  for (const item of visible) {
    const issueKey = issueKeyByTask.get(item.key) ?? item.key;
    const bucket = workByIssue.get(issueKey);
    if (bucket === undefined) {
      visible[write++] = item;
      continue;
    }
    if (emitted.has(issueKey)) continue;
    emitted.add(issueKey);
    const source = itemsByKey.get(issueKey);
    const open = bucket.work.reduce<TriageListItemV1 | undefined>((best, member) => {
      const rank = openGroups.indexOf(member.item.statusGroup);
      return rank !== -1 && (best === undefined || rank < openGroups.indexOf(best.statusGroup)) ? member.item : best;
    }, undefined);
    // What the person pinned stays pinned, and its Unpin stays with it.
    const pinned = [source, ...bucket.work.map(member => member.item)].find(member => member?.row.pinned === true);
    const primary = pinned ?? source ?? (open !== undefined && itemsByKey.has(open.key) ? open : item);
    const statusGroup = open?.statusGroup ?? primary.statusGroup;
    const outcome = open === undefined
      ? bucket.work.find(member => member.facts.outsideWorkOutcome === 'merged')?.facts.outsideWorkOutcome
        ?? bucket.work.find(member => member.facts.outsideWorkOutcome !== undefined)?.facts.outsideWorkOutcome
      : undefined;
    visible[write++] = Object.freeze({ ...primary, statusGroup, group: primary.row.pinned ? 'pinned' : statusGroup,
      issueWork: { about: bucket.about, ...(outcome === undefined ? {} : { outcome }),
        tasks: bucket.work.map(({ item: member }) => {
          const jobTitle = jobOf(member.key)?.content?.outcome.snapshot.title;
          return { entryRef: member.row.entryRef, title: member.row.title, status: member.task?.statusLabel ?? null,
            ...(jobTitle === undefined ? {} : { jobTitle }) };
        }) } });
  }
  visible.length = write;
}

function samePlainValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!samePlainValue(left[i], right[i])) return false;
    }
    return true;
  }
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(rightObj, key) || !samePlainValue(leftObj[key], rightObj[key])) {
      return false;
    }
  }
  return true;
}

function sameSignal(left: TriageListRowSignalV1 | null, right: TriageListRowSignalV1 | null): boolean {
  return left === right || (left !== null && right !== null && left.label === right.label && left.tone === right.tone);
}

function sameAgentStatus(left: TriageAgentStatusV1 | null, right: TriageAgentStatusV1 | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return left.kind === right.kind
    && left.labelKey === right.labelKey
    && left.label === right.label
    && left.tone === right.tone
    && left.live === right.live
    && left.sessionTitle === right.sessionTitle
    && samePlainValue(left.labelParams, right.labelParams)
    && samePlainValue(left.agent, right.agent)
    && samePlainValue(left.agents, right.agents);
}

export function sameTriageTaskTransitionsV1(left: TriageListItemV1, right: TriageListItemV1): boolean {
  return samePlainValue(left.task?.transitions, right.task?.transitions);
}

function sameTaskFacts(left: TriageListTaskFactsV1 | null | undefined, right: TriageListTaskFactsV1 | null | undefined): boolean {
  if (left === right) return true;
  if (left == null || right == null) return false;
  return left.category === right.category
    && left.settledCategory === right.settledCategory
    && left.statusLabel === right.statusLabel
    && left.version === right.version
    && left.stoppedWord === right.stoppedWord
    && left.assigneeLabel === right.assigneeLabel
    && left.assigneeAccountId === right.assigneeAccountId
    && left.assignedToViewer === right.assignedToViewer
    && samePlainValue(left.jobProgress, right.jobProgress)
    && samePlainValue(left.readiness, right.readiness)
    && left.dueDate === right.dueDate
    && left.completedAtMs === right.completedAtMs
    && left.completingTransitionId === right.completingTransitionId
    && samePlainValue(left.relations, right.relations)
    && samePlainValue(left.transitions, right.transitions);
}

const EMPTY_SHARED_GROUP_REASONS_V1: ReadonlyMap<TriageListGroupIdV1, string> = new Map();

/**
 * The suggestion a whole group shares: when every entry of a group (two or more) is there for the same suggested
 * reason ("Mentioned"), the group says it once and its rows leave the chip out. A group with any other reason, a
 * required one, or none keeps the reasons on its rows, where they tell entries apart.
 */
export function readTriageSharedGroupReasonsV1(
  items: readonly TriageListItemV1[],
  previous?: ReadonlyMap<TriageListGroupIdV1, string>,
): ReadonlyMap<TriageListGroupIdV1, string> {
  const byGroup = new Map<TriageListGroupIdV1, { label: string | null; count: number }>();
  for (const item of items) {
    const label = item.row.detailKind === 'suggestion' ? item.row.detail : null;
    const seen = byGroup.get(item.group);
    if (seen === undefined) byGroup.set(item.group, { label, count: 1 });
    else byGroup.set(item.group, { label: seen.label === label ? label : null, count: seen.count + 1 });
  }
  let shared: Map<TriageListGroupIdV1, string> | null = null;
  for (const [group, { label, count }] of byGroup) {
    if (label !== null && count > 1) {
      shared ??= new Map();
      shared.set(group, label);
    }
  }
  if (shared === null) {
    return previous !== undefined && previous.size === 0 ? previous : EMPTY_SHARED_GROUP_REASONS_V1;
  }
  if (previous !== undefined && previous.size === shared.size) {
    let equal = true;
    for (const [group, label] of shared) {
      if (previous.get(group) !== label) {
        equal = false;
        break;
      }
    }
    if (equal) return previous;
  }
  return shared;
}
