import * as React from 'react';
import { BrandMark, RelationList, Stack, Text, usePluginHostApi, useSurfaceContext, type TaskStatusCategory } from '@happier-dev/plugin-ui';
import { PIECE_GROUP_ORDER, type PieceGroup } from '@happier-dev/plugin-ui/components';
import { renderTriageAssigneeFace, useTriageSelfAssigneeLabel } from '@happier-dev/triage-sources/ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageTaskRelationInJobV1 } from '../taskFields.js';
import type { TriageDetailRefresh } from '../useTriagePostMutationRow.js';
import { openTriageLinkedEntry } from '../../navigation/openLinkedEntry.js';
import { buildTriageJobContext, phaseNeighbours, projectJobInventoryRemoval, type TriageJobModel, type TriageJobPiece, type TriageJobTask } from './jobModel.js';
import type { TriageOwnTaskDeleteArrival } from '../../taskDraftHandoff.js';
import { useArrivedTaskDeletion } from './useHeldTaskDeletion.js';
import { useTriageJobEditing, type TriageJobEditing } from './JobEditing.js';
import { useTriageJobEdits } from './useTriageJobEdits.js';
import { TriageJobSubTasks, TriageJobViewSwitch, type TriageJobFilterV1, type TriageJobViewV1 } from './JobSubTasks.js';
import { TriageJobQuietRow } from './JobRows.js';
import { TriageJobTop } from './JobTop.js';
import type { TriageJobRead } from './useTriageJob.js';
import { useTriageJobStartHere } from './JobStart.js';
import { TRIAGE_JOB_GROUP_STATUS, triageJobPhaseTally, triageJobTaskStatus, useTriageJobWords, type TriageJobDoer } from './jobWords.js';

export const TRIAGE_JOB_THEN_TEST_ID_V1 = 'triage-job-then';

/** So many are named at once; the rest is one press away. */
const FOLLOWERS_SHOWN = 5;

export type TriageJobStoryParts = Readonly<{
  top: React.ReactNode;
  subTasks: React.ReactNode;
  /** The opened Task's own name field. */
  notice: React.ReactNode;
  /** List, Board and Flow, beside the Sub-tasks' name; a phone draws them with the Tasks, on a line of their own. */
  subTasksView: React.ReactNode;
  /** What this Task of a job needs and what can start once it is finished, side by side; `null` for a whole job. */
  order: Readonly<{ needs: TriageTaskRelationInJobV1; then: React.ReactNode }> | null;
  /** One Task of a job: how many wait for it, and the phase it is the last open Task of. */
  place: Readonly<{ waits?: string; lastOf?: string }> | null;
  /** How many of its Tasks somebody works on now, as the picture counts them. */
  working: number;
}>;

/** What an opened Task's own menu offers because it stands in a job. */
export type TriageJobMenuItem = Readonly<{ id: 'rename' | 'before' | 'move'; icon: 'edit' | 'back' | 'forward'; label: string; onPress: () => void }>;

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
  settleDeletion?: React.RefObject<((nextDeleteTitle?: string) => Promise<unknown>) | undefined>;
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
  const { key, parent, job, path } = read;
  const model = React.useMemo(() => {
    const phase = read.model !== null ? undefined : parent?.phases.find(candidate => candidate.key === key);
    return read.model ?? (phase === undefined || phase.task === null ? null : emptyPhaseModel(phase.task, parent!));
  }, [key, parent, read.model]);
  const shown = model ?? job;
  const showStory = shown !== null && key !== null;
  const { ownDelete, entryRef } = props;
  useArrivedTaskDeletion(showStory ? undefined : ownDelete, entryRef, read, undefined);
  return shown === null || key === null ? <>{props.children(null)}</>
    : <JobStory {...props} shown={shown} model={model} around={parent} path={path} activity={read.activity} entryKey={key} />;
}

const NONE_REMOVED: readonly string[] = Object.freeze([]);

