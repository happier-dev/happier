import * as React from 'react';
import { Item, ItemGroup, ProgressRing, Row, Stack, Text } from '@happier-dev/plugin-ui';
import { PieceMark, SessionQuestion } from '@happier-dev/plugin-ui/components';
import { isShortTriageJob, type TriageJobModel, type TriageJobPiece, type TriageJobTask } from './jobModel.js';
import { TriageJobPicture } from './JobPicture.js';
import { TriageJobStartResults } from './JobStart.js';
import type { useTriageJobStart } from './useTriageJobStart.js';
import { triageJobPhaseTally, type TriageJobWords } from './jobWords.js';

export const TRIAGE_JOB_TOP_TEST_ID_V1 = 'triage-job-top';
/** What can start is named here, and the rest one press away; beside a question it leaves the question its height. */
const SHOWN = 5;
export const TRIAGE_JOB_ROW_MARK_PX = 16;
const COLUMNS = Object.freeze({ columnGap: 40, rowGap: 22 });
const COLUMN = Object.freeze({ flexGrow: 1, flexShrink: 1, flexBasis: 280, minWidth: 0 });
const COUNTS = Object.freeze({ flexShrink: 1, minWidth: 0, columnGap: 6 });
const HIDDEN = Object.freeze({ display: 'none' as const });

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
        const detail = [phases.get(piece.phaseKey), words.pieceReason(piece) ?? (piece.group === 'can_start' ? words.group.can_start : undefined)].filter(part => part !== undefined && part !== '').join(' · ');
        return <Item key={piece.key} title={piece.title} {...(detail === '' ? {} : { subtitle: detail })}
          icon={<PieceMark state={piece.group} size={TRIAGE_JOB_ROW_MARK_PX} />} accessory={props.renderWho(piece)}
          onPress={() => props.onOpen(piece)} />;
      })}
      {props.onSeeAll === undefined ? null
        : <Item title={words.text('plugins.triage.tasks.job.seeAll', 'See all {count}', { count: props.total })} tone="muted" onPress={props.onSeeAll} />}
    </ItemGroup>
  );
}

/** Stands with a question's Task, which the host draws only beside a question it shows: so the top knows there is one. */
function Shown({ onShown, children }: Readonly<{ onShown: (shown: boolean) => void; children: React.ReactNode }>): React.ReactElement {
  React.useLayoutEffect(() => { onShown(true); return () => onShown(false); }, [onShown]);
  return <>{children}</>;
}

/** A job at a glance: how far it is, every Task as one mark, what holds the most up, and what can start. */
export function TriageJobTop(props: TriageJobTopProps): React.ReactElement {
  const { model, words, around } = props;
  const { text, count } = words;
  const { done, total } = triageJobPhaseTally(model.pieces, model.complete);
  const head = model.complete
    ? text('plugins.triage.tasks.job.doneOf', '{done} of {total} done', { done, total })
    : count('tasks.job.doneSeen', done, { one: '{count} done', other: '{count} done' });
  const now = words.now(model.pieces);
  const byHeld = (group: TriageJobPiece['group']) => model.pieces.filter(piece => piece.group === group)
    .sort((left, right) => right.heldCount - left.heldCount);
  const [asked, setAsked] = React.useState(false);
  const seenSessions = new Set<string>();
  // One Session may work on several Tasks; its question stands with the one that holds the most up.
  const asks = byHeld('needs_you').flatMap(piece => {
    const sessionId = props.questionSessionId?.(piece);
    if (sessionId === undefined || seenSessions.has(sessionId)) return [];
    seenSessions.add(sessionId);
    return [{ sessionId, detail: <Shown onShown={setAsked}><Rows title={words.group.needs_you} total={1} pieces={[piece]}
      model={model} words={words} onOpen={props.onOpen} renderWho={props.renderWho} /></Shown> }];
  });
  const free = byHeld('can_start');
  const returned = byHeld('ready_for_review');
  const shown = asked ? SHOWN - 1 : SHOWN;
  const nothingFree = free.length === 0 && model.counts.working > 0;
  const next = isShortTriageJob(model) || (free.length === 0 && returned.length === 0 && !nothingFree) ? null : (
    <Stack gap="medium">
      {returned.length === 0 ? null : <Rows title={words.group.ready_for_review} total={returned.length} pieces={returned}
        model={model} words={words} onOpen={props.onOpen} renderWho={props.renderWho} />}
      {free.length > 0 ? (
        <Rows title={words.group.can_start} total={free.length} pieces={free.slice(0, shown)}
          model={model} words={words} onOpen={props.onOpen} renderWho={props.renderWho}
          {...(free.length > shown ? { onSeeAll: props.onSeeCanStart } : {})} />
      ) : nothingFree ? (
        <Text tone="secondary" value={text('plugins.triage.tasks.job.nothingFree',
          'Nothing can start right now. Others are at work, and more can start when they are done.')} />
      ) : null}
    </Stack>
  );
  return (
    <Stack gap="large" testID={TRIAGE_JOB_TOP_TEST_ID_V1}>
      <Stack gap="xsmall">
        <Row gap="small" align="center">
          {/* Somebody who sees only part of the job never reads how large the whole is, nor sees its share drawn. */}
          {model.complete ? <ProgressRing completed={done} total={total} /> : null}
          <Row align="baseline" wrap style={COUNTS}>
            <Text variant="label" value={head} />
            {now === '' ? null : <Text tone="secondary" value={`· ${now}`} />}
          </Row>
        </Row>
        {model.complete ? null : <Text variant="meta" tone="secondary"
          value={text('plugins.triage.tasks.job.partSeen', 'You see the Tasks that are shared with you.')} />}
      </Stack>
      {props.start === null ? null : <TriageJobStartResults start={props.start} model={model} words={words} onOpen={props.onOpen} />}
      <TriageJobPicture model={around ?? model} words={words} accessibilityLabel={head}
        {...(around == null ? {} : { openPhaseKey: model.root.key })} onOpen={props.onOpen} />
      {asks.length === 0 && next === null ? null : (
        <Row align="flex-start" wrap style={COLUMNS}>
          {asks.length === 0 ? null : <Stack gap="none" style={asked ? COLUMN : HIDDEN}><SessionQuestion candidates={asks} /></Stack>}
          {next === null ? null : <Stack gap="none" style={COLUMN}>{next}</Stack>}
        </Row>
      )}
    </Stack>
  );
}
