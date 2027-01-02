import * as React from 'react';
import { BotFace, BrandMark, RelationList, Stack, Text, usePluginHostApi, useSurfaceContext, type TaskStatusCategory } from '@happier-dev/plugin-ui';
import { renderTriageAssigneeFace, useTriageAssigneeDirectory, useTriageAssigneeNames, useTriageSelfAssigneeLabel } from '@happier-dev/triage-sources/ui';
import { isInternalTaskReferenceV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageTaskRelationInJobV1 } from '../taskFields.js';
import type { TriageDetailRefresh } from '../useTriagePostMutationRow.js';
import { useLinkedSessionOpen } from '../useLinkedSessionOpen.js';
import { openTriageLinkedEntry } from '../../navigation/openLinkedEntry.js';
import { readTriageJobProgressPieces, phaseNeighbours, type TriageJobModel, type TriageJobPiece, type TriageJobTask } from './jobModel.js';
import type { TriageOwnTaskDeleteArrival } from '../../taskDraftHandoff.js';
import { useArrivedTaskDeletion } from './useHeldTaskDeletion.js';
import { useTriageJobEditing, type TriageJobEditing } from './JobEditing.js';
import { useTriageJobEdits } from './useTriageJobEdits.js';
import { TriageJobIssueScope, useTriageJobIssueDetails } from './jobIssues.js';
import { TriageJobSubTasks, TriageJobViewSwitch, type TriageJobFilterV1, type TriageJobViewV1 } from './JobSubTasks.js';
import { TriageJobQuietRow } from './JobRows.js';
import { TriageFinishedPhasePicture, TriageJobTop } from './JobTop.js';
import { phaseCameBackModel, readFinishedPhaseMembers } from './phaseCameBackModel.js';
import { TriageRowBylinePublication } from '../../list/rowBylinePublication.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import { readPhaseReuse } from './phaseReuse.js';
import { PhaseReuseWindow } from './PhaseReuseWindow.js';
import { usePhaseReuse } from './usePhaseReuse.js';
import { emptyPhaseModel, type TriageJobRead } from './useTriageJob.js';
import { useTriageJobStartHere, useTriageJobStartLeads } from './JobStart.js';
import { TRIAGE_JOB_GROUP_STATUS, triageJobPhaseTally, triageJobTaskStatus, useTriageJobWords, type TriageJobDoer } from './jobWords.js';

export const TRIAGE_JOB_THEN_TEST_ID_V1 = 'triage-job-then';

/** So many are named at once; the rest is one press away. */
const FOLLOWERS_SHOWN = 5;
/** A Bot's face stands where a small brand mark would. */
const TRIAGE_JOB_BOT_PX = 16;

export type TriageJobStoryParts = Readonly<{
  top: React.ReactNode;
  subTasks: React.ReactNode;
  /** The opened Task's own name field. */
  notice: React.ReactNode;
  /** List, Board and Flow, beside the Sub-tasks' name; a phone draws them with the Tasks, on a line of their own. */
  subTasksView: React.ReactNode;
  /** Where a finished phase stands in its job: above its Sub-tasks, since what it brought back leads the page. */
  picture: React.ReactNode;
  /** What this Task of a job needs and what can start once it is finished, side by side; `null` for a whole job. */
  order: Readonly<{ needs: TriageTaskRelationInJobV1; then: React.ReactNode }> | null;
  /** One Task of a job: how many wait for it, and the phase it is the last open Task of. */
  place: Readonly<{ waits?: string; lastOf?: string }> | null;
  /** What it means for the rest of the job that this Task is open again. */
  reopened?: string | undefined;
  /** How many of its Tasks somebody works on now, as the picture counts them. */
  working: number;
}>;

/** What an opened Task's own menu offers because it stands in a job. */
export type TriageJobMenuItem = Readonly<{ id: 'chat' | 'rename' | 'before' | 'move' | 'recheck' | 'reuse'; icon: 'chat' | 'edit' | 'back' | 'forward' | 'refresh'; label: string; onPress: () => void }>;

