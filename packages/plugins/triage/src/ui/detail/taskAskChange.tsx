import * as React from 'react';
import { Button, Form, Row, Stack, Status, usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';

import { useTriageTaskChangeDraft } from '../taskDraftHandoff.js';
import { readTriageActionPromptV1 } from '../../sessions/actionResolution.js';
import { ActionFailureDetails } from '../ActionFailureDetails.js';
import { TriageReturnedStep } from './returnedStep.js';
import type { TriageTaskChangeRequestControlV1, TriageTaskChangeRequestResultV1 } from './taskChangeRequest.js';
import type { ReturnedTaskMergeFailure } from './useReturnedTaskMerge.js';

type AskChange = Extract<TriageTaskChangeRequestControlV1, Readonly<{ offered: true }>>;

/** The returned card as it stood when the person sent. */
type ReturnedCardShown = Readonly<{ waits: string | undefined; said: string; mergeFailure: ReturnedTaskMergeFailure | null | undefined; result: React.ReactNode }>;

/** What a finished Task was opened again with. */
export type TriageReopenedV1 = Readonly<{ words: string; recipient: AskChange['recipient'];
  undo?: NonNullable<Extract<TriageTaskChangeRequestResultV1, { kind: 'sent' }>['undo']> }>;

/** What the person writes about a returned result, and what became of it. */
export type TriageAskForChangeV1 = ReturnType<typeof useAskForChange>;

export function useAskForChange(control: TriageTaskChangeRequestControlV1 | undefined, draftKey: string | undefined, reviewingSettledWork: boolean, invocationId?: string) {
  const offer: AskChange | null = control?.offered === true ? control : null;
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const draft = useTriageTaskChangeDraft(draftKey);
  const about = draft.draft?.about ?? null;
  const words = draft.draft?.words ?? '';
  const setWords = (next: string) => {
    if (about !== null) draft.update({ about, words: next });
  };
  const [answer, setAnswer] = React.useState<'changed' | Extract<TriageTaskChangeRequestResultV1, { kind: 'refused' }> | null>(null);
  // The Session takes the Task before it reads the words: what the person answers stays in view until that is settled.
  const [sending, setSending] = React.useState<ReturnedCardShown | null>(null);
  const [opening, setOpening] = React.useState(false);
  const openingPress = React.useRef(false);
  const [reopened, setReopened] = React.useState<TriageReopenedV1 | null>(null);
  const preparing = React.useRef<AbortController | null>(null);
  const cancelPreparation = () => { preparing.current?.abort(); preparing.current = null; };
  React.useEffect(() => () => { preparing.current?.abort(); }, []);
  const close = () => {
    if (openingPress.current) return;
    cancelPreparation();
    offer?.discardRetry?.();
    draft.update(null);
    setAnswer(null);
  };
  /** The words are about the result that stands there now. */
  const stand = () => {
    if (offer !== null) draft.update({ about: { kind: offer.kind, edition: offer.edition }, words });
    setAnswer(null);
  };
  const start = () => {
    cancelPreparation();
    stand();
    if (offer?.kind !== 'returned' || invocationId === undefined || words !== '') return;
    const asked = { kind: offer.kind, edition: offer.edition };
    const controller = new AbortController();
    preparing.current = controller;
    void readTriageActionPromptV1(host, invocationId, undefined, { signal: controller.signal }).then(prompt => {
      if (controller.signal.aborted) return;
      if (prompt.status === 'resolved') draft.update({ about: asked, words: prompt.text });
      else void host.notify(text('plugins.triage.surface.actions.promptReadFailed',
        'Could not read Prompt Library entries.'), { severity: 'warning' }).catch(() => undefined);
    });
  };
  const reopening = about?.kind === 'finished';
  // The Task is no longer the one the words were about: they stay, and the next press is about what stands there now.
  const moved = reopening && !opening && (offer === null ? control?.offered === false && control.moved === true : offer.edition !== about.edition);
  // Without a version to send on again the refusal is the last thing this press can say.
  const settled = answer !== null && answer !== 'changed' && answer.opened === true && answer.retryVersion === undefined;
  const machineId = answer !== null && answer !== 'changed' ? answer.machineId : undefined;
  const failureDetails = React.useMemo(() => machineId === undefined ? undefined : { details: { machineId } }, [machineId]);
  return {
    offered: offer?.kind === 'returned', open: about?.kind === 'returned', words,
    setWords: (value: string) => { cancelPreparation(); setWords(value); },
    answer: moved && !settled ? 'changed' : answer, failureDetails, sending, close, start,
    /** A finished Task is opened again with what is missing. */
    reopen: offer?.kind !== 'finished' ? null : { press: about === null ? start : close },
    reopening, opening, canReopen: offer?.kind === 'finished', retryingReopen: offer?.discardRetry !== undefined,
    /** What it was opened again with, until its work comes back or it is done again. */
    reopened: offer === null || reviewingSettledWork ? reopened : null,
    /** Undo answers once: afterwards the line stays without it, or goes with the Task that is done again. */
    settleUndo: (undone: boolean) => setReopened(current => undone || current === null ? null : { words: current.words, recipient: current.recipient }),
    async send(shown?: ReturnedCardShown) {
      if (offer === null || openingPress.current) return;
      if (reopening && offer.kind !== 'finished') return;
      // What a finished Task moved to is on screen already, with the name the words go to now.
      if (reopening) stand();
      else if (offer.edition !== about?.edition) {
        stand();
        setAnswer('changed');
        return;
      }
      setAnswer(null);
      const reopens = offer.kind === 'finished';
      if (reopens) openingPress.current = true;
      const said = words.trim();
      setSending(shown ?? null);
      setOpening(reopens);
      const result = await offer.send(said).finally(() => {
        if (reopens) openingPress.current = false;
        setSending(null);
        setOpening(false);
      });
      if (result.kind === 'changed' || result.kind === 'refused') {
        setAnswer(result.kind === 'refused' ? result : 'changed');
        return;
      }
      close();
      if (result.kind === 'sent' && reopens) setReopened({ words: said, recipient: offer.recipient, ...(result.undo === undefined ? {} : { undo: result.undo }) });
      const toPerson = reopens && offer.recipient === 'person';
      // The Task is with the Session by now and the card has gone, so the App says it.
      const left = result.kind === 'uncertain'
        ? reopens && result.opened !== true ? text('plugins.triage.tasks.reopen.unsure', 'It isn’t clear whether it was opened again. Look at its status before you try again.')
          : text('plugins.triage.tasks.returned.unsure', 'It isn’t clear whether it arrived. Look in the session before you send it again.')
        : result.kind === 'sent' && result.activityFailure !== undefined
          ? toPerson ? text('plugins.triage.tasks.reopen.noteMissing', 'It’s open again. Only your words in Activity are missing.')
            : text('plugins.triage.tasks.returned.noteMissing', 'It was sent. Only the note in Activity is missing.')
          : null;
      if (left !== null) await host.notify(left, { severity: 'warning' }).catch(() => undefined);
    },
  };
}

/** What should change, written where the result stands (lab 13-8): the words go back to the agent whose work it is. */
export function TriageAskForChange({ ask, agentName, narrow, onSend }: Readonly<{
  ask: Pick<TriageAskForChangeV1, 'words' | 'setWords' | 'answer' | 'failureDetails' | 'sending' | 'close'>;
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
        : <ActionFailureDetails code={ask.answer.reason} message={ask.answer.message} details={ask.failureDetails}
          requestId={ask.answer.failure?.requestId} inline={{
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
