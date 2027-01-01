import type { TriageStoryCloseV1 } from './issueCompletion.js';
import * as React from 'react';
import { internalTaskStateV1 } from '../../internalTasks/source.js';
import type { TriageDetailRefresh } from './useTriagePostMutationRow.js';
import type { PluginUiActionBinding, PluginUiActionControlController, PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';
import { TRIAGE_DATA_ACTION_EXECUTION_V1 } from '../../accountExecution.js';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { presentTriageMountedUiActionFailure } from '../mountedActions.js';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import {
  Action, Banner, Button, DetailsPaneFooter, EmptyState, ErrorState, Form, Icon, IconButton, Item, ItemGroup, LoadingState, MarkdownEditor, MarkdownEditorModeToggle, Menu, Popover, PropertyList, RelationList, Row,
  ReplyQuote, ScrollArea, Stack, TaskStatusGlyph, Text, Toggle,
  useMarkdownEditorModeControl, usePluginHostApi, usePluginHostReadiness, usePluginTranslation, usePluginUiEphemeralSharedScope, usePluginUiFocusTarget, useSurfaceContext,
  type ActionFormFieldHint, type PropertyNameTones,
} from '@happier-dev/plugin-ui';
import { describeTriageSourceFailureV1, type TriageTaskCreationPlaceV1, type TriageTaskFieldChoicesV1, TriageTaskFieldsV1Schema, TriageTaskTransitionFieldValuesV1Schema, triageTaskStatusCategoryV1,
  type TriageConfiguredSourceInstanceV1, type TriageEntryLocatorV1, type TriageEntryRefV1, type TriageEntryStateV1, type TriageSourceInstanceIdV1, type TriageTaskFieldV1,
  type TriageTaskCapabilitiesV1, type TriageTaskFieldsV1, type TriageTaskWriteResultV1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1, TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1,
  TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, type TriageEditTaskActionInputV1, type TriageTaskDraftV1 } from '../../actions/tasksProtocol.js';
import { triageEntryRowKey, type TriageListRowV1 } from '../../projection/listWindow.js';
import { buildTriageTaskTransitionV1, isCurrentTriageTaskTransitionV1 } from '../../projection/taskTransitions.js';
import type { TriageListWindowSnapshotV1 } from '../../projection/listWindowStore.js';
import type { TriageListTaskFactsV1 } from '../list/sections.js';
import type { TriageMountedConfiguredSourceV1 } from '../configuration/useTriageConfiguredSources.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import { readTriageKindNameInSentenceV1, readTriageSourceDescriptorV1, resolveTriageSourceTaskOperationV1 } from './sourceSurface.js';
import { readTriageTaskWriteStatus, useTriageTaskCommit, useTriageTaskWriteState } from './taskWrite.js';
import { defaultTriageTaskDraftPlaceV1, recentTriageTaskDraftPlaceV1, suggestTriageTaskDraftPlacesV1 } from '../taskDraftPlaces.js';
import { triageTaskCreationPlacesKeyV1, useTriageTaskCreationPlaces, type TriageTaskCreationPlacesPageV1 } from './taskCreationPlaces.js';
import { projectTriageTaskBlockersV1, projectTriageTaskPropertiesV1, projectTriageTaskRelationEntryV1, projectTriageTaskInventoryRelationsV1, readTriageTaskShareRefV1, taskRelationReadFailed, type TriageTaskRelationReadV1, TRIAGE_TASK_PROPERTY_FIELDS_V1, triageTaskFieldTitleV1, triageTaskRelationCandidatesV1 } from './taskProperties.js';
import { TriageTaskStopped } from './TaskStopped.js';
import { useTaskDiscussion, useTriageTaskDiscussionDirectory, type TriageLinkedTaskDiscussion } from './taskDiscussionLink.js';
import { buildTriageEntryAttachmentDraftV1, buildTriageEntryAttachmentPresentation } from '../../composer/mutationPlan.js';
import type { InternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import { TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/triage-protocol/v1';
import { formatDiscussionTaskBody } from './formatDiscussionTaskBody.js';
import { TriageDiscussionQuote } from './discussionQuotes.js';
import { projectTriageTaskDraftStatusV1 } from './taskDraftStatus.js';
import { TriageSourceMark } from '../list/sourceMark.js';
import { TriageTaskOriginLink, TriageTaskReviewOriginLink } from './taskOrigin.js';
import { useLinkedSessionOpen } from './useLinkedSessionOpen.js';
import { useTriagePluralCount } from '../pluralCount.js';
import { TriageTaskDraftCrumbSlotContext } from './taskDraftCrumb.js';
import {
  createTriageTaskDraftForm, readTriageTaskDraftForm, TASK_TEST_FIELDS, TASK_TEXT_FIELDS, TASK_WRITTEN_FIELDS,
  taskChangeDraftKey, type TaskTextDraft, type TaskWrittenField, useTriageTaskTextDraft,
} from '../taskDraftHandoff.js';
import { TRIAGE_FOOT_ROOM_STYLE_V1 } from './body.js';
import { isTaskVersionConflict, taskTransitionFieldsUnconfirmed, taskWriteNoticeMessage, taskSourceLinkLabel } from '../taskWriteMessage.js';
import { TaskWriteFailureDetails, TaskWriteNotice } from './TaskWriteNotice.js';
import { renderTriageAssigneeFace, TriageStoryFactsProvider, useTriageAssigneeDirectory, useTriageAssigneeNames, useTriageSelfAssigneeLabel, type TriageStoryFactsV1 } from '@happier-dev/triage-sources/ui';
import { triageDetailKindHasTabsV1 } from './tabs.js';
import { presentTriageStatusWordV1 } from '@happier-dev/triage-protocol/v1';
import { readTriageEntryGlyphV1 } from '../window/entryDisplay.js';
import { sameTriageSourceIdentity } from '../../corpus/identity/components.js';
import { INTERNAL_TASK_SOURCE_V1, isInternalTaskReferenceV1 } from '../../internalTasks/identity.js';
import {
  createTriageTaskChangeRequestV1, readTriageTaskChangeRequestOfferV1,
  type TriageTaskChangeRequestControlV1, type TriageTaskChangeRequestResultV1, type TriageTaskChangeRequestEntryV1, type TriageTaskChangeRequestOfferV1,
} from './taskChangeRequest.js';
import { TRIAGE_TASKS_SET_ORIGIN_ERROR_ACTION_LOCAL_ID_V1 } from '../../actions/taskOriginProtocol.js';
import type { TaskExecutableParticipant, TriageCreatedTask } from './taskCreatedParticipant.js';
import { TRIAGE_TASKS_SET_ORIGIN_REVIEW_ACTION_LOCAL_ID_V1 } from '../../actions/taskReviewProtocol.js';
import { openTriageLinkedEntry } from '../navigation/openLinkedEntry.js';
import type { TriageTaskInventory } from './job/useTriageTaskInventory.js';
import { prepareTriageTaskMove } from './taskGraphActions.js';

export const TRIAGE_TASK_PROPERTIES_TEST_ID_V1 = 'triage-task-properties';
export const TRIAGE_TASK_BLOCKERS_TEST_ID_V1 = 'triage-task-blockers';
export const TRIAGE_TASK_TEXT_EDITOR_TEST_ID_V1 = 'triage-task-text-editor';
export const TRIAGE_TASK_DRAFT_TITLE_TEST_ID_V1 = 'triage-task-draft-title';
export const TRIAGE_TASK_DRAFT_CREATE_TEST_ID_V1 = 'triage-task-draft-create';
/** The draft fills its pane: its document scrolls and its Create stays pinned at the foot. */
/** What was said stands off the title it is about. */
const TASK_DRAFT_QUOTES_STYLE = { paddingTop: 12, paddingBottom: 8 } as const;
/** In line with the faces of the quotes above it. */
const TASK_DRAFT_LEFT_OUT_STYLE = { paddingLeft: 10 } as const;
const TASK_DRAFT_FILL_STYLE = Object.freeze({ flex: 1, minHeight: 0 });
/** Cancel and Create end the foot's line, on whichever line they stand. */
const TASK_DRAFT_ACTIONS_STYLE = Object.freeze({ marginLeft: 'auto' as const, maxWidth: '100%' as const });
export { useTriageTaskCommit } from './taskWrite.js';

/** List age and other sources' health do not decide whether this source can execute. */
function useTriageTaskExecutionUnavailable(): boolean {
  const machineBound = Object.is(TRIAGE_DATA_ACTION_EXECUTION_V1.target, 'daemon');
  const readiness = usePluginHostReadiness(machineBound);
  return readiness.pending || readiness.ready === false;
}

const TASK_CATEGORY_WORDS = { backlog: 'Backlog', unstarted: 'To do', started: 'In progress', completed: 'Done', canceled: 'Canceled' } as const;

const TASK_STATUS_GROUP_ID = 'status';
const TASK_PLACE_GROUP_ID = 'place';
/** The draft's destination crumb. */
export const TRIAGE_TASK_DRAFT_DESTINATION_TEST_ID_V1 = 'triage-task-draft-destination';
/**
 * The source's workflow as a status menu (lab `tasks-status`): each state led by its category's own glyph, and the
 * task's current state checked when it establishes the saved choice. A job may read Done or In progress from
 * its children, so those choices remain available as explicit writes.
 */
function taskStatusMenu(transitions: readonly TaskTransition[],
  current: Readonly<{ label: string | null; state?: TriageEntryStateV1 }>, groupLabel: string,
  action: (transition: TaskTransition) => PluginUiActionBinding<string>, text: ReturnType<typeof usePluginTranslation>,
  mayFollowChildren: boolean) {
  const mayBeDerived = mayFollowChildren && (current.label === internalTaskStateV1('completed').nativeLabel
    || current.label === internalTaskStateV1('started').nativeLabel);
  const currentId = mayBeDerived ? null : transitions.find(transition => isCurrentTriageTaskTransitionV1(transition, current))?.id ?? null;
  return {
    currentId,
    items: transitions.map((transition) => {
      const category = transition.state === undefined ? null : triageTaskStatusCategoryV1(transition.state);
      return { id: transition.id, label: presentTriageStatusWordV1(transition.label, text), kind: 'radio' as const, radioGroupId: TASK_STATUS_GROUP_ID,
        ...(transition.id === currentId || (transition.requiredFields?.length ?? 0) > 0 ? {} : { action: action(transition) }),
        ...(category === null ? {} : { taskStatus: category }) };
    }),
    radioGroups: [{ id: TASK_STATUS_GROUP_ID, accessibilityLabel: groupLabel, selectedId: currentId }],
  };
}

type TaskTransition = Pick<NonNullable<TriageTaskCapabilitiesV1['transitions']>[number], 'id' | 'label' | 'requiredFields'>
  & Partial<Pick<NonNullable<TriageTaskCapabilitiesV1['transitions']>[number], 'state'>>;
/** Field gathering is shared by row and detail; only the native Action authorizes and writes. */
type TaskWriteSettled = NonNullable<ReturnType<typeof useTriageTaskCommit>['result']>;

function useTaskTransitionFields(write: ReturnType<typeof useTriageTaskCommit>, address: Readonly<{
  entryRef: TriageEntryRefV1; sourceInstanceId: string; lastKnownLocator: TriageEntryLocatorV1; expectedVersion?: number;
}> | null, disabled: boolean, surface: 'row' | 'page', sourceName?: string, held = false) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const [selected, setSelected] = React.useState<TaskTransition | null>(null);
  const [draft, setDraft] = React.useState<Record<string, unknown>>({});
  /** The status a move is going to, said as the menu says it. */
  const word = (transition: TaskTransition) => presentTriageStatusWordV1(transition.label, text);
  const prepare = (transition: TaskTransition, fieldValues?: ReturnType<typeof TriageTaskTransitionFieldValuesV1Schema.parse>, recovered = false) => {
    if (disabled || (held && !recovered) || address === null) return null;
    return write.prepare(TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1,
      buildTriageTaskTransitionV1(address, transition.id, fieldValues), { label: word(transition), state: transition.state });
  };
  const settle = (execution: PluginUiActionControlExecution, target: string, onSettled?: (result: TaskWriteSettled) => void) => {
    const result = write.settle(execution);
    if (result !== undefined) { setSelected(null); onSettled?.(result); }
    if (result === undefined || result.kind === 'applied') return result;
    if (surface === 'row') {
      void taskWriteNoticeMessage(host, text, result, { sourceName, operation: 'edit', target })
        .then(message => host.notify(message, { severity: 'warning' })).catch(() => {});
    }
    return { ...result, explained: true };
  };
  const action = <Value,>(transition: TaskTransition): PluginUiActionBinding<Value> => ({
    action: TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1,
    prepare: () => prepare(transition), onSettled: execution => settle(execution, word(transition)),
  });
  /** The same transition write as a titled `Action.Control`'s controller (a Button carries no binding). */
  const control = (transition: TaskTransition, onSettled?: (result: TaskWriteSettled) => void): PluginUiActionControlController => ({
    prepare: () => prepare(transition),
    onSettled: execution => { settle(execution, word(transition), onSettled); },
  });
  const fields = selected?.requiredFields ?? [];
  const unsupported = fields.some(field => field.kind === 'unsupported');
  const form = selected === null ? null : <Popover open onOpenChange={open => { if (!open && !write.busy) setSelected(null); }}
    trigger={word(selected)} triggerAccessibilityLabel={word(selected)} contentAccessibilityLabel={word(selected)}
    sheet={{ title: word(selected) }} floatingRole="panel">
    {unsupported ? <Stack gap="small">
      <Banner tone="warning" title={text('plugins.triage.tasks.transition.sourceInput', 'Complete this transition at the source to provide its required fields.')} />
      {address?.lastKnownLocator.webUrl === undefined ? null : <Button variant="secondary" title={taskSourceLinkLabel(text, sourceName)}
        onPress={() => { void host.openExternalLink(address.lastKnownLocator.webUrl!); }} />}
      <Button variant="plain" title={text('plugins.triage.tasks.cancel', 'Cancel')} onPress={() => setSelected(null)} />
    </Stack> : <Form value={draft} onChange={setDraft} disabled={disabled || held} busy={write.busy}
      onCancel={() => setSelected(null)} hints={{ submitLabel: word(selected), fields: fields.map((field, index): ActionFormFieldHint => ({
        path: `field${index}`, title: field.label, required: true,
        widget: field.kind === 'choice' ? 'select' : field.kind === 'choices' ? 'multiselect' : field.kind === 'number' ? 'number' : 'text',
        ...(field.kind === 'choice' || field.kind === 'choices' ? { options: field.options.map(option => ({ value: option.id, label: option.label })) } : {}),
      })) }} action={{ action: TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, prepare: value => {
        const parsed = TriageTaskTransitionFieldValuesV1Schema.safeParse(fields.map((field, index) => ({ fieldId: field.id, value: value[`field${index}`] })));
        return parsed.success ? prepare(selected, parsed.data) : null;
      }, onSettled: execution => settle(execution, word(selected)) }} />}
  </Popover>;
  const commit = async (target: TaskTransition, signal: AbortSignal, checkFirst: boolean) => {
    let transition = target;
    if (checkFirst) {
      const checked = await write.checkAgain(signal);
      if (checked.applied || checked.transition === null || signal.aborted) return checked.result;
      const refreshed = checked.transition.transitions?.find(candidate => candidate.id === target.id);
      if (refreshed === undefined || (refreshed.requiredFields?.length ?? 0) > 0) return checked.result;
      transition = refreshed;
    }
    const prepared = signal.aborted ? null : prepare(transition, undefined, checkFirst);
    if (prepared === null) return;
    return write.executePreparedTransition(prepared.input, signal);
  };
  return { form, action, control, commit, select: (transition: TaskTransition) => {
    if (disabled || held) return;
    if ((transition.requiredFields?.length ?? 0) > 0) { setDraft({}); setSelected(transition); }
  } };
}

/** The Status cell and compact row read the same operation as the glyph and open detail. */
export function useTriageTaskStatusLabel(entryRef: TriageEntryRefV1, statusLabel: string | null) {
  const write = useTriageTaskWriteState(entryRef);
  const text = usePluginTranslation();
  const current = write.pending?.state?.nativeLabel ?? statusLabel;
  const label = write.result?.kind === 'uncertain' ? text('plugins.triage.tasks.write.unconfirmed', 'Not yet confirmed')
    : write.busy && write.pending?.state === undefined ? text('plugins.triage.tasks.write.saving', 'Saving…')
    : current === null ? null : presentTriageStatusWordV1(current, text);
  return { label, uncertain: write.result?.kind === 'uncertain' };
}
export function TriageTaskStatusLabel(props: Readonly<{ entryRef: TriageEntryRefV1; statusLabel: string | null }>) {
  const { label, uncertain } = useTriageTaskStatusLabel(props.entryRef, props.statusLabel);
  return label === null ? null : <Text variant="meta" tone={uncertain ? 'warning' : 'secondary'} value={label} numberOfLines={1} />;
}

export const TriageTaskStatusDropEditor = React.createContext<Readonly<{
  transitionId: string;
  consume(): void;
}> | null>(null);

/**
 * A task row's status glyph as its control (lab `tasks-list`, decision 3): when the selected connection declares the
 * one transition that completes the task, a press completes it in one write; otherwise the glyph opens the source's
 * own workflow in place. The write is the detail's (`tasks/transition-v1`, one commit, no replay of an uncertain
 * answer); while it runs the glyph is the spinner, and an outcome other than applied is said by the host notice.
 */
export function TriageTaskRowStatusControl(props: Readonly<{
  sourceName: string | undefined;
  /** The selected connection's address the list row carries (its entry, connection and locator). */
  address: Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId: TriageSourceInstanceIdV1; lastKnownLocator: TriageEntryLocatorV1 }>;
  task: TriageListTaskFactsV1;
  onApplied(): Promise<void>;
}>): React.ReactElement | null {
  const context = useSurfaceContext();
  const text = usePluginTranslation();
  const unavailable = useTriageTaskExecutionUnavailable();
  const write = useTriageTaskCommit(props.onApplied, props.address);
  const [open, setOpen] = React.useState(false);
  const { task, address, sourceName } = props;
  const { transitionRead } = write;
  const held = write.result?.kind === 'uncertain' && transitionRead === null;
  const disabled = unavailable || write.busy || write.checking || held;
  const internal = isInternalTaskReferenceV1(address.entryRef);
  const shown = readTriageTaskWriteStatus(write, address.sourceInstanceId, task.version);
  const workflow = useTaskTransitionFields(write, { ...address, expectedVersion: internal ? shown.version : undefined }, disabled, 'row', sourceName);
  const declared = resolveTriageSourceTaskOperationV1(context.targetedContributions, address.entryRef.source, 'transition') !== undefined;
  const transitions = transitionRead?.transitions ?? task.transitions ?? [];
  const dropped = React.useContext(TriageTaskStatusDropEditor);
  const selectTransition = workflow.select;
  React.useEffect(() => {
    if (dropped === null) return;
    dropped.consume();
    const transition = transitions.find(candidate => candidate.id === dropped.transitionId);
    if (declared && transition !== undefined) selectTransition(transition);
  }, [declared, dropped, selectTransition, transitions]);
  const shownState = transitionRead?.state ?? shown.state;
  const category = shownState === undefined ? task.category : triageTaskStatusCategoryV1(shownState);
  if (category === null) return null;
  if (!declared || (transitions.length === 0 && !held)) return <TaskStatusGlyph category={category} />;
  const statusLabel = shownState === undefined ? task.statusLabel : shownState.nativeLabel ?? null;
  const statusWord = statusLabel === null ? text(`plugins.triage.tasks.${category}`, TASK_CATEGORY_WORDS[category])
    : presentTriageStatusWordV1(statusLabel, text);
  const actionCategory = shown.pending === undefined ? category : task.settledCategory ?? task.category;
  const completing = actionCategory === 'completed' || actionCategory === 'canceled' || transitionRead !== null ? undefined : task.completingTransitionId;
  if (held) return <Popover open={open} onOpenChange={setOpen} trigger={statusWord}
    triggerTaskStatus={category} triggerAccessibilityLabel={`${text('plugins.triage.tasks.write.checkAgain', 'Check again')}, ${statusWord}`}>
    <TaskWriteNotice result={write.result} checking={write.checking} onCheckAgain={write.checkAgain} sourceUrl={address.lastKnownLocator.webUrl}
      context={{ sourceName, operation: 'edit', target: write.progress }} />
  </Popover>;
  // Keep the host control mounted while its preparation publishes the shared busy state.
  if (workflow.form !== null) return workflow.form;
  if (completing !== undefined && transitions.length === 1) {
    const transition = transitions.find(candidate => candidate.id === completing);
    return <IconButton icon={<TaskStatusGlyph category={category} />} disabled={disabled}
      accessibilityLabel={`${text('plugins.triage.tasks.complete', 'Mark as done')}, ${statusWord}`}
      {...(transition === undefined ? { onPress: () => undefined } : (transition.requiredFields?.length ?? 0) > 0
        ? { onPress: () => workflow.select(transition) } : { action: workflow.action<void>(transition) })} />;
  }
  const transitionLabel = text('plugins.triage.tasks.transition', 'Change status');
  const storedStatusLabel = shownState === undefined ? task.storedStatusLabel ?? statusLabel : statusLabel;
  const menu = taskStatusMenu(transitions, { label: storedStatusLabel, state: transitionRead?.state }, transitionLabel, workflow.action<string>, text,
    internal && task.relations?.children?.total !== 0);
  const statusControlLabel = `${transitionLabel}, ${statusWord}`;
  const statusAccessibilityLabel = transitionRead?.fieldsUnconfirmed !== true ? statusControlLabel
    : `${statusControlLabel}. ${taskTransitionFieldsUnconfirmed(text)}`;
  return <Menu open={open && !disabled} onOpenChange={(next) => setOpen(next && !disabled)} disabled={disabled}
    trigger={statusWord} triggerTaskStatus={category} triggerAccessibilityLabel={statusAccessibilityLabel}
    items={menu.items} radioGroups={menu.radioGroups}
    onSelect={(id) => { const transition = transitions.find(candidate => candidate.id === id);
      if (transition !== undefined && id !== menu.currentId) workflow.select(transition); }} />;
}

/** Pre-index task creation choices in O(N) so multi-connection disambiguation and group bucketing never scan O(N^2). */
export function indexTriageTaskPlaceChoicesV1<
  TChoice extends Readonly<{ family: string; group: string; source: Readonly<{ sourceInstanceId: string }> }>,
>(choices: readonly TChoice[]): Readonly<{
  multiConnectionFamilies: ReadonlySet<string>;
  choicesByGroup: ReadonlyMap<string, readonly TChoice[]>;
}> {
  const familyInstances = new Map<string, string | null>();
  const multiConnectionFamilies = new Set<string>();
  const choicesByGroup = new Map<string, TChoice[]>();
  for (let i = 0; i < choices.length; i += 1) {
    const choice = choices[i]!;
    const instanceId = choice.source.sourceInstanceId;
    const seen = familyInstances.get(choice.family);
    if (seen === undefined) {
      familyInstances.set(choice.family, instanceId);
    } else if (seen !== null && seen !== instanceId) {
      familyInstances.set(choice.family, null);
      multiConnectionFamilies.add(choice.family);
    }
    let groupRows = choicesByGroup.get(choice.group);
    if (groupRows === undefined) {
      groupRows = [];
      choicesByGroup.set(choice.group, groupRows);
    }
    groupRows.push(choice);
  }
  return { multiConnectionFamilies, choicesByGroup };
}

function hasUnappliedTaskDraft(result: TriageTaskWriteResultV1 | null | undefined): boolean {
  return result?.kind === 'applied' && (result.unappliedNotes !== undefined || (result.unappliedFields?.length ?? 0) > 0);
}

export function TriageCreateTaskFields(props: Readonly<{
  sources: readonly TriageMountedConfiguredSourceV1[];
  sourcesLoaded: boolean;
  sourcesUnavailableReason: string | null;
  sourceSnapshot?: TriageListWindowSnapshotV1;
  draft?: TriageTaskDraftV1;
  /** Existing scoped handoff identity keeps uncertain creates held across pane remounts. */
  draftId?: string;
  /** Existing admitted window evidence; no lookup or provider read just to suggest Where. */
  suggestionRows?: readonly TriageListRowV1[];
  onApplied(): Promise<void>;
  onClose(): void;
  /** The source created the task: the draft becomes that task's detail in place. */
  onCreated?(created: TriageCreatedTask): void;
  /** The draft is the page (a phone): its band names the page, and the destination is a chip leading the draft. */
  pushed?: boolean;
}>): React.ReactElement {
  const context = useSurfaceContext();
  const host = usePluginHostApi();
  const assigneeLabels = useTriageSelfAssigneeLabel(context.accountScope?.accountId);
  const text = usePluginTranslation();
  const pluralCount = useTriagePluralCount();
  const machineUnavailable = useTriageTaskExecutionUnavailable();
  const handoffScope = usePluginUiEphemeralSharedScope();
  const [form] = React.useState(() => readTriageTaskDraftForm(handoffScope, props.draftId) ?? createTriageTaskDraftForm(props.draft));
  const { fields: draft, where, linkSession, leftOut, participant } = React.useSyncExternalStore(form.subscribe, form.getSnapshot, form.getSnapshot);
  const setDraft = (update: (previous: typeof draft) => typeof draft) => form.update({ fields: update(form.getSnapshot().fields) });
  const setWhere = (value: typeof where | ((previous: typeof where) => typeof where)) =>
    form.update({ where: typeof value === 'function' ? value(form.getSnapshot().where) : value });
  const write = useTriageTaskCommit(props.onApplied, props.draftId === undefined ? undefined : { draftId: props.draftId });
  const linkedSession = useLinkedSessionOpen();
  const origin = props.draft?.origin;
  const sessionTarget = props.draft?.linkSession ?? origin?.sessionId;
  const originDiscussion = props.draft?.originDiscussion;
  const keptQuotes = React.useMemo(() => originDiscussion?.quotes.filter(quote => !leftOut.has(quote.messageId)) ?? [],
    [originDiscussion, leftOut]);
  const originContext = <Stack gap="small">
    {props.draft?.originError === undefined ? null : <TriageTaskOriginLink origin={props.draft.originError} />}
    {props.draft?.originReview === undefined ? null : <TriageTaskReviewOriginLink origin={props.draft.originReview} />}
    {origin === undefined ? null : <Stack gap="small">
    {/* The message this task comes from, as one quiet line: its Session and its words, cut to the line. Pressing it
        opens that Session; the whole quote still travels with the draft. */}
    {origin.quote === undefined || origin.quote.trim() === ''
      ? <Text variant="meta" tone="secondary" value={text('plugins.triage.tasks.draft.fromSession', 'From {session}', { session: origin.sessionTitle ?? origin.sessionId })} />
      : <ReplyQuote kind="message" source={{
        state: 'available', label: origin.sessionTitle ?? text('plugins.triage.surface.actions.untitledSession', 'Untitled Session'),
        text: origin.quote,
        onPress: () => { void linkedSession.open(origin.sessionId, origin.serverId); },
      }} />}
    {origin.repository === undefined ? null : <Text variant="meta" tone="secondary"
      value={text('plugins.triage.tasks.draft.repository', 'Session repository: {repository}', { repository: origin.repository.repository })} />}
    </Stack>}
  </Stack>;
  // What was said, under who said it, stands between the title and the person's own notes, as it is saved.
  const discussionQuotes = originDiscussion === undefined ? null : <Stack gap="large" style={TASK_DRAFT_QUOTES_STYLE}>
    {keptQuotes.map(quote => <TriageDiscussionQuote key={quote.messageId} author={quote.author} authorAccountId={quote.authorAccountId} words={quote.text}
      trailing={<IconButton icon={<Icon name="close" size="small" tone="secondary" />} disabled={write.busy}
        accessibilityLabel={text('plugins.triage.tasks.draft.leaveOutQuote', 'Leave out what {author} said', { author: quote.author })}
        onPress={() => form.update({ leftOut: new Set([...form.getSnapshot().leftOut, quote.messageId]) })} />} />)}
    {leftOut.size === 0 ? null : <Row gap="none" align="center" style={TASK_DRAFT_LEFT_OUT_STYLE}>
      <Text variant="meta" tone="secondary" value={pluralCount('tasks.draft.leftOut', leftOut.size,
        { one: '{count} message left out', other: '{count} messages left out' })} />
      <Button variant="plain" size="small" title={text('plugins.triage.tasks.draft.putBack', 'Put back')} disabled={write.busy}
        onPress={() => form.update({ leftOut: new Set() })} />
    </Row>}
  </Stack>;
  // A source that names its places (a repository, team or project) offers those; any other offers one place per task
  // kind it creates. The source decides every place, its operands and why one can't be used.
  const placeReads = useTriageTaskCreationPlaces();
  const [placeQuery, setPlaceQuery] = React.useState('');
  const sourceEntries = React.useMemo(() => props.sources.map((source) => {
    const create = resolveTriageSourceTaskOperationV1(context.targetedContributions, source.configured.instance.source, 'create');
    return { source, create, descriptor: readTriageSourceDescriptorV1(context, source.configured.instance.source, text),
      places: create === undefined ? undefined : resolveTriageSourceTaskOperationV1(context.targetedContributions, source.configured.instance.source, 'listCreationPlaces') };
  }), [props.sources, context, text]);
  type SourceEntry = (typeof sourceEntries)[number];
  type TaskKind = NonNullable<SourceEntry['descriptor']>['kinds'][number];
  const cannotCreate = text('plugins.triage.tasks.where.cannotCreate', 'Tasks can’t be created here');
  const familyOf = (entry: SourceEntry) => entry.descriptor?.displayName ?? entry.source.displayLabel;
  const groupOf = (entry: SourceEntry, kind: TaskKind | undefined) => entry.places === undefined || kind === undefined ? familyOf(entry)
    : text('plugins.triage.tasks.where.group', '{source} {kinds}', { source: familyOf(entry),
      kinds: readTriageKindNameInSentenceV1(kind.pluralDisplayName ?? kind.displayName ?? kind.id, context.locale) });
  const makeChoice = (entry: SourceEntry, kind: TaskKind, place?: TriageTaskCreationPlaceV1) => {
    const supportsKind = entry.create !== undefined && kind.taskCapabilities?.createFields?.includes('title') === true;
    // A place the source refuses but can refine (a Jira project without its issue type) opens its own places instead.
    const expandable = place?.refusal !== undefined && place.childScopeId !== undefined;
    const supportsCreate = supportsKind && place?.refusal === undefined;
    return { value: JSON.stringify([entry.source.sourceInstanceId, kind.id, place?.id ?? null]), source: entry.source, kind, place,
      family: familyOf(entry), group: groupOf(entry, kind), title: place?.label ?? kind.displayName ?? kind.id, expandable,
      note: !supportsKind ? cannotCreate : place?.refusal === undefined ? null : place.refusal.message ?? (expandable ? null : cannotCreate),
      supportsCreate, disabled: (!supportsCreate && !(supportsKind && expandable)) || machineUnavailable };
  };
  type PlaceChoice = ReturnType<typeof makeChoice>;
  const sourceEntryById = React.useMemo(
    () => new Map(sourceEntries.map((entry) => [entry.source.sourceInstanceId, entry])),
    [sourceEntries],
  );
  const choices = React.useMemo(() => sourceEntries.flatMap((entry): PlaceChoice[] => {
    const kinds = (entry.descriptor?.kinds ?? []).filter((kind) => kind.task === true);
    if (entry.places === undefined) return kinds.map(kind => makeChoice(entry, kind));
    const kindById = new Map(kinds.map((kind) => [kind.id, kind]));
    const places = placeReads.pages.get(triageTaskCreationPlacesKeyV1(entry.source.sourceInstanceId, undefined, placeQuery))?.places ?? [];
    const enabled: PlaceChoice[] = [];
    const disabled: PlaceChoice[] = [];
    for (const place of places) {
      const kind = kindById.get(place.kindId);
      if (kind === undefined) continue;
      const choice = makeChoice(entry, kind, place);
      // The places a task can go lead, in the source's order; the ones it refuses follow, still saying why, so a
      // person never scrolls past a run of unusable repositories to reach theirs.
      if (choice.disabled) disabled.push(choice);
      else enabled.push(choice);
    }
    if (disabled.length > 0) enabled.push(...disabled);
    return enabled;
  }), [sourceEntries, placeReads.pages, placeQuery, machineUnavailable, text, context.locale]);
  const creatable = React.useMemo(() => {
    const list: Array<{ source: SourceEntry['source']['configured']['instance']['source']; sourceInstanceId: string; kindId: string }> = [];
    for (const choice of choices) {
      if (choice.supportsCreate && choice.place === undefined) {
        list.push({
          source: choice.source.configured.instance.source,
          sourceInstanceId: choice.source.sourceInstanceId,
          kindId: choice.kind.id,
        });
      }
    }
    return list;
  }, [choices]);
  const defaultPlace = where === undefined ? defaultTriageTaskDraftPlaceV1(creatable, props.sourceSnapshot) : undefined;
  // The chosen place is kept as the source said it, so it stays chosen whatever page of places is in view.
  const chosen = React.useMemo(() => {
    const selection = where !== undefined ? where : defaultPlace === undefined ? null
      : { sourceInstanceId: defaultPlace.sourceInstanceId, kindId: defaultPlace.kindId };
    if (selection === null) return undefined;
    const entry = sourceEntryById.get(selection.sourceInstanceId);
    const kind = entry?.descriptor?.kinds.find(candidate => candidate.task === true && candidate.id === selection.kindId);
    return entry === undefined || kind === undefined || (entry.places !== undefined) !== (selection.place !== undefined) ? undefined
      : makeChoice(entry, kind, selection.place);
  }, [where, defaultPlace?.sourceInstanceId, defaultPlace?.kindId, sourceEntryById, machineUnavailable, text, context.locale]);
  const chosenEntry = chosen === undefined ? undefined : sourceEntryById.get(chosen.source.sourceInstanceId);
  const child = where?.child;
  // A chosen place's own places refine it: its creation details (a repository), a value it sets (a Linear team's
  // projects), or a narrower place (a Jira project's issue types). Read once it is chosen, never for every place.
  const childScopeId = chosen?.place?.childScopeId;
  const childPage = childScopeId === undefined || chosen === undefined ? undefined
    : placeReads.pages.get(triageTaskCreationPlacesKeyV1(chosen.source.sourceInstanceId, childScopeId));
  const children = childPage?.places ?? [];
  const self = children.length === 1 && children[0]!.id === chosen?.place?.id ? children[0] : undefined;
  const fields = chosen?.kind.taskCapabilities?.createFields ?? [];
  const placeFields = new Set(chosen?.place === undefined ? [] : Object.keys(chosen.place.fields));
  const childFields = new Set(children.flatMap(candidate => Object.keys(candidate.fields)).filter(field => !placeFields.has(field)));
  const refineField = self !== undefined || childFields.size !== 1 ? undefined
    : fields.find(field => childFields.has(field) && (TRIAGE_TASK_PROPERTY_FIELDS_V1 as readonly string[]).includes(field));
  const readChildren = (scopeId: string | undefined, entry: SourceEntry | undefined) => {
    if (scopeId !== undefined && entry?.places !== undefined) placeReads.read({ instance: entry.source.configured, operation: entry.places, scopeId });
  };
  React.useEffect(() => {
    if (childScopeId === undefined || chosenEntry?.places === undefined) return;
    if (childPage?.status === 'ready' && childPage.nextCursor !== undefined) {
      placeReads.read({ instance: chosenEntry.source.configured, operation: chosenEntry.places, scopeId: childScopeId, more: true });
    } else if (childPage === undefined) readChildren(childScopeId, chosenEntry);
  }, [childScopeId, chosenEntry?.places, childPage, placeReads.read]);
  // A source's places are read while the person is choosing one: the Where list, or the place chip's menu.
  const [placeOpen, setPlaceOpen] = React.useState(false);
  const crumbSlot = React.useContext(TriageTaskDraftCrumbSlotContext);
  // The crumb this render drew (none while the places are being chosen), handed to the band after it commits.
  const crumb = React.useRef<React.ReactNode>(null);
  crumb.current = null;
  React.useLayoutEffect(() => { crumbSlot?.publish(crumb.current); });
  React.useLayoutEffect(() => () => { crumbSlot?.publish(null); }, [crumbSlot]);
  // The notes' Rich / Raw choice stands quietly in the foot, beside Cancel and Create (polish-1130 §4).
  const notesMode = useMarkdownEditorModeControl();
  const choosing = chosen === undefined || placeOpen;
  React.useEffect(() => {
    if (!choosing) return;
    for (const entry of sourceEntries) {
      if (entry.places !== undefined) {
        const page = placeReads.pages.get(triageTaskCreationPlacesKeyV1(entry.source.sourceInstanceId, undefined, placeQuery));
        if (page !== undefined && !(placeQuery.trim() && page.status === 'ready' && page.nextCursor !== undefined)) continue;
        placeReads.read({ instance: entry.source.configured, operation: entry.places, query: placeQuery,
          ...(placeQuery.trim() && page?.status === 'ready' && page.nextCursor !== undefined ? { more: true } : {}) });
      }
    }
  }, [choosing, sourceEntries, placeReads.read, placeQuery, placeReads.pages]);
  const assigneeScope = (child ?? chosen?.place)?.assigneeDirectoryScopeId;
  const assigneePage = assigneeScope === undefined || chosen === undefined ? undefined
    : placeReads.pages.get(triageTaskCreationPlacesKeyV1(chosen.source.sourceInstanceId, assigneeScope, undefined, true));
  const readAssignees = () => {
    if (assigneeScope !== undefined && chosenEntry?.places !== undefined) {
      placeReads.read({ instance: chosenEntry.source.configured, operation: chosenEntry.places,
        scopeId: assigneeScope, includeAssignees: true });
    }
  };
  const assigneeChoices = assigneePage?.places.find(place => place.id === assigneeScope)?.taskFieldChoices?.assigneeIds;
  const happier = chosen !== undefined && sameTriageSourceIdentity(chosen.source.configured.instance.source, INTERNAL_TASK_SOURCE_V1);
  const accountAssigneeDirectory = useTriageAssigneeDirectory({ scope: context.accountScope, happier,
    ...(chosen?.kind.taskCapabilities?.fieldChoices === true ? { otherwise: { status: 'unavailable' as const,
      unavailableLabel: text('plugins.triage.tasks.assignees.afterCreate', 'Assign people once the task is created') } } : {}) });
  const assigneeDirectory = assigneeScope === undefined ? accountAssigneeDirectory : {
    choices: assigneeChoices ?? accountAssigneeDirectory?.choices ?? [],
    state: {
      status: assigneeChoices !== undefined ? 'ready' as const : assigneePage?.status === 'failed' || assigneePage?.status === 'ready'
        ? 'unavailable' as const : 'loading' as const,
      onOpen: readAssignees,
      ...(assigneePage?.status === 'failed' ? { retry: readAssignees } : {}),
    },
  };
  const assigneeNames = useTriageAssigneeNames(assigneeLabels, assigneeDirectory);
  const [pickerUnsupported, setPickerUnsupported] = React.useState(false);
  const [pendingPickerPlace, setPendingPickerPlace] = React.useState<string | null>(null);
  const picker = React.useRef<{ abort: AbortController; opened: boolean } | null>(null);
  const submittedParticipant = React.useRef<TaskExecutableParticipant | null>(null);
  const accountScope = context.accountScope;
  const includeAccountPeople = happier && accountScope !== undefined && fields.includes('assigneeIds');
  const peopleDirectory = !happier && fields.includes('assigneeIds') ? assigneeDirectory : undefined;
  const pickerDirectory = peopleDirectory?.state;
  const pickerPlace = JSON.stringify([context.accountScope, chosen?.source.sourceInstanceId, assigneeScope]);
  const pickerPending = pendingPickerPlace === pickerPlace;
  const canPickParticipant = props.onCreated !== undefined
    && props.draft?.originError === undefined && props.draft?.originReview === undefined
    && !pickerUnsupported && host.version().methods.includes('selectActionInput');
  React.useEffect(() => () => {
    picker.current?.abort.abort();
    picker.current = null;
  }, [pickerPlace]);
  const presentParticipants = (active: NonNullable<typeof picker.current>) => {
    active.opened = true;
    const people = (peopleDirectory?.choices ?? []).map(({ id, label }) => ({ id, label }));
    void host.selectActionInput({ hostAction: { action: 'session.spawn_new', projection: 'taskParticipant' }, people,
      ...(includeAccountPeople ? { includeAccountPeople: true,
        ...(originDiscussion === undefined ? {} : {
          discussionAccountIds: originDiscussion.participantAccountIds ?? null,
          ...(originDiscussion.hasCollectiveGrant ? { discussionHasCollectiveGrant: true } : {}),
        }) } : {}),
    }, { signal: active.abort.signal }).then(result => {
      if (active.abort.signal.aborted || result.kind === 'cancelled') return;
      if (result.kind !== 'taskParticipant') {
        setPickerUnsupported(true);
        return;
      }
      const choice = result.choice;
      if (choice?.kind === 'person' && !includeAccountPeople && !people.some(person => person.id === choice.id)) return;
      form.update({ participant: choice, fields: { ...form.getSnapshot().fields, assigneeIds: choice?.kind === 'person' ? [choice.id] : [] } });
    }).catch((error: unknown) => {
      if (active.abort.signal.aborted) return;
      if (isPluginError(error) && (error.code === 'invalid_payload' || error.code === 'unsupported_method')) {
        setPickerUnsupported(true);
        return;
      }
      return presentTriageMountedUiActionFailure(host, error, text);
    }).finally(() => {
      if (picker.current !== active) return;
      picker.current = null;
      setPendingPickerPlace(null);
    });
  };
  // Only a source whose people are still loading opens the list later than its press.
  React.useEffect(() => {
    const active = picker.current;
    if (!pickerPending || active === null || active.opened || pickerDirectory?.status === 'loading') return;
    presentParticipants(active);
  });
  const openParticipant = () => {
    if (picker.current !== null) return;
    picker.current = { abort: new AbortController(), opened: false };
    pickerDirectory?.onOpen?.();
    setPendingPickerPlace(pickerPlace);
    // Within the press, so the list hangs from this button.
    if (pickerDirectory === undefined || pickerDirectory.status === 'ready') presentParticipants(picker.current);
  };
  const candidates = React.useMemo(() => triageTaskRelationCandidatesV1(props.suggestionRows ?? []), [props.suggestionRows]);
  const allPlaces = choices.map(choice => ({ source: choice.source.configured.instance.source, sourceInstanceId: choice.source.sourceInstanceId,
    kindId: choice.kind.id }));
  const suggestions = React.useMemo(() => suggestTriageTaskDraftPlacesV1(origin?.repository, props.suggestionRows ?? [], allPlaces),
    [origin?.repository, props.suggestionRows, choices]);
  const recent = React.useMemo(() => recentTriageTaskDraftPlaceV1(props.suggestionRows ?? []), [props.suggestionRows]);
  // A place matches a window fact by its connection, kind and, when the source names places, the place itself.
  const matches = (choice: PlaceChoice, fact: Readonly<{ sourceInstanceId: string; kindId: string; scopeUnitId?: string }>) =>
    fact.sourceInstanceId === choice.source.sourceInstanceId && fact.kindId === choice.kind.id
      && (choice.place === undefined || fact.scopeUnitId === choice.place.id);
  const recentChoice = recent === undefined ? undefined : choices.find(choice => !choice.disabled && matches(choice, recent));
  const sourcesReady = props.sourcesLoaded && props.sourcesUnavailableReason === null;
  const canChoose = sourcesReady && sourceEntries.some(entry => entry.create !== undefined
    && (entry.descriptor?.kinds ?? []).some(kind => kind.task === true && kind.taskCapabilities?.createFields?.includes('title') === true));
  const needsChild = chosen !== undefined && chosen.expandable && child === undefined;
  const selfRefusal = self?.refusal === undefined ? null : self.refusal.message ?? cannotCreate;
  const titleFocus = usePluginUiFocusTarget();
  const titleReady = chosen !== undefined && canChoose && !chosen.disabled;
  React.useEffect(() => {
    if (titleReady) titleFocus.focus();
  }, [titleReady, titleFocus]);
  // The place sets where the task goes; the draft never offers those fields as typed ids.
  const draftFields = fields.filter(field => chosen?.place === undefined || (field !== 'scopeId' && field !== 'projectId'));
  const notes = typeof draft.body === 'string' ? draft.body : '';
  const unsupportedBody = (notes.length > 0 || keptQuotes.length > 0) && !fields.includes('body');
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const { multiConnectionFamilies, choicesByGroup } = React.useMemo(
    () => indexTriageTaskPlaceChoicesV1(choices),
    [choices],
  );
  const { placeSourcesByGroup, placeGroups } = React.useMemo(() => {
    const byGroup = new Map<string, SourceEntry[]>();
    const groupSet = new Set<string>();
    for (let i = 0; i < sourceEntries.length; i += 1) {
      const entry = sourceEntries[i]!;
      if (entry.create === undefined && entry.places === undefined) continue;
      const firstTaskKind = (entry.descriptor?.kinds ?? []).find((kind) => kind.task === true);
      const group = groupOf(entry, firstTaskKind);
      if (entry.create !== undefined) groupSet.add(group);
      if (entry.places !== undefined) {
        let list = byGroup.get(group);
        if (list === undefined) {
          list = [];
          byGroup.set(group, list);
        }
        list.push(entry);
      }
    }
    for (const group of choicesByGroup.keys()) groupSet.add(group);
    return { placeSourcesByGroup: byGroup, placeGroups: [...groupSet] };
  }, [sourceEntries, choicesByGroup, text, context.locale]);
  const suggestedChoiceKeys = React.useMemo(() => {
    const set = new Set<string>();
    for (let i = 0; i < suggestions.length; i += 1) {
      const s = suggestions[i]!;
      set.add(`${s.sourceInstanceId}\0${s.kindId}\0${s.scopeUnitId ?? ''}`);
    }
    return set;
  }, [suggestions]);
  const isSuggestedChoice = (choice: PlaceChoice): boolean => {
    if (suggestedChoiceKeys.size === 0) return false;
    if (choice.place !== undefined) {
      return suggestedChoiceKeys.has(`${choice.source.sourceInstanceId}\0${choice.kind.id}\0${choice.place.id}`);
    }
    return suggestions.some(suggestion => matches(choice, suggestion));
  };
  // A row is the place; the connection is named only where two connections would otherwise read alike.
  const connectionShown = (choice: PlaceChoice) => multiConnectionFamilies.has(choice.family);
  const placeSubtitle = (choice: PlaceChoice) => {
    const note = choice.note ?? (isSuggestedChoice(choice)
      ? text('plugins.triage.tasks.where.suggested', 'Suggested from this Session') : null);
    const parts = [...(connectionShown(choice) ? [choice.source.displayLabel] : []), ...(note === null ? [] : [note])];
    return parts.length === 0 ? undefined : parts.join(' · ');
  };
  const mark = (choice: PlaceChoice) =>
    <TriageSourceMark source={choice.source.configured.instance.source} />;
  const unappliedFields = write.result?.kind === 'applied' ? write.result.unappliedFields : undefined;
  React.useEffect(() => {
    if (chosen !== undefined && write.result?.kind === 'applied' && !hasUnappliedTaskDraft(write.result) && (props.draft?.originError === undefined || write.originErrorLink === 'linked')
      && (props.draft?.originReview === undefined || write.reviewLink === 'linked')
      && (props.draft?.originError !== undefined || props.draft?.originReview !== undefined)) props.onCreated?.({
      entryRef: { source: chosen.source.configured.instance.source, ...write.result.observation.localRef },
      sourceInstanceId: chosen.source.sourceInstanceId,
    });
  }, [write.result, write.originErrorLink, write.reviewLink, props.draft?.originError, props.draft?.originReview]);
  const settled = write.busy || write.result?.kind === 'uncertain' || write.result?.kind === 'applied';
  const choose = (choice: PlaceChoice, refinement?: TriageTaskCreationPlaceV1) => {
    if (settled) return;
    const sourceChanged = chosen !== undefined && (chosen.source.sourceInstanceId !== choice.source.sourceInstanceId
      || !sameTriageSourceIdentity(chosen.source.configured.instance.source, choice.source.configured.instance.source));
    setDraft(previous => {
      const next: Record<string, unknown> = { ...previous, initialStatusId: undefined };
      if (sourceChanged) {
        for (const field of ['assigneeIds', 'labelIds', 'parent', 'scopeId', 'projectId', 'priority', 'estimate']) delete next[field];
      } else {
        const nextScope = (refinement ?? choice.place)?.assigneeDirectoryScopeId;
        if (nextScope !== assigneeScope && (nextScope !== undefined || assigneeScope !== undefined)) {
          const directory = nextScope === undefined ? undefined
            : placeReads.pages.get(triageTaskCreationPlacesKeyV1(choice.source.sourceInstanceId, nextScope, undefined, true))
              ?.places.find(place => place.id === nextScope)?.taskFieldChoices?.assigneeIds;
          const eligible = new Set(directory?.map(person => person.id));
          const retained = Array.isArray(previous.assigneeIds)
            ? previous.assigneeIds.filter((id): id is string => typeof id === 'string' && eligible.has(id))
            : [];
          if (retained.length > 0) next.assigneeIds = retained;
          else delete next.assigneeIds;
        }
      }
      return next;
    });
    setWhere({ sourceInstanceId: choice.source.sourceInstanceId, kindId: choice.kind.id,
      ...(choice.place === undefined ? {} : { place: choice.place }), ...(refinement === undefined ? {} : { child: refinement }) });
  };
  const readPlacePage = (entry: SourceEntry, scopeId?: string, more?: true) => {
    if (entry.places === undefined) return;
    placeReads.read({ instance: entry.source.configured, operation: entry.places,
      ...(scopeId === undefined ? { query: placeQuery } : { scopeId }), ...(more === undefined ? {} : { more }) });
  };
  const placeFailure = (page: TriageTaskCreationPlacesPageV1) => describeTriageSourceFailureV1(page.failure ?? null,
    text('plugins.triage.tasks.where.failed', 'These places couldn’t be read'), text);
  const placePageAction = (page: TriageTaskCreationPlacesPageV1 | undefined, entry: SourceEntry | undefined, scopeId?: string) => {
    if (entry?.places === undefined || page === undefined || page.status === 'loading') return null;
    if (page.status === 'failed') return {
      kind: 'retry' as const, label: text('plugins.triage.surface.views.retry', 'Retry'), subtitle: placeFailure(page),
      run: () => readPlacePage(entry, scopeId),
    };
    return page.nextCursor === undefined ? null : {
      kind: 'more' as const, label: text('plugins.triage.tasks.where.more', 'Show more places'),
      run: () => readPlacePage(entry, scopeId, true),
    };
  };
  // The draft stands in the detail's place under the pane's own "New task" title (lab `tasks-create`, decision 10):
  // Recent first, then each source's places under its name; a place that can't be used says why. A place the source
  // must narrow first opens its own places beneath it. Choosing one opens its form (lab `tasks-form`), with one Create.
  const query = placeQuery.trim().toLocaleLowerCase(context.locale);
  const matchesPlaceQuery = (part: string) => part.toLocaleLowerCase(context.locale).includes(query);
  const found = (choice: PlaceChoice) => query.length === 0 || choice.place !== undefined
    || [choice.group, choice.title, ...(connectionShown(choice) ? [choice.source.displayLabel] : [])].some(matchesPlaceQuery);
  if (chosen === undefined || !canChoose || needsChild) {
    const placeRow = (choice: PlaceChoice, key: string, detail?: string) => {
      const subtitle = placeSubtitle(choice);
      const name = connectionShown(choice) ? `${choice.title}, ${choice.source.displayLabel}` : choice.title;
      const open = choice.expandable && expanded === choice.value;
      return <Item key={key} icon={mark(choice)} title={choice.title} accessibilityRole="button" {...(detail === undefined ? {} : { detail })}
        disabled={choice.disabled || settled} accessibilityLabel={name} {...(subtitle === undefined ? {} : { accessibilityHint: subtitle, subtitle })}
        {...(choice.expandable ? { accessibilityExpanded: open } : {})}
        onPress={() => {
          if (choice.disabled || settled) return;
          if (!choice.expandable) { choose(choice); return; }
          setExpanded(open ? null : choice.value);
          if (!open) readChildren(choice.place?.childScopeId, sourceEntryById.get(choice.source.sourceInstanceId));
        }} />;
    };
    // A refused place's own places, under it: each is chosen as that place, narrowed.
    const refinements = (choice: PlaceChoice) => {
      if (!choice.expandable || expanded !== choice.value || choice.place?.childScopeId === undefined) return null;
      const page = placeReads.pages.get(triageTaskCreationPlacesKeyV1(choice.source.sourceInstanceId, choice.place.childScopeId));
      const entry = sourceEntryById.get(choice.source.sourceInstanceId);
      return <React.Fragment key={`${choice.value}-places`}>
        {(page?.places ?? []).map(narrower => {
          const subtitle = narrower.refusal === undefined ? choice.title : narrower.refusal.message ?? cannotCreate;
          return <Item key={`${choice.value}-${narrower.id}`} title={narrower.label} accessibilityRole="button"
          accessibilityLabel={narrower.label} accessibilityHint={subtitle} subtitle={subtitle}
          disabled={narrower.refusal !== undefined || settled} onPress={() => { if (narrower.refusal === undefined) choose(choice, narrower); }} />;
        })}
        {placesStatus(page, entry, choice.place.childScopeId)}
      </React.Fragment>;
    };
    // What the source said about its places, in the list itself: still reading, more to show, or why none came.
    const placesStatus = (page: TriageTaskCreationPlacesPageV1 | undefined, entry: SourceEntry | undefined, scopeId?: string) => {
      if (entry?.places === undefined || page === undefined) return null;
      if (page.status === 'loading') return <LoadingState key={`${entry.source.sourceInstanceId}-${scopeId ?? ''}-status`} layout="line"
        title={text('plugins.triage.tasks.where.loading', 'Reading places…')} />;
      const action = placePageAction(page, entry, scopeId);
      if (action === null) return null;
      if (action.kind === 'retry') return <ErrorState key={`${entry.source.sourceInstanceId}-${scopeId ?? ''}-status`} kind="unavailable" layout="line"
        title={action.subtitle} onRetry={action.run} />;
      return <Item key={`${entry.source.sourceInstanceId}-${scopeId ?? ''}-more`} accessibilityRole="button"
        title={action.label} tone="secondary" onPress={action.run} />;
    };
    const shownChoicesByGroup = new Map<string, PlaceChoice[]>();
    const shownGroups: string[] = [];
    for (let i = 0; i < placeGroups.length; i += 1) {
      const group = placeGroups[i]!;
      const groupChoices = choicesByGroup.get(group);
      const matchedChoices = groupChoices ? (query.length === 0 ? [...groupChoices] : groupChoices.filter(found)) : [];
      const groupSources = placeSourcesByGroup.get(group);
      const hasPendingSource = groupSources !== undefined && groupSources.some(
        (entry) => placeReads.pages.get(triageTaskCreationPlacesKeyV1(entry.source.sourceInstanceId, undefined, placeQuery))?.status !== 'ready',
      );
      if (matchedChoices.length > 0 || hasPendingSource) {
        shownGroups.push(group);
        shownChoicesByGroup.set(group, matchedChoices);
      }
    }
    return <Stack gap="none" style={TASK_DRAFT_FILL_STYLE}>
      <ScrollArea style={TASK_DRAFT_FILL_STYLE} contentContainerStyle={TRIAGE_FOOT_ROOM_STYLE_V1}><Stack gap="medium">
        {originContext}
        {discussionQuotes}
        <TaskWriteNotice result={write.result} sessionLink={write.sessionLink} sessionLinkFailure={write.sessionLinkFailure}
          context={{ sourceName: chosen?.family, operation: 'create' }}
          sourceUrl={write.result?.kind === 'uncertain' ? write.result.observation?.locator.webUrl : undefined} />
        <Text variant="body" tone="secondary" value={text('plugins.triage.tasks.where.purpose', 'Where does it belong? It’s created there and stays there.')} />
        {props.sourcesUnavailableReason !== null ? <ErrorState kind="unavailable" layout="line"
          title={text('plugins.triage.tasks.sourcesUnavailable', 'Task sources are unavailable')}
          description={props.sourcesUnavailableReason} />
          : !props.sourcesLoaded ? <LoadingState layout="line" title={text('plugins.triage.surface.sources.loading', 'Reading your sources…')} />
          : !canChoose ? <EmptyState layout="line" title={text('plugins.triage.tasks.noCreateSource', 'Add a source that supports creating tasks in Sources.')} />
          : <>
            <Form.TextField presentation="field" label={text('plugins.triage.tasks.where.search', 'Search places')}
              placeholder={text('plugins.triage.tasks.where.search', 'Search places')} value={placeQuery}
              onChange={value => {
                // A late Happier tasks default must not replace a place search already in progress.
                if (where === undefined && value.trim() !== '') setWhere(null);
                setPlaceQuery(value);
              }} />
            {shownGroups.length === 0 ? <EmptyState layout="line" title={text('plugins.triage.tasks.where.noMatch', 'No place matches')} /> : null}
            {recentChoice === undefined || query.length > 0 ? null : <ItemGroup title={text('plugins.triage.tasks.where.recent', 'Recent')} surface="none">
              {placeRow(recentChoice, `recent-${recentChoice.value}`, text('plugins.triage.tasks.where.lastUsed', 'Last used'))}
            </ItemGroup>}
            {shownGroups.map((group) => <ItemGroup key={group} title={group} surface="none">
              {(shownChoicesByGroup.get(group) ?? []).flatMap((choice) => [placeRow(choice, choice.value), refinements(choice)])}
              {(placeSourcesByGroup.get(group) ?? [])
                .map(entry => placesStatus(placeReads.pages.get(triageTaskCreationPlacesKeyV1(entry.source.sourceInstanceId, undefined, placeQuery)), entry))}
            </ItemGroup>)}
          </>}
      </Stack></ScrollArea>
      <DetailsPaneFooter>
        <Row justify="flex-end"><Button title={text('plugins.triage.tasks.cancel', 'Cancel')} variant="plain" size="small" disabled={write.busy} onPress={props.onClose} /></Row>
      </DetailsPaneFooter>
    </Stack>;
  }
  const locked = chosen.disabled || unsupportedBody || settled;
  // Create waits for a place the source accepts; the draft itself stays editable meanwhile.
  const held = locked || selfRefusal !== null;
  const initialStatus = projectTriageTaskDraftStatusV1({ statuses: chosen.kind.taskCapabilities?.initialStatuses,
    value: draft.initialStatusId, text, onChange: initialStatusId => setDraft(previous => ({ ...previous, initialStatusId })) });
  // The draft's typed properties are the detail's own property list, limited to what this place accepts; a change
  // here only edits the draft. Nothing is written until Create.
  const draftValues: Partial<TriageTaskFieldsV1> = {
    ...(draftFields.includes('assigneeIds') ? { assigneeIds: [] } : {}), ...(draftFields.includes('labelIds') ? { labelIds: [] } : {}),
    ...(draftFields.includes('blockedBy') ? { blockedBy: [] } : {}),
    ...Object.fromEntries((['scopeId', 'projectId', 'priority', 'dueDate', 'estimate', 'parent'] as const)
      .filter(field => draftFields.includes(field)).map(field => [field, null])),
    ...Object.fromEntries(Object.entries(draft).filter(([field]) => field !== 'title' && field !== 'body' && field !== 'initialStatusId')),
  } as Partial<TriageTaskFieldsV1>;
  const assignedPerson = Array.isArray(draftValues.assigneeIds) ? draftValues.assigneeIds[0] : undefined;
  const matchesAssignee = participant?.kind === 'person' && participant.id === assignedPerson;
  const personToAsk = includeAccountPeople && matchesAssignee
    && participant.id !== accountScope.accountId ? { scope: accountScope, person: participant } : null;
  const setDraftFields = (next: TriageTaskFieldsV1) => setDraft(previous => ({ ...previous, ...next }));
  const properties = projectTriageTaskPropertiesV1({
    fields: canPickParticipant ? draftFields.filter(field => field !== 'assigneeIds') : draftFields,
    values: draftValues, candidates, assigneeLabels: assigneeNames,
    source: chosen.source.configured.instance.source,
    assigneeFace: renderTriageAssigneeFace, commit: setDraftFields, text, locale: context.locale,
    ...(assigneeDirectory === undefined ? {} : { assigneeDirectory }) });
  if (initialStatus.property !== null) properties.unshift(initialStatus.property);
  // The value the place's own places set (a Linear team's project) is picked from them, by name.
  if (refineField !== undefined && childScopeId !== undefined) properties.push({ id: refineField, label: triageTaskFieldTitleV1(text, refineField),
    value: child?.label ?? null, editor: { kind: 'choice', value: child?.id ?? null, searchable: true,
      choices: children.map(candidate => ({ id: candidate.id, label: candidate.label,
        ...(candidate.refusal === undefined ? {} : { subtitle: candidate.refusal.message ?? cannotCreate }) })),
      directory: childPage?.status === 'failed' ? { status: 'unavailable', unavailableLabel: describeTriageSourceFailureV1(childPage.failure ?? null,
        text('plugins.triage.tasks.where.failed', 'These places couldn’t be read'), text), retry: () => readChildren(childScopeId, chosenEntry) }
        : { status: childPage?.status === 'ready' ? 'ready' : 'loading' },
      onCommit: id => setWhere(previous => previous === undefined || previous === null ? previous : { ...previous,
        child: id === null ? undefined : children.find(candidate => candidate.id === id && candidate.refusal === undefined) }) } });
  const blockers = draftFields.includes('blockedBy')
    ? projectTriageTaskBlockersV1({ blockedBy: draftValues.blockedBy ?? [], candidates, text, pluralCount, commit: setDraftFields }) : null;
  const title = typeof draft.title === 'string' ? draft.title : '';
  const prepareCreate = () => {
    const trimmed = title.trim();
    if (trimmed.length === 0 || held || pickerPending || !sourcesReady) return null;
    const chosenFields = Object.fromEntries(Object.entries(draftValues).filter(([field, value]) => draftFields.includes(field as TriageTaskFieldV1)
      && (field !== 'assigneeIds' || personToAsk === null)
      && value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0)));
    // The place's operands go to the source unchanged: its fields, then its narrower place's, and its opaque place id.
    const placeId = child?.placeId ?? chosen.place?.placeId;
    const body = formatDiscussionTaskBody(keptQuotes, notes);
    const prepared = write.prepare(TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1, { v: 1,
      source: chosen.source.configured.instance.source, sourceInstanceId: chosen.source.sourceInstanceId,
      kindId: chosen.kind.id, fields: { ...chosenFields, ...chosen.place?.fields, ...child?.fields, title: trimmed,
        ...(fields.includes('body') && body.length > 0 ? { body } : {}),
        ...(fields.includes('discussion') && originDiscussion !== undefined
          ? { discussion: { serverId: originDiscussion.serverId, discussionId: originDiscussion.discussionId } } : {}),
      }, ...(placeId === undefined ? {} : { placeId }),
      ...(initialStatus.initialStatusId === undefined ? {} : { initialStatusId: initialStatus.initialStatusId }),
      ...(sessionTarget !== undefined && linkSession ? { linkSession: sessionTarget } : {}),
      ...(props.draft?.originError === undefined ? {} : { originError: props.draft.originError }),
      ...(props.draft?.originReview === undefined ? {} : { originReview: props.draft.originReview }) });
    if (prepared !== null) submittedParticipant.current = participant?.kind === 'person' ? null : participant;
    return prepared;
  };
  const finishCreatedPerson = async (assign: typeof write.assignCreatedTaskPerson, result: TriageTaskWriteResultV1 | null | undefined) => {
    const saved = await assign();
    if (saved !== undefined && !hasUnappliedTaskDraft(result)) props.onCreated?.(saved);
  };
  const settleCreate: typeof write.settle = execution => {
    const result = write.settle(execution, personToAsk !== null);
    const worker = submittedParticipant.current;
    submittedParticipant.current = null;
    if (result?.kind === 'applied' && personToAsk !== null) {
      void finishCreatedPerson(() => write.assignCreatedTaskPerson({ ...personToAsk,
        sourceInstanceId: chosen.source.configured.instance.sourceInstanceId }), result);
      return result;
    }
    // A partial origin link stays here with its created identity; repair never resubmits Create.
    if (result?.kind === 'applied' && !hasUnappliedTaskDraft(result) && props.draft?.originError === undefined && props.draft?.originReview === undefined) props.onCreated?.({
      entryRef: { source: chosen.source.configured.instance.source, ...result.observation.localRef },
      sourceInstanceId: chosen.source.configured.instance.sourceInstanceId,
      ...(worker === null || (happier && result.observation.snapshot.version === undefined) ? {} : { start: {
        participant: worker,
        ...(result.observation.snapshot.version === undefined ? {} : { expectedVersion: result.observation.snapshot.version }),
      } }),
    });
    return result;
  };
  const narrowerPlaces = self === undefined && refineField === undefined ? children : [];
  const narrower = refineField === undefined ? child ?? narrowerPlaces.find(candidate => candidate.placeId === chosen.place?.placeId) : undefined;
  const narrowerId = (place: TriageTaskCreationPlaceV1) => JSON.stringify([chosen.value, place.id]);
  const placeName = [chosen.family, ...(chosen.family === chosen.source.displayLabel || chosen.place !== undefined ? [] : [chosen.source.displayLabel]),
    ...(chosen.place === undefined ? [] : [chosen.place.label]), ...(narrower === undefined ? [] : [narrower.label])].join(' · ');
  // The planned audience stands beside what the draft will save, before the person presses Create.
  const audiencePerson = write.createdTaskPerson?.person ?? personToAsk?.person;
  const quoteReaders = !happier && (keptQuotes.length === 0 || !fields.includes('body')) ? null : <Row gap="small" align="center">
    <Icon name="watch" size="small" tone="secondary" />
    <Text variant="meta" tone="secondary" testID="triage-task-draft-quote-readers"
      value={happier
        ? audiencePerson === undefined ? text('plugins.triage.tasks.draft.visibleToYou', 'Visible to only you')
          : text('plugins.triage.tasks.draft.visibleToPerson', 'Visible to you and {name}, who gets “Can edit”', { name: audiencePerson.label })
        : text('plugins.triage.tasks.draft.visibleInPlace', 'Visible to everyone who can read {place}', { place: placeName })} />
  </Row>;
  const placeLocked = settled;
  // Beside the list the destination is the first crumb of the pane's band ("Happier tasks ▾ › New task"); pushed
  // (a phone) the band names the page, and the destination is a chip leading the draft, with no crumb arrow.
  // A draft that is its own page has one head line at every width, and there the place is the control it is on a phone.
  const ownPage = crumbSlot?.ownPage === true;
  const destinationInBand = crumbSlot !== null && (ownPage || props.pushed !== true);
  const menuGroups = [...new Set([...placeGroups, ...(narrowerPlaces.length === 0 ? [] : [chosen.group])])];
  const placePageActions = new Map<string, () => void>();
  const destinationGroups = menuGroups.map(group => ({ id: group, accessibilityLabel: group,
      items: [...(choicesByGroup.get(group) ?? []).filter(found).map(choice => {
        const subtitle = placeSubtitle(choice);
        return { id: choice.value, label: choice.title, kind: 'radio' as const, radioGroupId: TASK_PLACE_GROUP_ID,
          disabled: choice.disabled, ...(subtitle === undefined ? {} : { subtitle }) };
      }), ...(group !== chosen.group ? [] : narrowerPlaces.filter(place => matchesPlaceQuery(place.label) || matchesPlaceQuery(place.refusal?.message ?? '')).map(place => ({ id: narrowerId(place), label: place.label,
        kind: 'radio' as const, radioGroupId: TASK_PLACE_GROUP_ID, disabled: place.refusal !== undefined,
        ...(place.refusal?.message === undefined ? {} : { subtitle: place.refusal.message }) }))),
      ...(placeSourcesByGroup.get(group) ?? []).flatMap(entry => {
        const page = placeReads.pages.get(triageTaskCreationPlacesKeyV1(entry.source.sourceInstanceId, undefined, placeQuery));
        const action = placePageAction(page, entry);
        if (action === null) return [];
        const id = `${action.kind}-places:${entry.source.sourceInstanceId}`;
        placePageActions.set(id, action.run);
        return [{ id, kind: 'action' as const, label: action.label,
          ...(action.kind === 'retry' ? { subtitle: action.subtitle } : {}), keepMenuOpen: true }];
      })] })).filter(group => group.items.length > 0);
  const selectedPlaceId = narrower === undefined ? chosen.value : narrowerId(narrower);
  const placeRadios = destinationGroups.flatMap(group => group.items.filter(item => item.kind === 'radio'));
  // Where it goes is a crumb that opens the places, by source, anchored to it (polish-1130 §4): the pane's band says
  // "[mark] Happier tasks ▾ › New task" and the draft stays where it is. A place the source must narrow first opens
  // the Where list at it.
  const destination = (
    <Row gap="xsmall" align="center">
      <Menu open={placeOpen && !placeLocked} onOpenChange={next => { setPlaceQuery(''); setPlaceOpen(next && !placeLocked); }}
        disabled={placeLocked} trigger={placeName}
        {...(destinationInBand && !ownPage
          ? { triggerDisclosure: true, triggerTextVariant: 'label' as const,
            triggerContent: <Row gap="xsmall" align="center">{mark(chosen)}<Text variant="label" value={placeName} numberOfLines={1} /></Row> }
          : { triggerAppearance: 'control' as const, triggerMark: mark(chosen), triggerDisclosure: !placeLocked })}
        triggerAccessibilityLabel={text('plugins.triage.tasks.where.changeNamed', 'Where: {place}. Change', { place: placeName })}
        testID={TRIAGE_TASK_DRAFT_DESTINATION_TEST_ID_V1}
        groups={destinationGroups}
        showGroupLabels
        radioGroups={placeRadios.length === 0 ? [] : [{ id: TASK_PLACE_GROUP_ID,
          accessibilityLabel: text('plugins.triage.tasks.where.label', 'Where'),
          selectedId: placeRadios.some(item => item.id === selectedPlaceId) ? selectedPlaceId : null }]}
        search={{ value: placeQuery, onValueChange: setPlaceQuery, when: placeSourcesByGroup.size === 0 ? 'long' : 'always', filter: false }}
        onSelect={(id) => {
          const readPage = placePageActions.get(id);
          if (readPage !== undefined) { readPage(); return; }
          const refinement = narrowerPlaces.find(place => narrowerId(place) === id);
          if (refinement !== undefined && !placeLocked && refinement.refusal === undefined) { choose(chosen, refinement); return; }
          const next = choices.find(choice => choice.value === id);
          if (next === undefined || id === chosen.value || placeLocked) return;
          if (next.expandable) {
            setPlaceOpen(false);
            choose(next);
            setExpanded(next.value);
            return;
          }
          choose(next);
        }} />
      {destinationInBand && !ownPage ? <Icon name="forward" size="small" tone="secondary" /> : null}
    </Row>
  );
  crumb.current = destinationInBand ? destination : null;
  // Status, Assignee, Labels and Due date are pills on one row, the same pills a task's detail wears; Parent and
  // Blocked by wait behind the pills' ⋯ until set (the property owner marks them), chosen there in one step.
  const pills = blockers === null ? properties : [...properties, blockers.property()];
  const whoDoesIt = text('plugins.triage.tasks.whoDoesIt', 'Who does it');
  const participantLabel = (participant?.kind !== 'person' || matchesAssignee ? participant?.label : undefined)
    ?? (assignedPerson === undefined ? null
      : assigneeNames?.get(assignedPerson) ?? assigneeDirectory?.choices.find(person => person.id === assignedPerson)?.label ?? assignedPerson);
  const participantPill = canPickParticipant ? <Button title={participantLabel ?? whoDoesIt}
    accessibilityLabel={participantLabel === null ? whoDoesIt : `${whoDoesIt}, ${participantLabel}`}
    icon={participant?.kind === 'person' || (participant === null && participantLabel !== null) ? renderTriageAssigneeFace(participantLabel ?? whoDoesIt, happier ? assignedPerson : undefined) : <Icon name="assigned" />}
    variant="secondary" size="small" opensChoice awaited={participantLabel === null} disabled={locked} busy={pickerPending && pickerDirectory?.status === 'loading'}
    onPress={openParticipant} /> : null;
  // The draft is the task's detail before it exists (lab `create-*`, polish-1130): the title, the notes written in
  // place as the document they become, then the place's own properties. Create is pinned at the foot.
  return <Stack gap="none" style={TASK_DRAFT_FILL_STYLE}>
    <ScrollArea style={TASK_DRAFT_FILL_STYLE} contentContainerStyle={TRIAGE_FOOT_ROOM_STYLE_V1}>
      <Stack gap="large">
        {originContext}
        {write.originErrorLink !== 'failed' && write.originErrorLink !== 'unknown' ? null : <Stack gap="small">
          <Banner tone="warning" title={text('plugins.triage.tasks.origin.partial', 'The task was created, but its origin link is not confirmed. Repair the link without creating another task.')} />
          <TaskWriteFailureDetails result={write.originErrorLinkFailure} />
          <Action.Control action={TRIAGE_TASKS_SET_ORIGIN_ERROR_ACTION_LOCAL_ID_V1} variant="secondary"
            title={text('plugins.triage.tasks.origin.repair', 'Repair origin link')} disabled={write.busy}
            controller={{ prepare: write.prepareOriginRepair, onSettled: execution => { write.settleOriginRepair(execution); } }} />
        </Stack>}
        {write.reviewLink !== 'failed' && write.reviewLink !== 'unknown' ? null : <Stack gap="small">
          <Banner tone="warning" title={text('plugins.triage.tasks.review.partial', 'The task was created, but its Review link is not confirmed. Repair the link without creating another task.')} />
          <TaskWriteFailureDetails result={write.reviewLinkFailure} />
          <Action.Control action={TRIAGE_TASKS_SET_ORIGIN_REVIEW_ACTION_LOCAL_ID_V1} variant="secondary"
            title={text('plugins.triage.tasks.review.repair', 'Repair Review link')} disabled={write.busy}
            controller={{ prepare: write.prepareReviewRepair, onSettled: execution => { write.settleReviewRepair(execution); } }} />
        </Stack>}
        <Stack gap="small">
          {destinationInBand ? null : <Row>{destination}</Row>}
          {selfRefusal === null ? null : <Text variant="meta" tone="warning" value={selfRefusal} />}
          <Form.TextField presentation="document" documentRole="title" multiline label={text('plugins.triage.tasks.taskTitle', 'Title')}
            focusTarget={titleFocus}
            placeholder={text('plugins.triage.tasks.draft.titlePlaceholder', 'Task title')} value={title} required disabled={locked}
            onChange={value => setDraft(previous => ({ ...previous, title: value }))} onSubmitEditing={() => undefined}
            testID={TRIAGE_TASK_DRAFT_TITLE_TEST_ID_V1} />
          {discussionQuotes}
          {happier && write.createdTaskShareFailure !== null ? null : quoteReaders}
          {!fields.includes('body') ? null : <MarkdownEditor presentation="document" modeControl={notesMode} accessibilityLabel={text('plugins.triage.tasks.body', 'Notes')}
            placeholder={text('plugins.triage.tasks.draft.notesPlaceholder', 'Add notes, or type / for blocks…')} disabled={locked}
            value={typeof draft.body === 'string' ? draft.body : ''} onChange={value => setDraft(previous => ({ ...previous, body: value }))} />}
        </Stack>
        {pills.length === 0 && participantPill === null ? null : <PropertyList key={assigneeScope === undefined ? undefined : JSON.stringify([chosen?.source.sourceInstanceId, assigneeScope])} presentation="pills" items={pills} disabled={locked}
          leading={participantPill} {...(initialStatus.property === null ? {} : { leadingAfter: initialStatus.property.id })}
          accessibilityLabel={text('plugins.triage.tasks.properties', 'Task properties')} testID={TRIAGE_TASK_PROPERTIES_TEST_ID_V1} />}
        {sessionTarget === undefined ? null : <Item title={text('plugins.triage.tasks.draft.linkSession', 'Link this Session')}
          accessory={<Toggle label={text('plugins.triage.tasks.draft.linkSession', 'Link this Session')} value={linkSession} onChange={value => form.update({ linkSession: value })}
            disabled={placeLocked} />} />}
        {write.result?.kind === 'applied' && write.result.unappliedNotes !== undefined ? <Banner tone="warning"
          title={text('plugins.triage.tasks.draft.notesNotSaved', 'The existing task kept its notes. The notes in this draft were not added.')} /> : null}
        {unappliedFields?.length ? <Banner tone="warning"
          title={text('plugins.triage.tasks.draft.fieldsNotSaved', 'The existing task kept these fields: {fields}.',
            { fields: unappliedFields.map(field => triageTaskFieldTitleV1(text, field)).join(', ') })} /> : null}
        <TaskWriteNotice result={write.result} sessionLink={write.sessionLink} sessionLinkFailure={write.sessionLinkFailure}
          context={{ sourceName: chosen.family, operation: 'create' }}
          sourceUrl={write.result?.kind === 'uncertain' ? write.result.observation?.locator.webUrl : undefined} />
        {write.createdTaskPerson?.failure == null ? null : <Stack gap="small">
          <TaskWriteFailureDetails result={write.createdTaskShareFailure} />
          <TaskWriteFailureDetails result={write.createdTaskPerson.failure} />
          <Button variant="secondary" size="small" title={text('plugins.triage.surface.bulk.retry', 'Try again')}
            disabled={write.busy} onPress={() => { void finishCreatedPerson(write.assignCreatedTaskPerson, write.result); }} />
        </Stack>}
        {!unsupportedBody ? null : <TaskWriteNotice result={{ kind: 'refused', reason: 'unsupportedField' }} />}
      </Stack>
    </ScrollArea>
    {/* The crumb names the destination and Create is the only way it reaches it, so the foot says nothing more. No
        destination declares attachments, so there is no attach control (owner decision 10). */}
    <DetailsPaneFooter>
      {/* Where the notes' mode and the two actions do not fit one line (a phone in German), the actions take the next
          line whole: a squeezed button broke its label inside the word. */}
      <Row gap="small" align="center" wrap>
        {/* A task from a Discussion starts with others' words; how its notes are written matters once there are some. */}
        {fields.includes('body') && (originDiscussion === undefined || draft.body) ? <MarkdownEditorModeToggle control={notesMode} /> : null}
        <Row gap="small" align="center" style={TASK_DRAFT_ACTIONS_STYLE}>
          <Button title={text('plugins.triage.tasks.cancel', 'Cancel')} variant="plain" size="small" disabled={write.busy} onPress={props.onClose} />
          <Action.Control action={TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1}
            title={personToAsk !== null ? text('plugins.triage.tasks.createAndAsk', 'Create and ask')
              : participant === null || participant.kind === 'person' ? text('plugins.triage.tasks.create', 'Create task')
              : text('plugins.triage.tasks.createAndStart', 'Create and start')} variant="primary"
            disabled={held || pickerPending || title.trim().length === 0} controller={{ prepare: prepareCreate, onSettled: settleCreate }} />
        </Row>
      </Row>
    </DetailsPaneFooter>
  </Stack>;
}