type StoryProps = Readonly<{
  entryRef: TriageEntryRefV1;
  sourceInstanceId: string;
  read: TriageJobRead;
  /** The Task's own page may be changed by this person. */
  canEdit: boolean;
  /** Only the already-read graph can be shown while the entry is being read. */
  readingEntry?: boolean;
  mergeFailure?: React.ComponentProps<typeof TriageJobTop>['mergeFailure'];
  /** The page is a phone's column. */
  narrow?: boolean;
  onApplied: TriageDetailRefresh;
  /** Receives the menu entries of the opened Task; empty once it has none. */
  onMenu?: (items: readonly TriageJobMenuItem[]) => void;
  /** Receives what sends a deletion the page still holds back, for the page's own writes beside the job. */
  settleDeletion?: React.RefObject<TriageJobEditing['settleDeletion'] | undefined>;
  prepareOwnAccept?: React.RefObject<TriageJobEditing['prepareOwnAccept'] | undefined> | undefined;
  refreshOwnYes?: TriageDetailRefresh | undefined;
  ownDelete?: TriageOwnTaskDeleteArrival | undefined;
  children: (job: TriageJobStoryParts | null) => React.ReactNode;
}>;

/**
 * What the Tasks around and inside a Task add to its page: the way back, a job's picture at the top, its Sub-tasks as
 * List, Board and Flow, and what waits for it. Until they are read the page is the ordinary Task it was.
 */
export function TriageJobStory(props: StoryProps): React.ReactElement {
  const { read } = props;
  const { key, parent, job, path } = read.shown;
  const model = React.useMemo(() => {
    const phase = read.shown.model !== null ? undefined : parent?.phases.find(candidate => candidate.key === key);
    return read.shown.model ?? (phase === undefined || phase.task === null ? null : emptyPhaseModel(phase.task, parent!));
  }, [key, parent, read.shown.model]);
  const shown = model ?? job;
  const showStory = shown !== null && key !== null;
  const { ownDelete, entryRef } = props;
  useArrivedTaskDeletion(showStory ? undefined : ownDelete, entryRef, read, undefined);
  return shown === null || key === null ? <>{props.children(null)}</>
    : <TriageJobIssueScope tasks={model?.pieces} trackerRefs={read.tracker?.issueRefs}>
      <JobStory {...props} shown={shown} model={model} around={parent} path={path} activity={read.activity} entryKey={key} />
    </TriageJobIssueScope>;
}

