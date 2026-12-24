import * as React from 'react';
import { PluginError } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport, type ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import type { ReviewStartInput } from '@happier-dev/plugin-sdk/reviews';
import {
  Button,
  Row,
  Stack,
  Status,
  usePluginHostApi,
  usePluginUiFocusTarget,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import { isPluginActionConfirmationDeclined, useExecutePluginAction } from '@happier-dev/plugin-ui/hostApi';

import { TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1 } from '../../actions/entrySessionProtocol.js';
import { prepareTriagePullRequestReviewContinuationV1, settleTriagePullRequestReviewContinuationV1, type TriagePullRequestReviewContinuationOutcomeV1 } from '../../sessions/pullRequestReviewContinuation.js';
import { ActionFailureDetails } from '../ActionFailureDetails.js';
import { useLinkedSessionOpen } from '../detail/useLinkedSessionOpen.js';
import { presentTriageMountedUiActionFailure } from '../mountedActions.js';
import type { TriagePendingPullRequestReviewV1 } from './useEntrySessionStart.js';

type ReviewControlFailureV1 = Readonly<{
  code: string; message?: string; details?: ProtocolJsonValue; diagnostics?: readonly string[];
  requestId?: string; phase?: string; effectAttempted?: boolean;
}>;

type ReviewChooserPhaseV1 =
  | Readonly<{ kind: 'idle' | 'choosing' | 'starting' | 'settled' }>
  | Readonly<{ kind: 'failed'; failure: 'reviewRefused' | 'reviewUnknown' | 'open'; hostFailure?: ReviewControlFailureV1 }>;

export type TriagePullRequestReviewChooserPropsV1 = Readonly<{
  pending: TriagePendingPullRequestReviewV1;
  /** Changes when the start form is asked for: the Session became ready, or Review was pressed again. */
  formRequest: number;
  /** The entry's controller hands out each ask once. */
  takeFormRequest: () => boolean;
  /** Whether the form or the start it submitted is under way, for the Review button above. */
  onBusyChange: (busy: boolean) => void;
  /** Retires the chooser after the Review or its Session opened. */
  onFinished: () => void;
}>;

/**
 * What follows once a pull request's Session is ready: the shared Review form opens by itself, and its own button
 * is the press that starts the Review. A closed form leaves nothing here; the Review button asks for it again.
 * Triage retains selected-PR admission and Session recovery.
 */
export function TriagePullRequestReviewChooser(
  props: TriagePullRequestReviewChooserPropsV1,
): React.ReactElement | null {
  const { pending, formRequest, takeFormRequest, onBusyChange } = props;
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const linkedSession = useLinkedSessionOpen();
  const startReview = useExecutePluginAction(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
  const recoveryFocus = usePluginUiFocusTarget();
  const [phase, setPhase] = React.useState<ReviewChooserPhaseV1>({ kind: 'idle' });
  const compositionDraft = React.useRef<ReviewStartInput | undefined>(undefined);
  const lifetime = React.useRef<AbortController | null>(null);
  const running = React.useRef(false);
  React.useEffect(() => {
    const current = new AbortController();
    lifetime.current = current;
    return () => { current.abort(); running.current = false; };
  }, []);
  const failed = phase.kind === 'failed' ? phase : null;
  const mustOnlyOpen = failed?.failure === 'reviewUnknown' || failed?.failure === 'open';
  const busy = phase.kind === 'choosing' || phase.kind === 'starting' || phase.kind === 'settled';
  React.useEffect(() => {
    onBusyChange(busy);
    return () => { onBusyChange(false); };
  }, [busy, onBusyChange]);
  React.useEffect(() => {
    if (mustOnlyOpen) recoveryFocus.focus();
  }, [mustOnlyOpen, recoveryFocus]);

  const openSession = async (): Promise<void> => {
    const signal = lifetime.current?.signal;
    setPhase({ kind: 'settled' });
    const result = await linkedSession.open(pending.sessionId);
    if (signal?.aborted !== false) return;
    if (result?.status === 'opened') {
      props.onFinished();
      return;
    }
    setPhase({ kind: 'failed', failure: 'open' });
  };

  /** The person asked for a Review, so its page is where they land; its Session stays one press away there. */
  const openReview = async (reviewId: string): Promise<void> => {
    const signal = lifetime.current?.signal;
    setPhase({ kind: 'settled' });
    try {
      await host.openResource({ kind: 'artifact', artifactId: reviewId });
    } catch {
      if (signal?.aborted === false) await openSession();
      return;
    }
    if (signal?.aborted === false) props.onFinished();
  };

  const settleReview = async (continuation: TriagePullRequestReviewContinuationOutcomeV1, hostFailure?: ReviewControlFailureV1): Promise<void> => {
    if (continuation.kind === 'cancelled') { setPhase({ kind: 'idle' }); return; }
    const failure = continuation.kind === 'settled' ? continuation.result.failure : continuation.failure;
    if (continuation.kind === 'settled' && continuation.result.status === 'refused') {
      setPhase({ kind: 'failed', failure: 'reviewRefused', hostFailure: failure === undefined ? undefined : {
        code: failure.codes[0] ?? 'unavailable', requestId: failure.requestId, diagnostics: failure.codes.slice(1),
      } });
      return;
    }
    if (failure !== undefined) void presentTriageMountedUiActionFailure(host, new PluginError({
      code: failure.codes[0] ?? 'unavailable',
      diagnostics: failure.codes.slice(1).map(code => ({ code, severity: 'error' })),
      ...(failure.requestId === undefined ? {} : { details: { requestId: failure.requestId } }),
    }), text, continuation.kind === 'settled' && continuation.result.status === 'accepted'
      ? text('plugins.triage.review.relationNotRecorded', 'Review started. Relation not recorded.') : undefined);
    if (continuation.kind === 'unknown') { setPhase({ kind: 'failed', failure: 'reviewUnknown', hostFailure }); return; }
    if (continuation.kind !== 'settled') {
      setPhase({ kind: 'failed', failure: 'reviewRefused', hostFailure }); return;
    }
    const reviewId = continuation.result.status === 'accepted' ? continuation.result.review?.reviewId : undefined;
    await (reviewId === undefined ? openSession() : openReview(reviewId));
  };

  const runForm = async (): Promise<void> => {
    const signal = lifetime.current?.signal;
    if (signal === undefined || signal.aborted || running.current) return;
    running.current = true;
    try {
      setPhase({ kind: 'choosing' });
      const prepared = await prepareTriagePullRequestReviewContinuationV1(host, pending, undefined,
        { signal, draft: compositionDraft.current });
      if (signal.aborted) return;
      if (prepared.draft !== undefined) compositionDraft.current = prepared.draft;
      if (prepared.kind !== 'ready') { await settleReview(prepared); return; }
      setPhase({ kind: 'starting' });
      // The form's button was the person's press, and the host counts a call from this page as that press. Leaving
      // the page doesn't take a submitted Review back, so the start isn't tied to this mount.
      const execution = await startReview.execute(prepared.input);
      if (signal.aborted) return;
      if (execution.status === 'success') {
        await settleReview(settleTriagePullRequestReviewContinuationV1(execution.result));
        return;
      }
      if (isPluginActionConfirmationDeclined(execution)) { await settleReview({ kind: 'cancelled' }); return; }
      const hostFailure = execution.status === 'error' || execution.status === 'outcomeUnknown' ? {
        code: execution.code, message: execution.message, requestId: execution.requestId,
        phase: execution.failureCause?.phase, effectAttempted: execution.effectAttempted,
        details: projectNativeJsonValueForTransport({ details: execution.details,
          failureCause: execution.failureCause, remediation: execution.remediation }),
      } : undefined;
      const mayHaveStarted = execution.status === 'outcomeUnknown' || hostFailure?.effectAttempted === true;
      await settleReview({ kind: mayHaveStarted ? 'unknown' : 'unavailable' }, hostFailure);
    } finally { running.current = false; }
  };
  const latestRunForm = React.useRef(runForm);
  latestRunForm.current = runForm;
  React.useEffect(() => {
    // A Review that may have started is never started again: the way on is its Session.
    if (mustOnlyOpen) { recoveryFocus.focus(); return undefined; }
    let current = true;
    // After the effects of this commit, so a probed mount doesn't spend the ask on a form it closes at once.
    queueMicrotask(() => { if (current && takeFormRequest()) void latestRunForm.current(); });
    return () => { current = false; };
    // Only an ask opens the form; a failure that settles meanwhile must not.
  }, [formRequest]);

  if (phase.kind === 'idle') return null;
  if (busy) return phase.kind === 'starting'
    ? <Status tone="muted" labelKey="plugins.triage.surface.reviewChooser.starting" label="Starting the review…" />
    : <Status tone="muted" labelKey="plugins.triage.surface.reviewChooser.opening" label="Opening…" />;
  const notice = {
    labelKey: failed?.failure === 'reviewRefused' ? 'plugins.triage.surface.reviewChooser.refused'
      : failed?.failure === 'reviewUnknown' ? 'plugins.triage.surface.reviewChooser.unknown'
        : 'plugins.triage.surface.reviewChooser.openFailed',
    label: failed?.failure === 'reviewRefused'
      ? 'The pull request changed or the review could not be started. The linked session is still available.'
      : failed?.failure === 'reviewUnknown'
        ? 'Happier could not confirm whether the review started. It will not be started a second time.'
        : 'The linked session could not be opened.',
  };

  return (
    <Stack gap="small">
      {failed?.hostFailure === undefined ? (
        <Status tone="warning" {...notice} />
      ) : (
        <ActionFailureDetails {...failed.hostFailure} inline={{ fallback: text(notice.labelKey, notice.label), diagnostics: failed.hostFailure.diagnostics }} />
      )}
      <Row gap="small" align="center" wrap>
        {mustOnlyOpen ? null : (
          <Button titleKey="plugins.triage.surface.loadMore.retry" title="Try again" variant="primary"
            onPress={() => { void runForm(); }} />
        )}
        <Button titleKey="plugins.triage.surface.reviewChooser.open" title="Open session"
          variant={mustOnlyOpen ? 'primary' : 'secondary'}
          focusTarget={recoveryFocus} onPress={() => { void openSession(); }} />
      </Row>
    </Stack>
  );
}
