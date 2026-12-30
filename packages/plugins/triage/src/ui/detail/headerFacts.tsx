import * as React from 'react';

import {
  Avatar,
  FactStrip,
  HappierPageSheet,
  resolveHappierWorkTheme,
  usePluginTheme,
  usePluginTranslation,
  type HappierFactStripFact,
  type TextTone,
} from '@happier-dev/plugin-ui';

import { presentTriageStatusWordV1, resolveTriageRowFactStatusToneV1 } from '@happier-dev/triage-protocol/v1';
import { useChecksRollupLine } from '@happier-dev/triage-sources/ui';
import { checksFact, mergeFact, reviewFact } from '../../sessions/pullRequestGlance/factPresentation.js';
import { TriageWhereItStandsLine } from './delivery.js';
import type { TriageWhereItStands } from './deliveryFacts.js';
import { readTriageDetailForgeReviewV1, type TriageDetailHeaderV1 } from './header.js';

/** A Reviewers cell names this many people before it counts the rest. */
const NAMES_SHOWN = 1;

/** Only the owner's needs-you and failed words speak in colour; every other tone stays ink. */
function cellTone(tone: TextTone): Pick<HappierFactStripFact, 'tone'> {
  return tone === 'danger' ? { tone } : tone === 'warning' || tone === 'attention' ? { tone: 'attention' } : {};
}

/**
 * A change request's glance cells under the detail header (ideas-1118 scene 1, B: the owner's choice): Status,
 * Checks and Reviewers, each a value that leads and a quiet line beneath, ruled apart on one sheet, two to a row on a
 * phone. The contributor supplies its settled detail facts or the native status shared with the Companion glance.
 *
 * The cells keep their place while those reads run. An issue or an error group has no change-request facts:
 * a linked fix PR is drawn once, by its own step in the story.
 */
export function TriageDetailHeaderFacts(
  props: Readonly<{ header: Pick<TriageDetailHeaderV1, 'pullRequestFacts' | 'attention' | 'sourceStatus' | 'statusOffered' | 'sourceLabel'>; stands?: TriageWhereItStands; narrow?: boolean }>,
): React.ReactElement | null {
  const text = usePluginTranslation();
  const { palette } = resolveHappierWorkTheme(usePluginTheme());
  const facts = props.header.pullRequestFacts;
  const source = props.header.sourceStatus;
  const sourceChecks = source?.checks;
  const rollup = typeof sourceChecks === 'object' && sourceChecks !== null ? sourceChecks : null;
  const line = useChecksRollupLine(rollup?.rollup ?? null, false);
  if (facts === null) return null;
  const unavailable = { value: '—', tone: 'secondary' as const,
    sub: props.header.statusOffered === false ? null
      : text('plugins.triage.surface.detail.facts.unavailable', 'Not available from this source') };
  const status = facts.merge.kind === 'unknown' && facts.merge.reading !== true
    ? unavailable
    : mergeFact(text, facts.merge, facts.branch?.base ?? null);
  const checks: Readonly<{ value: string; tone: TextTone; sub: string | null }> = line === null
    ? sourceChecks === 'empty' ? checksFact(text, { kind: 'none' })
      : sourceChecks === 'reading' ? checksFact(text, { kind: 'unknown', reading: true })
      : facts.checks.kind === 'unknown' && facts.checks.reading !== true ? unavailable : checksFact(text, facts.checks)
    : { value: line.lead ?? line.label, tone: line.state === 'failed' ? 'danger' : 'neutral',
        sub: rollup?.failing?.[0]?.name ?? (line.lead === null ? line.line : line.line.replace(/^\u00b7 /, '')) };
  const sourceMerge = source?.merge;
  const reviewStatus = readTriageDetailForgeReviewV1(source, facts.review);
  const review = reviewStatus.kind === 'unknown' && reviewStatus.reading !== true
    ? { ...unavailable, person: null } : reviewFact(text, reviewStatus);
  // A Review made in Happier stands on the same page, so an empty answer says whose reviewers it is about.
  const nobodyYet = reviewStatus.kind === 'none' && props.header.sourceLabel !== null
    ? text('plugins.triage.prGlance.review.noneOn', 'on {forge}', { forge: props.header.sourceLabel }) : null;
  const people = reviewStatus.kind === 'unknown' || reviewStatus.kind === 'none' ? [] : reviewStatus.people;
  // The reader's own requested review leads the header's meta line in amber (owner decision 4, polish-1130), so the
  // cell keeps the review's state and names "you" quietly beneath: one speaker for the fact that needs them.
  const mine = props.header.attention?.reviewRequested === true;
  const you = text('plugins.triage.surface.detail.reviewers.you', 'Waiting on you');
  const reviewers = { value: review.value, ...cellTone(review.tone), detail: mine ? you
      : people.length > NAMES_SHOWN
        ? text('plugins.triage.surface.detail.reviewers.more', '{names} +{count}', {
          names: people.slice(0, NAMES_SHOWN).join(', '), count: String(people.length - NAMES_SHOWN),
        })
        : nobodyYet ?? review.sub };
  const cells: HappierFactStripFact[] = [
    { key: 'status', testID: 'triage-detail-facts.status', label: text('plugins.triage.surface.detail.facts.status', 'Status'),
      ...(sourceMerge == null ? { value: status.value, ...cellTone(status.tone), detail: status.sub }
        : { value: presentTriageStatusWordV1(sourceMerge.value, text), ...cellTone(resolveTriageRowFactStatusToneV1(sourceMerge.tone)) }) },
    { key: 'checks', testID: 'triage-detail-facts.checks', label: text('plugins.triage.surface.detail.facts.checks', 'Checks'),
      value: checks.value, ...cellTone(checks.tone), detail: checks.sub },
    { key: 'reviewers', testID: 'triage-detail-facts.reviewers', label: text('plugins.triage.surface.detail.facts.reviewers', 'Reviewers'),
      ...reviewers, lead: review.person === null ? null : <Avatar name={review.person} size="small" /> },
  ];
  return (
    <HappierPageSheet colors={palette} rowDividers={false} testID="triage-detail-facts">
      <FactStrip facts={cells} layout="columns" divided reserveDetail narrow={props.narrow === true} />
      {props.stands === undefined ? null : <TriageWhereItStandsLine steps={props.stands} narrow={props.narrow === true} />}
    </HappierPageSheet>
  );
}
