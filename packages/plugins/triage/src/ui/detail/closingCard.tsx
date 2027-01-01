import * as React from 'react';
import { describeUnsettledTriageSourceWriteV1 } from '@happier-dev/triage-sources/ui';
import {
  Avatar, Button, Card, Row, Stack, Text, TextField, usePluginHostApi, usePluginTranslation, useSurfaceContext,
} from '@happier-dev/plugin-ui';

import { sourceWriteFailureSentence } from '../taskWriteMessage.js';
import type { TriageIssueCompletionModelV1 } from './issueCompletion.js';

/** What the page asks for next, as the card of its step (lab agents-at-work-1227, story 10): the fact, then the press. */
export function TriageNextCard(props: Readonly<{ title: string; line?: string; children?: React.ReactNode }>): React.ReactElement {
  return (
    <Card padding="medium">
      <Stack gap="medium">
        <Stack gap="xsmall">
          <Text variant="label" emphasis="semiBold" value={props.title} />
          {props.line === undefined ? null : <Text tone="secondary" value={props.line} />}
        </Stack>
        {props.children}
      </Stack>
    </Card>
  );
}

const SHARE_WIDTH = Object.freeze({ flexGrow: 1, flexShrink: 1, minWidth: 0, maxWidth: '100%' });

/**
 * Closing the issue yourself, with the comment that goes there first (lab story 10, `closing()`). Sent, not sent and not
 * known are three things; the model (`issueCompletion.tsx`) decides which, and this says it.
 */