function emptyPhaseModel(root: TriageJobTask, job: TriageJobModel): TriageJobModel {
  return { root, phases: [], pieces: [], complete: job.complete,
    counts: Object.fromEntries(PIECE_GROUP_ORDER.map(group => [group, 0])) as Record<PieceGroup, number> };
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
  const { path, activity, entryKey, sourceInstanceId, narrow = false } = props;
  const host = usePluginHostApi();
  const { accountScope } = useSurfaceContext();
  const words = useTriageJobWords(props.shown);
  const { text } = words;
  const self = useTriageSelfAssigneeLabel(accountScope?.accountId);
  const [view, setView] = React.useState<TriageJobViewV1>('list');
  const [filter, setFilter] = React.useState<TriageJobFilterV1>('all');
  const open = React.useCallback((task: TriageJobTask) => {
    void openTriageLinkedEntry(host, task.ref);
  }, [host]);
  const nameOf = React.useCallback((accountId: string) => self?.get(accountId) ?? undefined, [self]);
  const renderWho = React.useCallback((piece: TriageJobPiece) => {
    const person = piece.assignee?.kind === 'person' ? piece.assignee.accountId : undefined;
    const name = person === undefined ? undefined : nameOf(person);
    if (name !== undefined) return renderTriageAssigneeFace(name, person);
    const brand = activity?.get(piece.key)?.brandPluginId;
    return brand === undefined ? null : <BrandMark pluginId={brand} size="small" />;
  }, [activity, nameOf]);
  const viewer = accountScope?.accountId;
  const doerOf = React.useCallback((piece: TriageJobPiece): TriageJobDoer | undefined => {
    const person = piece.assignee?.kind === 'person' ? piece.assignee.accountId : undefined;
    const name = (person === undefined ? undefined : nameOf(person)) ?? activity?.get(piece.key)?.agentName;
    return name === undefined ? undefined : { name, you: person !== undefined && person === viewer };
  }, [activity, nameOf, viewer]);
  const questionSessionId = React.useCallback((piece: TriageJobPiece) => activity?.get(piece.key)?.sessionId, [activity]);
  const start = useTriageJobStartHere();
  const seeCanStart = React.useCallback(() => { setView('list'); setFilter('can_start'); }, []);

  const { lastRead } = props.read;
  // While Undo can still take a deletion back, the page shows the job without it; the Home still has it.
  const [removed, setRemoved] = React.useState<readonly string[]>(NONE_REMOVED);
  const projected = React.useMemo(() => lastRead === undefined || removed.length === 0 ? null
    : buildTriageJobContext(projectJobInventoryRemoval(lastRead, removed), props.entryRef, { activity }),
  [activity, lastRead, props.entryRef, removed]);
  const model = projected === null ? props.model
    : projected.model ?? (props.model === null ? null : emptyPhaseModel(props.model.root, props.model));
  const shown = model ?? projected?.job ?? props.shown;
  const around = projected?.parent ?? props.around;
  const whole = around ?? projected?.job ?? props.read.job ?? shown;
  const edits = useTriageJobEdits(model, sourceInstanceId, props.onApplied);
  const editing = useTriageJobEditing(edits, words, around ?? shown, {
    entryKey, lastRead, onApplied: props.onApplied, setRemoved, activity, ownYesJob: props.read.job, refreshOwnYes: props.refreshOwnYes,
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
  const menu = { rename: openedPhase !== null, before: neighbour !== null && editing.place !== null ? neighbour.title : null,
    move: move !== null };
  const press = React.useRef<(id: TriageJobMenuItem['id']) => void>(() => {});
  React.useLayoutEffect(() => { press.current = id => {
    if (id === 'move') move?.();
    else if (openedPhase !== null && id === 'rename') editing.rename(openedPhase);
    else if (openedPhase !== null && neighbour !== null) editing.place?.(openedPhase, neighbour, 'before');
  }; });
  const { canEdit, onMenu } = props;
  React.useEffect(() => {
    if (onMenu === undefined || !canEdit) return;
    onMenu([
      ...(menu.rename ? [{ id: 'rename' as const, icon: 'edit' as const, label: text('plugins.triage.tasks.job.rename', 'Rename'), onPress: () => press.current('rename') }] : []),
      ...(menu.before === null ? [] : [{ id: 'before' as const, icon: 'back' as const,
        label: text('plugins.triage.tasks.job.moveBefore', 'Move before {name}', { name: menu.before }), onPress: () => press.current('before') }]),
      ...(menu.move ? [{ id: 'move' as const, icon: 'forward' as const,
        label: `${text('plugins.triage.tasks.job.moveTitle', 'Move to another phase')}…`, onPress: () => press.current('move') }] : []),
    ]);
    return () => onMenu([]);
  }, [canEdit, menu.before, menu.move, menu.rename, onMenu, text]);
  const pieceByKey = React.useMemo(() => new Map(whole.pieces.map(candidate => [candidate.key, candidate])), [whole]);
  const whoHas = React.useCallback((key: string) => {
    const related = pieceByKey.get(key);
    return related === undefined ? null : renderWho(related);
  }, [pieceByKey, renderWho]);
  const order = React.useMemo(() => orderAround(whole, entryKey), [entryKey, whole]);
  const [allFollowers, setAllFollowers] = React.useState(false);
  const piece = model !== null ? undefined : shown.pieces.find(candidate => candidate.key === entryKey);
  const phase = piece === undefined ? undefined : shown.phases.find(candidate => candidate.key === piece.phaseKey);
  const phaseTally = phase === undefined ? null : triageJobPhaseTally(phase.pieces);
  const inOrder = path.length > 0 && order !== null;
  // What a write said stands under "Then can start" where that is shown, and otherwise at the top.
  const footAbove = model === null && !inOrder ? editing.foot : null;
  return <>{props.children({
    working: model?.counts.working ?? 0,
    notice: !props.canEdit || (editing.at?.key !== entryKey && footAbove === null) ? null
      : <>{editing.at?.key === entryKey ? editing.at.content : null}{footAbove}</>,
    place: piece === undefined ? null : {
      ...(piece.heldCount === 0 ? {} : { waits: words.count('tasks.job.heldBy', piece.heldCount, { one: '{count} waits for it', other: '{count} wait for it' }) }),
      // Somebody who sees only part of the job never reads that this is the last one.
      ...(phase == null || phase.task === null || !shown.complete || phaseTally === null || phaseTally.total - phaseTally.done !== 1 ? {} : { lastOf: phase.task.title }),
    },
    top: model === null ? null
      : <TriageJobTop narrow={narrow} model={model} mergeFailure={props.mergeFailure ?? null} around={around} words={words} onOpen={open} onSeeCanStart={seeCanStart} start={props.readingEntry ? null : start} renderWho={renderWho} doerOf={doerOf}
        readingEntry={props.readingEntry} questionSessionId={props.readingEntry ? undefined : questionSessionId} accept={props.canEdit ? editing.accept : null} />,
    subTasks: model === null ? null
      : <TriageJobSubTasks narrow={narrow} onViewChange={setView} model={model} words={words} viewerAccountId={accountScope?.accountId} view={view}
        nameOf={nameOf} filter={filter} onFilterChange={setFilter} onOpen={open} renderWho={renderWho} doerOf={doerOf} isPhase={path.length > 0} editing={props.canEdit ? editing : null} />,
    subTasksView: model === null || narrow ? null : <TriageJobViewSwitch words={words} view={view} onViewChange={setView} />,
    order: !inOrder ? null : {
      needs: { whoHas, emptyLabel: text('plugins.triage.tasks.job.needsNothing', 'Nothing. It can start on its own.'),
        addLabel: text('plugins.triage.tasks.job.addNeed', 'Add what it needs') },
      then: (
        <Stack gap="none">
          {order.followers.length > 0 ? null : <Text tone="secondary" value={text('plugins.triage.tasks.job.thenNothing', 'Nothing waits for it.')} />}
          <RelationList accessibilityLabel={text('plugins.triage.tasks.job.then', 'Then can start')} testID={TRIAGE_JOB_THEN_TEST_ID_V1}
            entries={(allFollowers || order.followers.length <= FOLLOWERS_SHOWN + 1 ? order.followers : order.followers.slice(0, FOLLOWERS_SHOWN))
              .map(({ task, status }) => ({ id: task.key, title: task.title, status, who: whoHas(task.key), onOpen: () => open(task) }))}
            {...(!props.canEdit || order.addable.length === 0 ? {} : { add: {
              label: text('plugins.triage.tasks.job.addNext', 'Add what comes after'),
              choices: order.addable.map(task => ({ id: task.key, label: task.title })),
              onAdd: (key: string) => {
                const next = order.addable.find(task => task.key === key);
                if (next !== undefined) editing.connect(next, order.here, true);
              },
            } })} />
          {allFollowers || order.followers.length <= FOLLOWERS_SHOWN + 1 ? null
            : <TriageJobQuietRow title={words.text('plugins.triage.tasks.job.seeAll', 'See all {count}', { count: order.followers.length })} onPress={() => setAllFollowers(true)} />}
          {model === null ? editing.foot : null}
        </Stack>
      ),
    },
  })}{props.canEdit ? editing.window : null}</>;
}

/** One Task or phase of a job: what comes after it, and what still could without closing a circle. */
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
  const addable = [...nodes].flatMap(([candidate, node]) =>
    taken.has(candidate) || node.begun || (node.phaseKey === undefined) !== (at.phaseKey === undefined) || node.task.access === 'view' ? [] : [node]);
  return {
    here: at.task,
    followers: at.before.flatMap(next => nodes.get(next) ?? []),
    // The ones of its own phase first.
    addable: [...addable.filter(node => node.phaseKey === at.phaseKey), ...addable.filter(node => node.phaseKey !== at.phaseKey)].map(node => node.task),
  };
}
