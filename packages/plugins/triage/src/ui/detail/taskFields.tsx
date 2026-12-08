import * as React from 'react';
import type { PluginUiActionBinding, PluginUiActionControlController, PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';
import { TRIAGE_DATA_ACTION_EXECUTION_V1 } from '../../accountExecution.js';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import {
  Action, Avatar, Banner, Button, DetailsPaneFooter, EmptyState, ErrorState, Form, Icon, IconButton, Item, ItemGroup, LoadingState, MarkdownEditor, MarkdownEditorModeToggle, Menu, Popover, PropertyList, RelationList, Row,
  ReplyQuote, ScrollArea, Stack, TaskStatusGlyph, Text, Toggle,
  useAccountActorName, useMarkdownEditorModeControl, usePluginHostApi, usePluginHostReadiness, usePluginTranslation, usePluginUiFocusTarget, useSurfaceContext,
  type ActionFormFieldHint, type PropertyChoice, type PropertyChoiceDirectory, type PropertyNameTones,
} from '@happier-dev/plugin-ui';
import { useHostPeopleDirectory } from '@happier-dev/plugin-ui/hostApi';
import { describeTriageSourceFailureV1, type TriageTaskCreationPlaceV1, type TriageTaskFieldChoicesV1, TriageTaskFieldsV1Schema, TriageTaskTransitionFieldValuesV1Schema, triageTaskStatusCategoryV1,
  type TriageConfiguredSourceInstanceV1, type TriageEntryLocatorV1, type TriageEntryRefV1, type TriageEntryStateV1, type TriageSourceInstanceIdV1, type TriageTaskFieldV1,
  type TriageTaskCapabilitiesV1, type TriageTaskFieldsV1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1, TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1,
  TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, type TriageTaskDraftV1 } from '../../actions/tasksProtocol.js';
import type { TriageListRowV1 } from '../../projection/listWindow.js';
import type { TriageListWindowSnapshotV1 } from '../../projection/listWindowStore.js';
import type { TriageListTaskFactsV1 } from '../list/sections.js';
import type { TriageMountedConfiguredSourceV1 } from '../configuration/useTriageConfiguredSources.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import { resolveTriageSourceDescriptorV1, resolveTriageSourceTaskOperationV1 } from './sourceSurface.js';
import { useTriageTaskCommit, useTriageTaskWriteState } from './taskWrite.js';
import { defaultTriageTaskDraftPlaceV1, recentTriageTaskDraftPlaceV1, suggestTriageTaskDraftPlacesV1 } from '../taskDraftPlaces.js';
import { triageTaskCreationPlacesKeyV1, useTriageTaskCreationPlaces, type TriageTaskCreationPlacesPageV1 } from './taskCreationPlaces.js';
import { projectTriageTaskBlockersV1, projectTriageTaskPropertiesV1, projectTriageTaskRelationEntryV1, TRIAGE_TASK_PROPERTY_FIELDS_V1, triageTaskFieldTitleV1, triageTaskRelationCandidatesV1 } from './taskProperties.js';
import { projectTriageTaskDraftStatusV1 } from './taskDraftStatus.js';
import { TriageSourceMark } from '../list/sourceMark.js';
import { TriageTaskOriginLink, TriageTaskReviewOriginLink } from './taskOrigin.js';
import { useLinkedSessionOpen } from './useLinkedSessionOpen.js';
import { useTriagePluralCount } from '../pluralCount.js';
import { TriageTaskDraftCrumbSlotContext } from './taskDraftCrumb.js';
import { taskWriteMessage, taskSourceLinkLabel } from '../taskWriteMessage.js';
import { TaskWriteFailureDetails, TaskWriteNotice } from './TaskWriteNotice.js';
import { TriageStoryFactsProvider, type TriageStoryFactsV1 } from '@happier-dev/triage-sources/ui';
import { triageDetailKindHasTabsV1 } from './tabs.js';
import { readTriageEntryGlyphV1 } from '../window/entryDisplay.js';
import { sameTriageSourceIdentity } from '../../corpus/identity/components.js';
import { INTERNAL_TASK_SOURCE_V1 } from '../../internalTasks/identity.js';
import { TRIAGE_TASKS_SET_ORIGIN_ERROR_ACTION_LOCAL_ID_V1 } from '../../actions/taskOriginProtocol.js';
import { TRIAGE_TASKS_SET_ORIGIN_REVIEW_ACTION_LOCAL_ID_V1 } from '../../actions/taskReviewProtocol.js';

export const TRIAGE_TASK_PROPERTIES_TEST_ID_V1 = 'triage-task-properties';
export const TRIAGE_TASK_BLOCKERS_TEST_ID_V1 = 'triage-task-blockers';
export const TRIAGE_TASK_TEXT_EDITOR_TEST_ID_V1 = 'triage-task-text-editor';
export const TRIAGE_TASK_DRAFT_TITLE_TEST_ID_V1 = 'triage-task-draft-title';
export const TRIAGE_TASK_DRAFT_CREATE_TEST_ID_V1 = 'triage-task-draft-create';
/** The draft fills its pane: its document scrolls and its Create stays pinned at the foot. */
const TASK_DRAFT_FILL_STYLE = Object.freeze({ flex: 1, minHeight: 0 });
export { useTriageTaskCommit } from './taskWrite.js';

/** Reuse the Account display owner without a profile read; unrecognized source handles stay native. */
function useTriageTaskAssigneeLabels(accountId: string | undefined) {
  const name = useAccountActorName({ kind: 'self' });
  return accountId === undefined ? undefined : new Map([[accountId, name]]);
}

const NO_PEOPLE_SCOPE = Object.freeze({ serverId: '', accountId: '' });
type TriageTaskAssigneeDirectory = Readonly<{ choices: readonly PropertyChoice[]; state: PropertyChoiceDirectory }>;

/**
 * Where a task's assignees are picked from when the source's own read carries no directory. A Happier task's people
 * are the host's (the share sheet's people owner), read only once the picker opens; any other source gets the
 * `otherwise` state it can truthfully offer. Assignees are never typed.
 */
export function useTriageTaskAssigneeDirectory(input: Readonly<{
  happier: boolean;
  scope: Readonly<{ serverId: string; accountId: string }> | undefined;
  otherwise?: PropertyChoiceDirectory;
}>): TriageTaskAssigneeDirectory | undefined {
  const text = usePluginTranslation();
  const [demanded, setDemanded] = React.useState(false);
  const host = useHostPeopleDirectory({ scope: input.scope ?? NO_PEOPLE_SCOPE, enabled: input.happier && demanded && input.scope !== undefined });
  // The people become choices once per people list the host read, never per caller render: a draft re-renders on every
  // title keystroke while its picker is closed (round-9 P2 #2).
  const people = host?.people;
  const choices = React.useMemo((): readonly PropertyChoice[] => people === undefined ? NO_PEOPLE_CHOICES
    : people.map(person => ({ id: person.accountId, label: person.name, ...(person.handle === undefined ? {} : { subtitle: person.handle }) })),
  [people]);
  const hostMissing = host === null || input.scope === undefined;
  const status = host?.status;
  const retry = host?.retry;
  const happierDirectory = React.useMemo((): TriageTaskAssigneeDirectory => hostMissing
    ? { choices: NO_PEOPLE_CHOICES, state: { status: 'unavailable',
      unavailableLabel: text('plugins.triage.tasks.assignees.noPeople', 'People can\u2019t be listed here') } }
    : { choices, state: status === 'failed'
      ? { status: 'unavailable', unavailableLabel: text('plugins.triage.tasks.assignees.peopleFailed', 'Your people couldn\u2019t be loaded'),
        ...(retry === undefined ? {} : { retry }) }
      : { status: status === 'ready' ? 'ready' : 'loading', onOpen: () => setDemanded(true) } },
  [hostMissing, choices, status, retry, text]);
  if (!input.happier) return input.otherwise === undefined ? undefined : { choices: NO_PEOPLE_CHOICES, state: input.otherwise };
  return happierDirectory;
}

const NO_PEOPLE_CHOICES: readonly PropertyChoice[] = Object.freeze([]);

/**
 * Every assignee name the pills can say: the person owner's names first, then the names the people directory read for
 * the rest, then (a task assigned to one person the others cannot name) the source's own name for that person. One Map
 * per unchanged set of those, never per render (round-9 P2 #2).
 */
export function useTriageTaskAssigneeNames(
  labels: ReadonlyMap<string, string | null> | undefined,
  directory: TriageTaskAssigneeDirectory | undefined,
  fallback?: Readonly<{ id: string; name: string | null }>,
): ReadonlyMap<string, string | null> | undefined {
  const directoryChoices = directory?.choices;
  const fallbackId = fallback?.id;
  const fallbackName = fallback?.name;
  return React.useMemo(() => {
    const merged = directoryChoices === undefined || directoryChoices.length === 0 ? labels : (() => {
      const names = new Map<string, string | null>(directoryChoices.map(choice => [choice.id, choice.label]));
      for (const [id, name] of labels ?? []) names.set(id, name);
      return names;
    })();
    if (fallbackId === undefined || merged?.has(fallbackId) === true) return merged;
    return new Map<string, string | null>([...(merged ?? []), [fallbackId, fallbackName ?? null]]);
  }, [labels, directoryChoices, fallbackId, fallbackName]);
}

/** One assignee's mark, from Happier's person owner (never an image URL). */
function renderTriageTaskAssigneeFace(name: string): React.ReactNode {
  return <Avatar name={name} size="small" />;
}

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
 * task's current state checked. The current state is the transition whose target is where the task already is (its
 * word or its exact state), so choosing it again is not a write.
 */