export function TriageClosingCard({ story, answerTo, line, narrow, closeNotice }: Readonly<{
  story: TriageIssueCompletionModelV1;
  /** An answer instead of a fix, and who asked when that is somebody else. */
  answerTo?: Readonly<{ name?: string }>;
  /** Why the issue is still open. */
  line?: string;
  narrow?: boolean;
  /** The source's own refusal of the closing. */
  closeNotice?: React.ReactNode;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const accountId = useSurfaceContext().accountScope?.accountId;
  // What the last press went after: "Try again" looks for the comment first, and says so.
  const [pressed, setPressed] = React.useState<'submit' | 'look' | 'close'>('submit');
  const { outcome, draft, moveTo } = story;
  const source = story.sourceName;
  const issue = story.issue ?? text('plugins.triage.closing.thisIssue', 'this issue');
  const you = text('plugins.triage.surface.row.you', 'You');

  const button = (title: string, onPress: () => void, options: Readonly<{ variant?: 'primary'; disabled?: boolean }> = {}) =>
    <Button key={title} variant="secondary" {...options} title={title} onPress={onPress} />;
  const comment = (when: string | undefined, edit = false) => draft.trim() === '' && !edit ? null : (
    <Row gap="small" align="flex-start">
      <Avatar name={you} {...(accountId === undefined ? {} : { accountId })} />
      <Stack grow>
        <Card padding="small">
          <Stack gap="xsmall">
            <Row gap="small" align="baseline">
              <Text variant="label" emphasis="semiBold" value={you} />
              {when === undefined ? null : <Text variant="meta" tone="secondary" value={when} />}
            </Row>
            {edit ? <TextField presentation="document" multiline minLines={1}
              label={text('plugins.triage.sourceWrite.comment.label', 'Comment')} value={draft} onChange={story.edit} />
              : <Text variant="reading" selectable value={draft} />}
          </Stack>
        </Card>
      </Stack>
    </Row>
  );
  const card = (title: string, said: string | undefined, body: React.ReactNode, buttons: readonly React.ReactElement[]) => (
    <TriageNextCard title={title} line={said}>
      {body}
      {buttons.length === 0 ? null : <Row gap="small" wrap>
        {narrow ? buttons.map(item => <Stack key={item.key} align="stretch" style={SHARE_WIDTH}>{item}</Stack>) : buttons}
      </Row>}
    </TriageNextCard>
  );

  const tryAgain = button(text('plugins.triage.closing.tryAgain', 'Try again'), () => {
    setPressed(outcome.kind === 'commentUnknown' ? 'look' : 'close');
    void story.tryAgain();
  }, { variant: 'primary' });
  const leaveForNow = button(text('plugins.triage.closing.leaveForNow', 'Leave it for now'), story.leave);
  const { sourceUrl } = story;
  // While nobody knows, the person can always look for themselves.
  const lookThere = sourceUrl === undefined ? [] : [
    button(text('plugins.triage.closing.lookAt', 'Look at {issue}', { issue }), () => { void host.openExternalLink(sourceUrl); })];
  const unanswered = text('plugins.triage.closing.unanswered', '{source} didn’t answer, so we don’t know yet', { source });
  const posted = text('plugins.triage.closing.posted', 'posted');
  const there = text('plugins.triage.closing.commentThere', 'Your comment is there.');
  const notKnown = text('plugins.triage.closing.notKnown', 'not known yet');
  const stillOpen = text('plugins.triage.stands.namedStillOpen', '{issue} is still open', { issue });
  const working = moveTo === undefined ? text('plugins.triage.closing.closing', 'Closing…') : text('plugins.triage.closing.moving', 'Moving…');

  switch (outcome.kind) {
    case 'commentUnknown':
      return card(unanswered, text('plugins.triage.closing.commentUnknown',
        'Your comment may be there, or not. “Try again” looks first, so nothing is posted twice.'),
      comment(notKnown), [leaveForNow, tryAgain, ...lookThere]);
    case 'closeIncomplete': {
      const unknown = outcome.reason?.kind === 'uncertain';
      const said = [outcome.commentPosted ? there : undefined, unknown ? text('plugins.triage.closing.closeUnknown',
        'Whether {issue} is closed isn’t known. “Try again” looks first.', { issue }) : undefined].filter(part => part !== undefined).join(' ');
      return card(unknown ? unanswered : stillOpen, said === '' ? undefined : said,
        <>{outcome.commentPosted ? comment(posted) : null}{unknown ? null : closeNotice}</>,
        [unknown ? leaveForNow : button(text('plugins.triage.closing.leaveOpen', 'Leave it open'), story.leave), tryAgain,
          ...(unknown ? lookThere : [])]);
    }
    case 'leftOpen':
      return card(text('plugins.triage.closing.left', 'You left {issue} open', { issue }), outcome.commentPosted ? there : undefined, null, [
        button(moveTo === undefined ? text('plugins.triage.closing.afterAll', 'Close it after all') : story.closeLabel,
          () => { setPressed('close'); void story.closeAfterAll(); }, { disabled: story.disabled })]);
    case 'leftUnknown':
      return card(text('plugins.triage.closing.maybeOpen', '{issue} may still be open', { issue }),
        outcome.commentPosted ? there : text('plugins.triage.closing.maybeThere', 'Whether your comment is there isn’t known.'), null, lookThere);
    case 'waitingApproval':
      return card(describeUnsettledTriageSourceWriteV1({ kind: 'approval' }, source, text).title, undefined, comment(notKnown), lookThere);
    case 'checking':
      if (pressed !== 'submit') {
        return card(text('plugins.triage.closing.looking', 'Looking at {issue}', { issue }),
          pressed === 'close' ? text('plugins.triage.closing.lookingClosed', 'Is it closed?')
            : text('plugins.triage.closing.lookingFor', 'Is your comment there? Is it closed?'),
          pressed === 'close' ? null : comment(notKnown), [button(text('plugins.triage.closing.look', 'Looking…'), () => undefined, { variant: 'primary', disabled: true })]);
      }
      break;
    case 'done':
      return card(text('plugins.triage.stands.issueClosed', 'Issue closed'), undefined, comment(posted), []);
    case 'closing':
      if (pressed === 'look') {
        return card(text('plugins.triage.closing.arrived', 'Your comment did arrive'),
          text('plugins.triage.closing.onlyClosing', 'Only the closing was missing. That happens now.'),
          comment(posted), [button(working, () => undefined, { variant: 'primary', disabled: true })]);
      }
      if (pressed === 'close') return card(stillOpen, undefined, null, [button(working, () => undefined, { variant: 'primary', disabled: true })]);
  }

  const busy = outcome.kind !== 'draft' && outcome.kind !== 'commentRefused';
  const empty = draft.trim() === '';
  const inYourName = empty ? text('plugins.triage.closing.ifYouComment', 'If you add a comment, it goes there in your name.')
    : text('plugins.triage.closing.inYourName', 'This would go there in your name:');
  const refusal = outcome.kind !== 'commentRefused' ? undefined
    : outcome.reason.kind === 'failed' && outcome.reason.failure !== undefined
      ? { title: sourceWriteFailureSentence(text, outcome.reason.failure.class, source), description: undefined }
      : describeUnsettledTriageSourceWriteV1(outcome.reason, source, text);
  const title = refusal !== undefined ? text('plugins.triage.closing.commentRefused', '{source} didn’t take your comment', { source })
    : answerTo === undefined ? stillOpen
      : answerTo.name === undefined ? text('plugins.triage.closing.answer', 'Nothing to fix. Send this answer?')
        : text('plugins.triage.closing.answerTo', 'Nothing to fix. Send this to {name}?', { name: answerTo.name });
  const said = refusal !== undefined ? [refusal.title, refusal.description].filter(part => part !== undefined).join(' ')
    : answerTo !== undefined && !empty ? text('plugins.triage.closing.answerGoes', 'It would go to {issue} in your name:', { issue })
      : line === undefined ? inYourName : `${line} ${inYourName}`;
  const submitLabel = empty ? story.closeLabel
    : moveTo !== undefined ? text('plugins.triage.closing.commentAndMove', 'Comment and move to {status}', { status: moveTo })
      : answerTo !== undefined ? text('plugins.triage.closing.commentAndCloseIt', 'Comment and close')
        : text('plugins.triage.closing.commentAndClose', 'Comment and close {issue}', { issue });
  return card(title, said, comment(
    outcome.kind === 'closing' ? posted : busy ? text('plugins.triage.closing.posting', 'posting…')
      : empty ? undefined : text('plugins.triage.closing.canChange', 'you can change it'), !busy), [
    button(text('plugins.triage.closing.leaveOpen', 'Leave it open'), story.leave, { disabled: busy }),
    button(busy ? working : submitLabel, () => { setPressed('submit'); void story.submit(); }, { variant: 'primary', disabled: story.disabled }),
  ]);
}