/** How a job says a relation of one of its Tasks: its own words, and who has each related Task. */
export type TriageTaskRelationInJobV1 = Readonly<{ emptyLabel: string; addLabel: string; whoHas: (entryKey: string) => React.ReactNode;
  /** Work on it has begun: what it waits for no longer changes. */
  begun: boolean;
  /** The Tasks beside it that it may wait for, in the job's order. */
  near: readonly string[];
  /** What it can never wait for: itself, what waits for it, and what it is a part of. */
  never: ReadonlySet<string>;
  /** The picker's heading, and what writes a new Task beside this one that it then waits for. */
  heading: string;
  create?: React.ComponentProps<typeof RelationList>['add'] extends infer Add ? Add extends Readonly<{ create?: infer Create }> ? Create : never : never;
}>;

/** One of a task's relations as a chapter of the detail's story: its list, and the source's fact about it. */
export type TriageTaskRelationChapterV1 = Readonly<{
  title: string;
  /** The relation's list. Untitled inside a story chapter that names it; titled where it stands as its own section. */
  list(placement: 'chapter' | 'section', inJob?: TriageTaskRelationInJobV1): React.ReactElement;
  summary?: string;
  /** Nothing stands in it, and nothing is being said there: a page that has a better place for the first one leaves it out. */
  empty?: boolean;
  /** How many of its Tasks still hold this one. */
  open?: number;
}>;