function taskStatusMenu(transitions: readonly TaskTransition[],
  current: Readonly<{ label: string | null; state?: TriageEntryStateV1 }>, groupLabel: string,
  action: (transition: TaskTransition) => PluginUiActionBinding<string>) {
  const currentId = transitions.find(transition => (current.label !== null && transition.label === current.label)
    || (transition.state !== undefined && current.state !== undefined && pluginJsonValuesEqual(transition.state, current.state)))?.id ?? null;
  return {
    currentId,
    items: transitions.map((transition) => {
      const category = transition.state === undefined ? null : triageTaskStatusCategoryV1(transition.state);
      return { id: transition.id, label: transition.label, kind: 'radio' as const, radioGroupId: TASK_STATUS_GROUP_ID,
        ...(transition.id === currentId || (transition.requiredFields?.length ?? 0) > 0 ? {} : { action: action(transition) }),
        ...(category === null ? {} : { taskStatus: category }) };
    }),
    radioGroups: [{ id: TASK_STATUS_GROUP_ID, accessibilityLabel: groupLabel, selectedId: currentId }],
  };
}

type TaskTransition = Pick<NonNullable<TriageTaskCapabilitiesV1['transitions']>[number], 'id' | 'label' | 'requiredFields'>
  & Partial<Pick<NonNullable<TriageTaskCapabilitiesV1['transitions']>[number], 'state'>>;
/** Field gathering is shared by row and detail; only the native Action authorizes and writes. */
function useTaskTransitionFields(write: ReturnType<typeof useTriageTaskCommit>, address: Readonly<{
  entryRef: TriageEntryRefV1; sourceInstanceId: string; lastKnownLocator: TriageEntryLocatorV1;
}> | null, disabled: boolean, sourceName?: string) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const [selected, setSelected] = React.useState<TaskTransition | null>(null);
  const [draft, setDraft] = React.useState<Record<string, unknown>>({});
  const prepare = (transition: TaskTransition, fieldValues?: ReturnType<typeof TriageTaskTransitionFieldValuesV1Schema.parse>) => {
    if (disabled || address === null) return null;
    return write.prepare(TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, { v: 1, ...address, transitionId: transition.id,
      ...(fieldValues === undefined ? {} : { fieldValues }) }, { label: transition.label, state: transition.state });
  };
  const settle = (execution: PluginUiActionControlExecution, target: string) => {
    const result = write.settle(execution);
    if (result !== undefined) setSelected(null);
    if (result !== undefined && result.kind !== 'applied') {
      void host.notify(taskWriteMessage(text, result, { sourceName, operation: 'edit', target }), { severity: 'warning' }).catch(() => {});
    }
    return result;
  };
  const action = <Value,>(transition: TaskTransition): PluginUiActionBinding<Value> => ({
    action: TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1,
    prepare: () => prepare(transition), onSettled: execution => settle(execution, transition.label),
  });
  /** The same transition write as a titled `Action.Control`'s controller (a Button carries no binding). */
  const control = (transition: TaskTransition): PluginUiActionControlController => ({
    prepare: () => prepare(transition), onSettled: execution => { settle(execution, transition.label); },
  });
  const fields = selected?.requiredFields ?? [];
  const unsupported = fields.some(field => field.kind === 'unsupported');
  const form = selected === null ? null : <Popover open onOpenChange={open => { if (!open && !write.busy) setSelected(null); }}
    trigger={selected.label} triggerAccessibilityLabel={selected.label} contentAccessibilityLabel={selected.label}
    sheet={{ title: selected.label }} floatingRole="panel">
    {unsupported ? <Stack gap="small">
      <Banner tone="warning" title={text('plugins.triage.tasks.transition.sourceInput', 'Complete this transition at the source to provide its required fields.')} />
      {address?.lastKnownLocator.webUrl === undefined ? null : <Button variant="secondary" title={taskSourceLinkLabel(text, sourceName)}
        onPress={() => { void host.openExternalLink(address.lastKnownLocator.webUrl!); }} />}
      <Button variant="plain" title={text('plugins.triage.tasks.cancel', 'Cancel')} onPress={() => setSelected(null)} />
    </Stack> : <Form value={draft} onChange={setDraft} disabled={disabled} busy={write.busy}
      onCancel={() => setSelected(null)} hints={{ submitLabel: selected.label, fields: fields.map((field, index): ActionFormFieldHint => ({
        path: `field${index}`, title: field.label, required: true,
        widget: field.kind === 'choice' ? 'select' : field.kind === 'choices' ? 'multiselect' : field.kind === 'number' ? 'number' : 'text',
        ...(field.kind === 'choice' || field.kind === 'choices' ? { options: field.options.map(option => ({ value: option.id, label: option.label })) } : {}),
      })) }} action={{ action: TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, prepare: value => {
        const parsed = TriageTaskTransitionFieldValuesV1Schema.safeParse(fields.map((field, index) => ({ fieldId: field.id, value: value[`field${index}`] })));
        return parsed.success ? prepare(selected, parsed.data) : null;
      }, onSettled: execution => settle(execution, selected.label) }} />}
  </Popover>;
  return { form, action, control, select: (transition: TaskTransition) => {
    if (disabled) return;
    if ((transition.requiredFields?.length ?? 0) > 0) { setDraft({}); setSelected(transition); }
  } };
}