function JobStory(props: StoryProps & Readonly<{
  /** The job whose words are said: the Task's own, or the one it is a piece of. */
  shown: TriageJobModel;
  model: TriageJobModel | null;
  around: TriageJobModel | null;
  path: readonly TriageJobTask[];
  activity: TriageJobRead['activity'];
  entryKey: string;
}>): React.ReactElement {
  const { path, activity, around, entryKey, sourceInstanceId, narrow = false } = props;
  const host = usePluginHostApi();
  const { accountScope } = useSurfaceContext();
  const words = useTriageJobWords(props.shown);
  const issueDetails = useTriageJobIssueDetails();
  const { text } = words;
  const self = useTriageSelfAssigneeLabel(accountScope?.accountId);
  const [view, setView] = React.useState<TriageJobViewV1>('list');
  const [filter, setFilter] = React.useState<TriageJobFilterV1>('all');
  const open = React.useCallback((task: TriageJobTask) => {
    void openTriageLinkedEntry(host, task.ref);
  }, [host]);
  const questionSessionId = React.useCallback((task: TriageJobTask) => activity?.get(task.key)?.sessionId, [activity]);
  const addressedQuestionSessionId = React.useCallback((task: TriageJobTask) => {
    const question = activity?.get(task.key);
    return question?.addressedQuestion ? question.sessionId : undefined;
  }, [activity]);
  const rootActivity = activity?.get((props.model ?? props.shown).root.key);
  const lead = !props.readingEntry && (around === null || rootActivity?.addressedQuestion) ? rootActivity : undefined;
  // A Task its lead works on already says it.
  const leadNeedsYou = lead?.questionWaiting === true
    && (lead.addressedQuestion === true || !props.shown.pieces.some(piece => piece.group === 'needs_you' && questionSessionId(piece) === lead.sessionId));
  const start = useTriageJobStartHere();
  const seeCanStart = React.useCallback(() => { setView('list'); setFilter('can_start'); }, []);

  const { lastRead, setRemoved } = props.read;
  const { model, shown } = props;
  const whole = around ?? props.read.shown.job ?? shown;
  const finishedPhase = React.useMemo(() => model === null || around === null ? null : readFinishedPhaseMembers(model), [around, model]);
  const cameBack = React.useMemo(() => model === null || around === null ? null : phaseCameBackModel(model, around, finishedPhase), [around, model, finishedPhase]);
  const canReuse = !props.readingEntry && accountScope !== undefined && model?.readPhaseRecipe !== undefined
    && finishedPhase?.tasks.some(task => task.state !== 'canceled') === true;
  const assigneeIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const piece of model?.pieces ?? []) {
      if (piece.assignee?.kind === 'person') ids.add(piece.assignee.accountId);
    }
    const readRecipe = model?.readPhaseRecipe;
    if (canReuse && readRecipe) {
      for (const { key } of finishedPhase?.tasks ?? []) {
        const actor = readRecipe(key).completedBy;
        if (actor && actor.name === undefined) ids.add(actor.accountId);
      }
    }
    return [...ids];
  }, [canReuse, finishedPhase, model]);
  const directory = useTriageAssigneeDirectory({
    scope: accountScope, happier: assigneeIds.length > 0, assignedIds: assigneeIds,
  });
  const assigneeNames = useTriageAssigneeNames(self, directory);
  const nameOf = React.useCallback((accountId: string) => assigneeNames?.get(accountId) ?? undefined, [assigneeNames]);
  const renderWho = React.useCallback((piece: TriageJobPiece) => {
    const person = piece.assignee?.kind === 'person' ? piece.assignee.accountId : undefined;
    const name = person === undefined ? undefined : nameOf(person);
    if (name !== undefined) return renderTriageAssigneeFace(name, person);
    const worker = activity?.get(piece.key);
    return worker?.brandPluginId === undefined ? null
      : <BotFace sessionId={worker.sessionId} size={TRIAGE_JOB_BOT_PX} fallback={<BrandMark pluginId={worker.brandPluginId} size="small" />} />;
  }, [activity, nameOf]);
  const viewer = accountScope?.accountId;
  const doerOf = React.useCallback((piece: TriageJobPiece): TriageJobDoer | undefined => {
    const person = piece.assignee?.kind === 'person' ? piece.assignee.accountId : undefined;
    const name = (person === undefined ? undefined : nameOf(person)) ?? activity?.get(piece.key)?.agentName;
    return name === undefined ? undefined : { name, you: person !== undefined && person === viewer };
  }, [activity, nameOf, viewer]);
  const publishedRows = React.useContext(TriageRowBylinePublication);
  const reuse = usePhaseReuse(entryKey, text('plugins.triage.tasks.job.reuseStep', 'Save the Tasks'));
  const edits = useTriageJobEdits(model, sourceInstanceId, props.onApplied);
  const editing = useTriageJobEditing(edits, words, around ?? shown, {
    entryKey, lastRead, onApplied: props.onApplied, onOpen: open, narrow, setRemoved, activity, ownYesJob: props.read.job, refreshOwnYes: props.refreshOwnYes,
  });
  useArrivedTaskDeletion(props.ownDelete, props.entryRef, props.read, props.canEdit ? editing.remove : undefined);
  const { settleDeletion, prepareOwnAccept } = props;
  React.useLayoutEffect(() => {
    if (prepareOwnAccept === undefined) return;
    prepareOwnAccept.current = editing.prepareOwnAccept;
    return () => { prepareOwnAccept.current = undefined; };
  });
  React.useLayoutEffect(() => {
    if (settleDeletion === undefined) return;
    settleDeletion.current = editing.settleDeletion;
    return () => { settleDeletion.current = undefined; };
  }, [editing.settleDeletion, settleDeletion]);
  const openedPhase = whole.phases.find(candidate => candidate.key === entryKey)?.task ?? null;
  const neighbour = openedPhase === null ? null : phaseNeighbours(whole, entryKey).before?.task ?? null;
  const openedPiece = whole.pieces.find(candidate => candidate.key === entryKey);
  const move = openedPhase === null && openedPiece !== undefined ? editing.move(openedPiece, whole) : null;
  const retry = props.read.retry;
  const recheck = retry !== undefined && (
    (openedPiece ?? model?.root)?.blockers.some(ref => !isInternalTaskReferenceV1(ref)) === true
    || model?.pieces.some(piece => piece.waitsFor.some(wait => wait.kind === 'outside')) === true
  );
  const { open: openSession } = useLinkedSessionOpen();
  const chat = useTriageJobStartLeads(model === null || around !== null ? null : { model, isPhase: false }) && lead?.readable === true;
  const menu = { chat, rename: openedPhase !== null, before: neighbour !== null && editing.place !== null ? neighbour.title : null,
    move: move !== null };
  const press = React.useRef<(id: TriageJobMenuItem['id']) => void>(() => {});
  React.useLayoutEffect(() => { press.current = id => {
    if (id === 'chat') { if (lead !== undefined) void openSession(lead.sessionId); }
    else if (id === 'recheck') retry?.();
    else if (id === 'reuse' && canReuse && model !== null) reuse.open(() => readPhaseReuse(model, finishedPhase, {
      personName: nameOf,
      readIssue: ref => publishedRows?.readRow(triageEntryRowKey(ref)),
    }));
    else if (id === 'move') move?.();
    else if (openedPhase !== null && id === 'rename') editing.rename(openedPhase);
    else if (openedPhase !== null && neighbour !== null) editing.place?.(openedPhase, neighbour, 'before');
  }; });
  const { canEdit, onMenu } = props;
  React.useEffect(() => {
    if (onMenu === undefined || (!canEdit && !menu.chat && !recheck && !canReuse)) return;
    onMenu([
      ...(menu.chat ? [{ id: 'chat' as const, icon: 'chat' as const, label: text('plugins.triage.tasks.job.openChat', 'Open the chat'), onPress: () => press.current('chat') }] : []),
      ...(recheck ? [{ id: 'recheck' as const, icon: 'refresh' as const,
        label: text('plugins.triage.tasks.job.recheck', 'Recheck'), onPress: () => press.current('recheck') }] : []),
      ...(canReuse ? [{ id: 'reuse' as const, icon: 'refresh' as const,
        label: text('plugins.triage.tasks.job.reuse', 'Use it again…'), onPress: () => press.current('reuse') }] : []),
      ...(!canEdit ? [] : menu.rename ? [{ id: 'rename' as const, icon: 'edit' as const, label: text('plugins.triage.tasks.job.rename', 'Rename'), onPress: () => press.current('rename') }] : []),
      ...(!canEdit || menu.before === null ? [] : [{ id: 'before' as const, icon: 'back' as const,
        label: text('plugins.triage.tasks.job.moveBefore', 'Move before {name}', { name: menu.before }), onPress: () => press.current('before') }]),
      ...(canEdit && menu.move ? [{ id: 'move' as const, icon: 'forward' as const,
        label: `${text('plugins.triage.tasks.job.moveTitle', 'Move to another phase')}…`, onPress: () => press.current('move') }] : []),
    ]);
    return () => onMenu([]);
  }, [canEdit, canReuse, menu.before, menu.chat, menu.move, menu.rename, onMenu, recheck, text]);
  const pieceByKey = React.useMemo(() => new Map(whole.pieces.map(candidate => [candidate.key, candidate])), [whole]);
  const whoHas = React.useCallback((key: string) => {
    const related = pieceByKey.get(key);
    return related === undefined ? null : renderWho(related);
  }, [pieceByKey, renderWho]);
  const order = React.useMemo(() => orderAround(whole, entryKey), [entryKey, whole]);
  const [allFollowers, setAllFollowers] = React.useState(false);
  const piece = model !== null ? undefined : shown.pieces.find(candidate => candidate.key === entryKey);
  const phase = piece === undefined ? undefined : shown.phases.find(candidate => candidate.key === piece.phaseKey);
  const phaseTally = phase === undefined ? null : triageJobPhaseTally(readTriageJobProgressPieces(phase));
  const inOrder = path.length > 0 && order !== null;
  const home = openedPiece === undefined ? undefined : whole.phases.find(candidate => candidate.key === openedPiece.phaseKey)?.task ?? whole.root;
  const writeNew = (place: 'before' | 'after') => !props.canEdit || order === null || home === undefined || home.access === 'view' ? {} : { create: {
    placeholder: text('plugins.triage.tasks.job.findOrWrite', 'Find a Task, or write a new one'),
    label: (title: string) => text('plugins.triage.tasks.job.newNamed', 'New Task “{title}”', { title }),
    onCreate: (title: string) => editing.addBeside(order.here, home, title, place),
  } };
  // The other Tasks of a reopened phase were all settled.
  const phaseOpenAgain = phase == null || phase.task === null || !shown.complete || phaseTally === null || phaseTally.total < 2 || phaseTally.total - phaseTally.settled !== 1 ? null
    : text('plugins.triage.tasks.reopen.phase', '{phase} is open again too.', { phase: phase.task.title });
  const builtOnIt = order === null ? 0 : order.followers.filter(({ status }) => status === 'completed').length;
  const reopened = [phaseOpenAgain, builtOnIt === 0 ? null : words.count('tasks.reopen.builtOnIt', builtOnIt, {
    one: '{count} task was built on it. It stays done, and what has begun goes on.',
    other: '{count} tasks were built on it. They stay done, and what has begun goes on.',
  })].filter(part => part !== null).join(' ');
  // What a write said stands under "Then can start" where that is shown, and otherwise at the top.
  const footAbove = model === null && !inOrder ? editing.foot : null;
  return <>{props.children({
    working: model?.counts.working ?? 0,
    ...(reopened === '' ? {} : { reopened }),
    notice: !props.canEdit || (editing.at?.key !== entryKey && footAbove === null) ? null
      : <>{editing.at?.key === entryKey ? editing.at.content : null}{footAbove}</>,
    place: piece === undefined ? null : {
      ...(piece.heldCount === 0 ? {} : { waits: words.count('tasks.job.heldBy', piece.heldCount, { one: '{count} waits for it', other: '{count} wait for it' }) }),
      // Somebody who sees only part of the job never reads that this is the last one.
      ...(phase == null || phase.task === null || !shown.complete || phaseTally === null || phaseTally.total - phaseTally.settled !== 1 ? {} : { lastOf: phase.task.title }),
    },
    top: model === null ? null
      : <TriageJobTop narrow={narrow} model={model} mergeFailure={props.mergeFailure ?? null} around={around} cameBack={cameBack} words={words} onOpen={open} onSeeCanStart={seeCanStart} start={props.readingEntry ? null : start} renderWho={renderWho} doerOf={doerOf}
        readingEntry={props.readingEntry} leadNeedsYou={leadNeedsYou} questionSessionId={props.readingEntry ? undefined : questionSessionId}
        addressedQuestionSessionId={props.readingEntry ? undefined : addressedQuestionSessionId} accept={props.canEdit ? editing.accept : null} />,
    picture: model === null || finishedPhase === null ? null : <TriageFinishedPhasePicture model={model} around={around} tally={finishedPhase.tally} words={words} onOpen={open} />,
    subTasks: model === null ? null
      : <TriageJobSubTasks narrow={narrow} onViewChange={setView} model={model} words={words} viewerAccountId={accountScope?.accountId} view={view}
        nameOf={nameOf} filter={filter} onFilterChange={setFilter} onOpen={open} renderWho={renderWho} doerOf={doerOf} isPhase={path.length > 0} tracker={props.read.tracker?.project(issueDetails) ?? null} editing={props.canEdit ? editing : null} />,
    subTasksView: model === null || narrow ? null : <TriageJobViewSwitch words={words} view={view} onViewChange={setView} />,
    order: !inOrder ? null : {
      needs: { whoHas, emptyLabel: text('plugins.triage.tasks.job.reuseWaitsNothing', 'It waits for nothing'),
        addLabel: text('plugins.triage.tasks.job.addNeed', 'Add what it needs'), begun: order.begun, near: order.needable, never: order.neverNeeded,
        heading: text('plugins.triage.tasks.job.needs', 'Needs'), ...writeNew('before') },
      then: (
        <Stack gap="none">
          {order.followers.length > 0 ? null : <Text tone="secondary" value={text('plugins.triage.tasks.job.thenNothing', 'Nothing waits for it.')} />}
          <RelationList accessibilityLabel={text('plugins.triage.tasks.job.then', 'Then can start')} testID={TRIAGE_JOB_THEN_TEST_ID_V1}
            entries={(allFollowers || order.followers.length <= FOLLOWERS_SHOWN + 1 ? order.followers : order.followers.slice(0, FOLLOWERS_SHOWN))
              .map(({ task, status }) => ({ id: task.key, title: task.title, status, who: whoHas(task.key), onOpen: () => open(task) }))}
            {...(!props.canEdit || (order.addable.length === 0 && home === undefined) ? {} : { add: {
              label: text('plugins.triage.tasks.job.addNext', 'Add what comes after'),
              choices: order.addable.map(({ task, status, place }) => ({ id: task.key, label: task.title, taskStatus: status,
                ...(place === undefined ? {} : { meta: place }) })),
              first: order.addableNear,
              heading: text('plugins.triage.tasks.job.then', 'Then can start'), ...writeNew('after'),
              onAdd: (key: string) => {
                const next = order.addable.find(({ task }) => task.key === key)?.task;
                if (next !== undefined) editing.connect(next, order.here, true);
              },
            } })} />
          {allFollowers || order.followers.length <= FOLLOWERS_SHOWN + 1 ? null
            : <TriageJobQuietRow title={words.text('plugins.triage.tasks.job.seeAll', 'See all {count}', { count: order.followers.length })} onPress={() => setAllFollowers(true)} />}
          {model === null ? editing.foot : null}
        </Stack>
      ),
    },
  })}{props.canEdit ? editing.window : null}
    <PhaseReuseWindow model={reuse.model} text={text} busy={reuse.busy} kept={reuse.kept} failure={reuse.failure}
      onClose={reuse.close} onKeep={() => { void reuse.keep(); }} />
  </>;
}