/** Where the detail places a task's parts (lab t1: status leads the action row, relations are chapters). */
export type TriageEditTaskPlacementV1 = Readonly<{
  assigneeNames?: ReadonlyMap<string, string | null> | undefined;
  linkedDiscussion?: TriageLinkedTaskDiscussion;
  /**
   * What the entry is, leading its one action row: a task's Status button (a menu of the source's own workflow), then
   * its properties as pills (polish-1130 §2: Assignee, Labels…), each opening its own picker; for an entry that is not
   * a task, or a task its source gives no Status control, its state and what its source read, read-only. Given the
   * row's verbs, the pills fill the first line up to them and wrap back to the first pill's edge (round 2, decision
   * 13). `null` when there is nothing to lead with.
   */
  lead: ((trailing?: React.ReactNode) => React.ReactElement) | null;
  /** A transition's fields and the last write's outcome (and, in the `story` placement, the properties), under the action row. */
  controls: React.ReactElement | null;
  /** Blocked by and Sub-tasks, as the story's numbered chapters; `null` when the source did not read that relation. */
  relations: Readonly<{ blockedBy: TriageTaskRelationChapterV1 | null; subTasks: TriageTaskRelationChapterV1 | null }>;
  /** Opens the title-and-notes editor (held while a write or read is in flight); `null` when this source cannot edit them. */
  edit: Readonly<{ open(): void; disabled: boolean; label: string }> | null;
  /** The open title-and-notes editor, shown where the notes are until it is saved or cancelled. */
  form: React.ReactElement | null;
  /** How the Task is tested, in its own section under the notes; `null` while nothing is said there. */
  tested?: Readonly<{ title: string; value: string; edit: TriageEditTaskPlacementV1['edit']; form: React.ReactElement | null }> | null;
  /**
   * The source's own move to a completed status that needs no extra fields ("Accept" on work that came back), through the same
   * transition write the Status menu uses; `null` when the task is already completed or the source offers none.
   */
  complete?: Readonly<{ label: string; action: string; controller: PluginUiActionControlController; disabled: boolean;
    /** The last press found something newer than what it said yes to. */
    changed?: boolean;
    /** The settled correction can be accepted as it stands. */
    acceptSettledWork?: true }> | null;
  /** A finished Happier Task's own move back to a state that waits to be begun, through the same write as the Status menu. */
  reopen?: Readonly<{ action: string; controller: PluginUiActionControlController; disabled: boolean }> | null;
  /** An open Happier Task's "Mark as done" in the menu: the Status menu's own choice. `null` while the page already offers it. */
  markDone?: Readonly<{ label: string; disabled: boolean; action: PluginUiActionBinding<string> }> | null;
  askForChange?: TriageTaskChangeRequestControlV1;
  changeDraftKey?: string;
  /** The press that ends the source's entry; filled where it is the next thing to do. */
  sourceCompletion?: ((variant: 'primary' | 'secondary') => React.ReactNode) | null;
  /** What that press came to, said beside it. */
  sourceCompletionNotice?: React.ReactNode;
  storyClose?: TriageStoryCloseV1;
  sourceCompletionNeedsFields?: boolean;
}>;

