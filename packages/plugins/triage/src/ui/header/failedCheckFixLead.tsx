import * as React from 'react';
import { readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import { Button, Stack, Status, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { TriageDetailPrimaryWriteV1 } from '@happier-dev/triage-sources/ui';

import { ActionFailureDetails } from '../ActionFailureDetails.js';
import { TriageMergeReadinessLine } from './sourceWriteCluster.js';
import { useTriageFailedCheckFixControl } from './useFailedCheckFix.js';

type Control = NonNullable<ReturnType<typeof useTriageFailedCheckFixControl>>;

export type Translate = ReturnType<typeof usePluginTranslation>;

/** Why the Agent that made the change can't be asked, where the person can tell the causes apart. */
function causeOf(reason: string | undefined, text: Translate): string | null {
  switch (reason) {
    case 'maker_unread': return text('plugins.triage.surface.checkFix.unread', 'Couldn’t find out who made this change.');
    case 'session_input_target_unavailable': return text('plugins.triage.surface.checkFix.gone', 'The Session behind this can’t be reached.');
    case 'session_input_archived': return text('plugins.triage.surface.checkFix.archived', 'The Session behind this is archived.');
    case 'session_input_unauthorized': return text('plugins.triage.surface.checkFix.notYours', 'You can’t write in the Session behind this.');
    case 'session_machine_not_shared': return text('plugins.triage.surface.checkFix.notShared', 'The computer behind this isn’t shared with you.');
    default: return null;
  }
}

/** What became of a message that isn't known to be at work with its agent. */
export function describeTriageFixDelivery(outcome: Readonly<{ reason: string; delivery: 'notStarted' | 'unknown' }>, agentLabel: string | undefined, text: Translate): string {
  const agent = agentLabel ?? text('plugins.triage.surface.checkFix.agent', 'The Agent');
  if (outcome.delivery === 'notStarted') return text('plugins.triage.surface.checkFix.notStarted', '{agent} has it, but didn’t start. Open its Session to go on.', { agent });
  const cause = causeOf(outcome.reason, text);
  return cause === null ? text('plugins.triage.surface.checkFix.unknown', 'It isn’t known whether {agent} got it. Trying again never sends it twice.', { agent })
    : text('plugins.triage.surface.checkFix.refusedAgain', '{cause} An earlier try may have arrived, so nobody else was asked.', { cause });
}

/** Why the choice of who fixes it didn't open. */
export function describeTriageFixChoiceRefusal(reason: string, text: Translate): string {
  return reason === 'missing' ? text('plugins.triage.surface.checkFix.noAction', 'No Fix action is turned on for pull requests.')
    : text('plugins.triage.surface.checkFix.notOpened', 'The choice of who fixes it couldn’t open. Try again.');
}

/** Why nothing was handed over, or what became of it, in the person's words. A code never reaches them. */
function sentenceOf(control: Control, startDisabledReason: string | undefined, text: Translate): string | null {
  const { phase } = control;
  const agent = control.agentLabel ?? text('plugins.triage.surface.checkFix.agent', 'The Agent');
  const cause = phase.kind === 'choiceNeeded' || phase.kind === 'failed' ? causeOf(phase.reason, text) : null;
  switch (phase.kind) {
    // The button names the step by itself, and the line beside it already says that a check failed.
    case 'reading':
    case 'ready': return null;
    case 'sending': return text('plugins.triage.surface.checkFix.sending', 'Handing over what failed…');
    case 'sent': return text('plugins.triage.surface.checkFix.sent', '{agent} fixes what failed. The checks run again after that.', { agent });
    case 'atWork': return text('plugins.triage.surface.checkFix.atWork', '{agent} fixes what failed after what it is doing now.', { agent });
    case 'choiceNeeded': return cause === null ? text('plugins.triage.surface.checkFix.choose', 'Choose who fixes it.')
      : text('plugins.triage.surface.checkFix.chooseBecause', '{cause} Choose who fixes it.', { cause });
    case 'failed': return phase.delivery !== undefined
      ? describeTriageFixDelivery({ reason: phase.reason, delivery: phase.delivery }, control.agentLabel, text)
        : startDisabledReason !== undefined && phase.reason === startDisabledReason ? startDisabledReason
          : describeTriageFixChoiceRefusal(phase.reason, text);
  }
}

/** The Session has it: the page asks nobody a second time, and nothing leads. */
export function isTriageFailedCheckHandedOver({ phase }: Control): boolean {
  return phase.kind === 'sent' || phase.kind === 'atWork' || (phase.kind === 'failed' && phase.delivery === 'notStarted');
}

/**
 * "Fix with <Agent>" while a required check is red: the entry's one filled action, in the place its start has
 * otherwise (lab agents-at-work, story 10 "A check fails after the fix").
 */
export function TriageFailedCheckFixButton({ control, expectedAgent, onPressed }: Readonly<{
  control: Control;
  /** Who the entry's own start names, until it is known who made the change. */
  expectedAgent?: string | undefined;
  /** Closes what the button stands in, so the page says what became of it. */
  onPressed?: (() => void) | undefined;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const { phase } = control;
  const agent = control.agentLabel ?? (phase.kind === 'reading' ? expectedAgent : undefined);
  const again = phase.kind === 'failed';
  const words = control.words ?? text('plugins.triage.surface.session.fix', 'Fix');
  return <Button
    title={again ? text('plugins.triage.surface.actions.retry', 'Retry')
      : agent === undefined ? words : text('plugins.triage.surface.actions.withAgent', '{action} with {agent}', { action: words, agent })}
    variant="primary"
    size="small"
    singleLine
    busy={phase.kind === 'reading' || phase.kind === 'sending'}
    onPress={() => { onPressed?.(); void control.run(); }}
  />;
}

export function TriageFailedCheckFixLine({ control, startDisabledReason }: Readonly<{
  control: Control;
  startDisabledReason?: string | undefined;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const sentence = sentenceOf(control, startDisabledReason, text);
  if (sentence === null) return null;
  const { phase } = control;
  const status = <Status tone={phase.kind === 'failed' ? 'warning' : 'muted'} label={sentence} />;
  if (phase.kind !== 'failed') return status;
  const makerCause = causeOf(phase.makerReason, text);
  const failure = phase.failure;
  if (makerCause === null && failure === undefined) return status;
  return <Stack gap="small">
    {makerCause === null ? null : <Status tone="warning" label={makerCause} />}
    {failure === undefined ? status : <ActionFailureDetails code={failure.code} message={failure.message}
      details={failure.data} requestId={readPluginErrorRequestIdV1(failure)} inline={{ fallback: sentence }} />}
  </Stack>;
}

/** What is left before a merge, where a red check is among it: what it opens ends with the step that fixes it. */
export function TriageFailedCheckReadiness({ write, sourceLabel, expectedAgent, flush }: Readonly<{
  write: TriageDetailPrimaryWriteV1;
  sourceLabel?: string | undefined;
  expectedAgent?: string | undefined;
  flush?: boolean;
}>): React.ReactElement | null {
  const control = useTriageFailedCheckFixControl();
  return <TriageMergeReadinessLine write={write} sourceLabel={sourceLabel} {...(flush === undefined ? {} : { flush })}
    foot={(close) => control === null || isTriageFailedCheckHandedOver(control) ? null
      : <TriageFailedCheckFixButton control={control} expectedAgent={expectedAgent} onPressed={close} />} />;
}
