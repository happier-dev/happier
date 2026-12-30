import * as React from 'react';
import { Item, ItemGroup, Row, Stack, TaskStatusGlyph, Text } from '@happier-dev/plugin-ui';
import { SessionQuestion } from '@happier-dev/plugin-ui/components';
import { isShortTriageJob, type TriageJobModel, type TriageJobPiece, type TriageJobTask } from './jobModel.js';
import { TriageJobPicture } from './JobPicture.js';
import { TriageJobStartButton, TriageJobStartResults } from './JobStart.js';
import type { useTriageJobStart } from './useTriageJobStart.js';
import { TRIAGE_JOB_GROUP_STATUS, triageJobPhaseTally, type TriageJobWords } from './jobWords.js';

export const TRIAGE_JOB_TOP_TEST_ID_V1 = 'triage-job-top';
/** What can start is named here, and the rest one press away. */
const SHOWN = 4;

export type TriageJobTopProps = Readonly<{
  model: TriageJobModel;
  words: TriageJobWords;
  /** The job around an open phase: its other phases stay beside it. */
  around?: TriageJobModel | null;
  onOpen: (task: TriageJobTask) => void;
  onSeeCanStart: () => void;
  /** `null` where this person may not start work. */
  start: ReturnType<typeof useTriageJobStart>;
  /** The Session that works on a piece, where a question of its agent would wait. */
  questionSessionId?: (piece: TriageJobPiece) => string | undefined;
  /** Who does it: a face or an Agent's mark. */
  renderWho: (piece: TriageJobPiece) => React.ReactNode;
}>;

function Rows(props: Readonly<{
  title: string;
  total: number;
  pieces: readonly TriageJobPiece[];
  model: TriageJobModel;
  words: TriageJobWords;
  onOpen: (task: TriageJobTask) => void;
  onSeeAll?: () => void;
  renderWho: TriageJobTopProps['renderWho'];
}>): React.ReactElement {
  const { words } = props;
  const phases = new Map(props.model.phases.map(phase => [phase.key, words.phaseTitle(phase)]));
  return (
    <ItemGroup title={props.title} count={props.total} surface="none">
      {props.pieces.map(piece => {
        const detail = [phases.get(piece.phaseKey), words.pieceReason(piece)].filter(part => part !== undefined && part !== '').join(' · ');
        return <Item key={piece.key} title={piece.title} {...(detail === '' ? {} : { subtitle: detail })}
          icon={<TaskStatusGlyph category={TRIAGE_JOB_GROUP_STATUS[piece.group]} />} accessory={props.renderWho(piece)}
          onPress={() => props.onOpen(piece)} />;
      })}
      {props.onSeeAll === undefined ? null
        : <Item title={words.text('plugins.triage.tasks.job.seeAll', 'See all {count}', { count: props.total })} tone="muted" onPress={props.onSeeAll} />}
    </ItemGroup>
  );
}

/** A job at a glance: how far it is, every Task as one mark, what holds the most up, and what can start. */
export function TriageJobTop(props: TriageJobTopProps): React.ReactElement {
  const { model, words, around } = props;
  const { text, count } = words;
  const { done, total } = triageJobPhaseTally(model.pieces, model.complete);
  const head = model.complete
    ? text('plugins.triage.tasks.job.doneOf', '{done} of {total} done', { done, total })
    // Somebody who sees only part of the job never reads a total that would tell how much is hidden.
    : count('tasks.job.doneSeen', done, { one: '{count} done', other: '{count} done' });
  const now = words.jobNow(model.pieces);
  const byHeld = (group: TriageJobPiece['group']) => model.pieces.filter(piece => piece.group === group)
    .sort((left, right) => right.heldCount - left.heldCount);
  const seenSessions = new Set<string>();
  // One Session may work on several Tasks; its question stands with the one that holds the most up.
  const asks = byHeld('needs_you').flatMap(piece => {
    const sessionId = props.questionSessionId?.(piece);
    if (sessionId === undefined || seenSessions.has(sessionId)) return [];
    seenSessions.add(sessionId);
    return [{ sessionId, detail: <Rows title={words.group.needs_you} total={1} pieces={[piece]}
      model={model} words={words} onOpen={props.onOpen} renderWho={props.renderWho} /> }];
  });
  const free = byHeld('can_start');
  return (
    <Stack gap="large" testID={TRIAGE_JOB_TOP_TEST_ID_V1}>
      <Row gap="small" align="center" justify="space-between" wrap>
        {/* On a phone the counts take a second line; Start then stands below them. */}
        <Stack gap="xsmall" style={{ flexShrink: 1, minWidth: 0 }}>
          <Text value={now === '' ? head : `${head} · ${now}`} />
          {model.complete ? null : <Text variant="meta" tone="secondary"
            value={text('plugins.triage.tasks.job.partSeen', 'You see the Tasks that are shared with you.')} />}
        </Stack>
        {props.start === null ? null : <TriageJobStartButton start={props.start} words={words} />}
      </Row>
      {props.start === null ? null : <TriageJobStartResults start={props.start} model={model} words={words} onOpen={props.onOpen} />}
      <TriageJobPicture model={around ?? model} words={words} accessibilityLabel={head}
        {...(around == null ? {} : { openPhaseKey: model.root.key })} onOpen={props.onOpen} />
      {asks.length === 0 ? null : <SessionQuestion candidates={asks} />}
      {free.length === 0 || isShortTriageJob(model) ? null : (
        <Rows title={words.group.can_start} total={free.length} pieces={free.slice(0, SHOWN)}
          model={model} words={words} onOpen={props.onOpen} renderWho={props.renderWho}
          {...(free.length > SHOWN ? { onSeeAll: props.onSeeCanStart } : {})} />
      )}
    </Stack>
  );
}