const NO_RELATION_CANDIDATES: ReturnType<typeof triageTaskRelationCandidatesV1> = new Map();
const NO_TASK_RELATIONS: TriageEditTaskPlacementV1['relations'] = Object.freeze({ blockedBy: null, subTasks: null });

/**
 * Where a task's own controls sit in its detail. Both placements lead the action row with the Status and the property
 * pills (polish-1130 §2). `header` (Tasks, lab t1): a transition's fields and the write's outcome sit above the story.
 * `story` (PRs & Issues, lab merged-detail-issue): they are facts in the story's first step. The list page that opens
 * the detail decides it; every other host keeps the Tasks placement.
 */
export const TriageTaskControlsPlacementContext = React.createContext<'header' | 'story'>('header');

/** Isolated leaf editor for Title & Notes so keystrokes never re-render `TriageEditTaskScope`. */
function TriageTaskTextEditor(props: Readonly<{
  form: TaskTextDraft;
  address: Readonly<{ v: 1; entryRef: TriageEntryRefV1; sourceInstanceId: TriageSourceInstanceIdV1; lastKnownLocator: TriageEntryLocatorV1 }>;
  textFields: readonly TaskWrittenField[];
  canEdit: boolean;
  disabled: boolean;
  valuesNotice: React.ReactElement | null;
  write: ReturnType<typeof useTriageTaskCommit>;
  sourceName?: string;
  sourceUrl?: string;
  onClose: () => void;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const editor = React.useSyncExternalStore(props.form.subscribe, props.form.getSnapshot, props.form.getSnapshot);
  const { base, draft } = editor;
  const [issues, setIssues] = React.useState<Record<string, string>>({});
  const changedText = (current: typeof editor, fields: typeof props.textFields = TASK_WRITTEN_FIELDS) => Object.fromEntries(fields
    .filter(field => !pluginJsonValuesEqual(current.draft[field], current.base.fields[field]))
    .map(field => [field, current.draft[field]]));
  const isDirty = Object.keys(changedText(editor, props.textFields)).length > 0;
  React.useLayoutEffect(() => {
    void host.setUnsavedChanges(isDirty).catch(() => undefined);
  }, [host, isDirty]);
  React.useLayoutEffect(() => () => {
    void host.setUnsavedChanges(false).catch(() => undefined);
  }, [host]);
  const editText = (field: TaskWrittenField, value: string) => {
    props.form.update(previous => ({ ...previous, draft: { ...previous.draft, [field]: value } }));
    setIssues({});
  };
  const prepareSaveText = () => {
    if (!props.canEdit || props.disabled) return null;
    const fields = TriageTaskFieldsV1Schema.safeParse(changedText(editor, props.textFields));
    if (!fields.success) {
      setIssues(Object.fromEntries(fields.error.issues.map(issue => [String(issue.path[0]),
        text('plugins.triage.tasks.invalidField', 'Check this value before saving.')])));
      return null;
    }
    if (Object.keys(fields.data).length === 0) { cancel(); return null; }
    return props.write.prepare(TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1, { ...props.address, fields: fields.data,
      ...(base.version === undefined ? {} : { expectedVersion: base.version }) });
  };
  const conflict = isTaskVersionConflict(props.write.result);
  const cancel = () => {
    props.write.dismissConflict();
    props.onClose();
  };
  const checkAgain = async () => {
    const { applied, rebase } = await props.write.checkAgain();
    if (applied || (!conflict && rebase !== null)) props.onClose();
    else if (rebase !== null) props.form.update(current => ({ base: rebase, draft: { ...rebase.fields, ...changedText(current) } }));
  };
  const currentValue = (field: TaskWrittenField) => {
    if (!conflict || props.write.rebase === null || pluginJsonValuesEqual(draft[field], base.fields[field])) return null;
    const label = text('plugins.triage.tasks.write.currentField', 'Current {field}', { field: triageTaskFieldTitleV1(text, field) });
    return <Form.Field label={label}>
      <Text selectable value={base.fields[field] || text('plugins.triage.tasks.write.emptyField', 'Empty')} />
    </Form.Field>;
  };
  const textHeld = props.disabled || !props.canEdit || props.write.busy;
  const draftTitle = typeof draft.title === 'string' ? draft.title : '';
  return <Stack gap="small" testID={TRIAGE_TASK_TEXT_EDITOR_TEST_ID_V1}>
    {props.valuesNotice}
    {!props.textFields.includes('title') ? null : <Form.TextField required label={triageTaskFieldTitleV1(text, 'title')}
      disabled={textHeld} value={draftTitle} onChange={value => editText('title', value)} />}
    {issues.title === undefined ? null : <Form.ValidationMessage message={issues.title} />}
    {currentValue('title')}
    {!props.textFields.includes('body') ? null : <Form.Field label={triageTaskFieldTitleV1(text, 'body')} disabled={textHeld}
      {...(issues.body === undefined ? {} : { issue: issues.body })}>
      <MarkdownEditor accessibilityLabel={triageTaskFieldTitleV1(text, 'body')} disabled={textHeld}
        value={typeof draft.body === 'string' ? draft.body : ''} onChange={value => editText('body', value)} />
    </Form.Field>}
    {currentValue('body')}
    {!props.textFields.includes('howTested') ? null : <Form.TextField presentation="field" multiline minLines={2} autoFocus
      label={triageTaskFieldTitleV1(text, 'howTested')} disabled={textHeld}
      value={typeof draft.howTested === 'string' ? draft.howTested : ''} onChange={value => editText('howTested', value)} />}
    {issues.howTested === undefined ? null : <Form.ValidationMessage message={issues.howTested} />}
    {currentValue('howTested')}
    <Form.Actions>
      <Action.Control action={TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1} title={text('plugins.triage.tasks.save', 'Save changes')}
        disabled={textHeld || (props.textFields.includes('title') && draftTitle.trim().length === 0)}
        controller={{ prepare: prepareSaveText, onSettled: execution => {
          if (props.write.settle(execution)?.kind === 'applied') props.onClose();
        } }} />
      <Button title={text('plugins.triage.tasks.cancel', 'Cancel')} variant="secondary" disabled={props.write.busy} onPress={cancel} />
    </Form.Actions>
    <TaskWriteNotice result={props.write.result} sessionLink={props.write.sessionLink} sessionLinkFailure={props.write.sessionLinkFailure} checking={props.write.checking} onCheckAgain={checkAgain}
      context={{ sourceName: props.sourceName, operation: 'edit', target: props.write.progress }}
      sourceUrl={props.sourceUrl} />
  </Stack>;
}

/**
 * Exact editable values belong to the source read, never to the bounded display projection.
 *
 * One owner holds the editor's state; the detail decides where its two parts sit. Key it per entry instance so a
 * different entry never inherits another one's draft.
 */
export function TriageEditTaskScope(props: Readonly<{
  row: TriageListRowV1; instance?: TriageConfiguredSourceInstanceV1; disabled: boolean; onApplied: TriageDetailRefresh;
  startedTaskReadyForReview?: boolean;
  stoppedWord?: string;
  taskVersion?: number;
  reportDetail?: Pick<InternalTaskDetailDataV1, 'notes' | 'state' | 'claim' | 'earlierResult' | 'acceptance' | 'ask' | 'assignedAgent'>;
  changeRequest?: Readonly<{ entry: TriageTaskChangeRequestEntryV1; anchorTask: TriageTaskChangeRequestEntryV1['entryRef']; task: Readonly<{ taskId: string; ownerAccountId?: string; completedAt?: number }> }>;
  /**
   * The detail's read is still out. A tabbed story's first step will carry the properties, so until it can claim them
   * they wait unseen rather than standing above the tabs and leaving when the story lands (N17, the deep-link frame).
   */
  reading?: boolean;
  /** Complete edit values supplied by the mounted exact-entry read owner. */
  taskFields?: TriageTaskFieldsV1;
  /** What assignees and labels can be set to, from the same read, when the source declares a directory. */
  taskFieldChoices?: TriageTaskFieldChoicesV1;
  /** The Agent this task is assigned to, by name, when its owner says an Agent has it. */
  assignedAgent?: string;
  /** That Agent's own mark, beside its name. */
  assignedAgentMark?: React.ReactNode;
  /** Canonical detail relationship evidence, not a second relation lookup or store. */
  linkedSessionIds?: readonly string[];
  /** The rows the window already holds: what a parent or blocker can be chosen from, and how they are named. */
  relationRows?: readonly TriageListRowV1[];
  /** `relationRows` is still being read: a relation picker opens and says so until its candidates arrive. */
  relationRowsLoading?: boolean;
  taskInventory?: TriageTaskInventory;
  readParentKeys?: (() => ReadonlySet<string>) | null;
  /** The page already names what the Task stands inside: its parent waits behind the properties' menu. */
  parentNamed?: boolean;
  /** The person's yes to the work that came back has landed. */
  prepareAccept?: (signal: AbortSignal) => Promise<(() => void) | null> | undefined;
  children(placement: TriageEditTaskPlacementV1): React.ReactElement;
}>): React.ReactElement {
  const context = useSurfaceContext();
  const host = usePluginHostApi();
  const assigneeLabels = useTriageSelfAssigneeLabel(context.accountScope?.accountId);
  const text = usePluginTranslation();
  const pluralCount = useTriagePluralCount();
  const executionUnavailable = useTriageTaskExecutionUnavailable();
  const selected = readTriageSelectedObservationV1(props.row);
  const descriptor = readTriageSourceDescriptorV1(context, props.row.entryRef.source, text);
  const kind = descriptor?.kinds.find((kind) => kind.id === props.row.entryRef.kindId);
  const isTask = kind?.task === true;
  const snapshot = selected?.observation.snapshot;
  const changeRequestPress = React.useRef<Readonly<{
    version: number; kind: 'returned' | 'finished'; recipient: 'agent' | 'person'; taskId: string; send: ReturnType<typeof createTriageTaskChangeRequestV1>;
  }> | null>(null);
  const [reopenRetry, setReopenRetry] = React.useState<Readonly<{
    offer: TriageTaskChangeRequestOfferV1; edition: string;
  }> | null>(null);
  const textDraft = useTriageTaskTextDraft(context.mount, props.row.entryRef, selected?.sourceInstanceId);
  const editingDraft = textDraft.form;
  const editing = editingDraft !== null;
  const [statusOpen, setStatusOpen] = React.useState(false);
  const [saidAtBlockers, setSaidAtBlockers] = React.useState(false);
  /** What the last press on "Close …" came to: as long as it is this task's newest write, it is said beside that button. */
  const [closePress, setClosePress] = React.useState<TaskWriteSettled | null>(null);
  const [changedSincePress, setChangedSincePress] = React.useState(false);
  const preparedMove = React.useRef<Awaited<ReturnType<typeof prepareTriageTaskMove>> | null>(null);
  // A tabbed source's story may carry the properties in its first step; until it claims them they stay above it.
  const [factsClaimed, setFactsClaimed] = React.useState(false);
  const claimFacts = React.useCallback(() => { setFactsClaimed(true); return () => setFactsClaimed(false); }, []);
  const storyPlacement = React.useContext(TriageTaskControlsPlacementContext) === 'story'
    && triageDetailKindHasTabsV1(kind?.detailTabs);
  const write = useTriageTaskCommit(props.onApplied, { entryRef: props.row.entryRef,
    sourceInstanceId: selected?.sourceInstanceId ?? '' }, props.linkedSessionIds);
  const [accessWarning, setAccessWarning] = React.useState<{
    result: typeof write.result;
    message: string;
  } | null>(null);
  const { transitionRead } = write;
  const statusHeld = write.result?.kind === 'uncertain' && transitionRead === null;
  const capabilities = snapshot?.taskCapabilities ?? kind?.taskCapabilities;
  const pendingStatus = selected === null ? undefined
    : readTriageTaskWriteStatus(write, selected.sourceInstanceId, snapshot?.version, snapshot?.state).pending;
  const state = transitionRead?.state ?? pendingStatus ?? snapshot?.state;
  const fields = capabilities?.editFields ?? [];
  const values = write.rebase?.fields ?? props.taskFields ?? null;
  // Missing fields remain unknown; a partial exact read never grants editing of an absent value.
  const editable = values === null ? [] : fields.filter(field => Object.hasOwn(values, field));
  const readFailed = !props.disabled && fields.length > 0 && (values === null || editable.length !== fields.length);
  const workflow = useTaskTransitionFields(write, selected === null ? null : { entryRef: props.row.entryRef,
    sourceInstanceId: selected.sourceInstanceId, lastKnownLocator: selected.observation.locator,
    expectedVersion: isInternalTaskReferenceV1(props.row.entryRef) ? snapshot?.version : undefined },
    props.disabled || executionUnavailable || props.instance === undefined || write.busy || write.checking, 'page', descriptor?.displayName, statusHeld);
  const relationRows = isTask ? props.relationRows : undefined;
  const taskInventory = props.taskInventory;
  const list = taskInventory?.list;
  const inventoryRelations = React.useMemo(() => list === undefined ? undefined : projectTriageTaskInventoryRelationsV1(list), [list]);
  const offeredInventory = taskInventory?.failed ? undefined : inventoryRelations?.candidates;
  const candidates = React.useMemo(
    () => relationRows === undefined && offeredInventory === undefined ? NO_RELATION_CANDIDATES
      : triageTaskRelationCandidatesV1(relationRows ?? [], offeredInventory),
    [relationRows, offeredInventory],
  );
  function readRelated(ref: TriageEntryRefV1): TriageTaskRelationReadV1 | undefined {
    if (taskInventory === undefined || !isInternalTaskReferenceV1(props.row.entryRef) || !isInternalTaskReferenceV1(ref)) return undefined;
    const key = triageEntryRowKey(ref);
    if (inventoryRelations === undefined) {
      const candidate = candidates.get(key);
      if (candidate !== undefined) return { kind: 'named', candidate, refreshFailed: taskInventory.failed };
      return { kind: taskInventory.failed ? 'failed' : 'loading' };
    }
    const candidate = inventoryRelations.candidates.get(key);
    if (candidate !== undefined) return { kind: 'named', candidate, refreshFailed: taskInventory.failed };
    return { kind: taskInventory.failed || inventoryRelations.invalid.has(key) ? 'failed' : 'unavailable' };
  }
  const labelTones = useTriageTaskLabelTones(snapshot?.labelColors, props.onApplied);
  const discussion = isTask ? values?.discussion : undefined;
  const discussionLink = useTaskDiscussion(discussion);
  const discussionDirectory = useTriageTaskDiscussionDirectory(discussion, discussionLink);
  // A source that declares a directory but whose read carried none says so and reads the entry again on request.
  const happierTask = sameTriageSourceIdentity(props.row.entryRef.source, INTERNAL_TASK_SOURCE_V1);
  const taskShareRef = readTriageTaskShareRefV1(props.row.entryRef, context.accountScope);
  const assigneeDirectory = useTriageAssigneeDirectory({ scope: context.accountScope,
    happier: happierTask,
    task: taskShareRef,
    // The source's own name for a sole assignee needs no directory.
    ...(values?.assigneeIds === undefined || (values.assigneeIds.length === 1 && snapshot?.assigneeLabel) ? {} : { assignedIds: values.assigneeIds }),
    ...(capabilities?.fieldChoices === true && props.taskFieldChoices?.assigneeIds === undefined ? { otherwise: { status: 'unavailable' as const,
      unavailableLabel: text('plugins.triage.tasks.assignees.readFailed', 'The people list couldn\u2019t be read'),
      retry: () => { void props.onApplied().catch(() => undefined); } } } : {}) });
  // A task assigned to one person the other owners cannot name keeps the source's own name for them.
  const soleAssigneeId = values?.assigneeIds?.length === 1 ? values.assigneeIds[0] : undefined;
  const changingAssignee = write.pending?.sourceInstanceId === selected?.sourceInstanceId && write.pending?.fields?.assigneeIds !== undefined;
  const shownAssigneeLabel = changingAssignee ? write.pending?.assigneeLabel : snapshot?.assigneeLabel;
  const propertyAssigneeLabels = useTriageAssigneeNames(assigneeLabels, assigneeDirectory,
    soleAssigneeId === undefined || shownAssigneeLabel === undefined ? undefined : { id: soleAssigneeId, name: shownAssigneeLabel });
  const assigneeName = (id: string | undefined) => id === undefined ? undefined
    : props.taskFieldChoices?.assigneeIds?.find(choice => choice.id === id)?.label ?? propertyAssigneeLabels?.get(id) ?? undefined;
  const canEdit = isTask && fields.length > 0
    && resolveTriageSourceTaskOperationV1(context.targetedContributions, props.row.entryRef.source, 'edit') !== undefined;
  // The same provider tree on every path, so a read that lands never remounts the detail under it.
  const place = (placement: TriageEditTaskPlacementV1, facts: TriageStoryFactsV1 | null) => (
    <TriageStoryFactsProvider value={facts}>{props.children({ ...placement, linkedDiscussion: discussionLink,
      ...(happierTask ? { assigneeNames: propertyAssigneeLabels } : {}) })}</TriageStoryFactsProvider>
  );
  // The entry's state as a read-only pill, led by its lifecycle glyph from the one glyph owner the row marks use (open,
  // merged…): what a pull request leads with, and a task whose source offers no Status control (delta check 31).
  const stateGlyph = state === undefined || kind === undefined ? null
    : readTriageEntryGlyphV1(state.presentation, kind.workflowSubject, kind.glyph ?? null);
  const reviewLabel = internalTaskStateV1('ready_for_review').nativeLabel;
  const waitsForReview = (shown: TriageEntryStateV1 | undefined) => sameTriageSourceIdentity(props.row.entryRef.source, INTERNAL_TASK_SOURCE_V1)
    && (shown?.nativeLabel === reviewLabel
      || props.startedTaskReadyForReview === true && shown?.nativeLabel === internalTaskStateV1('started').nativeLabel);
  const displayedStatus = waitsForReview(state) ? reviewLabel : state?.nativeLabel;
  const statePill = displayedStatus === undefined ? [] : [{ id: 'state',
    label: text('plugins.triage.tasks.column.status', 'Status'), value: presentTriageStatusWordV1(displayedStatus, text),
    ...(stateGlyph === null ? {} : { valueLeading: <Icon name={stateGlyph} size="small" tone="secondary"
      testID={`triage-entry-state-glyph:${stateGlyph}`} /> }) }];
  const shownVersion = props.taskVersion;
  // Words that were refused go out again only on the version their own press left behind. Its take carries that version,
  // so the Task's owner refuses it after any other change; a newer version read here withdraws it before.
  const retryPassed = reopenRetry !== null && shownVersion !== undefined && shownVersion > reopenRetry.offer.version;
  React.useEffect(() => {
    if (retryPassed) setReopenRetry(null);
  }, [retryPassed]);
  if (!isTask || selected === null || snapshot === undefined) {
    // An entry that is not a task (a pull request) still leads its action row with what it is: its state, then the
    // assignee and labels its source read, in the same pills, read-only (lab polish-1130 §2, delta check 30 R2a).
    const known = kind === undefined || isTask || snapshot === undefined ? [] : [
      ...statePill,
      ...projectTriageTaskPropertiesV1({ fields: [], values: props.taskFields ?? {}, candidates, text, locale: context.locale,
        assigneeFace: renderTriageAssigneeFace,
        ...(snapshot.assigneeLabel === undefined ? {} : { assigneeLabel: snapshot.assigneeLabel }),
        // No field is editable here, so nothing commits.
        commit: () => undefined }),
    ];
    const lead = known.length === 0 ? null : (trailing?: React.ReactNode) => <PropertyList items={known} presentation="pills"
      trailing={trailing} accessibilityLabel={text('plugins.triage.tasks.properties', 'Task properties')} testID={TRIAGE_TASK_PROPERTIES_TEST_ID_V1} />;
    return place({ lead, controls: null, relations: NO_TASK_RELATIONS, edit: null, form: null }, null);
  }
  const transitions = resolveTriageSourceTaskOperationV1(context.targetedContributions, props.row.entryRef.source, 'transition') === undefined
    ? [] : transitionRead?.transitions ?? capabilities?.transitions ?? [];
  const editVersion = write.rebase === null ? props.taskVersion : write.rebase.version;
  const address = { v: 1 as const, entryRef: props.row.entryRef, sourceInstanceId: selected.sourceInstanceId, lastKnownLocator: selected.observation.locator };
  const editInput = (fields: TriageTaskFieldsV1): TriageEditTaskActionInputV1 => ({
    ...address, fields, ...(editVersion !== undefined && (happierTask || kind?.versionedEdits === true) ? { expectedVersion: editVersion } : {}),
  });
  const pending = props.disabled || executionUnavailable || props.instance === undefined || write.busy || write.checking;
  const disabled = pending || (write.result?.kind === 'uncertain' && write.rebase === null);
  const statusDisabled = pending || statusHeld;
  const offerAccess = (assignee: string | undefined) => {
    const giveTask = assigneeDirectory?.giveTask;
    return happierTask && props.taskFieldChoices?.assigneeIds === undefined && giveTask
      && assignee && assigneeDirectory?.gainingPeople?.has(assignee) ? () => giveTask(assignee) : undefined;
  };
  const giveCurrentAssignee = offerAccess(soleAssigneeId);
  const changedFields = (fields: TriageTaskFieldsV1) => {
    if (!canEdit || disabled || values === null) return null;
    const changed = Object.fromEntries(Object.entries(fields).filter(([field, value]) => editable.includes(field as TriageTaskFieldV1)
      && !pluginJsonValuesEqual(value, values[field as TriageTaskFieldV1])));
    const parsed = TriageTaskFieldsV1Schema.safeParse(changed);
    return parsed.success && Object.keys(parsed.data).length > 0 ? parsed.data : null;
  };
  const commitAssignee = taskShareRef === null || props.taskFieldChoices?.assigneeIds !== undefined ? undefined
    : async (fields: TriageTaskFieldsV1) => {
      const changed = changedFields(fields);
      if (changed === null) return;
      const personId = changed.assigneeIds?.[0];
      const person = personId !== undefined && personId !== taskShareRef.scope.accountId
        ? personId : undefined;
      const ask = props.reportDetail?.ask;
      const earlier = changed.assigneeIds !== undefined && personId !== ask?.to
        && ask?.by === taskShareRef.scope.accountId && ask.accessBefore !== undefined
        ? { accountId: ask.to, accessBefore: ask.accessBefore } : undefined;
      setAccessWarning(null);
      setSaidAtBlockers(false);
      const result = await write.commitAssignee(editInput(changed), person === undefined ? undefined : {
        scope: taskShareRef.scope, address: { taskId: taskShareRef.taskId, ownerAccountId: taskShareRef.ownerAccountId },
        personId: person, label: propertyAssigneeLabels?.get(person) ?? text('plugins.triage.tasks.assignees.unnamed', 'Someone'),
        share: assigneeDirectory?.gainingPeople?.has(person) === true,
        readAccessNote: async () => assigneeDirectory?.readTaskAccessNote?.(person),
        expectedVersion: editVersion,
      }, assigneeName(personId));
      if (result?.kind === 'applied' && earlier !== undefined) {
        const message = await assigneeDirectory?.endTaskOfferAccess?.(earlier) ?? null;
        if (message !== null) setAccessWarning({ result, message });
      }
      return result && { ...result, explained: true };
    };
  /** One deliberate change carries only the changed fields. */
  const prepareFields: Extract<PluginUiActionBinding<TriageTaskFieldsV1>, { action: unknown }>['prepare'] = async (fields, { signal }) => {
    const changed = changedFields(fields);
    if (changed === null) return null;
    const move = changed.parent !== undefined && sameTriageSourceIdentity(props.row.entryRef.source, INTERNAL_TASK_SOURCE_V1)
      ? await prepareTriageTaskMove(host, props.row.entryRef, values?.parent ?? null, changed.parent, text,
        ref => candidates.get(triageEntryRowKey(ref))?.title, signal)
      : null;
    if (signal.aborted) return null;
    const prepared = write.prepare(TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1, editInput(changed), undefined, assigneeName(changed.assigneeIds?.[0]));
    if (prepared !== null) {
      preparedMove.current = move;
      setAccessWarning(null);
    }
    return prepared;
  };
  const fieldAction = { action: TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1, prepare: prepareFields,
    onSettled: (execution: PluginUiActionControlExecution) => {
      const move = preparedMove.current;
      preparedMove.current = null;
      const result = write.settle(execution);
      setSaidAtBlockers(false);
      if (result?.kind === 'applied') void move?.afterApplied();
      // `notice` below says every outcome of this write, so the control that made it stays quiet.
      return result && { ...result, explained: true };
    },
  };
  /** Its answer stands where the person made the change, which on a phone is far below the page's top. */
  const blockerAction = { ...fieldAction, onSettled: (execution: PluginUiActionControlExecution) => {
    const result = fieldAction.onSettled(execution);
    setSaidAtBlockers(true);
    return result;
  } };
  const textFields = editable.filter((field): field is (typeof TASK_TEXT_FIELDS)[number] => (TASK_TEXT_FIELDS as readonly string[]).includes(field));
  const openEditor = (writes: readonly TaskWrittenField[]) => {
    if (disabled || !canEdit) return;
    const current = values;
    if (current === null) return;
    textDraft.open(writes, { fields: current, version: write.rebase === null ? props.taskVersion : write.rebase.version });
  };
  // The chip can show live readiness. Its menu writes the person’s explicit choice.
  const currentState = state ?? snapshot.state;
  const currentStatus = currentState.nativeLabel ?? null;
  const currentCategory = triageTaskStatusCategoryV1(currentState);
  const actionCategory = pendingStatus === undefined ? currentCategory : triageTaskStatusCategoryV1(snapshot.state);
  const transitionLabel = text('plugins.triage.tasks.transition', 'Change status');
  const transitionTrigger = displayedStatus === undefined ? transitionLabel : presentTriageStatusWordV1(displayedStatus, text);
  const transitionAccessibilityLabel = displayedStatus === undefined ? transitionLabel : `${transitionLabel}, ${transitionTrigger}`;
  const statusMenu = taskStatusMenu(transitions, { label: currentStatus, state: currentState }, transitionLabel, workflow.action<string>, text,
    isInternalTaskReferenceV1(props.row.entryRef) && snapshot.relations?.children?.total !== 0);
  const selectStatus = (value: string) => {
    const transition = transitions.find(candidate => candidate.id === value);
    if (transition !== undefined && value !== statusMenu.currentId) workflow.select(transition);
  };
  const valuesNotice = readFailed ? <Banner tone="warning" title={text('plugins.triage.tasks.editValuesUnavailable',
    'Some current task values could not be loaded. Only fully loaded fields can be edited.')} /> : null;
  const canEditText = canEdit && textFields.length > 0;
  // The Status button is a menu of the source's own transitions and leads the entry's one action row (lab t1); the
  // title and notes open from where the notes are. A source without a role never gets that control.
  const status = transitions.length === 0 ? null : <Menu open={statusOpen && !statusDisabled} onOpenChange={(open) => setStatusOpen(open && !statusDisabled)}
      trigger={transitionTrigger} triggerAccessibilityLabel={transitionAccessibilityLabel} triggerAppearance="control" disabled={statusDisabled}
      {...(currentCategory === null ? {} : { triggerTaskStatus: currentCategory })}
      items={statusMenu.items} radioGroups={statusMenu.radioGroups} onSelect={selectStatus} />;
  const completionChoices = transitions.filter(transition => transition.id === capabilities?.completingTransitionId
    || (transition.state !== undefined && triageTaskStatusCategoryV1(transition.state) === 'completed'));
  const sourceDone = completionChoices.find(transition => transition.id === capabilities?.completingTransitionId)
    ?? (completionChoices.length === 1 ? completionChoices[0] : undefined);
  // A tracker that only knows open and closed says Close; one with its own states names the one this moves to.
  const closes = transitions.every(({ id, state }) => id === statusMenu.currentId
    || ['completed', 'canceled'].includes(String(triageTaskStatusCategoryV1(state))));
  const closeTitle = snapshot.designation === undefined || sourceDone === undefined ? text('plugins.triage.stands.closeIssue', 'Close the issue')
    : closes ? text('plugins.triage.stands.closeNamed', 'Close {issue}', { issue: snapshot.designation })
      : text('plugins.triage.stands.moveNamed', 'Move {issue} to {status}', { issue: snapshot.designation, status: presentTriageStatusWordV1(sourceDone.label, text) });
  const sourceCompletion = (kind.workflowSubject !== 'issue' && kind.workflowSubject !== 'errorIssue')
    || currentCategory === 'completed' || currentCategory === 'canceled'
    || props.disabled || status === null || workflow.form !== null ? null
    : (variant: 'primary' | 'secondary') => sourceDone === undefined ? <Button title={closeTitle} variant={variant} disabled={statusDisabled} onPress={() => setStatusOpen(true)} />
      : (sourceDone.requiredFields?.length ?? 0) > 0
        ? <Button title={closeTitle} variant={variant} disabled={statusDisabled} onPress={() => workflow.select(sourceDone)} />
        : <Action.Control action={TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1} title={closeTitle} variant={variant}
          disabled={statusDisabled} controller={workflow.control(sourceDone, setClosePress)} />;
  const sourceCompletionNeedsFields = (sourceDone?.requiredFields?.length ?? 0) > 0;
  const storyClose: TriageStoryCloseV1 | undefined = sourceCompletion === null || sourceDone === undefined
    || sourceCompletionNeedsFields ? undefined : {
      label: closeTitle,
      ...(closes ? {} : { moveTo: presentTriageStatusWordV1(sourceDone.label, text) }),
      disabled: statusDisabled,
      close: async (signal, checkFirst) => {
        const result = await workflow.commit(sourceDone, signal, checkFirst);
        if (!signal.aborted) setClosePress(result ?? null);
        return result;
      },
    };
  const propertyValues = values ?? {};
  const priorityFact = snapshot.facts.find((fact) => fact.id === 'priority');
  const properties = editing ? [] : projectTriageTaskPropertiesV1({
    ...(priorityFact?.value.kind === 'text' ? { priorityLabel: priorityFact.value.value } : {}), fields: editable, values: propertyValues, self: props.row.entryRef, candidates, assigneeLabels: propertyAssigneeLabels, assigneeFace: renderTriageAssigneeFace,
    ...(props.taskFieldChoices === undefined ? {} : { fieldChoices: props.taskFieldChoices }),
    ...(assigneeDirectory === undefined ? {} : { assigneeDirectory: giveCurrentAssignee === undefined ? assigneeDirectory : {
      ...assigneeDirectory,
      state: { ...assigneeDirectory.state, async onSelectCurrent(id: string) {
        if (id !== soleAssigneeId || !canEdit || disabled) return;
        setAccessWarning(null);
        const message = await giveCurrentAssignee();
        if (message !== null) setAccessWarning({ result: write.result, message });
        await props.onApplied().catch(() => undefined);
      } },
    } }),
    ...(shownAssigneeLabel === undefined ? {} : { assigneeLabel: shownAssigneeLabel }),
    ...(changingAssignee || props.assignedAgent === undefined ? {} : { assignedAgent: props.assignedAgent, assignedAgentMark: props.assignedAgentMark }),
    ...(labelTones === null ? {} : { labelTones }),
    ...(discussionDirectory === undefined ? {} : { discussionDirectory }),
    parentChoicesLoading: taskInventory?.pending,
    ...(isInternalTaskReferenceV1(props.row.entryRef) ? {
      // The window can name related Tasks but cannot establish their ancestry.
      readParentKeys: taskInventory?.failed ? null : props.readParentKeys ?? null,
    } : {}),
    finished: currentCategory === 'completed',
    action: fieldAction, commitAssignee, text, locale: context.locale, busy: write.busy, readRelated });
  const canEditBlockers = editable.includes('blockedBy') && Object.hasOwn(propertyValues, 'blockedBy');
  const blockedBy = (canEditBlockers ? propertyValues.blockedBy : snapshot.relations?.blockedBy) ?? [];
  const openRelated = (ref: TriageEntryRefV1) => { void openTriageLinkedEntry(host, ref); };
  const blockerInput = { blockedBy, candidates, text, pluralCount, readRelated, openRelated };
  const blockers = canEditBlockers
    ? projectTriageTaskBlockersV1({ ...blockerInput, self: props.row.entryRef, action: blockerAction })
    : blockedBy.length > 0 ? projectTriageTaskBlockersV1(blockerInput) : null;
  const subTasks = snapshot.relations?.children;
  const relationReadFailure = () => <ErrorState layout="line" kind="unavailable" onRetry={taskInventory?.retry}
    title={text('plugins.triage.internal.unavailable', 'This task could not be read')} />;
  // One property list, as pills on the entry's action row in every placement (Tasks and PRs & Issues alike, delta
  // check 29): the same pickers and commits wherever the detail is opened from.
  // A source without a Status control still says the task's state, as the read-only pill a pull request wears: the
  // detail's title draws no state mark beside it (round 2, decision 21).
  const listed = props.parentNamed !== true ? properties
    : properties.map(property => property.id === 'parent' ? { ...property, behindMore: 'always' as const } : property);
  const pills = status === null ? [...statePill, ...listed] : listed;
  const linkedDiscussion = values?.discussion;
  const reportDetail = props.reportDetail;
  const testTitle = triageTaskFieldTitleV1(text, 'howTested');
  const testSaid = typeof values?.howTested === 'string' ? values.howTested.trim() : '';
  const canEditTest = canEdit && editable.includes('howTested');
  const testUnsaid = canEditTest && !editing && testSaid === '';
  const moreAction = currentCategory === 'completed' && !editing && reportDetail !== undefined
    && linkedDiscussion && discussionDirectory?.canPost === true ? {
    label: discussionDirectory.title === null
      ? text('plugins.triage.tasks.reportBackToADiscussion', 'Report back to the Discussion')
      : text('plugins.triage.tasks.reportBack', 'Report back to {discussion}', { discussion: discussionDirectory.title }),
    onPress: async () => {
      const entryRef = props.row.entryRef;
      const task = buildTriageEntryAttachmentDraftV1({
        entryRef,
        sourceInstance: { source: entryRef.source, sourceInstanceId: selected.sourceInstanceId },
        presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: values?.title ?? snapshot.title, scopeLabel: snapshot.scopeLabel }),
      });
      if (!task) return;
      const result = reportDetail.earlierResult;
      try {
        await host.openResource({
          kind: 'discussion', ...linkedDiscussion,
          reportDraft: {
            text: result?.report?.trim() ? result.report : reportDetail.notes ?? '',
            taskAttachment: { v: 1, instanceId: `report:${task.value.key}`, attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1,
              ...task.value, presentation: { ...task.value.presentation, typeLabel: text('plugins.triage.tasks.column.task', 'Task') } },
            artifactIds: [...new Set(result?.results?.map(artifact => artifact.artifactId))],
          },
        });
      } catch (error: unknown) {
        await presentTriageMountedUiActionFailure(host, error, text);
      }
    },
  } : testUnsaid ? {
    label: testTitle, onPress: async () => openEditor(TASK_TEST_FIELDS),
  } : undefined;
  const stopped = props.stoppedWord === undefined ? null : <TriageTaskStopped word={props.stoppedWord} />;
  const lead = status === null && pills.length === 0 && moreAction === undefined && stopped === null ? null : (trailing?: React.ReactNode) => <PropertyList items={pills}
    {...(moreAction === undefined ? {} : { moreAction })}
    disabled={disabled} presentation="pills"
    leading={stopped === null ? status : <Row gap="small" align="center">{status}{stopped}</Row>} trailing={trailing}
    accessibilityLabel={text('plugins.triage.tasks.properties', 'Task properties')} testID={TRIAGE_TASK_PROPERTIES_TEST_ID_V1} />;
  const noticeAtBlockers = saidAtBlockers && blockers !== null;
  const noticeAtClose = sourceCompletion !== null && closePress !== null && closePress === write.result;
  // A Happier Task has no other source: its new status, field or "You accepted it." already says that it is saved.
  const linkOpen = write.sessionLink === 'failed' || write.sessionLink === 'unknown';
  const writeSaid = happierTask && write.result?.kind === 'applied' && !linkOpen ? null : write.result;
  const showAccessWarning = accessWarning !== null && accessWarning.result === write.result;
  const notice = <>
    {write.createdTaskNotAsked === null ? null : <Stack gap="small">
      {/* With the access given, only an encrypted Task stays closed to them. */}
      <Banner tone="warning" title={text('plugins.triage.tasks.savedNotAsked',
        'The task is saved, but {name} couldn’t be given access, so they weren’t asked.', { name: write.createdTaskNotAsked })}
        {...(write.createdTaskShareFailure === null
          ? { description: text('plugins.triage.tasks.notAskedEncrypted', 'Their account can’t open encrypted tasks.') } : {})} />
      <TaskWriteFailureDetails result={write.createdTaskShareFailure} />
    </Stack>}
    {write.createdTaskNotAsked !== null && !linkOpen ? null :
      <TaskWriteNotice result={writeSaid} sessionLink={write.sessionLink} sessionLinkFailure={write.sessionLinkFailure}
        checking={write.checking} onCheckAgain={write.checkAgain}
        context={{ sourceName: descriptor?.displayName, operation: 'edit', target: write.progress, transitionObserved: transitionRead?.fieldsUnconfirmed === true }}
        sourceUrl={selected.observation.locator.webUrl} />}
    {showAccessWarning
      ? <Banner tone="warning" title={accessWarning.message} testID="triage-task-access-refused" /> : null}
  </>;
  const hasNotice = showAccessWarning || write.createdTaskNotAsked !== null || writeSaid !== null;
  const controls = editing || (workflow.form === null && !readFailed && (!hasNotice || noticeAtBlockers || noticeAtClose)) ? null : <Stack gap="medium">
    {workflow.form}
    {valuesNotice}
    {noticeAtBlockers || noticeAtClose ? null : notice}
  </Stack>;
  const relations: TriageEditTaskPlacementV1['relations'] = {
    blockedBy: blockers === null ? null : {
      title: triageTaskFieldTitleV1(text, 'blockedBy'),
      empty: blockedBy.length === 0 && !noticeAtBlockers,
      open: blockers.open,
      // The chapter says the relation's state beside its title ("1 open", "None yet"); its sheet holds only rows.
      ...(blockers.loading || blockers.failed ? {} : {
        summary: blockedBy.length === 0 ? text('plugins.triage.tasks.relations.none', 'None yet')
          : text('plugins.triage.tasks.relations.open', '{count} open', { count: blockers.open }),
      }),
      list: (placement, inJob) => <Stack gap={inJob === undefined ? 'small' : 'none'}>
        {inJob === undefined || blockedBy.length > 0 ? null : <Text tone="secondary" value={inJob.emptyLabel} />}
        <RelationList {...(placement === 'section' ? { title: triageTaskFieldTitleV1(text, 'blockedBy') } : {})}
        accessibilityLabel={triageTaskFieldTitleV1(text, 'blockedBy')}
        entries={inJob === undefined ? blockers.entries : blockers.entries.map(({ onRemove, removeAction, ...entry }) => ({ ...entry,
          ...(inJob.begun ? {} : removeAction === undefined ? { onRemove } : { removeAction }), who: inJob.whoHas(entry.id) }))}
        {...(placement === 'section' && blockedBy.length === 0 ? { emptyLabel: text('plugins.triage.tasks.relations.none', 'None yet') } : {})} disabled={disabled}
        testID={TRIAGE_TASK_BLOCKERS_TEST_ID_V1}
        {...(editable.includes('blockedBy') && inJob?.begun !== true ? { add: { label: inJob?.addLabel ?? text('plugins.triage.tasks.relations.addBlocker', 'Add a blocker'),
          ...(inJob === undefined ? { choices: blockers.choices }
            : { choices: blockers.choicesInJob(new Set(inJob.near), inJob.never), first: inJob.near, heading: inJob.heading, ...(inJob.create === undefined ? {} : { create: inJob.create }) }), loading: props.relationRowsLoading === true || taskInventory?.pending === true,
          ...(blockers.addAction === undefined ? { onAdd: blockers.add } : { action: blockers.addAction }) } } : {})} />
        {blockers.failed ? relationReadFailure() : null}
        {noticeAtBlockers ? notice : null}</Stack>,
    },
    subTasks: subTasks === undefined || subTasks.total === 0 ? null : {
      ...(subTasks.completed === undefined ? {} : { summary: text('plugins.triage.tasks.relations.done', '{completed} of {total} done',
        { completed: subTasks.completed, total: subTasks.total }) }),
      title: text('plugins.triage.tasks.relations.subTasks', 'Sub-tasks'),
      list: (placement) => {
        const childReads = (subTasks.entries ?? []).map(ref => ({ ref, read: readRelated(ref) }));
        const childEntries = childReads.flatMap(({ ref, read }) => read === undefined || read.kind === 'named'
          ? [projectTriageTaskRelationEntryV1(ref, candidates, text, read, openRelated)] : []);
        return <><RelationList {...(placement === 'section' ? { title: text('plugins.triage.tasks.relations.subTasks', 'Sub-tasks') } : {})}
          accessibilityLabel={text('plugins.triage.tasks.relations.subTasks', 'Sub-tasks')} entries={childEntries}
          {...(childReads.length < subTasks.total ? { more: text('plugins.triage.tasks.relations.more', '{count} more at the source',
            { count: subTasks.total - childReads.length }) } : {})} />
          {childReads.some(({ read }) => taskRelationReadFailed(read)) ? relationReadFailure() : null}</>;
      },
    },
  };
  const editor = editingDraft === null ? null : <TriageTaskTextEditor
    form={editingDraft}
    address={address}
    textFields={editingDraft.writes}
    canEdit={canEdit}
    disabled={disabled}
    valuesNotice={valuesNotice}
    write={write}
    sourceName={descriptor?.displayName}
    sourceUrl={selected.observation.locator.webUrl}
    onClose={() => textDraft.close(editingDraft)}
  />;
  const editsTest = editingDraft?.writes === TASK_TEST_FIELDS;
  const form = editsTest ? null : editor;
  const tested: TriageEditTaskPlacementV1['tested'] = testSaid === '' && !editsTest ? null : { title: testTitle, value: testSaid,
    edit: canEditTest ? { open: () => openEditor(TASK_TEST_FIELDS), disabled: disabled || editing,
      label: text('plugins.triage.tasks.editHowTested', 'Edit how it is tested') } : null,
    form: editsTest ? editor : null };
  const edit = canEditText ? {
    open: () => openEditor(textFields), disabled: disabled || editing,
    label: textFields.length === 2 ? text('plugins.triage.tasks.editText', 'Edit title and notes')
      : textFields.includes('title') ? text('plugins.triage.tasks.editTitle', 'Edit title')
        : text('plugins.triage.tasks.editNotes', 'Edit notes'),
  } : null;
  const acceptance = reportDetail?.acceptance;
  const returned = reportDetail?.earlierResult;
  const settledAttempt = props.startedTaskReadyForReview === true && returned !== undefined
    ? reportDetail?.claim?.attemptBinding : undefined;
  const acceptanceVersion = acceptance?.asked === true ? acceptance.returnVersion : undefined;
  const hasReviewStep = settledAttempt !== undefined || acceptance === undefined
    || acceptance.asked === true || acceptance.mergeOnly === true || acceptance.by !== undefined;
  // The step follows the settled status: the choice it publishes must not unmount the control that is still preparing it.
  const completeTransition = waitsForReview(transitionRead?.state ?? snapshot.state) && hasReviewStep ? transitions.find(transition => transition.state !== undefined
    && triageTaskStatusCategoryV1(transition.state) === 'completed' && (transition.requiredFields?.length ?? 0) === 0) : undefined;
  let publishAccepted: (() => void) | null | undefined;
  const completion: PluginUiActionControlController | null = completeTransition === undefined ? null
    : settledAttempt === undefined && acceptanceVersion === undefined ? workflow.control(completeTransition,
      // Inside a job this step is an Accept too; on its own the Task is only ticked off, and its status says so.
      result => { if (result.kind === 'applied' && props.parentNamed) publishAccepted?.(); }) : {
      // Bind the yes to the Task on screen. Only an explicit Return has a new edition to accept.
      prepare: () => {
        setChangedSincePress(false);
        return write.prepare(TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, {
          ...buildTriageTaskTransitionV1(address, completeTransition.id),
          ...(props.taskVersion === undefined ? {} : { expectedVersion: props.taskVersion }),
          ...(acceptanceVersion === undefined ? {} : { claim: { kind: 'accept', returnVersion: acceptanceVersion } }),
        }, { label: completeTransition.label, state: completeTransition.state });
      },
      onSettled: (execution: PluginUiActionControlExecution) => {
        const result = write.settle(execution) ?? null;
        if (result?.kind === 'applied') publishAccepted?.();
        if (!isTaskVersionConflict(result)) return;
        // Nothing was accepted: show what is there now, and let the person say yes to that.
        setChangedSincePress(true);
        write.dismissConflict();
      },
    };
  const isAccept = props.parentNamed === true || acceptanceVersion !== undefined || settledAttempt !== undefined;
  const completeController: PluginUiActionControlController | null = completion === null || !isAccept ? completion : {
    prepare: async options => {
      publishAccepted = await props.prepareAccept?.(options.signal);
      if (publishAccepted === null || options.signal.aborted) return null;
      return completion.prepare(options);
    },
    onSettled: completion.onSettled,
  };
  const complete = completeTransition === undefined || completeController === null ? null
    : { label: presentTriageStatusWordV1(completeTransition.label, text), action: TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1,
      controller: completeController, disabled: statusDisabled, changed: changedSincePress,
      ...(settledAttempt === undefined ? {} : { acceptSettledWork: true as const }) };
  const reopenTransition = !happierTask || (actionCategory !== 'completed' && actionCategory !== 'canceled') ? undefined
    : transitions.find(transition => transition.state !== undefined
      && triageTaskStatusCategoryV1(transition.state) === 'unstarted' && (transition.requiredFields?.length ?? 0) === 0);
  const reopen = reopenTransition === undefined ? null
    : { action: TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, controller: workflow.control(reopenTransition), disabled: statusDisabled };
  const doneTransition = !happierTask || complete !== null || actionCategory === 'completed' || actionCategory === 'canceled' ? undefined
    : transitions.find(transition => transition.state !== undefined
      && triageTaskStatusCategoryV1(transition.state) === 'completed' && (transition.requiredFields?.length ?? 0) === 0);
  const markDone = doneTransition === undefined ? null
    : { label: text('plugins.triage.tasks.complete', 'Mark as done'), disabled: statusDisabled, action: workflow.action<string>(doneTransition) };
  const changeRequest = props.changeRequest;
  const personAssigned = (props.taskFields?.assigneeIds?.length ?? 0) > 0;
  const canAskForChange = changeRequest !== undefined && !props.disabled;
  const retry = retryPassed ? null : reopenRetry;
  const retryOffer = canAskForChange ? retry?.offer ?? null : null;
  // Only a Session the Task's own answer links is one this person may be led to.
  const assignedSessionId = props.linkedSessionIds?.find(id => id === reportDetail?.assignedAgent?.sessionId);
  const localAnswer = write.confirmed?.answer;
  const reopenedHere = localAnswer !== undefined && localAnswer.version === shownVersion
    && localAnswer.state.presentation === 'active';
  const edition = retryOffer ?? readTriageTaskChangeRequestOfferV1(canAskForChange,
    complete !== null || (reportDetail?.state === 'ready_for_review' && reportDetail.claim === undefined
      && acceptance?.returnVersion === returned?.version),
    settledAttempt === undefined ? returned : { by: settledAttempt }, shownVersion,
    reportDetail?.state === 'completed' && !reopenedHere && retry === null ? changeRequest?.task : undefined,
    { person: personAssigned, ...(assignedSessionId === undefined ? {} : { sessionId: assignedSessionId }) });
  const editionKey = retryOffer !== null && retry !== null ? retry.edition : edition === null ? ''
    : `${edition.kind}:${edition.attempt?.sessionId ?? ''}:${edition.attempt?.runId ?? ''}:${edition.kind === 'finished' ? edition.completedAt ?? '' : (settledAttempt === undefined ? returned?.version : shownVersion) ?? ''}`;
  const askForChange: TriageTaskChangeRequestControlV1 = edition === null || changeRequest === undefined
    ? { offered: false, ...(canAskForChange && reportDetail !== undefined && shownVersion !== undefined ? { moved: true as const } : {}) }
    : { offered: true, kind: edition.kind, recipient: edition.recipient,
      ...(edition.attempt === undefined ? {} : { sessionId: edition.attempt.sessionId }),
      ...(retryOffer === null ? {} : { discardRetry: () => setReopenRetry(null) }),
      edition: editionKey,
      async send(words) {
      const taskId = edition.taskId ?? changeRequest.anchorTask.entryId;
      let press = changeRequestPress.current;
      if (press?.version !== edition.version || press.kind !== edition.kind || press.recipient !== edition.recipient
        || press.taskId !== taskId) {
        press = { version: edition.version, kind: edition.kind, recipient: edition.recipient, taskId,
          send: createTriageTaskChangeRequestV1(host, { ...edition, ...changeRequest }, retryOffer !== null,
            input => write.commitNativeTransition({
              ...buildTriageTaskTransitionV1(address, reopenTransition?.id ?? input.state), expectedVersion: edition.version,
            }, internalTaskStateV1(input.state), signal => host.executeAction('tasks.internal.transition', input, { signal }))) };
        changeRequestPress.current = press;
      }
      const sentEdition = edition;
      return settle(await press.send(words));

      async function settle(result: TriageTaskChangeRequestResultV1): Promise<TriageTaskChangeRequestResultV1> {
        // The answer, a newer result and a Task given back are all a new version of it.
        if (sentEdition.kind === 'finished') void props.onApplied().catch(() => undefined);
        else if (result.kind !== 'composerOpened') await props.onApplied().catch(() => undefined);
        if (sentEdition.kind === 'finished') {
          setReopenRetry(result.kind !== 'refused' || result.retryVersion === undefined ? null
            : { offer: { ...sentEdition, version: result.retryVersion }, edition: editionKey });
        }
        if (result.kind === 'uncertain' && result.confirm !== undefined) {
          return { ...result, retry: async (words, signal) => {
            const retried = await result.retry(words, signal);
            return signal.aborted ? retried : settle(retried);
          } };
        }
        if (result.kind !== 'sent' || result.undo === undefined) return result;
        const undo = result.undo;
        return { ...result, undo: async () => {
          const undone = await undo();
          if (undone.kind === 'undone') await props.onApplied().catch(() => undefined);
          return undone;
        } };
      }
    } };
  const changeDraftKey = canAskForChange ? taskChangeDraftKey(context.mount, address.entryRef, address.sourceInstanceId) : undefined;
  if (!storyPlacement) return place({ lead, controls, relations, edit, form, tested, complete, reopen, markDone, askForChange, changeDraftKey, sourceCompletion, storyClose, sourceCompletionNeedsFields,
    sourceCompletionNotice: noticeAtClose ? notice : null }, null);
  // The story placement keeps the same row (polish-1130 §2, owner-approved 11-30 (5)): the state leads the pills on
  // both routes; only the transition's fields and the write's outcome move into the story's first step.
  return place({ lead, controls: factsClaimed || props.reading === true ? null : controls, relations, edit, form, tested, complete, reopen, markDone, askForChange, changeDraftKey, sourceCompletion, storyClose, sourceCompletionNeedsFields,
    sourceCompletionNotice: noticeAtClose ? notice : null },
    { facts: controls, claim: claimFacts });
}