/** The Status cell and compact row read the same operation as the glyph and open detail. */
export function useTriageTaskStatusLabel(entryRef: TriageEntryRefV1, statusLabel: string | null) {
  const write = useTriageTaskWriteState(entryRef);
  const text = usePluginTranslation();
  const label = write.busy ? write.progress === null ? text('plugins.triage.tasks.write.saving', 'Saving…')
    : text('plugins.triage.tasks.write.moving', 'Moving to {status}…', { status: write.progress })
    : write.result?.kind === 'uncertain' ? text('plugins.triage.tasks.write.unconfirmed', 'Not yet confirmed') : statusLabel;
  return { label, uncertain: write.result?.kind === 'uncertain' };
}
export function TriageTaskStatusLabel(props: Readonly<{ entryRef: TriageEntryRefV1; statusLabel: string | null }>) {
  const { label, uncertain } = useTriageTaskStatusLabel(props.entryRef, props.statusLabel);
  return label === null ? null : <Text variant="meta" tone={uncertain ? 'warning' : 'secondary'} value={label} numberOfLines={1} />;
}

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
  const disabled = unavailable || write.busy || write.checking || write.result?.kind === 'uncertain';
  const workflow = useTaskTransitionFields(write, address, disabled, sourceName);
  const declared = resolveTriageSourceTaskOperationV1(context.targetedContributions, address.entryRef.source, 'transition') !== undefined;
  const transitions = task.transitions ?? [];
  if (task.category === null || !declared || transitions.length === 0) {
    return task.category === null ? null : <TaskStatusGlyph category={task.category} />;
  }
  const category = task.category;
  const statusWord = task.statusLabel ?? text(`plugins.triage.tasks.${category}`, TASK_CATEGORY_WORDS[category]);
  const completing = category === 'completed' || category === 'canceled' ? undefined : task.completingTransitionId;
  if (write.result?.kind === 'uncertain') return <Popover open={open} onOpenChange={setOpen} trigger={statusWord}
    triggerTaskStatus={category} triggerAccessibilityLabel={`${text('plugins.triage.tasks.write.checkAgain', 'Check again')}, ${statusWord}`}>
    <TaskWriteNotice result={write.result} checking={write.checking} onCheckAgain={write.checkAgain} sourceUrl={address.lastKnownLocator.webUrl}
      context={{ sourceName, operation: 'edit', target: write.progress }} />
  </Popover>;
  // The row's line already says "Moving to Done…"; the glyph stays the status it leaves, dimmed, as the lab draws it.
  // A busy spinner here is the dotted Happier mark, which reads as a drag handle in a row that can be dragged.
  const movingLabel = write.busy ? text('plugins.triage.tasks.write.moving', 'Moving to {status}…', { status: write.progress ?? statusWord }) : undefined;
  // Keep the host control mounted while its preparation publishes the shared busy state.
  if (workflow.form !== null) return workflow.form;
  if (completing !== undefined && transitions.length === 1) {
    const transition = transitions.find(candidate => candidate.id === completing);
    return <IconButton icon={<TaskStatusGlyph category={category} />} disabled={disabled}
      accessibilityLabel={movingLabel ?? `${text('plugins.triage.tasks.complete', 'Mark as done')}, ${statusWord}`}
      {...(transition === undefined ? { onPress: () => undefined } : (transition.requiredFields?.length ?? 0) > 0
        ? { onPress: () => workflow.select(transition) } : { action: workflow.action<void>(transition) })} />;
  }
  const transitionLabel = text('plugins.triage.tasks.transition', 'Change status');
  const menu = taskStatusMenu(transitions, { label: task.statusLabel }, transitionLabel, workflow.action<string>);
  return <Menu open={open && !disabled} onOpenChange={(next) => setOpen(next && !disabled)} disabled={disabled}
    trigger={statusWord} triggerTaskStatus={category} triggerAccessibilityLabel={movingLabel ?? `${transitionLabel}, ${statusWord}`}
    items={menu.items} radioGroups={menu.radioGroups}
    onSelect={(id) => { const transition = transitions.find(candidate => candidate.id === id);
      if (transition !== undefined && id !== menu.currentId) workflow.select(transition); }} />;
}