/** One Task or phase of a job: what comes after it, what still could, and what it could need, without closing a circle. */
function orderAround(job: TriageJobModel, key: string) {
  const nodes = new Map<string, Readonly<{ task: TriageJobTask; status: TaskStatusCategory; before: readonly string[]; after: readonly string[]; phaseKey?: string; begun: boolean }>>();
  for (const { task, before, after, pieces } of job.phases) {
    if (task !== null) nodes.set(task.key, { task, before, after, status: triageJobTaskStatus(task),
      begun: triageJobPhaseTally(pieces).begun });
  }
  for (const piece of job.pieces) {
    const { before, after, phaseKey, group } = piece;
    nodes.set(piece.key, { task: piece, before, after, phaseKey, status: TRIAGE_JOB_GROUP_STATUS[group], begun: piece.state !== 'unstarted' });
  }
  const at = nodes.get(key);
  if (at === undefined) return null;
  const taken = new Set([key, ...at.before]);
  const pending = [...at.after];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (taken.has(next)) continue;
    taken.add(next);
    pending.push(...nodes.get(next)?.after ?? []);
  }
  const sameKind = (node: { phaseKey?: string }) => (node.phaseKey === undefined) === (at.phaseKey === undefined);
  const addable = [...nodes].flatMap(([candidate, node]) =>
    taken.has(candidate) || node.begun || !sameKind(node) || node.task.access === 'view' ? [] : [node]);
  const near = addable.filter(node => node.phaseKey === at.phaseKey);
  const neverNeeded = new Set([key, job.root.key]);
  const waiting = [...at.before];
  while (waiting.length > 0) {
    const next = waiting.pop()!;
    if (neverNeeded.has(next)) continue;
    neverNeeded.add(next);
    waiting.push(...nodes.get(next)?.before ?? []);
  }
  for (const [candidate, node] of nodes) if (!sameKind(node)) neverNeeded.add(candidate);
  return {
    here: at.task,
    followers: at.before.flatMap(next => nodes.get(next) ?? []),
    // The ones of its own phase first; any other says its phase.
    addable: [...near, ...addable.filter(node => node.phaseKey !== at.phaseKey)].map(({ task, status, phaseKey }) => ({
      task, status, place: phaseKey === at.phaseKey || phaseKey === undefined ? undefined : nodes.get(phaseKey)?.task.title })),
    addableNear: near.map(node => node.task.key),
    begun: at.begun,
    needable: [...nodes].flatMap(([candidate, node]) => neverNeeded.has(candidate) || at.after.includes(candidate) || node.phaseKey !== at.phaseKey
      || node.status === 'completed' || node.status === 'canceled' ? [] : [candidate]),
    neverNeeded,
  };
}