/**
 * The six theme colours a personal task label can take (owner ruling: theme tokens, never raw values). `id` is the
 * stored catalog token, so Blue and Purple keep their released `accent`/`info` ids while drawing in the theme's own hues.
 */
const TRIAGE_TASK_LABEL_TONES_V1 = Object.freeze([
  { id: 'secondaryText', tone: 'secondary', key: 'plugins.triage.tasks.labelColour.grey', fallback: 'Grey' },
  { id: 'accent', tone: 'blue', key: 'plugins.triage.tasks.labelColour.blue', fallback: 'Blue' },
  { id: 'info', tone: 'purple', key: 'plugins.triage.tasks.labelColour.purple', fallback: 'Purple' },
  { id: 'success', tone: 'success', key: 'plugins.triage.tasks.labelColour.green', fallback: 'Green' },
  { id: 'warning', tone: 'warning', key: 'plugins.triage.tasks.labelColour.amber', fallback: 'Amber' },
  { id: 'danger', tone: 'danger', key: 'plugins.triage.tasks.labelColour.red', fallback: 'Red' },
] as const satisfies readonly Readonly<{
  id: string;
  tone: PropertyNameTones['choices'][number]['tone'];
  key: string;
  fallback: string;
}>[]);

/**
 * Label colours where the source keeps them (personal tasks carry `labelColors`): the Account's own catalog, written
 * by its set/clear Actions and shown again once the window re-reads. `null` for a source without colours.
 */
