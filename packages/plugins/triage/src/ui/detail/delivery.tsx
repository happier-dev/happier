import * as React from 'react';

import {
  BrandMark,
  WhatCameBack,
  WhereItStands,
  usePluginTranslation,
  useSurfaceContext,
  type WhereItStandsStep,
} from '@happier-dev/plugin-ui';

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
      return happened ? text('plugins.triage.stands.issueClosed', 'Issue closed') : text('plugins.triage.stands.closeIssue', 'Close the issue');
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
export function TriageWhereItStandsLine(props: Readonly<{ steps: TriageWhereItStands; narrow?: boolean }>): React.ReactElement | null {
  const text = usePluginTranslation();
  const { locale } = useSurfaceContext();
  if (!triageStandsAsLine(props.steps)) return null;
  return <WhereItStands steps={describeTriageDelivery(props.steps, text, locale, Date.now())} narrow={props.narrow === true}
    accessibilityLabel={text('plugins.triage.stands.label', 'Where it stands')} testID="triage-stands" />;
}

/** The pull request moved on since. The return's own number is its Task's write count, not a round, so it isn't said. */
export const triageEarlierCode = (text: Translate): string => text('plugins.triage.cameBack.earlierCode', 'An earlier state of the code');

/**
 * What the Agent gave back, first on the pull request's Overview. Without a sentence for the person there is nothing
 * to say here, and the page starts as it always did.
 */
export function TriageCameBack(props: Readonly<{ returned: TriageWhatCameBack; narrow?: boolean }>): React.ReactElement | null {
  const text = usePluginTranslation();
  const { locale } = useSurfaceContext();
  const { returned } = props;
  if (returned?.firstSentence === undefined) return null;
  const time = returned.at === undefined ? undefined : deliveryTime(locale, returned.at, Date.now());
  // The mark names who brought it; without one its name stands beside the time.
  const when = returned.brandPluginId !== undefined || returned.by === undefined ? time
    : time === undefined ? returned.by : text('plugins.triage.stands.and', '{first}, {second}', { first: returned.by, second: time });
  return (
    <WhatCameBack testID="triage-came-back" narrow={props.narrow === true}
      heading={text('plugins.triage.cameBack.title', 'What came back')} say={returned.firstSentence}
      {...(returned.brandPluginId === undefined ? {} : { mark: <BrandMark pluginId={returned.brandPluginId} size="small" /> })}
      {...(when === undefined ? {} : { when })}
      {...(returned.earlierCode === true ? { version: triageEarlierCode(text) } : {})} />
  );
}