/** Where a draft goes: the connection and kind, and the source's own place and narrower place when it names them. */
type TriageTaskDraftWhere = Readonly<{
  sourceInstanceId: string;
  kindId: string;
  place?: TriageTaskCreationPlaceV1;
  child?: TriageTaskCreationPlaceV1;
}>;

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
  onCreated?(created: Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId: TriageSourceInstanceIdV1 }>): void;
  /** The draft is the page (a phone): its band names the page, and the destination is a chip leading the draft. */
  pushed?: boolean;
}>): React.ReactElement {
  const context = useSurfaceContext();
  const host = usePluginHostApi();
  const assigneeLabels = useTriageTaskAssigneeLabels(context.accountScope?.accountId);
  const text = usePluginTranslation();
  const pluralCount = useTriagePluralCount();
  const machineUnavailable = useTriageTaskExecutionUnavailable();
  // Undefined until the person chooses (the default place may apply); null when they are choosing again.
  const [where, setWhere] = React.useState<TriageTaskDraftWhere | null | undefined>(undefined);
  const [draft, setDraft] = React.useState<Record<string, unknown>>({ title: '', ...props.draft });
  const [linkSession, setLinkSession] = React.useState(props.draft?.linkSession !== undefined);
  const write = useTriageTaskCommit(props.onApplied, props.draftId === undefined ? undefined : { draftId: props.draftId });
  const linkedSession = useLinkedSessionOpen();
  const origin = props.draft?.origin;
  const sessionTarget = props.draft?.linkSession ?? origin?.sessionId;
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
  // A source that names its places (a repository, team or project) offers those; any other offers one place per task
  // kind it creates. The source decides every place, its operands and why one can't be used.
  const placeReads = useTriageTaskCreationPlaces();
  const [placeQuery, setPlaceQuery] = React.useState('');
  const sourceEntries = React.useMemo(() => props.sources.map((source) => {
    const create = resolveTriageSourceTaskOperationV1(context.targetedContributions, source.configured.instance.source, 'create');
    return { source, create, descriptor: resolveTriageSourceDescriptorV1(context.targetedContributions, source.configured.instance.source),
      places: create === undefined ? undefined : resolveTriageSourceTaskOperationV1(context.targetedContributions, source.configured.instance.source, 'listCreationPlaces') };
  }), [props.sources, context.targetedContributions]);
  type SourceEntry = (typeof sourceEntries)[number];
  type TaskKind = NonNullable<SourceEntry['descriptor']>['kinds'][number];
  const cannotCreate = text('plugins.triage.tasks.where.cannotCreate', 'Tasks can’t be created here');
  const familyOf = (entry: SourceEntry) => entry.descriptor?.displayName ?? entry.source.displayLabel;
  const groupOf = (entry: SourceEntry, kind: TaskKind | undefined) => entry.places === undefined || kind === undefined ? familyOf(entry)
    : text('plugins.triage.tasks.where.group', '{source} {kinds}', { source: familyOf(entry),
      kinds: (kind.pluralDisplayName ?? kind.displayName ?? kind.id).toLocaleLowerCase(context.locale) });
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
  const choices = React.useMemo(() => sourceEntries.flatMap((entry): PlaceChoice[] => {
    const kinds = (entry.descriptor?.kinds ?? []).filter((kind) => kind.task === true);
    if (entry.places === undefined) return kinds.map(kind => makeChoice(entry, kind));
    const placeChoices = (placeReads.pages.get(triageTaskCreationPlacesKeyV1(entry.source.sourceInstanceId, undefined, placeQuery))?.places ?? []).flatMap((place) => {
      const kind = kinds.find(candidate => candidate.id === place.kindId);
      return kind === undefined ? [] : [makeChoice(entry, kind, place)];
    });
    // The places a task can go lead, in the source's order; the ones it refuses follow, still saying why, so a
    // person never scrolls past a run of unusable repositories to reach theirs.
    return [...placeChoices.filter(choice => !choice.disabled), ...placeChoices.filter(choice => choice.disabled)];
  }), [sourceEntries, placeReads.pages, placeQuery, machineUnavailable, text, context.locale]);
  const creatable = choices.filter(choice => choice.supportsCreate && choice.place === undefined).map(choice => ({
    source: choice.source.configured.instance.source, sourceInstanceId: choice.source.sourceInstanceId, kindId: choice.kind.id,
  }));
  const defaultPlace = where === undefined ? defaultTriageTaskDraftPlaceV1(creatable, props.sourceSnapshot) : undefined;
  // The chosen place is kept as the source said it, so it stays chosen whatever page of places is in view.
  const chosen = React.useMemo(() => {
    const selection: TriageTaskDraftWhere | null = where !== undefined ? where : defaultPlace === undefined ? null
      : { sourceInstanceId: defaultPlace.sourceInstanceId, kindId: defaultPlace.kindId };
    if (selection === null) return undefined;
    const entry = sourceEntries.find(candidate => candidate.source.sourceInstanceId === selection.sourceInstanceId);
    const kind = entry?.descriptor?.kinds.find(candidate => candidate.task === true && candidate.id === selection.kindId);
    return entry === undefined || kind === undefined || (entry.places !== undefined) !== (selection.place !== undefined) ? undefined
      : makeChoice(entry, kind, selection.place);
  }, [where, defaultPlace?.sourceInstanceId, defaultPlace?.kindId, sourceEntries, machineUnavailable, text, context.locale]);
  const chosenEntry = chosen === undefined ? undefined : sourceEntries.find(entry => entry.source.sourceInstanceId === chosen.source.sourceInstanceId);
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
  // A source with a directory reads it for an existing entry; before the task exists there is none to read yet.
  const assigneeDirectory = useTriageTaskAssigneeDirectory({ scope: context.accountScope,
    happier: chosen !== undefined && sameTriageSourceIdentity(chosen.source.configured.instance.source, INTERNAL_TASK_SOURCE_V1),
    ...(chosen?.kind.taskCapabilities?.fieldChoices === true ? { otherwise: { status: 'unavailable' as const,
      unavailableLabel: text('plugins.triage.tasks.assignees.afterCreate', 'Assign people once the task is created') } } : {}) });
  const assigneeNames = useTriageTaskAssigneeNames(assigneeLabels, assigneeDirectory);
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
  const unsupportedBody = typeof draft.body === 'string' && draft.body.length > 0 && !fields.includes('body');
  const [expanded, setExpanded] = React.useState<string | null>(null);
  // A row is the place; the connection is named only where two connections would otherwise read alike.
  const connectionShown = (choice: PlaceChoice) => new Set(choices.filter(other => other.family === choice.family)
    .map(other => other.source.sourceInstanceId)).size > 1;
  const placeSubtitle = (choice: PlaceChoice) => {
    const note = choice.note ?? (suggestions.some(suggestion => matches(choice, suggestion))
      ? text('plugins.triage.tasks.where.suggested', 'Suggested from this Session') : null);
    const parts = [...(connectionShown(choice) ? [choice.source.displayLabel] : []), ...(note === null ? [] : [note])];
    return parts.length === 0 ? undefined : parts.join(' · ');
  };
  const mark = (choice: PlaceChoice) =>
    <TriageSourceMark source={choice.source.configured.instance.source} />;
  React.useEffect(() => {
    if (chosen !== undefined && write.result?.kind === 'applied' && (props.draft?.originError === undefined || write.originErrorLink === 'linked')
      && (props.draft?.originReview === undefined || write.reviewLink === 'linked')
      && (props.draft?.originError !== undefined || props.draft?.originReview !== undefined)) props.onCreated?.({
      entryRef: { source: chosen.source.configured.instance.source, ...write.result.observation.localRef },
      sourceInstanceId: chosen.source.sourceInstanceId,
    });
  }, [write.result, write.originErrorLink, write.reviewLink, props.draft?.originError, props.draft?.originReview]);
  const settled = write.busy || write.result?.kind === 'uncertain' || write.result?.kind === 'applied';
  const choose = (choice: PlaceChoice, refinement?: TriageTaskCreationPlaceV1) => {
    if (settled) return;
    setDraft(previous => ({ ...previous, initialStatusId: undefined }));
    setWhere({ sourceInstanceId: choice.source.sourceInstanceId, kindId: choice.kind.id,
      ...(choice.place === undefined ? {} : { place: choice.place }), ...(refinement === undefined ? {} : { child: refinement }) });
  };
  // The draft stands in the detail's place under the pane's own "New task" title (lab `tasks-create`, decision 10):
  // Recent first, then each source's places under its name; a place that can't be used says why. A place the source
  // must narrow first opens its own places beneath it. Choosing one opens its form (lab `tasks-form`), with one Create.
  if (chosen === undefined || !canChoose || needsChild) {
    const query = placeQuery.trim().toLocaleLowerCase(context.locale);
    const found = (choice: PlaceChoice) => query.length === 0 || [choice.group, choice.title, ...(connectionShown(choice) ? [choice.source.displayLabel] : [])]
      .some(part => part.toLocaleLowerCase(context.locale).includes(query));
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
          if (!open) readChildren(choice.place?.childScopeId, sourceEntries.find(entry => entry.source.sourceInstanceId === choice.source.sourceInstanceId));
        }} />;
    };
    // A refused place's own places, under it: each is chosen as that place, narrowed.
    const refinements = (choice: PlaceChoice) => {
      if (!choice.expandable || expanded !== choice.value || choice.place?.childScopeId === undefined) return null;
      const page = placeReads.pages.get(triageTaskCreationPlacesKeyV1(choice.source.sourceInstanceId, choice.place.childScopeId));
      const entry = sourceEntries.find(candidate => candidate.source.sourceInstanceId === choice.source.sourceInstanceId);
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
      const again = (more?: true) => placeReads.read({ instance: entry.source.configured, operation: entry.places!,
        ...(scopeId === undefined ? { query: placeQuery } : { scopeId }), ...(more === undefined ? {} : { more }) });
      if (page.status === 'loading') return <LoadingState key={`${entry.source.sourceInstanceId}-${scopeId ?? ''}-status`} layout="line"
        title={text('plugins.triage.tasks.where.loading', 'Reading places…')} />;
      if (page.status === 'failed') return <ErrorState key={`${entry.source.sourceInstanceId}-${scopeId ?? ''}-status`} kind="unavailable" layout="line"
        title={describeTriageSourceFailureV1(page.failure ?? null, text('plugins.triage.tasks.where.failed', 'These places couldn’t be read'), text)}
        onRetry={() => again()} />;
      return page.nextCursor === undefined ? null : <Item key={`${entry.source.sourceInstanceId}-${scopeId ?? ''}-more`} accessibilityRole="button"
        title={text('plugins.triage.tasks.where.more', 'Show more places')} tone="secondary" onPress={() => again(true)} />;
    };
    const groups = [...new Set([...sourceEntries.filter(entry => entry.create !== undefined).map(entry =>
      groupOf(entry, (entry.descriptor?.kinds ?? []).find(kind => kind.task === true))), ...choices.map(choice => choice.group)])];
    const shownGroups = groups.filter(group => choices.some(choice => choice.group === group && found(choice))
      || sourceEntries.some(entry => entry.places !== undefined && groupOf(entry, (entry.descriptor?.kinds ?? []).find(kind => kind.task === true)) === group
        && placeReads.pages.get(triageTaskCreationPlacesKeyV1(entry.source.sourceInstanceId, undefined, placeQuery))?.status !== 'ready'));
    return <Stack gap="none" style={TASK_DRAFT_FILL_STYLE}>
      <ScrollArea style={TASK_DRAFT_FILL_STYLE}><Stack gap="medium">
        {originContext}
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
              {choices.filter((choice) => choice.group === group && found(choice)).flatMap((choice) => [placeRow(choice, choice.value), refinements(choice)])}
              {sourceEntries.filter(entry => entry.places !== undefined && groupOf(entry, (entry.descriptor?.kinds ?? []).find(kind => kind.task === true)) === group)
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
  const setDraftFields = (next: TriageTaskFieldsV1) => setDraft(previous => ({ ...previous, ...next }));
  const properties = projectTriageTaskPropertiesV1({ fields: draftFields, values: draftValues, candidates, assigneeLabels: assigneeNames,
    source: chosen.source.configured.instance.source,
    assigneeFace: renderTriageTaskAssigneeFace, commit: setDraftFields, text, locale: context.locale,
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
    if (trimmed.length === 0 || held || !sourcesReady) return null;
    const chosenFields = Object.fromEntries(Object.entries(draftValues).filter(([field, value]) => draftFields.includes(field as TriageTaskFieldV1)
      && value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0)));
    // The place's operands go to the source unchanged: its fields, then its narrower place's, and its opaque place id.
    const placeId = child?.placeId ?? chosen.place?.placeId;
    return write.prepare(TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1, { v: 1,
      source: chosen.source.configured.instance.source, sourceInstanceId: chosen.source.sourceInstanceId,
      kindId: chosen.kind.id, fields: { ...chosenFields, ...chosen.place?.fields, ...child?.fields, title: trimmed,
        ...(fields.includes('body') && typeof draft.body === 'string' && draft.body.length > 0 ? { body: draft.body } : {}),
      }, ...(placeId === undefined ? {} : { placeId }),
      ...(initialStatus.initialStatusId === undefined ? {} : { initialStatusId: initialStatus.initialStatusId }),
      ...(sessionTarget !== undefined && linkSession ? { linkSession: sessionTarget } : {}),
      ...(props.draft?.originError === undefined ? {} : { originError: props.draft.originError }),
      ...(props.draft?.originReview === undefined ? {} : { originReview: props.draft.originReview }) });
  };
  const settleCreate: typeof write.settle = execution => {
    const result = write.settle(execution);
    // A partial origin link stays here with its created identity; repair never resubmits Create.
    if (result?.kind === 'applied' && props.draft?.originError === undefined && props.draft?.originReview === undefined) props.onCreated?.({
      entryRef: { source: chosen.source.configured.instance.source, ...result.observation.localRef },
      sourceInstanceId: chosen.source.configured.instance.sourceInstanceId,
    });
    return result;
  };
  const narrowerPlaces = self === undefined && refineField === undefined ? children : [];
  const narrower = refineField === undefined ? child ?? narrowerPlaces.find(candidate => candidate.placeId === chosen.place?.placeId) : undefined;
  const narrowerId = (place: TriageTaskCreationPlaceV1) => JSON.stringify([chosen.value, place.id]);
  const placeName = [chosen.family, ...(chosen.family === chosen.source.displayLabel || chosen.place !== undefined ? [] : [chosen.source.displayLabel]),
    ...(chosen.place === undefined ? [] : [chosen.place.label]), ...(narrower === undefined ? [] : [narrower.label])].join(' · ');
  const placeLocked = settled;
  // Beside the list the destination is the first crumb of the pane's band ("Happier tasks ▾ › New task"); pushed
  // (a phone) the band names the page, and the destination is a chip leading the draft, with no crumb arrow.
  const destinationInBand = crumbSlot !== null && props.pushed !== true;
  const menuGroups = [...new Set([...choices.map(choice => choice.group), ...(narrowerPlaces.length === 0 ? [] : [chosen.group])])];
  // Where it goes is a crumb that opens the places, by source, anchored to it (polish-1130 §4): the pane's band says
  // "[mark] Happier tasks ▾ › New task" and the draft stays where it is. A place the source must narrow first opens
  // the Where list at it.
  const destination = (
    <Row gap="xsmall" align="center">
      <Menu open={placeOpen && !placeLocked} onOpenChange={next => { setPlaceQuery(''); setPlaceOpen(next && !placeLocked); }}
        disabled={placeLocked} trigger={placeName}
        {...(destinationInBand
          ? { triggerDisclosure: true, triggerTextVariant: 'label' as const,
            triggerContent: <Row gap="xsmall" align="center">{mark(chosen)}<Text variant="label" value={placeName} numberOfLines={1} /></Row> }
          : { triggerAppearance: 'control' as const, triggerMark: mark(chosen) })}
        triggerAccessibilityLabel={text('plugins.triage.tasks.where.changeNamed', 'Where: {place}. Change', { place: placeName })}
        testID={TRIAGE_TASK_DRAFT_DESTINATION_TEST_ID_V1}
        groups={menuGroups.map(group => ({ id: group, accessibilityLabel: group,
          items: [...choices.filter(choice => choice.group === group).map(choice => {
            const subtitle = placeSubtitle(choice);
            return { id: choice.value, label: choice.title, kind: 'radio' as const, radioGroupId: TASK_PLACE_GROUP_ID,
              disabled: choice.disabled, ...(subtitle === undefined ? {} : { subtitle }) };
          }), ...(group !== chosen.group ? [] : narrowerPlaces.map(place => ({ id: narrowerId(place), label: place.label,
            kind: 'radio' as const, radioGroupId: TASK_PLACE_GROUP_ID, disabled: place.refusal !== undefined,
            ...(place.refusal?.message === undefined ? {} : { subtitle: place.refusal.message }) })))] }))}
        showGroupLabels
        radioGroups={[{ id: TASK_PLACE_GROUP_ID, accessibilityLabel: text('plugins.triage.tasks.where.label', 'Where'), selectedId: narrower === undefined ? chosen.value : narrowerId(narrower) }]}
        search={{ value: placeQuery, onValueChange: setPlaceQuery, when: 'long' }}
        onSelect={(id) => {
          const refinement = narrowerPlaces.find(place => narrowerId(place) === id);
          if (refinement !== undefined && !placeLocked && refinement.refusal === undefined) { choose(chosen, refinement); return; }
          const next = choices.find(choice => choice.value === id);
          if (next === undefined || id === chosen.value || placeLocked) return;
          if (next.expandable) {
            setPlaceOpen(false);
            setWhere(null);
            setExpanded(next.value);
            readChildren(next.place?.childScopeId, sourceEntries.find(entry => entry.source.sourceInstanceId === next.source.sourceInstanceId));
            return;
          }
          choose(next);
        }} />
      {destinationInBand ? <Icon name="forward" size="small" tone="secondary" /> : null}
    </Row>
  );
  crumb.current = destinationInBand ? destination : null;
  // Status, Assignee, Labels and Due date are pills on one row, the same pills a task's detail wears; Parent and
  // Blocked by wait behind the pills' ⋯ until set (the property owner marks them), chosen there in one step.
  const pills = blockers === null ? properties : [...properties, blockers.property()];
  // The draft is the task's detail before it exists (lab `create-*`, polish-1130): the title, the notes written in
  // place as the document they become, then the place's own properties. Create is pinned at the foot.
  return <Stack gap="none" style={TASK_DRAFT_FILL_STYLE}>
    <ScrollArea style={TASK_DRAFT_FILL_STYLE}>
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
          {!fields.includes('body') ? null : <MarkdownEditor presentation="document" modeControl={notesMode} accessibilityLabel={text('plugins.triage.tasks.body', 'Notes')}
            placeholder={text('plugins.triage.tasks.draft.notesPlaceholder', 'Add notes, or type / for blocks…')} disabled={locked}
            value={typeof draft.body === 'string' ? draft.body : ''} onChange={value => setDraft(previous => ({ ...previous, body: value }))} />}
        </Stack>
        {pills.length === 0 ? null : <PropertyList presentation="pills" items={pills} disabled={locked}
          accessibilityLabel={text('plugins.triage.tasks.properties', 'Task properties')} testID={TRIAGE_TASK_PROPERTIES_TEST_ID_V1} />}
        {sessionTarget === undefined ? null : <Item title={text('plugins.triage.tasks.draft.linkSession', 'Link this Session')}
          accessory={<Toggle label={text('plugins.triage.tasks.draft.linkSession', 'Link this Session')} value={linkSession} onChange={setLinkSession}
            disabled={placeLocked} />} />}
        <TaskWriteNotice result={write.result} sessionLink={write.sessionLink} sessionLinkFailure={write.sessionLinkFailure}
          context={{ sourceName: chosen.family, operation: 'create' }}
          sourceUrl={write.result?.kind === 'uncertain' ? write.result.observation?.locator.webUrl : undefined} />
        {!unsupportedBody ? null : <TaskWriteNotice result={{ kind: 'refused', reason: 'unsupportedField' }} />}
      </Stack>
    </ScrollArea>
    {/* The crumb names the destination and Create is the only way it reaches it, so the foot says nothing more. No
        destination declares attachments, so there is no attach control (owner decision 10). */}
    <DetailsPaneFooter>
      <Row gap="small" align="center">
        {fields.includes('body') ? <MarkdownEditorModeToggle control={notesMode} /> : null}
        <Stack grow />
        <Button title={text('plugins.triage.tasks.cancel', 'Cancel')} variant="plain" size="small" disabled={write.busy} onPress={props.onClose} />
        <Action.Control action={TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1} title={text('plugins.triage.tasks.create', 'Create task')} variant="primary"
          disabled={held || title.trim().length === 0} controller={{ prepare: prepareCreate, onSettled: settleCreate }} />
      </Row>
    </DetailsPaneFooter>
  </Stack>;
}

