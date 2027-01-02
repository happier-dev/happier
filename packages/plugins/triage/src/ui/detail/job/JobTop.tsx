import * as React from 'react';
import type { ReturnedTaskMergeFailure } from '../useReturnedTaskMerge.js';
import { Button, ProgressRing, Row, Stack, Text, useSurfaceContext } from '@happier-dev/plugin-ui';
import { SessionQuestion, TaskWorkerScreens, type SessionQuestionProps } from '@happier-dev/plugin-ui/components';
import { internalTaskOwnerAccountIdV1 } from '../../../internalTasks/identity.js';
import { taskMergedSentence } from '../taskMergeFailure.js';
import { TriageReturnedCard, TriageReturnedContent } from '../taskReturned.js';
import { TriageReturnedStep } from '../returnedStep.js';
import type { TriageJobEditing } from './JobEditing.js';
import { isShortTriageJob, readTriageJobProgressPieces, selectTriagePhaseTopReturn, type TriageJobModel, type TriageJobPiece, type TriageJobTask } from './jobModel.js';
import { TriageJobPicture } from './JobPicture.js';
import { TriageJobRows } from './JobRows.js';
import { PhaseCameBack } from './PhaseCameBack.js';
import type { PhaseCameBackModel } from './phaseCameBackModel.js';
import { TriageJobMissing } from './JobMissing.js';
import { TriageJobStartResults } from './JobStart.js';
import { presentTriageJobStartPiece, type useTriageJobStart } from './useTriageJobStart.js';
import { formatTriageJobSettled, triageJobPhaseTally, type TriageJobDoer, type TriageJobPhaseTally, type TriageJobWords } from './jobWords.js';

export const TRIAGE_JOB_TOP_TEST_ID_V1 = 'triage-job-top';
/** What can start is named here, and the rest one press away; beside a question it leaves the question its height. */
const SHOWN = 5;
/** The count stands clear of the Task's properties above it. */
const AIR = Object.freeze({ paddingTop: 10 });
const COLUMNS = Object.freeze({ columnGap: 40, rowGap: 22 });
const COLUMN = Object.freeze({ flexGrow: 1, flexShrink: 1, flexBasis: 280, minWidth: 0 });
const COUNTS = Object.freeze({ flexShrink: 1, minWidth: 0, columnGap: 6 });
/** From here on the blocks and counts say more than a screen for each. */
const MOST_SCREENS = 5;
/** Under the words beside the ring. */
const COUNTS_BELOW = Object.freeze({ paddingLeft: 24 });
const HIDDEN = Object.freeze({ display: 'none' as const });

export type TriageJobTopProps = Readonly<{
  model: TriageJobModel;
  mergeFailure?: ReturnedTaskMergeFailure | null;
  words: TriageJobWords;
  /** The job around an open phase: its other phases stay beside it. */
  around?: TriageJobModel | null;
  /** The open phase is finished: what it brought back stands here instead. */
  cameBack?: PhaseCameBackModel | null;
  onOpen: (task: TriageJobTask) => void;
  onSeeCanStart: () => void;
  /** `null` where this person may not start work. */
  start: ReturnType<typeof useTriageJobStart>;
  readingEntry?: boolean;
  /** The Session that works on a piece, where a question of its agent would wait. */
  questionSessionId?: (piece: TriageJobPiece) => string | undefined;
  addressedQuestionSessionId?: (task: TriageJobTask) => string | undefined;
  /** The Session that leads the job waits for the person, and no Task here says so. */
  leadNeedsYou?: boolean;
  /** The page is a phone's column: what matters now stands under how far it is. */
  narrow?: boolean;
  /** Who does it: a face or an Agent's mark. */
  renderWho: (piece: TriageJobPiece) => React.ReactNode;
  doerOf?: (piece: TriageJobPiece) => TriageJobDoer | undefined;
  /** `null` where the person may only look. */
  accept?: TriageJobEditing['accept'] | null;
}>;

/** Stands with a question's Task, which the host draws only beside a question it shows: so the top knows there is one. */
function Shown({ onShown, children }: Readonly<{ onShown: (shown: boolean) => void; children: React.ReactNode }>): React.ReactElement {
  React.useLayoutEffect(() => { onShown(true); return () => onShown(false); }, [onShown]);
  return <>{children}</>;
}

const NOTHING_AROUND = Object.freeze({ group: 'needs_you', column: 0, heldCount: 0, childCount: null, linkedSessionIds: [], after: [], before: [], waitsFor: [] } as const);

