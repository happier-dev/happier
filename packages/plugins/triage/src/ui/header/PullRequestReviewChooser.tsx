import * as React from 'react';
import { PluginError } from '@happier-dev/plugin-sdk';
import { readPluginActionFailureAuthorPayload } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport, TodoOutsideTakeFailureV1ProtocolSchema, type TodoOutsideTakeFailureV1 } from '@happier-dev/plugin-sdk/protocol';
import {
  describeTriageSourceFailureV1, readTaskTakeRefusalCopyV1, TRIAGE_SOURCE_FAILURE_COPY_V1, TriageSourceFailureV1Schema,
} from '@happier-dev/triage-protocol/v1';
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

import type { TaskResourceAddressV1 } from '../../internalTasks/identity.js';
import type { TriageFixIssueRefV1 } from '../../composer/entryDetailLaunchInput.js';
import { TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1 } from '../../actions/entrySessionProtocol.js';
import { prepareTriagePullRequestReviewContinuationV1, settleTriagePullRequestReviewContinuationV1, type TriagePullRequestReviewContinuationOutcomeV1 } from '../../sessions/pullRequestReviewContinuation.js';
import { ActionFailureDetails } from '../ActionFailureDetails.js';
import { useLinkedSessionOpen } from '../detail/useLinkedSessionOpen.js';
import { TRIAGE_SEVERAL_TASKS_COPY_V1 } from '../list/bulkSessionOutcome.js';
import { presentTriageMountedUiActionFailure } from '../mountedActions.js';
import {
  isTriageReviewChooserBusyV1,
  isTriageReviewChooserOpenOnlyV1,
  type TriageEntrySessionStartControllerV1,
  type TriagePendingPullRequestReviewV1,
  type TriageReviewChooserPhaseV1,
  type TriageReviewControlFailureV1,
} from '../../sessions/entrySessionStartController.js';

export type TriagePullRequestReviewChooserPropsV1 = Readonly<{
  pending: TriagePendingPullRequestReviewV1;
  task?: TaskResourceAddressV1 | undefined;
  fixIssue?: TriageFixIssueRefV1;
  linkedSessionTitle?: (sessionId: string) => string | undefined;
  renderTaskChoices?: (choices: Extract<TodoOutsideTakeFailureV1, { status: 'task_choices' }>['choices']) => React.ReactNode;
  /** Changes when the start form is asked for: the Session became ready, or Review was pressed again. */
  formRequest: number;
  /** The entry's controller hands out each ask once. */
  takeFormRequest: () => boolean;
  requestForm: () => void;
  phase: TriageReviewChooserPhaseV1;
  onPhaseChange: TriageEntrySessionStartControllerV1['setReviewChooserPhase'];
  onFinished: TriageEntrySessionStartControllerV1['finishReview'];
}>;

/**
 * What follows once a pull request's Session is ready: the shared Review form opens by itself, and its own button
 * is the press that starts the Review. A closed form leaves nothing here; the Review button asks for it again.
 * Triage retains selected-PR admission and Session recovery.
 */
