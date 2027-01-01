import * as React from 'react';
import { Button, Divider, Icon, Row, Spinner, Stack, Surface, Text, type HappierIconName } from '@happier-dev/plugin-ui';
import { readTriageActionTitleKeyV1 } from '../../../settings/actions.js';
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

/** The computer these Tasks would run on, while it can't take them. */
function TriageJobMissingComputer({ computer, chooseComputer, words, narrow }: Readonly<{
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
    <Missing words={words} count={1} detail={status === 'offline' ? text('plugins.triage.tasks.job.missing.untilBack', 'Nothing can start before the computer is back.')
      : status === 'unavailable' ? text('plugins.triage.tasks.job.missing.untilSettled', 'Nothing can start on this computer right now.')
        : text('plugins.triage.tasks.job.missing.untilAwake', 'Nothing can start before the computer is awake.')}>
      <MissingRow icon="desktop" narrow={narrow} title={triageJobMissingComputerTitle(computer, text)} steps={steps}
        detail={status !== 'unavailable' && reason !== undefined ? reason : text('plugins.triage.tasks.job.missing.runsThere', 'The work would run there.')} />
    </Missing>
  );
}

function Missing({ words, count, detail, children }: Readonly<{ words: TriageJobWords; count: number; detail?: string; children: React.ReactNode }>): React.ReactElement {
  return (
    <Surface tone="inset" padding="medium">
      <Stack gap="medium" testID={TRIAGE_JOB_MISSING_TEST_ID_V1}>
        <Stack gap="xsmall">
          <Text variant="heading" value={words.count('tasks.job.missing', count, { one: 'One thing is missing', other: '{count} things are missing' })} />
          {detail === undefined ? null : <Text tone="secondary" value={detail} />}
        </Stack>
        {children}
      </Stack>
    </Surface>
  );
}

function MissingRow({ icon, title, detail, steps, narrow }: Readonly<{
  icon: HappierIconName; title: string; detail: string; steps: React.ReactNode; narrow: boolean;
}>): React.ReactElement {
  return (
    <Row gap="medium" align={narrow ? 'flex-start' : 'center'}>
      <Icon name={icon} size="medium" tone="attention" />
      <Stack grow gap="small">
        <Stack gap="none">
          <Text emphasis="semiBold" value={title} />
          <Text tone="secondary" value={detail} />
        </Stack>
        {narrow ? steps : null}
      </Stack>
      {narrow ? null : steps}
    </Row>
  );
}

const SETUP_ICON: Readonly<Record<NonNullable<Start['missingSetup']>['blockers'][number]['code'], HappierIconName>> = {
  secret_requirement_unsatisfied: 'key', saved_secret_selection_unavailable: 'key', profile_requirement_missing: 'settings',
  notInstalled: 'asset', signedOut: 'link', connected_service_credential_reconnect_required: 'link',
};

/** What these Tasks lack, said before the press and with its repair (lab 13-3). */
export function TriageJobMissing({ start, showComputer, words, narrow }: Readonly<{
  start: Start;
  showComputer: boolean;
  words: TriageJobWords;
  narrow: boolean;
}>): React.ReactElement | null {
  const { missingSetup, computer, chooseComputer } = start;
  if (missingSetup === undefined) {
    return showComputer && computer !== null ? <TriageJobMissingComputer
      computer={computer} chooseComputer={chooseComputer} words={words} narrow={narrow} /> : null;
  }
  const { blockers, tasks } = missingSetup;
  // One start gives all its Tasks the same setup. Beside other ways to start, only the first one needs it.
  const [action, ...others] = start.actions;
  const titleKey = action === undefined ? null : readTriageActionTitleKeyV1(action);
  const only = action !== undefined && others.length > 0 ? titleKey === null ? action.label : words.text(titleKey, action.label)
    : tasks.length === 1 ? tasks[0]!.title : undefined;
  const needs = only !== undefined ? words.text('plugins.triage.tasks.job.missing.neededBy', '“{name}” needs it.', { name: only })
    : words.count('tasks.job.missing.needs', tasks.length, { one: '{count} Task needs it.', other: '{count} Tasks need it.' });
  return (
    <Missing words={words} count={blockers.length}>
      {blockers.map(({ code, reason, repair, inlineRepair }, index) => <React.Fragment key={inlineRepair?.name ?? code}>
        {index === 0 ? null : <Divider />}
        <MissingRow icon={SETUP_ICON[code]} narrow={narrow} title={reason} detail={needs}
          steps={inlineRepair?.content ?? (repair === undefined ? null : <Row><Button variant="secondary" title={repair.label} onPress={repair.onPress} /></Row>)} />
      </React.Fragment>)}
    </Missing>
  );
}
