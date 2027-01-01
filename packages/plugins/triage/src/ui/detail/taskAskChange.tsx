import * as React from 'react';
import { Button, Form, Row, Stack, Status, usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';

import { useTriageTaskChangeDraft } from '../taskDraftHandoff.js';
import { readTriageActionPromptV1 } from '../../sessions/actionResolution.js';
import { ActionFailureDetails } from '../ActionFailureDetails.js';
import { TriageReturnedStep } from './returnedStep.js';
import type { TriageTaskChangeRequestControlV1, TriageTaskChangeRequestResultV1, TriageUnconfirmedTaskSendV1 } from './taskChangeRequest.js';
import type { ReturnedTaskMergeFailure } from './useReturnedTaskMerge.js';

type AskChange = Extract<TriageTaskChangeRequestControlV1, Readonly<{ offered: true }>>;
type ChangeAnswer = 'changed' | Extract<TriageTaskChangeRequestResultV1, { kind: 'refused' }>;
type UnconfirmedSend = { words: string; result: TriageUnconfirmedTaskSendV1; watching: boolean };
type ChangePress = {
  offer: AskChange;
  controller: AbortController;
  sending?: string;
  pending?: UnconfirmedSend;
};

/** The returned card as it stood when the person sent. */
type ReturnedCardShown = Readonly<{ waits: string | undefined; said: string; mergeFailure: ReturnedTaskMergeFailure | null | undefined; result: React.ReactNode }>;

/** What a finished Task was opened again with. */
export type TriageReopenedV1 = Readonly<{ words: string; recipient: AskChange['recipient'];
  undo?: NonNullable<Extract<TriageTaskChangeRequestResultV1, { kind: 'sent' }>['undo']> }>;

/** What the person writes about a returned result, and what became of it. */
export type TriageAskForChangeV1 = ReturnType<typeof useAskForChange>;

export function useAskForChange(control: TriageTaskChangeRequestControlV1 | undefined, draftKey: string | undefined, invocationId?: string) {
  const offer: AskChange | null = control?.offered === true ? control : null;
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const draft = useTriageTaskChangeDraft(draftKey);
  const about = draft.draft?.about ?? null;
  const words = draft.draft?.words ?? '';
  const setWords = (next: string) => {
    if (about !== null) draft.update({ about, words: next });
  };
  const [answer, setAnswer] = React.useState<ChangeAnswer | null>(null);
  // The Session takes the Task before it reads the words: what the person answers stays in view until that is settled.
  const [sending, setSending] = React.useState<ReturnedCardShown | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [waiting, setWaiting] = React.useState(false);
  const currentPress = React.useRef<ChangePress | null>(null);
  React.useEffect(() => () => currentPress.current?.controller.abort(), []);
  const [reopened, setReopened] = React.useState<TriageReopenedV1 | null>(null);
  const preparing = React.useRef<AbortController | null>(null);
  const cancelPreparation = () => { preparing.current?.abort(); preparing.current = null; };
  React.useEffect(() => () => { preparing.current?.abort(); }, []);
  const stop = () => {
    currentPress.current?.controller.abort();
    currentPress.current = null;
    setSending(null);
    setBusy(false);
    setWaiting(false);
  };
  const close = () => {
    const current = currentPress.current;
    if (current?.sending !== undefined && current.pending === undefined) return;
    cancelPreparation();
    current?.pending?.result.discard();
    (current?.offer ?? offer)?.discardRetry?.();
    stop();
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
  const moved = reopening && !busy && (offer === null ? control?.offered === false && control.moved === true : offer.edition !== about.edition);
  // Without a version to send on again the refusal is the last thing this press can say.
  const refusal = answer === 'changed' ? null : answer;
  const settled = refusal?.opened === true && refusal.retryVersion === undefined;
  const machineId = refusal?.machineId;
  const failureDetails = React.useMemo(() => machineId === undefined ? undefined : { details: { machineId } }, [machineId]);

  function finish(target: AskChange, said: string, result: TriageTaskChangeRequestResultV1) {
    stop();
    if (result.kind === 'changed' || result.kind === 'refused') {
      setAnswer(result.kind === 'refused' ? result : 'changed');
      return;
    }
    target.discardRetry?.();
    draft.update(null);
    setAnswer(null);
    const reopens = target.kind === 'finished';
    if (result.kind === 'sent' && reopens) setReopened({ words: said, recipient: target.recipient, ...(result.undo === undefined ? {} : { undo: result.undo }) });
    const left = result.kind === 'uncertain'
      ? text('plugins.triage.tasks.reopen.unsure', 'It isn’t clear whether it was opened again. Look at its status before you try again.')
      : result.kind === 'sent' && result.activityFailure !== undefined
        ? reopens && target.recipient === 'person' ? text('plugins.triage.tasks.reopen.noteMissing', 'It’s open again. Only your words in Activity are missing.')
          : text('plugins.triage.tasks.returned.noteMissing', 'It was sent. Only the note in Activity is missing.')
        : null;
    if (left !== null) void host.notify(left, { severity: 'warning' }).catch(() => undefined);
  }

  return {
    offered: offer?.kind === 'returned', open: about?.kind === 'returned' && !busy, words,
    uncertainty: waiting ? currentPress.current?.pending?.result.failure : undefined,
    setWords: (value: string) => { cancelPreparation(); setWords(value); },
    answer: (!waiting && moved && !settled) || answer === 'changed' ? 'changed' as const : refusal,
    notice: waiting ? text('plugins.triage.tasks.returned.unsure', 'It isn’t clear whether it arrived. Look in the session before you send it again.') : null,
    failureDetails, sending, close, start,
    /** A finished Task is opened again with what is missing. */
    reopen: offer?.kind !== 'finished' ? null : { press: about === null ? start : close },
    reopening, busy, waiting, canReopen: waiting || offer?.kind === 'finished', retryingReopen: offer?.discardRetry !== undefined,
    /** What it was opened again with, until its work comes back or it is done again. */
    reopened: offer === null ? reopened : null,
    /** Undo answers once: afterwards the line stays without it, or goes with the Task that is done again. */
    settleUndo: (undone: boolean) => setReopened(current => undone || current === null ? null : { words: current.words, recipient: current.recipient }),
    async send(shown?: ReturnedCardShown) {
      const current = currentPress.current;
      const target = current?.offer ?? offer;
      const said = words.trim();
      if (target === null || current?.sending !== undefined || said === '') return;
      if (current === null) {
        if (reopening && target.kind !== 'finished') return;
        // A fresh press on a finished Task takes the edition now on screen.
        if (reopening) stand();
        else if (target.edition !== about?.edition) {
          stand();
          setAnswer('changed');
          return;
        }
        setSending(shown ?? null);
      }
      const press = current ?? { offer: target, controller: new AbortController() };
      currentPress.current = press;
      const { signal } = press.controller;
      const previous = press.pending;
      press.sending = said;
      setBusy(true);
      setAnswer(null);
      try {
        const result = await (previous === undefined ? target.send(said) : previous.result.retry(said, signal));
        if (signal.aborted) return;
        if (result.kind === 'uncertain' && result.confirm !== undefined) {
          setWaiting(true);
          if (previous?.words === said && previous.watching) return;
          const pending = { words: said, result, watching: true };
          press.pending = pending;
          void result.confirm(signal).then(confirmed => {
            pending.watching = false;
            if (confirmed !== undefined && !signal.aborted && press.pending === pending
                && (press.sending === undefined || press.sending === said)) finish(target, said, confirmed);
          });
          return;
        }
        if (previous !== undefined && (result.kind === 'changed' || result.kind === 'refused')) {
          setAnswer(result.kind === 'refused' ? result : 'changed');
          return;
        }
        finish(target, said, result);
      } catch (error) {
        if (!signal.aborted && previous === undefined) stop();
        throw error;
      } finally {
        press.sending = undefined;
        if (!signal.aborted) setBusy(false);
      }
    },
  };
}

/** What should change, written where the result stands (lab 13-8): the words go back to the agent whose work it is. */
export function TriageAskForChange({ ask, agentName, narrow, onSend }: Readonly<{
  ask: Pick<TriageAskForChangeV1, 'words' | 'setWords' | 'answer' | 'notice' | 'uncertainty' | 'failureDetails' | 'busy' | 'waiting' | 'close'>;
  agentName: string | undefined;
  narrow: boolean | undefined;
  onSend: () => void;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const what = text('plugins.triage.tasks.returned.whatChange', 'What should change?');
  return (
    <Stack gap="medium">
      <Form.TextField presentation="field" multiline minLines={2} autoFocus label={what} placeholder={what}
        value={ask.words} onChange={ask.setWords} disabled={ask.waiting} onEscape={() => { ask.close(); return true; }} />
      {ask.notice === null ? null : ask.uncertainty === undefined
        ? <Status tone="warning" label={ask.notice} />
        : <ActionFailureDetails code={ask.uncertainty.codes[0]} requestId={ask.uncertainty.requestId}
          inline={{ fallback: ask.notice, withReason: reason => [ask.notice, reason].join(' ') }} />}
      {ask.answer === null ? null : ask.answer === 'changed'
        ? <Status tone="warning" label={text('plugins.triage.tasks.returned.changed', 'It changed while you were reading. Look at it again first.')} />
        : <ActionFailureDetails code={ask.answer.reason} message={ask.answer.message} details={ask.failureDetails}
          requestId={ask.answer.failure?.requestId} inline={{
          fallback: text('plugins.triage.tasks.returned.notSent', 'It wasn’t sent, and the task still waits for your answer. Try again.'),
          withReason: reason => text('plugins.triage.tasks.returned.notSentReason', 'It wasn’t sent, and the task still waits for your answer. {reason}', { reason }),
        }} />}
      <Row gap="small" align="center" wrap={narrow !== true}>
        <TriageReturnedStep narrow={narrow}>
          <Button variant="plain" title={text('plugins.triage.surface.actions.cancel', 'Cancel')} disabled={ask.busy && !ask.waiting} onPress={ask.close} />
        </TriageReturnedStep>
        <TriageReturnedStep narrow={narrow}>
          <Button variant="primary" busy={ask.busy} disabled={ask.words.trim() === '' || ask.busy} onPress={onSend}
            title={agentName === undefined ? text('plugins.triage.tasks.returned.sendBack', 'Send it back')
              : text('plugins.triage.tasks.returned.sendTo', 'Send it to {agent}', { agent: agentName })} />
        </TriageReturnedStep>
      </Row>
    </Stack>
  );
}