export function TriagePullRequestReviewChooser(
  props: TriagePullRequestReviewChooserPropsV1,
): React.ReactElement | null {
  const { pending, task, phase, formRequest, takeFormRequest } = props;
  const setPhase = (value: TriageReviewChooserPhaseV1) => props.onPhaseChange(pending, value);
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const linkedSession = useLinkedSessionOpen();
  const startReview = useExecutePluginAction(TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1);
  const recoveryFocus = usePluginUiFocusTarget();

  const compositionDraft = React.useRef<ReviewStartInput | undefined>(undefined);
  const retainedPress = React.useRef<{
    host: typeof host;
    input: Parameters<typeof startReview.execute>[0];
    requestId: string;
  } | null>(null);
  const lifetime = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    const current = new AbortController();
    lifetime.current = current;
    return () => { current.abort(); };
  }, []);
  const failed = phase.kind === 'failed' ? phase : null;
  const recovering = isTriageReviewChooserOpenOnlyV1(phase);
  const retry = recovering && retainedPress.current?.host === host ? retainedPress.current : null;
  const busy = isTriageReviewChooserBusyV1(phase);
  React.useEffect(() => {
    if (recovering) recoveryFocus.focus();
  }, [recovering, recoveryFocus]);

  const openSession = async (holderSessionId?: typeof pending.sessionId): Promise<void> => {
    setPhase({ kind: 'settled' });
    const result = await linkedSession.open(holderSessionId ?? pending.sessionId, pending.review.workspace.serverId);
    if (result?.status === 'opened') {
      props.onFinished(pending);
      return;
    }
    setPhase(holderSessionId !== undefined && failed !== null ? failed : { kind: 'failed', failure: 'open' });
  };

  /** The person asked for a Review, so its page is where they land; its Session stays one press away there. */
  const openReview = async (reviewId: string): Promise<void> => {
    const signal = lifetime.current?.signal;
    setPhase({ kind: 'settled' });
    try {
      await host.openResource({ kind: 'artifact', artifactId: reviewId, ...(task === undefined ? {} : { task }) });
    } catch {
      if (signal?.aborted === false) await openSession();
      else setPhase({ kind: 'failed', failure: 'open' });
      return;
    }
    props.onFinished(pending);
  };

  const settleReview = async (continuation: TriagePullRequestReviewContinuationOutcomeV1, hostFailure?: TriageReviewControlFailureV1): Promise<void> => {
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
    if (lifetime.current?.signal.aborted !== false) {
      setPhase({ kind: 'failed', failure: 'open' });
      return;
    }
    const reviewId = continuation.result.status === 'accepted' ? continuation.result.review?.reviewId : undefined;
    await (reviewId === undefined ? openSession() : openReview(reviewId));
  };

  const submitReview = async (input: Parameters<typeof startReview.execute>[0], requestId?: string): Promise<void> => {
    setPhase({ kind: 'starting' });
    // The form's button was the person's press, and the host counts a call from this page as that press. Leaving
    // the page doesn't take a submitted Review back, so the start isn't tied to this mount.
    let issuedRequestId: string | undefined;
    const execution = await startReview.execute(input, { requestId, onIssued: issued => { issuedRequestId = issued; } });
    retainedPress.current = execution.status === 'outcomeUnknown' && execution.retryable === true
      && issuedRequestId && execution.requestId === issuedRequestId ? { host, input, requestId: issuedRequestId } : null;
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
  };
  const runForm = async (): Promise<void> => {
    const signal = lifetime.current?.signal;
    if (signal === undefined || signal.aborted) return;
    setPhase({ kind: 'choosing' });
    const prepared = await prepareTriagePullRequestReviewContinuationV1(host, pending, undefined,
      { signal, draft: compositionDraft.current, fixIssue: props.fixIssue });
    if (signal.aborted) { setPhase({ kind: 'idle' }); return; }
    if (prepared.draft !== undefined) compositionDraft.current = prepared.draft;
    if (prepared.kind !== 'ready') { await settleReview(prepared); return; }
    await submitReview(prepared.input);
  };
  const latestRunForm = React.useRef(runForm);
  latestRunForm.current = runForm;
  React.useEffect(() => {
    if (recovering) { recoveryFocus.focus(); return undefined; }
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
      : failed?.failure === 'reviewUnknown'
        ? retry ? 'plugins.triage.surface.reviewChooser.unknownRetry' : 'plugins.triage.surface.reviewChooser.unknown'
        : 'plugins.triage.surface.reviewChooser.openFailed',
    label: failed?.failure === 'reviewRefused'
      ? 'The pull request changed or the review could not be started. The linked session is still available.'
      : failed?.failure === 'reviewUnknown'
        ? retry ? 'We couldn’t confirm whether the review started. Start it again: if it’s already there, it opens.'
          : 'Happier could not confirm whether the review started. It will not be started a second time.'
        : 'The linked session could not be opened.',
  };

  const refusalDetails = failed?.failure === 'reviewRefused' && failed.hostFailure?.effectAttempted === false
    ? readPluginActionFailureAuthorPayload(failed.hostFailure.details).details : undefined;
  const openHolder = typeof refusalDetails === 'object' && refusalDetails !== null
    && 'openHolder' in refusalDetails && refusalDetails.openHolder === true && 'take' in refusalDetails;
  const takeResult = TodoOutsideTakeFailureV1ProtocolSchema.safeParse(openHolder ? refusalDetails.take : refusalDetails);
  const sourceResult = TriageSourceFailureV1Schema.safeParse(
    typeof refusalDetails === 'object' && refusalDetails !== null && 'source' in refusalDetails
      ? refusalDetails.source : refusalDetails);
  const sourceFailure = sourceResult.success ? sourceResult.data : undefined;
  const take = takeResult?.success === true ? takeResult.data : undefined;
  const taskCopy = take?.status === 'task_claimed' ? readTaskTakeRefusalCopyV1(take.status)
    : take?.status === 'refused' ? readTaskTakeRefusalCopyV1(take.reason) : undefined;
  const holderTitle = take?.status === 'task_claimed' ? props.linkedSessionTitle?.(take.holder.sessionId) : undefined;
  const sourceRefusal = sourceFailure === undefined ? undefined : describeTriageSourceFailureV1(sourceFailure,
    text(`plugins.triage.sourceSettings.failure.${sourceFailure.class}`, TRIAGE_SOURCE_FAILURE_COPY_V1[sourceFailure.class]), text);
  const workspaceReason = failed?.hostFailure?.code === 'workspace_unavailable'
    && typeof refusalDetails === 'object' && refusalDetails !== null && 'reason' in refusalDetails
    ? refusalDetails.reason : undefined;
  let workspaceRefusal: string | undefined;
  switch (workspaceReason) {
    case 'checkout_has_changes':
      workspaceRefusal = text('plugins.triage.surface.reviewChooser.checkoutHasChanges', 'The checkout has uncommitted changes.');
      break;
    case 'checkout_not_at_pull_request_head':
      workspaceRefusal = text('plugins.triage.surface.reviewChooser.checkoutBehind', 'The checkout isn’t at the pull request’s newest commit.');
      break;
  }
  const refusalReason = workspaceRefusal ?? sourceRefusal;
  const failureFallback = refusalReason !== undefined
    ? text('plugins.triage.surface.reviewChooser.refusedBeforeStart', '{reason} Nothing was started.', { reason: refusalReason })
    : take === undefined ? text(notice.labelKey, notice.label)
      : text('plugins.triage.surface.session.handoffUnavailable', 'This action could not be completed.');

  return (
    <Stack gap="small">
      {take?.status === 'task_choices' ? props.renderTaskChoices?.(take.choices) ?? (
        <Status tone="warning" labelKey={TRIAGE_SEVERAL_TASKS_COPY_V1.key} label={TRIAGE_SEVERAL_TASKS_COPY_V1.fallback} />
      ) : taskCopy !== undefined ? (
        <Status tone="warning" {...taskCopy} />
      ) : failed?.hostFailure === undefined || retry !== null ? (
        <Status tone="warning" {...notice} />
      ) : (
        <ActionFailureDetails {...failed.hostFailure} showReason={refusalReason === undefined}
          inline={{ fallback: failureFallback, diagnostics: failed.hostFailure.diagnostics }} />
      )}
      {holderTitle ? <Status tone="muted"
        label={text('plugins.triage.tasks.give.started', '{session} started on it.', { session: holderTitle })} /> : null}
      <Row gap="small" align="center" wrap>
        {!recovering || retry ? (
          <Button titleKey="plugins.triage.surface.loadMore.retry" title="Try again" variant="primary"
            focusTarget={retry ? recoveryFocus : undefined}
            onPress={retry ? () => { void submitReview(retry.input, retry.requestId); } : props.requestForm} />
        ) : null}
        <Button titleKey="plugins.triage.surface.reviewChooser.open" title="Open session"
          variant={recovering && !retry ? 'primary' : 'secondary'}
          focusTarget={retry ? undefined : recoveryFocus} onPress={() => {
            void openSession(openHolder && take?.status === 'task_claimed' ? take.holder.sessionId : undefined);
          }} />
      </Row>
    </Stack>
  );
}
