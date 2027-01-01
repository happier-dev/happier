import * as React from 'react';

import {
  Action,
  BrandMark,
  Card,
  Row,
  Stack,
  Step,
  Text,
  WhatCameBack,
  WhereItStands,
  usePluginTranslation,
  useSurfaceContext,
  type WhereItStandsStep,
} from '@happier-dev/plugin-ui';

import { TriageClosingCard, TriageNextCard } from './closingCard.js';
import { useTriageIssueCompletion } from './issueCompletion.js';
import type { TriageDeliveryStep, TriageWhatCameBack, TriageWhereItStands } from './deliveryFacts.js';

type Translate = ReturnType<typeof usePluginTranslation>;

/** The clock of today, else the day: "14:07", "28 Dec". */
function deliveryTime(locale: string, atMs: number, nowMs: number): string {
  const at = new Date(atMs);
  return new Intl.DateTimeFormat(locale, at.toDateString() === new Date(nowMs).toDateString()
    ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' }).format(at);
}

/** What is to do while a step is open, what happened once it did. */
function stepLabel(step: TriageDeliveryStep, text: Translate): string {
  const happened = step.state === 'done' || step.state === 'half';
  switch (step.key) {
    case 'pullRequest':
      return text('plugins.triage.prCard.title', 'Pull request');
    case 'reviewed':
      return step.state === 'bad' ? text('plugins.triage.stands.changesRequested', 'Changes requested')
        : happened ? text('plugins.triage.stands.reviewed', 'Reviewed') : text('plugins.triage.stands.review', 'Review');
    case 'accepted':
      return happened ? text('plugins.triage.stands.accepted', 'Accepted') : text('plugins.triage.stands.accept', 'Accept');
    case 'merged':
      return step.state === 'bad' ? text('plugins.triage.stands.notMerged', 'Closed without merging')
        : step.state === 'busy' ? text('plugins.triage.stands.merging', 'Waiting to merge')
          : happened ? text('plugins.triage.stands.merged', 'Merged') : text('plugins.triage.stands.merge', 'Merge');
    case 'deployed':
      return step.state === 'bad' ? text('plugins.triage.stands.deployFailed', 'Deploy failed')
        : step.state === 'busy' ? text('plugins.triage.stands.deploying', 'Deploying')
          : happened ? text('plugins.triage.stands.deployed', 'Deployed') : text('plugins.triage.stands.deploy', 'Deploy');
    case 'issueClosed':
      if (step.alert === true) {
        return happened ? text('plugins.triage.stands.alertClosed', 'Alert closed')
          : step.suggested === true ? text('plugins.triage.stands.closeAlert', 'Close the alert')
            : text('plugins.triage.stands.alertOpen', 'Alert open');
      }
      return happened ? text('plugins.triage.stands.issueClosed', 'Issue closed')
        : step.suggested === true ? text('plugins.triage.stands.closeIssue', 'Close the issue')
          : text('plugins.triage.stands.issueOpen', 'Issue open');
  }
}

function stepDetail(step: TriageDeliveryStep, twice: boolean, text: Translate, locale: string, nowMs: number): string | undefined {
  const by = step.by === undefined ? undefined : 'you' in step.by ? text('plugins.triage.stands.byYou', 'by you')
    : text('plugins.triage.stands.by', 'by {name}', { name: step.by.name });
  // Where it goes is told while it is ahead; once merged, who did it and when is what counts.
  // A review names the place it was made in only where nothing else tells it apart.
  const place = step.place === undefined || step.key === 'merged' && by !== undefined
    || step.key === 'reviewed' && !twice && (by !== undefined || step.waitsFor !== undefined) ? undefined
    : step.key === 'merged' ? text('plugins.triage.prGlance.merge.into', 'into {base}', { base: step.place }) : step.place;
  const waits = step.waitsFor === undefined || step.state === 'done' ? undefined
    : text('plugins.triage.stands.waitsFor', 'Waiting for {name}', { name: step.waitsFor });
  const parts = [waits, place, by, step.at === undefined ? undefined : deliveryTime(locale, step.at, nowMs)]
    .filter((part): part is string => part !== undefined);
  return parts.length === 0 ? undefined
    : parts.reduce((first, second) => text('plugins.triage.stands.and', '{first}, {second}', { first, second }));
}

/** An entry's steps in the reader's words. */
export function describeTriageDelivery(steps: TriageWhereItStands, text: Translate, locale: string, nowMs: number): readonly WhereItStandsStep[] {
  return steps.map((step, index) => {
    // The forge's review and Happier's stand side by side.
    const first = steps.findIndex((other) => other.key === step.key);
    const twice = first !== index || steps.some((other, at) => at > index && other.key === step.key);
    const detail = stepDetail(step, twice, text, locale, nowMs);
    return {
      key: first === index ? step.key : `${step.key}.${index}`,
      label: stepLabel(step, text),
      state: step.state,
      ...(detail === undefined ? {} : { detail }),
      ...(step.note === undefined ? {} : { note: text('plugins.triage.stands.takenBack', 'Taken back in {reference}', { reference: step.note.reference }) }),
    };
  });
}

/** One point is not a line: what it would say, the facts beside it already do. */
export const triageStandsAsLine = (steps: TriageWhereItStands): boolean => steps.length > 1;

/** Where an issue's fix or a pull request stands, as the last line of the card that shows it. */
export function TriageWhereItStandsLine(props: Readonly<{ steps: TriageWhereItStands; narrow?: boolean; bare?: boolean }>): React.ReactElement | null {
  const text = usePluginTranslation();
  const { locale } = useSurfaceContext();
  if (!triageStandsAsLine(props.steps)) return null;
  return <WhereItStands steps={describeTriageDelivery(props.steps, text, locale, Date.now())} narrow={props.narrow === true} bare={props.bare === true}
    accessibilityLabel={text('plugins.triage.stands.label', 'Where it stands')} testID="triage-stands" />;
}

/** The pull request moved on since. The return's own number is its Task's write count, not a round, so it isn't said. */
export const triageEarlierCode = (text: Translate): string => text('plugins.triage.cameBack.earlierCode', 'An earlier state of the code');

/**
 * What the Agent gave back, first on the pull request's Overview. Without a sentence for the person there is nothing
 * to say here, and the page starts as it always did.
 */
export function TriageCameBack(props: Readonly<{
  returned: TriageWhatCameBack; narrow?: boolean;
  /** Everything it said, where no other part of the page holds the rest. */
  whole?: boolean;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const { locale } = useSurfaceContext();
  const { returned } = props;
  if (returned?.firstSentence === undefined) return null;
  const time = returned.at === undefined ? undefined : deliveryTime(locale, returned.at, Date.now());
  const rest = returned.commentDraft?.slice(returned.firstSentence.length).trim();
  // The mark names who brought it; without one its name stands beside the time.
  const when = returned.brandPluginId !== undefined || returned.by === undefined ? time
    : time === undefined ? returned.by : text('plugins.triage.stands.and', '{first}, {second}', { first: returned.by, second: time });
  return (
    <WhatCameBack testID="triage-came-back" narrow={props.narrow === true}
      heading={text('plugins.triage.cameBack.title', 'What came back')} say={returned.firstSentence}
      {...(props.whole === true && rest ? { more: rest } : {})}
      {...(returned.brandPluginId === undefined ? {} : { mark: <BrandMark pluginId={returned.brandPluginId} size="small" /> })}
      {...(when === undefined ? {} : { when })}
      {...(returned.earlierCode === true ? { version: triageEarlierCode(text) } : {})} />
  );
}

/** The fix is in and the issue is still open: the last step before the agent's work (lab story 10, "It’s still open"). */
export function TriageIssueStillOpen(props: Readonly<{
  issue?: string; chapter?: number; merged: boolean; close: React.ReactNode; closeNotice?: React.ReactNode; draft?: string; narrow?: boolean;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const story = useTriageIssueCompletion();
  const line = props.merged ? text('plugins.triage.stands.mergeLeftOpen', 'Merging didn’t close it.')
    : text('plugins.triage.stands.doneLeftOpen', 'The work on it is done.');
  const title = text('plugins.triage.stands.stillOpen', 'It’s still open');
  return (
    <Step marker={props.chapter === undefined ? { kind: 'state', state: 'open', label: title } : { kind: 'number', value: props.chapter }}
      title={title} testID="triage-story-still-open">
      {story !== null ? <TriageClosingCard story={story} line={line} narrow={props.narrow === true} closeNotice={props.closeNotice} /> : <TriageNextCard line={line}
        title={props.issue === undefined ? text('plugins.triage.stands.issueStillOpen', 'The issue is still open')
          : text('plugins.triage.stands.namedStillOpen', '{issue} is still open', { issue: props.issue })}>
        {props.draft === undefined ? null : <Card padding="medium"><Text selectable value={props.draft} /></Card>}
        <Row gap="small" wrap>{props.draft === undefined ? null : <Action.Copy variant="secondary" value={props.draft} />}{props.close}</Row>
        {props.closeNotice}
      </TriageNextCard>}
    </Step>
  );
}

/** Work that ended without a pull request: the reason, and its words for the issue (lab story 10, "The answer"). */
export function TriageIssueAnswer(props: Readonly<{
  returned: TriageWhatCameBack; chapter?: number; close: React.ReactNode; closeNotice?: React.ReactNode; narrow?: boolean; fieldsOnly?: boolean;
  /** Who asked, when that is somebody else. */
  askedBy?: string;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const story = useTriageIssueCompletion();
  const draft = props.returned?.commentDraft;
  if (draft === undefined) return null;
  const title = text('plugins.triage.cameBack.answer', 'The answer');
  return (
    <Step marker={props.chapter === undefined ? { kind: 'state', state: 'open', label: title } : { kind: 'number', value: props.chapter }}
      title={title} testID="triage-story-answer">
      <Stack gap="small">
        <TriageCameBack returned={props.returned} narrow={props.narrow === true} />
        {story !== null ? <TriageClosingCard story={story} answerTo={{ name: props.askedBy }} narrow={props.narrow === true} closeNotice={props.closeNotice} />
          : props.fieldsOnly ? props.close : <TriageNextCard title={text('plugins.triage.cameBack.comment', 'A comment for the issue')}
          line={text('plugins.triage.cameBack.commentLine', 'Nothing is posted by itself. Copy it, change what you like, and post it there.')}>
          <Card padding="medium"><Text selectable value={draft} /></Card>
          <Row gap="small" wrap><Action.Copy variant="secondary" value={draft} />{props.close}</Row>
          {props.closeNotice}
        </TriageNextCard>}
      </Stack>
    </Step>
  );
}