/** The task's text edits in one deliberate Save; every other field is its own typed property. */
const TASK_TEXT_FIELDS = ['title', 'body'] as const satisfies readonly TriageTaskFieldV1[];

/** One of a task's relations as a chapter of the detail's story: its list, and the source's fact about it. */
export type TriageTaskRelationChapterV1 = Readonly<{
  title: string;
  /** The relation's list. Untitled inside a story chapter that names it; titled where it stands as its own section. */
  list(placement: 'chapter' | 'section'): React.ReactElement;
  summary?: string;
}>;

/** Where the detail places a task's parts (lab t1: status leads the action row, relations are chapters). */
export type TriageEditTaskPlacementV1 = Readonly<{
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
  edit: Readonly<{ open(): void; disabled: boolean }> | null;
  /** The open title-and-notes editor, shown where the notes are until it is saved or cancelled. */
  form: React.ReactElement | null;
  /**
   * The source's own move to a completed status that needs no extra fields ("Mark completed"), through the same
   * transition write the Status menu uses; `null` when the task is already completed or the source offers none.
   */
  complete?: Readonly<{ label: string; action: string; controller: PluginUiActionControlController; disabled: boolean }> | null;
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
  initialDraft: Record<string, unknown>;
  values: TriageTaskFieldsV1 | null;
  address: Readonly<{ v: 1; entryRef: TriageEntryRefV1; sourceInstanceId: TriageSourceInstanceIdV1; lastKnownLocator: TriageEntryLocatorV1 }>;
  textFields: readonly (typeof TASK_TEXT_FIELDS)[number][];
  canEdit: boolean;
  disabled: boolean;
  valuesNotice: React.ReactElement | null;
  write: ReturnType<typeof useTriageTaskCommit>;
  checkAgain: () => Promise<void>;
  sourceName?: string;
  sourceUrl?: string;
  onClose: () => void;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const [draft, setDraft] = React.useState<Record<string, unknown>>(() => props.initialDraft);
  const [issues, setIssues] = React.useState<Record<string, string>>({});
  const editText = (field: (typeof TASK_TEXT_FIELDS)[number], value: string) => {
    setDraft(previous => ({ ...previous, [field]: value }));
    setIssues({});
  };
  const prepareSaveText = () => {
    if (!props.canEdit || props.disabled || props.values === null) return null;
    const changed = Object.fromEntries(props.textFields.filter(field => !pluginJsonValuesEqual(draft[field], props.values![field]))
      .map(field => [field, draft[field]]));
    const fields = TriageTaskFieldsV1Schema.safeParse(changed);
    if (!fields.success) {
      setIssues(Object.fromEntries(fields.error.issues.map(issue => [String(issue.path[0]),
        text('plugins.triage.tasks.invalidField', 'Check this value before saving.')])));
      return null;
    }
    if (Object.keys(fields.data).length === 0) { props.onClose(); return null; }
    return props.write.prepare(TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1, { ...props.address, fields: fields.data });
  };
  const textHeld = props.disabled || !props.canEdit || props.write.busy;
  const draftTitle = typeof draft.title === 'string' ? draft.title : '';
  return <Stack gap="small" testID={TRIAGE_TASK_TEXT_EDITOR_TEST_ID_V1}>
    {props.valuesNotice}
    {!props.textFields.includes('title') ? null : <Form.TextField required label={triageTaskFieldTitleV1(text, 'title')}
      disabled={textHeld} value={draftTitle} onChange={value => editText('title', value)} />}
    {issues.title === undefined ? null : <Form.ValidationMessage message={issues.title} />}
    {!props.textFields.includes('body') ? null : <Form.Field label={triageTaskFieldTitleV1(text, 'body')} disabled={textHeld}
      {...(issues.body === undefined ? {} : { issue: issues.body })}>
      <MarkdownEditor accessibilityLabel={triageTaskFieldTitleV1(text, 'body')} disabled={textHeld}
        value={typeof draft.body === 'string' ? draft.body : ''} onChange={value => editText('body', value)} />
    </Form.Field>}
    <Form.Actions>
      <Action.Control action={TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1} title={text('plugins.triage.tasks.save', 'Save changes')}
        disabled={textHeld || (props.textFields.includes('title') && draftTitle.trim().length === 0)}
        controller={{ prepare: prepareSaveText, onSettled: execution => {
          if (props.write.settle(execution)?.kind === 'applied') props.onClose();
        } }} />
      <Button title={text('plugins.triage.tasks.cancel', 'Cancel')} variant="secondary" disabled={props.write.busy} onPress={props.onClose} />
    </Form.Actions>
    <TaskWriteNotice result={props.write.result} sessionLink={props.write.sessionLink} sessionLinkFailure={props.write.sessionLinkFailure} checking={props.write.checking} onCheckAgain={props.checkAgain}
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
  row: TriageListRowV1; instance?: TriageConfiguredSourceInstanceV1; disabled: boolean; onApplied(): Promise<void>;
  /**
   * The detail's read is still out. A tabbed story's first step will carry the properties, so until it can claim them
   * they wait unseen rather than standing above the tabs and leaving when the story lands (N17, the deep-link frame).
   */
  reading?: boolean;
  /** Complete edit values supplied by the mounted exact-entry read owner. */
  taskFields?: TriageTaskFieldsV1;
  /** What assignees and labels can be set to, from the same read, when the source declares a directory. */
  taskFieldChoices?: TriageTaskFieldChoicesV1;
  /** Canonical detail relationship evidence, not a second relation lookup or store. */
  linkedSessionIds?: readonly string[];
  /** The rows the window already holds: what a parent or blocker can be chosen from, and how they are named. */
  relationRows?: readonly TriageListRowV1[];
  /** `relationRows` is still being read: a relation picker opens and says so until its candidates arrive. */
  relationRowsLoading?: boolean;
  children(placement: TriageEditTaskPlacementV1): React.ReactElement;
}>): React.ReactElement {
  const context = useSurfaceContext();
  const assigneeLabels = useTriageTaskAssigneeLabels(context.accountScope?.accountId);
  const text = usePluginTranslation();
  const pluralCount = useTriagePluralCount();
  const executionUnavailable = useTriageTaskExecutionUnavailable();
  const selected = readTriageSelectedObservationV1(props.row);
  const descriptor = resolveTriageSourceDescriptorV1(context.targetedContributions, props.row.entryRef.source);
  const kind = descriptor?.kinds.find((kind) => kind.id === props.row.entryRef.kindId);
  const isTask = kind?.task === true;
  const snapshot = selected?.observation.snapshot;
  const [editingDraft, setEditingDraft] = React.useState<Record<string, unknown> | null>(null);
  const editing = editingDraft !== null;
  const [statusOpen, setStatusOpen] = React.useState(false);
  // A tabbed source's story may carry the properties in its first step; until it claims them they stay above it.
  const [factsClaimed, setFactsClaimed] = React.useState(false);
  const claimFacts = React.useCallback(() => { setFactsClaimed(true); return () => setFactsClaimed(false); }, []);
  const storyPlacement = React.useContext(TriageTaskControlsPlacementContext) === 'story'
    && triageDetailKindHasTabsV1(kind?.detailTabs);
  const write = useTriageTaskCommit(props.onApplied, { entryRef: props.row.entryRef,
    sourceInstanceId: selected?.sourceInstanceId ?? '' }, props.linkedSessionIds);
  const rebaseFields = write.rebaseFields;
  const capabilities = snapshot?.taskCapabilities ?? kind?.taskCapabilities;
  const fields = capabilities?.editFields ?? [];
  const values = rebaseFields ?? props.taskFields ?? null;
  // Missing fields remain unknown; a partial exact read never grants editing of an absent value.
  const editable = values === null ? [] : fields.filter(field => Object.hasOwn(values, field));
  const readFailed = !props.disabled && fields.length > 0 && (values === null || editable.length !== fields.length);
  const workflow = useTaskTransitionFields(write, selected === null ? null : { entryRef: props.row.entryRef,
    sourceInstanceId: selected.sourceInstanceId, lastKnownLocator: selected.observation.locator },
    props.disabled || executionUnavailable || props.instance === undefined || write.busy || write.checking || write.result?.kind === 'uncertain', descriptor?.displayName);
  const relationRows = isTask ? props.relationRows : undefined;
  const candidates = React.useMemo(
    () => relationRows === undefined ? NO_RELATION_CANDIDATES : triageTaskRelationCandidatesV1(relationRows),
    [relationRows],
  );
  const labelTones = useTriageTaskLabelTones(snapshot?.labelColors, props.onApplied);
  // A source that declares a directory but whose read carried none says so and reads the entry again on request.
  const assigneeDirectory = useTriageTaskAssigneeDirectory({ scope: context.accountScope,
    happier: sameTriageSourceIdentity(props.row.entryRef.source, INTERNAL_TASK_SOURCE_V1),
    ...(capabilities?.fieldChoices === true && props.taskFieldChoices?.assigneeIds === undefined ? { otherwise: { status: 'unavailable' as const,
      unavailableLabel: text('plugins.triage.tasks.assignees.readFailed', 'The people list couldn\u2019t be read'),
      retry: () => { void props.onApplied().catch(() => undefined); } } } : {}) });
  // A task assigned to one person the other owners cannot name keeps the source's own name for them.
  const soleAssigneeId = values?.assigneeIds?.length === 1 ? values.assigneeIds[0] : undefined;
  const propertyAssigneeLabels = useTriageTaskAssigneeNames(assigneeLabels, assigneeDirectory,
    soleAssigneeId === undefined || snapshot?.assigneeLabel === undefined ? undefined : { id: soleAssigneeId, name: snapshot.assigneeLabel });
  const canEdit = isTask && fields.length > 0
    && resolveTriageSourceTaskOperationV1(context.targetedContributions, props.row.entryRef.source, 'edit') !== undefined;
  // The same provider tree on every path, so a read that lands never remounts the detail under it.
  const place = (placement: TriageEditTaskPlacementV1, facts: TriageStoryFactsV1 | null) => (
    <TriageStoryFactsProvider value={facts}>{props.children(placement)}</TriageStoryFactsProvider>
  );
  // The entry's state as a read-only pill, led by its lifecycle glyph from the one glyph owner the row marks use (open,
  // merged…): what a pull request leads with, and a task whose source offers no Status control (delta check 31).
  const stateGlyph = snapshot === undefined || kind === undefined ? null
    : readTriageEntryGlyphV1(snapshot.state.presentation, kind.workflowSubject, kind.glyph ?? null);
  const statePill = snapshot?.state.nativeLabel === undefined ? [] : [{ id: 'state',
    label: text('plugins.triage.tasks.column.status', 'Status'), value: snapshot.state.nativeLabel,
    ...(stateGlyph === null ? {} : { valueLeading: <Icon name={stateGlyph} size="small" tone="secondary"
      testID={`triage-entry-state-glyph:${stateGlyph}`} /> }) }];
  if (!isTask || selected === null || snapshot === undefined) {
    // An entry that is not a task (a pull request) still leads its action row with what it is: its state, then the
    // assignee and labels its source read, in the same pills, read-only (lab polish-1130 §2, delta check 30 R2a).
    const known = kind === undefined || isTask || snapshot === undefined ? [] : [
      ...statePill,
      ...projectTriageTaskPropertiesV1({ fields: [], values: props.taskFields ?? {}, candidates, text, locale: context.locale,
        assigneeFace: renderTriageTaskAssigneeFace,
        ...(snapshot.assigneeLabel === undefined ? {} : { assigneeLabel: snapshot.assigneeLabel }),
        // No field is editable here, so nothing commits.
        commit: () => undefined }),
    ];
    const lead = known.length === 0 ? null : (trailing?: React.ReactNode) => <PropertyList items={known} presentation="pills"
      trailing={trailing} accessibilityLabel={text('plugins.triage.tasks.properties', 'Task properties')} testID={TRIAGE_TASK_PROPERTIES_TEST_ID_V1} />;
    return place({ lead, controls: null, relations: NO_TASK_RELATIONS, edit: null, form: null }, null);
  }
  const transitions = resolveTriageSourceTaskOperationV1(context.targetedContributions, props.row.entryRef.source, 'transition') === undefined
    ? [] : capabilities?.transitions ?? [];
  const address = { v: 1 as const, entryRef: props.row.entryRef, sourceInstanceId: selected.sourceInstanceId, lastKnownLocator: selected.observation.locator };
  const pending = props.disabled || executionUnavailable || props.instance === undefined || write.busy || write.checking;
  const disabled = pending || (write.result?.kind === 'uncertain' && rebaseFields === null);
  const statusDisabled = pending || write.result?.kind === 'uncertain';
  /** One deliberate change, one `tasks/edit-v1` carrying only the changed fields; the source decides it. */
  const prepareFields = (fields: TriageTaskFieldsV1) => {
    if (!canEdit || disabled || values === null) return null;
    const changed = Object.fromEntries(Object.entries(fields).filter(([field, value]) => editable.includes(field as TriageTaskFieldV1)
      && !pluginJsonValuesEqual(value, values[field as TriageTaskFieldV1])));
    const parsed = TriageTaskFieldsV1Schema.safeParse(changed);
    if (!parsed.success || Object.keys(parsed.data).length === 0) return null;
    return write.prepare(TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1, { ...address, fields: parsed.data });
  };
  const fieldAction = { action: TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1, prepare: prepareFields, onSettled: write.settle };
  const textFields = editable.filter((field): field is (typeof TASK_TEXT_FIELDS)[number] => (TASK_TEXT_FIELDS as readonly string[]).includes(field));
  const openEditor = async () => {
    if (disabled || !canEdit) return;
    const current = values;
    if (current === null) return;
    setEditingDraft(Object.fromEntries(TASK_TEXT_FIELDS.filter(field => Object.hasOwn(current, field)).map(field => [field, current[field]])));
  };
  const checkAgain = async () => {
    if (await write.checkAgain()) setEditingDraft(null);
  };
  // The status control says the task's current status in the source's own word ("In Review"); its menu is that
  // source's workflow. Its name keeps the operation for assistive technology.
  const currentStatus = snapshot.state.nativeLabel ?? null;
  const currentCategory = triageTaskStatusCategoryV1(snapshot.state);
  const transitionLabel = text('plugins.triage.tasks.transition', 'Change status');
  const transitionTrigger = currentStatus ?? transitionLabel;
  const transitionAccessibilityLabel = currentStatus === null ? transitionLabel : `${transitionLabel}, ${currentStatus}`;
  const statusMenu = taskStatusMenu(transitions, { label: currentStatus, state: snapshot.state }, transitionLabel, workflow.action<string>);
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
  const propertyValues = values ?? {};
  const priorityFact = snapshot.facts.find((fact) => fact.id === 'priority');
  const properties = editing ? [] : projectTriageTaskPropertiesV1({
    ...(priorityFact?.value.kind === 'text' ? { priorityLabel: priorityFact.value.value } : {}), fields: editable, values: propertyValues, self: props.row.entryRef, candidates, assigneeLabels: propertyAssigneeLabels, assigneeFace: renderTriageTaskAssigneeFace,
    ...(props.taskFieldChoices === undefined ? {} : { fieldChoices: props.taskFieldChoices }),
    ...(assigneeDirectory === undefined ? {} : { assigneeDirectory }),
    ...(snapshot.assigneeLabel === undefined ? {} : { assigneeLabel: snapshot.assigneeLabel }),
    ...(labelTones === null ? {} : { labelTones }),
    action: fieldAction, text, locale: context.locale, busy: write.busy });
  const blockers = editable.includes('blockedBy') && Object.hasOwn(propertyValues, 'blockedBy')
    ? projectTriageTaskBlockersV1({ blockedBy: propertyValues.blockedBy ?? [], self: props.row.entryRef, candidates, text, pluralCount, action: fieldAction })
    : (snapshot.relations?.blockedBy?.length ?? 0) > 0
      ? projectTriageTaskBlockersV1({ blockedBy: snapshot.relations?.blockedBy ?? [], candidates, text, pluralCount }) : null;
  const subTasks = snapshot.relations?.children;
  const childEntries = (subTasks?.entries ?? []).map(ref => projectTriageTaskRelationEntryV1(ref, candidates, text));
  // One property list, as pills on the entry's action row in every placement (Tasks and PRs & Issues alike, delta
  // check 29): the same pickers and commits wherever the detail is opened from.
  // A source without a Status control still says the task's state, as the read-only pill a pull request wears: the
  // detail's title draws no state mark beside it (round 2, decision 21).
  const pills = status === null ? [...statePill, ...properties] : properties;
  const lead = status === null && pills.length === 0 ? null : (trailing?: React.ReactNode) => <PropertyList items={pills}
    disabled={disabled} presentation="pills" leading={status} trailing={trailing}
    accessibilityLabel={text('plugins.triage.tasks.properties', 'Task properties')} testID={TRIAGE_TASK_PROPERTIES_TEST_ID_V1} />;
  const controls = editing || (workflow.form === null && !readFailed && write.result === null) ? null : <Stack gap="medium">
    {workflow.form}
    {valuesNotice}
    <TaskWriteNotice result={write.result} sessionLink={write.sessionLink} sessionLinkFailure={write.sessionLinkFailure} checking={write.checking} onCheckAgain={checkAgain}
      context={{ sourceName: descriptor?.displayName, operation: 'edit', target: write.progress }}
      sourceUrl={selected.observation.locator.webUrl} />
  </Stack>;
  const openBlockers = blockers?.open ?? 0;
  const relations: TriageEditTaskPlacementV1['relations'] = {
    blockedBy: blockers === null ? null : {
      title: triageTaskFieldTitleV1(text, 'blockedBy'),
      // The chapter says the relation's state beside its title ("1 open", "None yet"); its sheet holds only rows.
      summary: blockers.entries.length === 0 ? text('plugins.triage.tasks.relations.none', 'None yet')
        : text('plugins.triage.tasks.relations.open', '{count} open', { count: openBlockers }),
      list: (placement) => <RelationList {...(placement === 'section' ? { title: triageTaskFieldTitleV1(text, 'blockedBy') } : {})}
        accessibilityLabel={triageTaskFieldTitleV1(text, 'blockedBy')} entries={blockers.entries}
        {...(placement === 'section' ? { emptyLabel: text('plugins.triage.tasks.relations.none', 'None yet') } : {})} disabled={disabled}
        testID={TRIAGE_TASK_BLOCKERS_TEST_ID_V1}
        {...(editable.includes('blockedBy') ? { add: { label: text('plugins.triage.tasks.relations.addBlocker', 'Add a blocker'),
          choices: blockers.choices, loading: props.relationRowsLoading === true,
          ...(blockers.addAction === undefined ? { onAdd: blockers.add } : { action: blockers.addAction }) } } : {})} />,
    },
    subTasks: subTasks === undefined || subTasks.total === 0 ? null : {
      ...(subTasks.completed === undefined ? {} : { summary: text('plugins.triage.tasks.relations.done', '{completed} of {total} done',
        { completed: subTasks.completed, total: subTasks.total }) }),
      title: text('plugins.triage.tasks.relations.subTasks', 'Sub-tasks'),
      list: (placement) => <RelationList {...(placement === 'section' ? { title: text('plugins.triage.tasks.relations.subTasks', 'Sub-tasks') } : {})}
        accessibilityLabel={text('plugins.triage.tasks.relations.subTasks', 'Sub-tasks')} entries={childEntries}
        {...(childEntries.length < subTasks.total ? { more: text('plugins.triage.tasks.relations.more', '{count} more at the source',
          { count: subTasks.total - childEntries.length }) } : {})} />,
    },
  };
  const form = editingDraft === null ? null : <TriageTaskTextEditor
    initialDraft={editingDraft}
    values={values}
    address={address}
    textFields={textFields}
    canEdit={canEdit}
    disabled={disabled}
    valuesNotice={valuesNotice}
    write={write}
    checkAgain={checkAgain}
    sourceName={descriptor?.displayName}
    sourceUrl={selected.observation.locator.webUrl}
    onClose={() => setEditingDraft(null)}
  />;
  const edit = canEditText ? { open: () => { void openEditor(); }, disabled } : null;
  const completeTransition = currentCategory === 'completed' ? undefined : transitions.find(transition => transition.state !== undefined
    && triageTaskStatusCategoryV1(transition.state) === 'completed' && (transition.requiredFields?.length ?? 0) === 0);
  const complete = completeTransition === undefined ? null
    : { label: completeTransition.label, action: TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1,
      controller: workflow.control(completeTransition), disabled: statusDisabled };
  if (!storyPlacement) return place({ lead, controls, relations, edit, form, complete }, null);
  // The story placement keeps the same row (polish-1130 §2, owner-approved 11-30 (5)): the state leads the pills on
  // both routes; only the transition's fields and the write's outcome move into the story's first step.
  return place({ lead, controls: factsClaimed || props.reading === true ? null : controls, relations, edit, form, complete },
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