/** The Task or phase a question is about, as one row above it, and how many Tasks wait for that Task. */
function Asked(props: TriageJobTopProps & Readonly<{ about: TriageJobTask & Partial<Pick<TriageJobPiece, 'heldCount'>>; phaseKey: string; onShown: (shown: boolean) => void }>): React.ReactElement {
  const { about, phaseKey, words } = props;
  const piece: TriageJobPiece = { ...about, ...NOTHING_AROUND, phaseKey, heldCount: about.heldCount ?? 0 };
  return <Shown onShown={props.onShown}><TriageJobRows title={words.group.needs_you} total={1} pieces={[piece]} note={words.pieceReason(piece)}
    model={props.model} words={words} onOpen={props.onOpen} renderWho={props.renderWho} doerOf={props.doerOf} /></Shown>;
}

/** The Task of an opened phase that waits for a yes (lab 13-8): accepted here, or looked at on its own page first. */
function Returned(props: TriageJobTopProps & Readonly<{ piece: TriageJobPiece; last: boolean }>): React.ReactElement {
  const { piece, accept, model, words, onOpen } = props;
  const { text } = words;
  // Where the merge alone finishes it, or the yes is given and the merge is still to come, nobody is asked again.
  const { acceptance } = piece;
  const mergeFailure = acceptance?.pullRequest === 'open' ? props.mergeFailure : null;
  const merged = taskMergedSentence(text, mergeFailure);
  const step = (button: React.ReactElement | null) => button === null ? null : <TriageReturnedStep narrow={props.narrow}>{button}</TriageReturnedStep>;
  return (
    <TriageReturnedCard title={piece.title} waits={words.pieceReason(piece)} mergeFailure={mergeFailure} said={[text('plugins.triage.tasks.returned.back', 'It came back.'),
      ...(props.last ? [text('plugins.triage.tasks.returned.last', 'It’s the last one of {phase}.', { phase: model.root.title })] : []),
      ...(merged !== undefined ? [merged] : acceptance?.pullRequest === 'open' && acceptance.asked !== true ? [text('plugins.triage.tasks.returned.waitsForMerge', 'It’s done once the pull request is merged.')] : [])].join(' ')}
      actions={<>
        {step(accept == null || piece.access === 'view' || (acceptance !== undefined && acceptance.asked !== true) ? null : <Button variant="primary" title={text('plugins.triage.tasks.returned.accept', 'Accept')}
          disabled={accept.busy} onPress={() => accept.press(piece)} />)}
        {step(<Button variant="secondary" title={text('plugins.triage.tasks.returned.look', 'Look at it')} onPress={() => onOpen(piece)} />)}
      </>}>
      <TriageReturnedContent results={piece.results} entryRef={piece.ref} runLink={piece.runLink}>
        {piece.report === undefined ? null : <Text value={piece.report.replace(/\s+/g, ' ')} numberOfLines={2} />}
      </TriageReturnedContent>
      {accept?.notice}
    </TriageReturnedCard>
  );
}

/** A job at a glance: how far it is, every Task as one mark, what holds the most up, and what can start. */
export function TriageJobTop(props: TriageJobTopProps): React.ReactElement {
  const { model, cameBack } = props;
  return cameBack == null ? <WorkingJobTop {...props} /> : (
    <Stack gap="xlarge" style={props.narrow ? undefined : AIR} testID={TRIAGE_JOB_TOP_TEST_ID_V1}>
      <PhaseCameBack key={model.root.key} model={cameBack} words={props.words} onOpen={props.onOpen} narrow={props.narrow === true} />
      {model.complete ? null : <Text variant="meta" tone="secondary"
        value={props.words.text('plugins.triage.tasks.job.partSeen', 'You see the Tasks that are shared with you.')} />}
    </Stack>
  );
}

function doneWords(complete: boolean, tally: TriageJobPhaseTally, { text, count }: TriageJobWords): string {
  const { done, total, canceled } = tally;
  if (canceled > 0) return formatTriageJobSettled(tally, text);
  return complete ? text('plugins.triage.tasks.job.doneOf', '{done} of {total} done', { done, total })
    : count('tasks.job.doneSeen', done, { one: '{count} done', other: '{count} done' });
}