function useTriageTaskLabelTones(
  colors: readonly Readonly<{ name: string; colorToken: string }>[] | undefined,
  onApplied: () => Promise<void>,
): Readonly<{ tones: PropertyNameTones }> | null {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const scope = useSurfaceContext().accountScope;
  return React.useMemo<Readonly<{ tones: PropertyNameTones }> | null>(() => {
    if (colors === undefined || scope === undefined) return null;
    const tokenOf = (name: string) => colors.find((color) => color.name === name)?.colorToken ?? null;
    const choices = TRIAGE_TASK_LABEL_TONES_V1.map((choice) => ({ id: choice.id, tone: choice.tone, label: text(choice.key, choice.fallback) }));
    return {
      tones: {
        choices,
        valueOf: tokenOf,
        action: {
          actions: { clear: 'tasks.internal.labels.clearColor', set: 'tasks.internal.labels.setColor' },
          prepare: ({ name, colorToken }) => {
            const target = { scope: { serverId: scope.serverId, accountId: scope.accountId }, name };
            return colorToken === null ? { action: 'clear', input: target }
              : { action: 'set', input: { ...target, colorToken } };
          },
          onSettled: execution => {
            const result = execution.ok ? execution.result : execution;
            if (execution.ok && result !== null && typeof result === 'object' && 'status' in result && result.status === 'applied') {
              void Promise.resolve().then(onApplied).catch(() => {
                host.diagnostic({ code: 'triage_task_reread_unavailable', severity: 'warning',
                  message: 'The label colour was saved, but its aggregate reread was unavailable.' });
              });
            }
            return result;
          },
        },
      },
    };
  }, [colors, host, onApplied, scope, text]);
}
