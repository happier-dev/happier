import * as React from 'react';
import { Button, Form, Icon, Row, Stack, Status, Surface, Text, usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';

import { ActionFailureDetails } from '../ActionFailureDetails.js';
import type { TriageAskForChangeV1 } from './taskAskChange.js';

const ICON_LINE = Object.freeze({ paddingTop: 2 });

/** A finished Task is opened again with what is missing (lab 13, "A Task is opened again"): the field, then what was said. */
export function TriageTaskReopen({ ask, name, around, cameBack }: Readonly<{
  ask: TriageAskForChangeV1;
  /** Who gets it back: the Agent that did it, or the other person it belongs to. */
  name: string | undefined;
  /** What opening it again means for the job it is a part of. */
  around: string | undefined;
  /** A result stands below. */
  cameBack: boolean;
}>): React.ReactElement | null {
  if (ask.reopening) return <ReopenForm ask={ask} name={name} />;
  return ask.reopened === null ? null : <ReopenedLine ask={ask} reopened={ask.reopened} around={around} cameBack={cameBack} />;
}

function ReopenForm({ ask, name }: Readonly<{ ask: TriageAskForChangeV1; name: string | undefined }>): React.ReactElement {
  const text = usePluginTranslation();
  const missing = text('plugins.triage.tasks.reopen.missing', 'What’s missing?');
  return (
    <Surface tone="inset" padding="medium">
      <Stack gap="small">
        <Text variant="label" emphasis="semiBold" value={missing} />
        <Form.TextField presentation="field" multiline minLines={2} autoFocus label={missing}
          value={ask.words} onChange={ask.setWords} disabled={ask.busy} onEscape={() => { ask.close(); return true; }} />
        {ask.notice !== null ? <Status tone="warning" label={ask.notice} /> : null}
        {ask.answer === null ? null : ask.answer === 'changed'
          ? <Status tone="warning" label={text('plugins.triage.tasks.returned.changed', 'It changed while you were reading. Look at it again first.')} />
          : <ActionFailureDetails code={ask.answer.reason} message={ask.answer.message} details={ask.failureDetails}
            requestId={ask.answer.failure?.requestId} inline={{
            ...(ask.answer.opened !== true ? {
              fallback: text('plugins.triage.tasks.reopen.notOpened', 'It wasn’t opened again. Try again.'),
              withReason: reason => text('plugins.triage.tasks.reopen.notOpenedReason', 'It wasn’t opened again. {reason}', { reason }),
            } : {
              fallback: text('plugins.triage.tasks.reopen.notSent', 'It’s open again, but your words weren’t sent. Try again.'),
              withReason: reason => text('plugins.triage.tasks.reopen.notSentReason', 'It’s open again, but your words weren’t sent. {reason}', { reason }),
            }),
          }} />}
        <Row gap="small" align="center" justify="flex-end" wrap>
          <Button variant="plain" title={text('plugins.triage.surface.actions.cancel', 'Cancel')} disabled={ask.busy && !ask.waiting} onPress={ask.close} />
          <Button variant="primary" busy={ask.busy} disabled={ask.words.trim() === '' || ask.busy || !ask.canReopen} onPress={() => { void ask.send(); }}
            title={ask.waiting ? text('plugins.triage.tasks.returned.sendBack', 'Send it back') : ask.retryingReopen
              ? name === undefined ? text('plugins.triage.tasks.returned.sendBack', 'Send it back')
                : text('plugins.triage.tasks.returned.sendTo', 'Send it to {agent}', { agent: name })
              : name === undefined ? text('plugins.triage.tasks.reopen.plain', 'Open it again')
                : text('plugins.triage.tasks.reopen.for', 'Open it again for {name}', { name })} />
        </Row>
      </Stack>
    </Surface>
  );
}

function ReopenedLine({ ask, reopened, around, cameBack }: Readonly<{
  ask: TriageAskForChangeV1;
  reopened: NonNullable<TriageAskForChangeV1['reopened']>;
  around: string | undefined;
  cameBack: boolean;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const [undoing, setUndoing] = React.useState(false);
  const { undo } = reopened;
  const below = around ?? (cameBack ? text('plugins.triage.tasks.reopen.below', 'What came back stays below.') : undefined);
  const takeBack = async () => {
    if (undo === undefined) return;
    setUndoing(true);
    const result = await undo();
    setUndoing(false);
    // Unclear may be pressed again; everything else is settled.
    if (result.kind !== 'uncertain') ask.settleUndo(result.kind === 'undone');
    if (result.kind === 'undone') return;
    await host.notify(result.kind === 'too_late' ? text('plugins.triage.tasks.reopen.tooLate', 'The agent has already read it, so the task stays open.')
      : result.kind === 'refused' ? text('plugins.triage.tasks.give.undoTooLate', 'It moved on, so this can’t be undone any more.')
        : text('plugins.triage.tasks.give.undoFailed', 'This could not be confirmed as undone. Try again.'), { severity: 'warning' }).catch(() => undefined);
  };
  return (
    <Surface tone="inset" padding="medium">
      <Row gap="medium" align="center">
        <Stack grow>
          <Row gap="small" align="flex-start">
            <Stack style={ICON_LINE}><Icon name="refresh" size="small" /></Stack>
            <Stack grow gap="none">
              <Text variant="label" emphasis="semiBold" value={text('plugins.triage.tasks.reopen.line', 'Open again: {words}', { words: reopened.words })} />
              {below === undefined ? null : <Text variant="meta" tone="secondary" value={below} />}
            </Stack>
          </Row>
        </Stack>
        {undo === undefined ? null : <Button variant="plain" size="small" busy={undoing} disabled={undoing}
          title={text('plugins.triage.tasks.give.undo', 'Undo')} onPress={() => { void takeBack(); }} />}
      </Row>
    </Surface>
  );
}
