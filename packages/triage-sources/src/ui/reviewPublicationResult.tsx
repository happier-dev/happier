import * as React from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { ReviewCommentPublicationResultV1 } from '@happier-dev/plugin-sdk/reviews';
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
import { describeTriageSourceFailureV1, type TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';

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
    case 'notSent':
    case 'rejected': return { mayHaveChanged: false, mustReload: false };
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
  switch (reason.replaceAll('-', '_')) {
    case 'base_advanced':
    case 'head_advanced':
    case 'start_advanced':
      return text(`${KEY}.rejected.changed`, 'Nothing was published because the pull request changed');
    case 'unsupported_anchor':
      return text(`${KEY}.rejected.anchor`, '{forge} cannot place one of these comments safely', { forge });
    default:
      return text(`${KEY}.rejected`, 'Nothing was published because the review no longer passed its preflight checks');
  }
}

function settledDescription(publication: ReviewCommentPublicationResultV1, text: PluginTranslate): string {
  const count = (kind: string) => publication.entries.filter((entry) => entry.outcome.kind === kind).length;
  const total = publication.entries.length;
  const published = count('published');
  const uncertain = count('uncertain');
  const verdictKind = verdictOutcomeOf(publication)?.kind;
  const verdict = verdictKind === undefined ? text(`${KEY}.result.verdict.notRequested`, 'No verdict requested')
    : verdictKind === 'published' ? text(`${KEY}.result.verdict.published`, 'Verdict published')
      : verdictKind === 'uncertain' ? text(`${KEY}.result.verdict.uncertain`, 'Verdict unconfirmed')
        : text(`${KEY}.result.verdict.failed`, 'Verdict not published');
  return total === 0 ? verdict : text(
    `${KEY}.result.counts`,
    '{published}/{total} review comments published; {uncertain} unconfirmed; {failed} not published. {verdict}.',
    { published, total, uncertain, failed: total - published - uncertain, verdict },
  );
}

function ReviewPublicationOutcome({ reading, forgeName, describeFailure }: Readonly<{
  reading: ReviewPublicationReading;
  forgeName: string;
  describeFailure: (failure: TriageSourceFailureV1) => string;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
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
    case 'rejected': return <Banner tone="warning" title={reading.title ?? rejectionTitle(reading.reason, forgeName, text)}
      {...(reading.description !== undefined ? { description: reading.description }
        : reading.failure !== undefined ? { description: describeFailure(reading.failure) } : {})} />;
    case 'settled': {
      if (reading.unrecorded !== undefined) return <Banner tone="warning" {...reading.unrecorded} />;
      const { publication, failure, note } = reading;
      const complete = publishedCompletely(reading);
      const { mustReload } = triageReviewPublicationEffect(reading);
      return <Banner
        tone={complete ? 'secondary' : 'warning'}
        title={complete ? text(`${KEY}.result.published`, 'Review published')
          : mustReload ? text(`${KEY}.result.unknown`, 'Publication outcome unknown')
            : text(`${KEY}.result.partial`, 'Review partially published')}
        description={[
          settledDescription(publication, text),
          summaryLandedWithoutVerdict(publication) ? text(`${KEY}.result.summaryPublished`, 'The review summary was published.') : '',
          note ?? '',
          failure === undefined ? '' : describeFailure(failure),
          mustReload ? reload : '',
        ].filter(Boolean).join(' ')}
      />;
    }
  }
}

/** What a press put on the service, so its place stops offering it. `complete` when nothing it asked for is left. */
export type TriageReviewPublishedV1 = Readonly<{ commentIds: readonly string[]; verdict: boolean; complete: boolean }>;

export type TriageReviewPublicationActionV1 = Readonly<{
  mustReload: boolean;
  controllerFor: (
    prepareInput: () => JsonValue | null,
    onSettled?: (execution: PluginActionExecution<unknown>) => void,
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
  const [execution, setExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });
  const inFlight = React.useRef(false);
  const read = (value: PluginActionExecution<unknown>) => readTriageReviewPublication(value, (result) => readAnswer(result, text));
  const reading = read(execution);
  const { mustReload } = triageReviewPublicationEffect(reading);
  return {
    mustReload,
    controllerFor: (prepareInput, onSettled) => ({
      prepare() {
        if (inFlight.current || mustReload) return null;
        const input = prepareInput();
        if (input === null) return null;
        inFlight.current = true;
        setExecution({ status: 'pending' });
        return { input };
      },
      onSettled(settlement) {
        const settled = projectPluginActionControlExecutionV1(settlement, text);
        inFlight.current = false;
        setExecution(settled);
        onSettled?.(settled);
        const answer = read(settled);
        if (answer.kind === 'settled') onPublished?.({
          commentIds: answer.publication.entries.flatMap((entry) => entry.outcome.kind === 'published' ? [entry.happierCommentId] : []),
          verdict: verdictOutcomeOf(answer.publication)?.kind === 'published',
          complete: publishedCompletely(answer),
        });
        void completeTriagePostMutationIfNeeded(completePostMutation, settled,
          (value) => triageReviewPublicationEffect(read(value)).mayHaveChanged);
      },
    }),
    outcome: <ReviewPublicationOutcome reading={reading} forgeName={forgeName}
      describeFailure={describeFailure ?? ((failure) => describeTriageSourceFailureV1(failure, '', text))} />,
  };
}
