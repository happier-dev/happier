import * as React from 'react';
import { Button, Item, ItemGroup, Row, Select } from '@happier-dev/plugin-ui';
import { readTriageActionTitleKeyV1 } from '../../../settings/actions.js';
import type { TriageJobModel, TriageJobTask } from './jobModel.js';
import type { TriageJobWords } from './jobWords.js';
import type { useTriageJobStart } from './useTriageJobStart.js';

export const TRIAGE_JOB_START_TEST_ID_V1 = 'triage-job-start';

type Start = NonNullable<ReturnType<typeof useTriageJobStart>>;

/** Starts what can start, each Task in its own Session, with the actions a selection of the list offers. */
export function TriageJobStartButton(props: Readonly<{ start: Start; words: TriageJobWords }>): React.ReactElement | null {
  const { start, words } = props;
  const { text, count } = words;
  const [chosen, setChosen] = React.useState<string | null>(null);
  const action = start.actions.find(candidate => candidate.actionId === chosen) ?? start.actions[0];
  if (start.running !== null) {
    return (
      <Row gap="small" align="center">
        <Button title={text('plugins.triage.surface.bulk.starting', 'Starting {started} of {total}…', {
          started: String(start.running.started), total: String(start.running.total) })} busy onPress={() => {}} />
        <Button title={text('plugins.triage.surface.bulk.cancel', 'Stop')} onPress={start.cancel} />
      </Row>
    );
  }
  if (start.disabledReason !== undefined) {
    return <Button testID={TRIAGE_JOB_START_TEST_ID_V1} variant="primary"
      title={text('plugins.triage.surface.actions.start', 'Start')} disabled disabledReason={start.disabledReason} onPress={() => {}} />;
  }
  if (action === undefined || start.count === 0) return null;
  return (
    <Row gap="small" align="center" wrap>
      {start.actions.length < 2 ? null : (
        <Select label={text('plugins.triage.surface.bulk.action', 'Action')} presentation="menu" value={action.actionId}
          options={start.actions.map(candidate => {
            const titleKey = readTriageActionTitleKeyV1(candidate);
            return { value: candidate.actionId, label: titleKey === null ? candidate.label : text(titleKey, candidate.label) };
          })}
          onChange={value => { if (typeof value === 'string') setChosen(value); }} />
      )}
      <Button testID={TRIAGE_JOB_START_TEST_ID_V1} variant="primary" onPress={() => start.start(action)}
        title={count('tasks.job.startTasks', start.count, { one: 'Start {count} Task', other: 'Start {count} Tasks' })} />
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
