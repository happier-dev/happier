import * as React from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { ReviewCommentPublicationResultV1, ReviewCommentPublicationVerdictV1 } from '@happier-dev/plugin-sdk/reviews';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import {
  Action,
  Banner,
  isPluginActionConfirmationDeclined,
  projectPluginActionControlExecutionV1,
  usePluginTranslation,
  type PluginActionExecution,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import { describeTriageSourceFailureV1, TRIAGE_SOURCE_FAILURE_COPY_V1, type TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';

import { completeTriagePostMutationIfNeeded, useTriagePostMutationCompletion } from './postMutation.js';
import { triageSourceWriteRanNothing } from './sourceWrites.js';

/** One service's publication result, read by the service that owns its schema. */
export type TriageReviewPublicationAnswerV1 =
  | Readonly<{
      kind: 'settled';
      publication: ReviewCommentPublicationResultV1;
      failure?: TriageSourceFailureV1;
      /** One more sentence only this service can say (GitLab's drafts that stay pending). */
      note?: string;
      /** The service published it but Happier could not record that, so the entry must be read before a retry. */
      unrecorded?: Readonly<{ title: string; description: string }>;
    }>
  /** Refused before anything was sent. A service names only the refusals the shared sentences do not cover. */
  | Readonly<{ kind: 'rejected'; reason: string; failure?: TriageSourceFailureV1; title?: string; description?: string }>;

/** Reads the service's result; `null` when this build cannot read it. */
export type TriageReviewPublicationReaderV1 = (result: unknown, text: PluginTranslate) => TriageReviewPublicationAnswerV1 | null;

type ReviewPublicationReading =
  | Readonly<{ kind: 'none' | 'approval' | 'declined' | 'unknown' | 'unreadable' }>
  | Readonly<{ kind: 'notSent' | 'failed'; execution: Extract<PluginActionExecution, { status: 'error' }> }>
  | TriageReviewPublicationAnswerV1;

/** What one publish, comment or reply press came back with. */
export function readTriageReviewPublication(
  execution: PluginActionExecution<unknown>,
  readAnswer: (result: unknown) => TriageReviewPublicationAnswerV1 | null,
): ReviewPublicationReading {
  switch (execution.status) {
    case 'idle':
    case 'pending': return { kind: 'none' };
    case 'outcomeUnknown': return { kind: 'unknown' };
    case 'error': return isPluginActionConfirmationDeclined(execution) ? { kind: 'declined' }
      : { kind: triageSourceWriteRanNothing(execution.code) ? 'notSent' : 'failed', execution };
    case 'success': return isPluginActionApprovalRequestCreated(execution.result)
      ? { kind: 'approval' } : readAnswer(execution.result) ?? { kind: 'unreadable' };
  }
}

function verdictOutcomeOf(publication: ReviewCommentPublicationResultV1) {
  return 'outcome' in publication.verdict ? publication.verdict.outcome : null;
}

/** A verdict that did not land can still have left its summary on the service. */
function summaryLandedWithoutVerdict(publication: ReviewCommentPublicationResultV1): boolean {
  const verdict = verdictOutcomeOf(publication);
  return verdict !== null && verdict.kind !== 'published' && 'externalRef' in verdict && verdict.externalRef !== undefined;
}

/** The service answered that the entry is no longer what this page shows. */
function refusedAsChanged(reason: string): boolean {
  return ['base_advanced', 'head_advanced', 'start_advanced', 'state_changed'].includes(reason.replaceAll('-', '_'));
}

/**
 * The one answer, for every service, to "may this have changed the entry?" (then it is read again) and "must it be
 * reloaded before another press?" (then the control is held). An error may follow a dispatch, so it is read again;
 * the host reports the errors that did reach the service as an unknown outcome, so it does not hold the control.
 */
export function triageReviewPublicationEffect(
  reading: ReviewPublicationReading,
): Readonly<{ mayHaveChanged: boolean; mustReload: boolean }> {
  switch (reading.kind) {
    case 'none':
    case 'approval':
    case 'declined':
    case 'notSent': return { mayHaveChanged: false, mustReload: false };
    // Reading it again is what shows the new commits and what to do about them.
    case 'rejected': return { mayHaveChanged: refusedAsChanged(reading.reason), mustReload: false };
    case 'failed': return { mayHaveChanged: true, mustReload: false };
    case 'unknown':
    case 'unreadable': return { mayHaveChanged: true, mustReload: true };
    case 'settled': {
      const verdict = verdictOutcomeOf(reading.publication);
      const outcomes = [...reading.publication.entries.map((entry) => entry.outcome.kind), ...(verdict ? [verdict.kind] : [])];
      const mustReload = reading.unrecorded !== undefined || outcomes.includes('uncertain');
      return {
        mayHaveChanged: mustReload || outcomes.includes('published') || summaryLandedWithoutVerdict(reading.publication),
        mustReload,
      };
    }
  }
}

/** Everything the press asked for is on the service, and Happier knows it. */
function publishedCompletely(reading: ReviewPublicationReading): boolean {
  if (reading.kind !== 'settled' || reading.unrecorded !== undefined) return false;
  const verdict = verdictOutcomeOf(reading.publication);
  return reading.publication.entries.every((entry) => entry.outcome.kind === 'published')
    && (verdict === null || verdict.kind === 'published');
}

const KEY = 'plugins.triage.publication';

function rejectionTitle(reason: string, forge: string, text: PluginTranslate): string {
  if (refusedAsChanged(reason)) return text(`${KEY}.rejected.changed`, 'This attempt was skipped because the pull request changed');
  return reason.replaceAll('-', '_') === 'unsupported_anchor'
    ? text(`${KEY}.rejected.anchor`, '{forge} cannot place one of these comments safely', { forge })
    : text(`${KEY}.rejected`, 'Nothing was published because the review no longer passed its preflight checks');
}

type VerdictKind = ReviewCommentPublicationVerdictV1['kind'];

/** What the service confirmed at publication time, then what remained unclear or missing. */
function settledSentences(
  publication: ReviewCommentPublicationResultV1,
  requestedVerdict: VerdictKind | undefined,
  forge: string,
  text: PluginTranslate,
  confirmedOnly = false,
): readonly string[] {
  const count = (kind: string) => publication.entries.filter((entry) => entry.outcome.kind === kind).length;
  const published = count('published');
  const uncertain = count('uncertain');
  const failed = publication.entries.length - published - uncertain;
  const verdict = verdictOutcomeOf(publication)?.kind;
  const verdictSentence = verdict === 'published'
    ? requestedVerdict === 'approve' ? text(`${KEY}.result.verdict.approved`, 'Approved.')
      : requestedVerdict === 'requestChanges' ? text(`${KEY}.result.verdict.changesRequested`, 'Changes requested.')
        // A plain review has no answer to name; its summary is worth a word when no comment says it arrived.
        : published === 0 ? text(`${KEY}.result.summaryPublished`, 'The review summary was published.') : ''
    : confirmedOnly ? '' : verdict === 'uncertain' ? text(`${KEY}.result.verdict.uncertain`, 'Verdict unconfirmed.')
      : verdict === 'failed' ? text(`${KEY}.result.verdict.failed`, 'Verdict not published.') : '';
  return [
    published === 0 ? '' : published === 1 ? text(`${KEY}.result.commentsOne`, '1 comment was posted to {forge}.', { forge })
      : text(`${KEY}.result.commentsMany`, '{count} comments were posted to {forge}.', { count: published, forge }),
    confirmedOnly || uncertain === 0 ? '' : text(`${KEY}.result.unconfirmed`, 'Unconfirmed comments: {count}.', { count: uncertain }),
    confirmedOnly || failed === 0 ? '' : text(`${KEY}.result.failed`, 'Comments not published: {count}.', { count: failed }),
    verdictSentence,
    summaryLandedWithoutVerdict(publication) ? text(`${KEY}.result.summaryPublished`, 'The review summary was published.') : '',
  ];
}

export function ReviewPublicationOutcome({ reading, requestedVerdict, forgeName, describeFailure, lastPublished }: Readonly<{
  reading: ReviewPublicationReading;
  lastPublished?: TriageReviewPublicationReportV1 | undefined;
  /** The verdict this press sent, which the service's answer does not repeat. */
  requestedVerdict: VerdictKind | undefined;
  forgeName: string;
  /** The service's own wording for its failures; the shared source wording otherwise. */
  describeFailure?: ((failure: TriageSourceFailureV1) => string) | undefined;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const failureText = describeFailure ?? ((failure: TriageSourceFailureV1) => describeTriageSourceFailureV1(failure, '', text));
  const reload = text(`${KEY}.reload`, 'Reload this entry before deciding whether to try again.');
  switch (reading.kind) {
    case 'none': return null;
    case 'approval': return <Banner tone="neutral" title={text('plugins.triage.sourceWrite.approval', 'Waiting for approval')} />;
    case 'declined': return <Banner tone="neutral" title={text(`${KEY}.canceled`, 'Publication canceled')}
      description={text(`${KEY}.canceled.description`, 'Nothing was sent to {forge}.', { forge: forgeName })} />;
    case 'notSent':
    case 'failed': return <Action.Failure execution={reading.execution} />;
    case 'unknown': return <Banner tone="warning" title={text(`${KEY}.result.unknown`, 'Publication outcome unknown')} description={reload} />;
    case 'unreadable': return <Banner tone="warning" title={text(`${KEY}.result.unreadable`, 'The publication result is unreadable')}
      description={reload} />;
    case 'rejected': {
      const earlier = lastPublished && refusedAsChanged(reading.reason)
        ? settledSentences(lastPublished.answer.publication, lastPublished.requestedVerdict, forgeName, text, true) : [];
      const description = reading.description ?? (reading.failure === undefined ? '' : failureText(reading.failure)
        || text(`plugins.triage.sourceSettings.failure.${reading.failure.class}`, TRIAGE_SOURCE_FAILURE_COPY_V1[reading.failure.class]));
      const detail = [...earlier, description].filter(Boolean).join(' ');
      return <Banner tone="warning" title={reading.title ?? rejectionTitle(reading.reason, forgeName, text)}
        {...(detail ? { description: detail } : {})} />;
    }
    case 'settled': {
      if (reading.unrecorded !== undefined) return <Banner tone="warning" {...reading.unrecorded} />;
      const { publication, failure, note } = reading;
      const complete = publishedCompletely(reading);
      const { mayHaveChanged, mustReload } = triageReviewPublicationEffect(reading);
      return <Banner
        tone={complete ? 'secondary' : 'warning'}
        title={complete ? text(`${KEY}.result.published`, 'Review published')
          : mustReload ? text(`${KEY}.result.unknown`, 'Publication outcome unknown')
            : mayHaveChanged ? text(`${KEY}.result.partial`, 'Review partially published')
              : text(`${KEY}.result.none`, 'Review not published')}
        description={[
          ...settledSentences(publication, requestedVerdict, forgeName, text),
          note ?? '',
          failure === undefined ? '' : failureText(failure),
          mustReload ? reload : '',
        ].filter(Boolean).join(' ')}
      />;
    }
  }
}

/** A finished publication, kept by the frame so the place the person returns to can say it. */
export type TriageReviewPublicationReportV1 = Readonly<{
  forgeName: string;
  answer: Extract<TriageReviewPublicationAnswerV1, { kind: 'settled' }>;
  requestedVerdict: VerdictKind | undefined;
}>;

/** What a press put on the service, so its place stops offering it. `complete` when nothing it asked for is left. */
export type TriageReviewPublishedV1 = Readonly<{
  commentIds: readonly string[];
  verdict: boolean;
  complete: boolean;
  report: TriageReviewPublicationReportV1;
}>;

export type TriageReviewPublicationActionV1 = Readonly<{
  mustReload: boolean;
  controllerFor: (
    prepareInput: () => JsonValue | null,
    onSettled?: (execution: PluginActionExecution<unknown>) => void,
    requestedVerdict?: VerdictKind,
  ) => PluginUiActionControlController;
  outcome: React.ReactElement;
}>;

/**
 * One publishing place: a Publish step with its extra buttons, or one reply. Its controls share one outcome, so an
 * answer that leaves it open whether something was published holds all of them until the entry is opened again.
 */
export function useTriageReviewPublicationActionV1({ forgeName, readAnswer, describeFailure, onPublished }: Readonly<{
  forgeName: string;
  readAnswer: TriageReviewPublicationReaderV1;
  /** The service's own wording for its failures; the shared source wording otherwise. */
  describeFailure?: (failure: TriageSourceFailureV1) => string;
  onPublished?: (published: TriageReviewPublishedV1) => void;
}>): TriageReviewPublicationActionV1 {
  const text = usePluginTranslation();
  const completePostMutation = useTriagePostMutationCompletion();
  const [{ execution, lastPublished }, setResult] = React.useState<Readonly<{
    execution: PluginActionExecution<unknown>;
    lastPublished?: TriageReviewPublicationReportV1 | undefined;
  }>>({ execution: { status: 'idle' } });
  const requested = React.useRef<VerdictKind | undefined>(undefined);
  const inFlight = React.useRef(false);
  const read = (value: PluginActionExecution<unknown>) => readTriageReviewPublication(value, (result) => readAnswer(result, text));
  const reading = read(execution);
  const { mustReload } = triageReviewPublicationEffect(reading);
  return {
    mustReload,
    controllerFor: (prepareInput, onSettled, requestedVerdict) => ({
      prepare() {
        if (inFlight.current || mustReload) return null;
        const input = prepareInput();
        if (input === null) return null;
        inFlight.current = true;
        requested.current = requestedVerdict;
        setResult(previous => ({ ...previous, execution: { status: 'pending' } }));
        return { input };
      },
      onSettled(settlement) {
        const settled = projectPluginActionControlExecutionV1(settlement, text);
        inFlight.current = false;
        const answer = read(settled);
        const published = answer.kind !== 'settled' ? undefined : {
          commentIds: answer.publication.entries.flatMap((entry) => entry.outcome.kind === 'published' ? [entry.happierCommentId] : []),
          verdict: verdictOutcomeOf(answer.publication)?.kind === 'published',
          complete: publishedCompletely(answer),
          report: { forgeName, answer, requestedVerdict: requested.current },
        };
        const confirmed = published && (published.verdict || published.commentIds.length > 0
          || summaryLandedWithoutVerdict(published.report.answer.publication));
        setResult(previous => ({ execution: settled, lastPublished: confirmed ? published.report : previous.lastPublished }));
        onSettled?.(settled);
        if (published) onPublished?.(published);
        void completeTriagePostMutationIfNeeded(completePostMutation, settled,
          (value) => triageReviewPublicationEffect(read(value)).mayHaveChanged);
      },
    }),
    outcome: <ReviewPublicationOutcome reading={reading} requestedVerdict={requested.current} forgeName={forgeName}
      describeFailure={describeFailure} lastPublished={lastPublished} />,
  };
}
