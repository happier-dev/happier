import * as React from 'react';
import { BrandMark, HappierBreadcrumb, RelationList, Text, usePluginHostApi, useSurfaceContext } from '@happier-dev/plugin-ui';
import { PIECE_GROUP_ORDER, type PieceGroup } from '@happier-dev/plugin-ui/components';
import { renderTriageAssigneeFace, useTriageSelfAssigneeLabel } from '@happier-dev/triage-sources/ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageDetailRefresh } from '../useTriagePostMutationRow.js';
import { openTriageLinkedEntry } from '../../navigation/openLinkedEntry.js';
import type { TriageJobModel, TriageJobPiece, TriageJobTask } from './jobModel.js';
import { useTriageJobEditing } from './JobEditing.js';
import { useTriageJobEdits } from './useTriageJobEdits.js';
import { TriageJobSubTasks, type TriageJobFilterV1, type TriageJobViewV1 } from './JobSubTasks.js';
import { TriageJobTop } from './JobTop.js';
import type { TriageJobRead } from './useTriageJob.js';
import { useTriageJobStart } from './useTriageJobStart.js';
import { TRIAGE_JOB_GROUP_STATUS, triageJobPhaseTally, useTriageJobWords } from './jobWords.js';

export const TRIAGE_JOB_PATH_TEST_ID_V1 = 'triage-job-path';
export const TRIAGE_JOB_THEN_TEST_ID_V1 = 'triage-job-then';

export type TriageJobStoryParts = Readonly<{
  /** The Tasks this one stands inside, outermost first, each opening its page; `null` for a Task of its own. */
  path: React.ReactNode;
  top: React.ReactNode;
  subTasks: React.ReactNode;
  /** What can start once this one is finished. */
  then: React.ReactNode;
  /** One Task of a job: how many wait for it, and the phase it is the last open Task of. */
  place: Readonly<{ waits?: string; lastOf?: string }> | null;
  /** How many of its Tasks somebody works on now, as the picture counts them. */
  working: number;
}>;

type StoryProps = Readonly<{
  entryRef: TriageEntryRefV1;
  sourceInstanceId: string;
  read: TriageJobRead;
  /** The Task's own page may be changed by this person. */
  canEdit: boolean;
  onApplied: TriageDetailRefresh;
  /** Why no new work can start here now ("New work is paused"); starts stay visible and off with it. */
  startDisabledReason?: string | undefined;
  /** The configured actions a start offers, as the list offers them. */
  configuredActions: Parameters<typeof useTriageJobStart>[0]['configuredActions'];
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
  return shown === null || key === null ? <>{props.children(null)}</>
    : <JobStory {...props} shown={shown} model={model} around={parent} path={path} activity={read.activity} entryKey={key} />;
}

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
  const { shown, model, around, path, activity, entryKey, sourceInstanceId } = props;
  const host = usePluginHostApi();
  const { accountScope } = useSurfaceContext();
  const words = useTriageJobWords(shown);
  const { text } = words;
  const self = useTriageSelfAssigneeLabel(accountScope?.accountId);
  const [view, setView] = React.useState<TriageJobViewV1>('list');
  const [filter, setFilter] = React.useState<TriageJobFilterV1>('all');
  const open = React.useCallback((task: TriageJobTask) => {
    void openTriageLinkedEntry(host, task.ref);
  }, [host]);
  const renderWho = React.useCallback((piece: TriageJobPiece) => {
    const name = piece.assignee?.kind === 'person' ? self?.get(piece.assignee.accountId) : undefined;
    if (name != null) return renderTriageAssigneeFace(name);
    const brand = activity?.get(piece.key)?.brandPluginId;
    return brand === undefined ? null : <BrandMark pluginId={brand} size="small" />;
  }, [activity, self]);
  const questionSessionId = React.useCallback((piece: TriageJobPiece) => activity?.get(piece.key)?.sessionId, [activity]);
  const editing = useTriageJobEditing(useTriageJobEdits(model, sourceInstanceId, props.onApplied), words);
  const start = useTriageJobStart({ model, sourceInstanceId, canStart: props.canEdit, disabledReason: props.startDisabledReason, configuredActions: props.configuredActions });
  const seeCanStart = React.useCallback(() => { setView('list'); setFilter('can_start'); }, []);

  const whole = around ?? shown;
  const here = model?.root ?? shown.pieces.find(piece => piece.key === entryKey);
  const followers = React.useMemo(() => {
    const at = whole.pieces.find(piece => piece.key === entryKey) ?? whole.phases.find(phase => phase.key === entryKey);
    return (at?.before ?? []).flatMap(key => {
      const piece = whole.pieces.find(candidate => candidate.key === key);
      if (piece !== undefined) return [{ task: piece as TriageJobTask, status: TRIAGE_JOB_GROUP_STATUS[piece.group] }];
      const phase = whole.phases.find(candidate => candidate.key === key);
      return phase?.task == null ? [] : [{ task: phase.task, status: triageJobPhaseTally(phase.pieces, whole.complete).status }];
    });
  }, [entryKey, whole]);
  const piece = model !== null ? undefined : shown.pieces.find(candidate => candidate.key === entryKey);
  const phase = piece === undefined ? undefined : shown.phases.find(candidate => candidate.key === piece.phaseKey);
  const phaseTally = phase === undefined ? null : triageJobPhaseTally(phase.pieces, shown.complete);
  return <>{props.children({
    working: model?.counts.working ?? 0,
    place: piece === undefined ? null : {
      ...(piece.heldCount === 0 ? {} : { waits: words.count('tasks.job.heldBy', piece.heldCount, { one: '{count} waits for it', other: '{count} wait for it' }) }),
      // Somebody who sees only part of the job never reads that this is the last one.
      ...(phase == null || phase.task === null || !shown.complete || phaseTally === null || phaseTally.total - phaseTally.done !== 1 ? {} : { lastOf: phase.task.title }),
    },
    path: path.length === 0 ? null : (
      <HappierBreadcrumb testID={TRIAGE_JOB_PATH_TEST_ID_V1} accessibilityLabel={text('plugins.triage.tasks.job.path', 'Stands inside')}
        items={[...path.map(task => ({ key: task.key, label: task.title, onPress: () => open(task) })),
          ...(here === undefined ? [] : [{ key: here.key, label: here.title }])]}
        separator={<Text variant="meta" tone="secondary" value="›" />}
        renderLabel={item => <Text variant="meta" tone="secondary" value={item.label} numberOfLines={1} />} />
    ),
    top: model === null ? null
      : <TriageJobTop model={model} around={around} words={words} onOpen={open} onSeeCanStart={seeCanStart} start={start} renderWho={renderWho}
        questionSessionId={questionSessionId} />,
    subTasks: model === null ? null
      : <TriageJobSubTasks model={model} words={words} viewerAccountId={accountScope?.accountId} view={view} onViewChange={setView}
        filter={filter} onFilterChange={setFilter} onOpen={open} renderWho={renderWho} isPhase={path.length > 0} editing={props.canEdit ? editing : null} />,
    then: followers.length === 0 ? null
      : <RelationList accessibilityLabel={text('plugins.triage.tasks.job.then', 'Then can start')} testID={TRIAGE_JOB_THEN_TEST_ID_V1}
        entries={followers.map(({ task, status }) => ({ id: task.key, title: task.title, status, onOpen: () => open(task) }))} />,
  })}</>;
}