/** A finished phase keeps its picture, with its Tasks (lab 13-8). */
export function TriageFinishedPhasePicture({ model, around, tally, words, onOpen }:
  Pick<TriageJobTopProps, 'model' | 'around' | 'words' | 'onOpen'> & Readonly<{ tally: TriageJobPhaseTally }>): React.ReactElement {
  const head = doneWords(model.complete, tally, words);
  return <Stack gap="large">
    <Row gap="small" align="center">
      {model.complete ? <ProgressRing completed={tally.settled} total={tally.total} tone="neutral" /> : null}
      <Text variant="label" emphasis="semiBold" value={head} />
    </Row>
    <TriageJobPicture model={around ?? model} words={words} accessibilityLabel={head} openPhaseKey={model.root.key} onOpen={onOpen} />
  </Stack>;
}

function WorkingJobTop(props: TriageJobTopProps): React.ReactElement {
  const { model, words, around, narrow = false } = props;
  const { text } = words;
  const progress = readTriageJobProgressPieces(model);
  const tally = triageJobPhaseTally(progress);
  const { settled, total } = tally;
  const head = doneWords(model.complete, tally, words);
  // One screen for each agent, also when it took several Tasks.
  const atWork = new Map<string, TriageJobPiece>();
  for (const piece of model.pieces) {
    if (piece.group === 'working' && piece.takenBySessionId !== undefined && !atWork.has(piece.takenBySessionId)) atWork.set(piece.takenBySessionId, piece);
  }
  const additionalQuestions = model.phases.reduce((count, phase) => count + Number(phase.questionWaiting === true), Number(props.leadNeedsYou === true));
  const readyKeys = props.start?.readyKeys;
  const pieces = readyKeys === undefined ? progress : progress.map(piece => presentTriageJobStartPiece(piece, readyKeys));
  const now = words.now(pieces, additionalQuestions);
  const empty = model.complete && total === 0;
  const byHeld = (group: TriageJobPiece['group']) => pieces.filter(piece => piece.group === group)
    .sort((left, right) => right.heldCount - left.heldCount);
  const [asked, setAsked] = React.useState(false);
  const viewer = useSurfaceContext().accountScope?.accountId;
  // The Session that planned the job asks for what no Task's agent asks for; an agent at work comes first.
  const lead = props.readingEntry ? undefined : (around ?? model).root.leadSessionId;
  const namedAsk = (sessionId: string | undefined, about: TriageJobTask, detail: React.ReactElement) => {
    const ownerAccountId = viewer === undefined ? null : internalTaskOwnerAccountIdV1(about.ref, viewer);
    return sessionId === undefined || ownerAccountId === null ? [] : [{ sessionId, task: { taskId: about.ref.entryId, ownerAccountId }, detail }];
  };
  const plannerAsks = (about: TriageJobTask, detail: React.ReactElement) => namedAsk(lead, about, detail);
  const addressedAsks = (about: TriageJobTask, detail: React.ReactElement) => namedAsk(props.addressedQuestionSessionId?.(about), about, detail);
  const named = [
    // The page of a phase already says which one it is.
    ...(around == null ? model.phases.flatMap(({ task }) => task === null ? [] : plannerAsks(task, <Asked {...props} about={task} phaseKey="" onShown={setAsked} />))
      : plannerAsks(model.root, <Shown onShown={setAsked}>{null}</Shown>)),
    ...model.pieces.flatMap(piece => plannerAsks(piece, <Asked {...props} about={piece} phaseKey={piece.phaseKey} onShown={setAsked} />)),
  ];
  const seenSessions = new Set<string>();
  // One Session may work on several Tasks; its question stands with the one that holds the most up, unless it names another.
  const asks: SessionQuestionProps['candidates'][number][] = [
    ...addressedAsks(model.root, <Shown onShown={setAsked}>{null}</Shown>),
    ...model.phases.flatMap(({ task }) => task === null ? [] : addressedAsks(task, <Asked {...props} about={task} phaseKey="" onShown={setAsked} />)),
    ...byHeld('needs_you').flatMap(piece => addressedAsks(piece, <Asked {...props} about={piece} phaseKey={piece.phaseKey} onShown={setAsked} />)),
  ];
  asks.push(...byHeld('needs_you').flatMap(piece => {
    const sessionId = props.questionSessionId?.(piece);
    if (sessionId === undefined || seenSessions.has(sessionId) || props.addressedQuestionSessionId?.(piece) === sessionId) return [];
    seenSessions.add(sessionId);
    return [...(sessionId === lead ? named : []), { sessionId, detail: <Asked {...props} about={piece} phaseKey={piece.phaseKey} onShown={setAsked} /> }];
  }));
  if (lead !== undefined && !seenSessions.has(lead)) {
    asks.push(...named);
    // What names no Task of this job belongs to the job, not to one of its phases.
    if (around == null) asks.push({ sessionId: lead, detail: <Shown onShown={setAsked}>{null}</Shown> });
  }
  const free = byHeld('can_start');
  const phase = around != null;
  const returned = phase ? [] : byHeld('ready_for_review');
  const shown = asked ? SHOWN - 1 : SHOWN;
  const backlogCanStart = readyKeys !== undefined && pieces.some(piece => piece.group === 'backlog' && readyKeys.has(piece.key));
  const nothingFree = !backlogCanStart && props.start?.heldCount === undefined && free.length === 0 && model.counts.working > 0;
  // A phase's Tasks stand right below, grouped the same way: only the one that waits for a yes is lifted out of them.
  const back = phase ? selectTriagePhaseTopReturn(model) : undefined;
  const next = phase || isShortTriageJob(model) || (free.length === 0 && returned.length === 0 && !backlogCanStart && !nothingFree) ? null : (
    <Stack gap="medium">
      {returned.length === 0 ? null : <TriageJobRows title={words.group.ready_for_review} total={returned.length} pieces={returned}
        model={model} words={words} onOpen={props.onOpen} renderWho={props.renderWho} doerOf={props.doerOf} />}
      {free.length > 0 ? (
        <TriageJobRows title={words.group.can_start} total={free.length} pieces={free.slice(0, shown)}
          model={model} words={words} onOpen={props.onOpen} renderWho={props.renderWho} doerOf={props.doerOf}
          {...(free.length > shown ? { onSeeAll: props.onSeeCanStart } : {})} />
      ) : backlogCanStart ? (
        <Text tone="secondary" value={words.group.backlog} />
      ) : nothingFree ? (
        <Text tone="secondary" value={text('plugins.triage.tasks.job.nothingFree',
          'Nothing can start right now. Others are at work, and more can start when they are done.')} />
      ) : null}
    </Stack>
  );
  const picture = <TriageJobPicture model={around ?? model} words={words} accessibilityLabel={head}
    {...(around == null ? {} : { openPhaseKey: model.root.key })} onOpen={props.onOpen} />;
  return (
    <Stack gap="xlarge" style={narrow ? undefined : AIR} testID={TRIAGE_JOB_TOP_TEST_ID_V1}>
      {/* The empty list below already says that nothing is in it. */}
      {empty ? null : <Stack gap="xsmall">
        <Row gap="small" align="center">
          {/* Somebody who sees only part of the job never reads how large the whole is, nor sees its share drawn. */}
          {model.complete ? <ProgressRing completed={settled} total={total} tone="neutral" /> : null}
          <Row align="baseline" wrap style={COUNTS}>
            <Text variant="label" emphasis="semiBold" value={head} />
            {now === '' || narrow ? null : <Text variant="label" emphasis="regular" tone="secondary" value={`· ${now}`} />}
          </Row>
        </Row>
        {now === '' || !narrow ? null : <Stack style={model.complete ? COUNTS_BELOW : undefined}><Text variant="body" tone="secondary" value={now} /></Stack>}
        {model.complete ? null : <Text variant="meta" tone="secondary"
          value={text('plugins.triage.tasks.job.partSeen', 'You see the Tasks that are shared with you.')} />}
      </Stack>}
      {props.start === null ? null : <TriageJobStartResults start={props.start} model={model} words={words} onOpen={props.onOpen} />}
      {/* On a phone an opened phase stands alone in its picture, and an empty one would be a gap. */}
      {narrow && empty ? null : phase || !isShortTriageJob(model) || atWork.size === 0 || atWork.size > MOST_SCREENS ? picture
        // A few agents on a few Tasks: each one's own screen (lab 3). A large job keeps its blocks (lab 13).
        : <TaskWorkerScreens workers={[...atWork].map(([sessionId, piece]) => ({ key: piece.key, title: piece.title, sessionId, onOpen: () => props.onOpen(piece) }))} otherwise={picture} />}
      {props.start == null ? null
        : <TriageJobMissing start={props.start} showComputer={phase || isShortTriageJob(model)} words={words} narrow={narrow} />}
      {back === undefined ? null : <Returned {...props} piece={back} last={model.complete && total - settled === 1} />}
      {asks.length === 0 && next === null ? null : (
        <Row align="flex-start" wrap style={COLUMNS}>
          {asks.length === 0 ? null : <Stack gap="none" style={asked ? COLUMN : HIDDEN}><SessionQuestion candidates={asks} /></Stack>}
          {next === null ? null : <Stack gap="none" style={COLUMN}>{next}</Stack>}
        </Row>
      )}
    </Stack>
  );
}
