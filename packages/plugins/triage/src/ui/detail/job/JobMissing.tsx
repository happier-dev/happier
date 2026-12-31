import * as React from 'react';
import { Button, Icon, Row, Spinner, Stack, Surface, Text } from '@happier-dev/plugin-ui';
import type { useTriageJobStart } from './useTriageJobStart.js';
import type { TriageJobWords } from './jobWords.js';

export const TRIAGE_JOB_MISSING_TEST_ID_V1 = 'triage-job-missing';

type Start = NonNullable<ReturnType<typeof useTriageJobStart>>;
type Computer = NonNullable<Start['computer']>;

export function triageJobMissingComputerTitle(computer: Computer, text: TriageJobWords['text']): string {
  const { status, machineName: name, reason } = computer;
  if (status === 'unavailable' && reason !== undefined) return reason;
  return status === 'asleep' || status === 'waking' ? text('plugins.triage.tasks.job.missing.asleep', '{name} is asleep', { name })
    : text('plugins.triage.tasks.job.missing.offline', '{name} is offline', { name });
}

/** What keeps these Tasks from starting, said before the press and with its repair (lab 13-3). */
export function TriageJobMissing({ computer, chooseComputer, words, narrow }: Readonly<{
  computer: Computer;
  chooseComputer: Start['chooseComputer'];
  words: TriageJobWords;
  narrow: boolean;
}>): React.ReactElement {
  const { text } = words;
  const { status, reason, wake, addMachine } = computer;
  // With no other computer there is nothing to choose: this one is woken, or one is added.
  const other = addMachine === undefined
    ? chooseComputer === null ? null : { title: text('plugins.triage.tasks.job.missing.another', 'Use another computer'), onPress: () => { void chooseComputer(); } }
    : wake === undefined ? { title: addMachine.label, onPress: addMachine.onPress } : null;
  const steps = status === 'waking' ? (
    <Row gap="small" align="center">
      <Spinner size="small" />
      <Text tone="secondary" value={text('plugins.triage.tasks.job.missing.waking', 'Wakes up')} />
    </Row>
  ) : wake === undefined && other === null ? null : (
    <Row gap="small" align="center" wrap={narrow}>
      {wake === undefined ? null : <Button variant="secondary" onPress={wake.onPress}
        title={wake.starts === true && reason === undefined ? text('plugins.triage.tasks.job.missing.wake', 'Wake it') : wake.label} />}
      {other === null ? null : <Button variant="secondary" {...other} />}
    </Row>
  );
  return (
    <Surface tone="inset" padding="medium">
      <Stack gap="medium" testID={TRIAGE_JOB_MISSING_TEST_ID_V1}>
        <Stack gap="xsmall">
          <Text variant="heading" value={text('plugins.triage.tasks.job.missing.one', 'One thing is missing')} />
          <Text tone="secondary" value={status === 'offline' ? text('plugins.triage.tasks.job.missing.untilBack', 'Nothing can start before the computer is back.')
            : status === 'unavailable' ? text('plugins.triage.tasks.job.missing.untilSettled', 'Nothing can start on this computer right now.')
              : text('plugins.triage.tasks.job.missing.untilAwake', 'Nothing can start before the computer is awake.')} />
        </Stack>
        <Row gap="medium" align={narrow ? 'flex-start' : 'center'}>
          <Icon name="desktop" size="medium" tone="attention" />
          <Stack grow gap="small">
            <Stack gap="none">
              <Text emphasis="semiBold" value={triageJobMissingComputerTitle(computer, text)} />
              <Text tone="secondary" value={status !== 'unavailable' && reason !== undefined ? reason
                : text('plugins.triage.tasks.job.missing.runsThere', 'The work would run there.')} />
            </Stack>
            {narrow ? steps : null}
          </Stack>
          {narrow ? null : steps}
        </Row>
      </Stack>
    </Surface>
  );
}
