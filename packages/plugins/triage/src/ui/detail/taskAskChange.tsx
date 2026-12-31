import * as React from 'react';
import { Button, Form, Row, Stack, Status, usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';

import { ActionFailureDetails } from '../ActionFailureDetails.js';
import { TriageReturnedStep } from './returnedStep.js';
import type { TriageTaskChangeRequestControlV1, TriageTaskChangeRequestResultV1 } from './taskChangeRequest.js';
import type { ReturnedTaskMergeFailure } from './useReturnedTaskMerge.js';

type AskChange = Extract<TriageTaskChangeRequestControlV1, Readonly<{ offered: true }>>;

/** The returned card as it stood when the person sent. */
type ReturnedCardShown = Readonly<{ waits: string | undefined; said: string; mergeFailure: ReturnedTaskMergeFailure | null | undefined; result: React.ReactNode }>;

/** What the person writes about a returned result, and what became of it. */
export type TriageAskForChangeV1 = ReturnType<typeof useAskForChange>;

export function useAskForChange(control: TriageTaskChangeRequestControlV1 | undefined) {
  const offer: AskChange | null = control?.offered === true ? control : null;
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  /** The result the words are about. */
  const [edition, setEdition] = React.useState<string | null>(null);
  const [words, setWords] = React.useState('');
  const [answer, setAnswer] = React.useState<'changed' | Extract<TriageTaskChangeRequestResultV1, { kind: 'refused' }> | null>(null);
  // The Session takes the Task before it reads the words: what the person answers stays in view until that is settled.
  const [sending, setSending] = React.useState<ReturnedCardShown | null>(null);
  const close = () => { setEdition(null); setAnswer(null); };
  return {
    offered: offer !== null, open: edition !== null, words, setWords, answer, sending, close,
    start: () => { setEdition(offer?.edition ?? null); setAnswer(null); },
    async send(shown: ReturnedCardShown) {
      if (offer === null) return;
      if (offer.edition !== edition) {
        setEdition(offer.edition);
        setAnswer('changed');
        return;
      }
      setAnswer(null);
      setSending(shown);
      const result = await offer.send(words.trim());
      setSending(null);
      if (result.kind === 'changed' || result.kind === 'refused') {
        setAnswer(result.kind === 'refused' ? result : 'changed');
        return;
      }
      close();
      if (result.kind === 'sent') setWords('');
      // The Task is with the Session by now and the card has gone, so the App says it.
      const left = result.kind === 'uncertain'
        ? text('plugins.triage.tasks.returned.unsure', 'It isn’t clear whether it arrived. Look in the session before you send it again.')
        : result.kind === 'sent' && result.activityFailure !== undefined
          ? text('plugins.triage.tasks.returned.noteMissing', 'It was sent. Only the note in Activity is missing.')
          : null;
      if (left !== null) await host.notify(left, { severity: 'warning' }).catch(() => undefined);
    },
  };
}

/** What should change, written where the result stands (lab 13-8): the words go back to the agent whose work it is. */
export function TriageAskForChange({ ask, agentName, narrow, onSend }: Readonly<{
  ask: Pick<TriageAskForChangeV1, 'words' | 'setWords' | 'answer' | 'sending' | 'close'>;
  agentName: string | undefined;
  narrow: boolean | undefined;
  onSend: () => void;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const what = text('plugins.triage.tasks.returned.whatChange', 'What should change?');
  const sending = ask.sending !== null;
  return (
    <Stack gap="medium">
      <Form.TextField presentation="field" multiline minLines={2} autoFocus label={what} placeholder={what}
        value={ask.words} onChange={ask.setWords} disabled={sending} onEscape={() => { ask.close(); return true; }} />
      {ask.answer === null ? null : ask.answer === 'changed'
        ? <Status tone="warning" label={text('plugins.triage.tasks.returned.changed', 'It changed while you were reading. Look at it again first.')} />
        : <ActionFailureDetails code={ask.answer.reason} message={ask.answer.message} requestId={ask.answer.failure?.requestId} inline={{
          fallback: text('plugins.triage.tasks.returned.notSent', 'It wasn’t sent, and the task still waits for your answer. Try again.'),
          withReason: reason => text('plugins.triage.tasks.returned.notSentReason', 'It wasn’t sent, and the task still waits for your answer. {reason}', { reason }),
        }} />}
      <Row gap="small" align="center" wrap={narrow !== true}>
        <TriageReturnedStep narrow={narrow}>
          <Button variant="plain" title={text('plugins.triage.surface.actions.cancel', 'Cancel')} disabled={sending} onPress={ask.close} />
        </TriageReturnedStep>
        <TriageReturnedStep narrow={narrow}>
          <Button variant="primary" busy={sending} disabled={ask.words.trim() === '' || sending} onPress={onSend}
            title={agentName === undefined ? text('plugins.triage.tasks.returned.sendBack', 'Send it back')
              : text('plugins.triage.tasks.returned.sendTo', 'Send it to {agent}', { agent: agentName })} />
        </TriageReturnedStep>
      </Row>
    </Stack>
  );
}
