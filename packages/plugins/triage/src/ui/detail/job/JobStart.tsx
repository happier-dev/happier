import * as React from 'react';
import { Button, Icon, Item, ItemGroup, Menu, Row, Stack, usePluginHostApi, usePluginTheme, usePluginTranslation } from '@happier-dev/plugin-ui';
import { HappierChevron, PinnedLeadAction } from '@happier-dev/plugin-ui/components';
import { readTriageActionTitleKeyV1 } from '../../../settings/actions.js';
import { openTriageLinkedEntry } from '../../navigation/openLinkedEntry.js';
import { useLinkedSessionOpen } from '../useLinkedSessionOpen.js';
import { triageJobMissingComputerTitle } from './JobMissing.js';
import { readTriageJobProgressPieces, type TriageJobModel, type TriageJobTask } from './jobModel.js';
import { useTriageJobWords, type TriageJobWords } from './jobWords.js';
import { readTriageJobStartPieces, useTriageJobStart } from './useTriageJobStart.js';

export const TRIAGE_JOB_START_TEST_ID_V1 = 'triage-job-start';

type Start = NonNullable<ReturnType<typeof useTriageJobStart>>;
/** A hairline of the page between the split's two presses, as in the shared Agent button. */
const SPLIT = Object.freeze({ gap: 1, flexShrink: 1, minWidth: 0 });
const SPLIT_MAIN = Object.freeze({ flexGrow: 1, flexShrink: 1, minWidth: 0 });
const JobStart = React.createContext<Start | null>(null);

/** The open job's one start: its button leads the page's action row, and what did not start is said at the job's top. */
export function TriageJobStartScope({ children, ...input }: Parameters<typeof useTriageJobStart>[0] & Readonly<{ children: React.ReactNode }>): React.ReactElement {
  return <JobStart.Provider value={useTriageJobStart(input)}>{children}</JobStart.Provider>;
}
export const useTriageJobStartHere = (): Start | null => React.useContext(JobStart);

/** The first phase with a Task that can start, begun or not: its own page starts them. */
const nextPhase = (phases: TriageJobModel['phases']): TriageJobTask | null =>
  phases.find(phase => phase.task !== null && readTriageJobStartPieces(readTriageJobProgressPieces(phase), true).length > 0)?.task ?? null;

type JobLead = Readonly<{
  model: TriageJobModel; isPhase: boolean;
  /** The Session that leads the whole job, where this person can open it. */
  leadSessionId?: string;
}>;

/** What leads the job: its own start, the phase to open next, or nothing. */
function readLead(start: Start | null, { model, isPhase }: JobLead): 'start' | TriageJobTask | null {
  // A job that has ended starts nothing more.
  if (start === null || model.root.state === 'completed' || model.root.state === 'canceled') return null;
  const startsHere = isPhase || start.running !== null || start.disabledReason !== undefined
    || model.phases.every(({ task }) => task === null);
  return startsHere ? showsStart(start) ? 'start' : null : nextPhase(model.childPhases);
}

/** Whether a start leads the job's row of actions; the chat of the Session that leads it then stands in the menu. */
export const useTriageJobStartLeads = (job: JobLead | null): boolean => {
  const start = useTriageJobStartHere();
  return job !== null && readLead(start, job) !== null;
};

/** The job's lead for a row of actions, or `null` where nothing leads and the row's other controls take its room. */
export function useTriageJobLead(job: JobLead | null | undefined): React.ReactElement | null | undefined {
  const start = useTriageJobStartHere();
  if (job == null) return job;
  if (readLead(start, job) !== null) return <TriageJobLead {...job} />;
  return job.isPhase || job.leadSessionId === undefined ? null : <TriageJobChat sessionId={job.leadSessionId} />;
}

function TriageJobChat({ sessionId }: Readonly<{ sessionId: string }>): React.ReactElement {
  const { busySessionId, open } = useLinkedSessionOpen();
  const text = usePluginTranslation();
  return <Button testID="triage-job-chat" variant="secondary" size="small" singleLine icon={<Icon name="chat" size="small" />} busy={busySessionId !== null}
    title={text('plugins.triage.tasks.job.openChat', 'Open the chat')} onPress={() => { void open(sessionId); }} />;
}

/** A job with phases leads to its next phase; a phase, or a job without any, starts its free Tasks from here. */
export function TriageJobLead({ model, isPhase }: JobLead): React.ReactElement | null {
  const start = useTriageJobStartHere();
  const host = usePluginHostApi();
  const words = useTriageJobWords(model);
  const next = readLead(start, { model, isPhase });
  if (next === 'start') return <TriageJobStartButton start={start!} words={words} />;
  return next === null ? null
    : <Button testID={TRIAGE_JOB_START_TEST_ID_V1} variant="primary" size="small" singleLine
      title={words.text('plugins.triage.tasks.job.startPhase', 'Start {name}', { name: next.title })}
      onPress={() => { void openTriageLinkedEntry(host, next.ref); }} />;
}

/** While it starts, while something keeps it from starting, and while there is something to start. */
const showsStart = (start: Start): boolean => start.running !== null || start.disabledReason !== undefined
  || (start.actions.length > 0 && (start.count > 0 || start.heldCount !== undefined));

/** Starts what can start, each Task in its own Session, with the actions a selection of the list offers. */
export function TriageJobStartButton(props: Readonly<{ start: Start; words: TriageJobWords }>): React.ReactElement | null {
  const { start, words } = props;
  const { text, count } = words;
  const [choosing, setChoosing] = React.useState(false);
  const action = start.actions[0];
  const theme = usePluginTheme();
  const actionLabel = text('plugins.triage.surface.bulk.action', 'Action');
  if (start.running !== null) {
    return (
      <Row gap="small" align="center">
        <Button variant="secondary" size="small" singleLine title={text('plugins.triage.surface.bulk.starting', 'Starting {started} of {total}…', {
          started: String(start.running.started), total: String(start.running.total) })} busy busyKeepsTitle onPress={() => {}} />
        <Button variant="secondary" size="small" title={text('plugins.triage.surface.bulk.cancel', 'Stop')} onPress={start.cancel} />
      </Row>
    );
  }
  if (start.disabledReason !== undefined) {
    return <Button testID={TRIAGE_JOB_START_TEST_ID_V1} variant="primary" size="small"
      title={text('plugins.triage.surface.actions.start', 'Start')} disabled disabledReason={start.disabledReason} onPress={() => {}} />;
  }
  if (action === undefined || !showsStart(start)) return null;
  const missing = start.readActionBlock?.(action)
    ?? (start.computer === null ? undefined : triageJobMissingComputerTitle(start.computer, text));
  const title = start.heldCount === undefined
    ? count('tasks.job.startTasks', start.count, { one: 'Start {count} Task', other: 'Start {count} Tasks' })
    : count('tasks.job.startSome', start.count + start.heldCount,
      { one: 'Start {ready} of {count} Task', other: 'Start {ready} of {count} Tasks' }, { ready: String(start.count) });
  return (
    <Row gap="none" align="center" style={SPLIT}>
      <Stack style={SPLIT_MAIN}><Button testID={TRIAGE_JOB_START_TEST_ID_V1} variant="primary" size="small" singleLine {...(start.actions.length < 2 ? {} : { joinedEdge: 'end' as const })}
        {...(missing === undefined ? {} : { disabled: true, disabledReason: missing })} onPress={() => start.start(action)}
        title={title} /></Stack>
      {start.actions.length < 2 ? null : (
        <PinnedLeadAction fills={false}><Menu open={choosing} onOpenChange={setChoosing} trigger={actionLabel} triggerAccessibilityLabel={actionLabel} sheet={{ title: actionLabel }}
          triggerAppearance="primary" triggerSize="small" triggerJoinedEdge="start"
          triggerContent={<HappierChevron direction="down" size={12} color={theme.colors.onAccent} />}
          items={start.actions.map(candidate => {
            const titleKey = readTriageActionTitleKeyV1(candidate);
            const disabledReason = start.readActionBlock?.(candidate);
            return { id: candidate.actionId, label: titleKey === null ? candidate.label : text(titleKey, candidate.label),
              ...(disabledReason === undefined ? {} : { disabled: true, disabledReason }) };
          })}
          onSelect={id => {
            const chosen = start.actions.find(candidate => candidate.actionId === id);
            if (chosen !== undefined) start.start(chosen);
          }} /></PinnedLeadAction>
      )}
    </Row>
  );
}

/** What did not start, each with its own reason and the way to repair it; what started is seen in the picture. */
export function TriageJobStartResults(props: Readonly<{
  start: Start; model: TriageJobModel; words: TriageJobWords; onOpen: (task: TriageJobTask) => void;
}>): React.ReactElement | null {
  const { start, model, words, onOpen } = props;
  const left = model.pieces.filter(piece => start.results[piece.key] !== undefined && start.results[piece.key]!.status !== 'started');
  if (start.running !== null || left.length === 0) return null;
  return (
    <ItemGroup title={words.text('plugins.triage.tasks.job.notStarted', 'Not started')} count={left.length} surface="none">
      {left.map(piece => <Item key={piece.key} title={piece.title} subtitle={start.results[piece.key]!.sentence} onPress={() => onOpen(piece)} />)}
      {start.retry === null ? null
        : <Item title={words.text('plugins.triage.surface.bulk.retry', 'Try again')} tone="muted" onPress={start.retry} />}
    </ItemGroup>
  );
}
