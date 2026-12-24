import { useContext, useEffect, useMemo, useState } from 'react';
import { presentActionFailure, type PluginUiActionFailurePresentationV1, type PluginUiActionFailureV1 } from '@happier-dev/plugin-sdk/ui';

import { usePluginHostApi } from '../hostApi/context.js';
import type { PluginActionExecution } from '../hostApi/executeAction.js';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { PluginUiSurfaceNoticeContext } from '../presentationHost/surfaceNotice.js';
import { ErrorState, type ErrorStateProps } from './State.js';

type FailureStateProps = Pick<ErrorStateProps, 'kind' | 'onRetry' | 'retryLabel' | 'layout' | 'testID'> & Readonly<{
  /** What this screen could not do ("The report could not be read"); the reason then stands under it. */
  title?: string;
}>;

type Failure = Extract<PluginActionExecution, { status: 'error' | 'outcomeUnknown' }>;

/** Show the reason and disclose the safe technical details of a settled Action failure. */
export function ActionFailure({ execution, readTimeoutMessage, ...state }: Readonly<{
  execution: PluginActionExecution;
  /** The load-failure copy for this surface when the Action owner marks a timeout as a retryable read. */
  readTimeoutMessage?: string;
}> & FailureStateProps) {
  const failure = execution.status === 'error' || execution.status === 'outcomeUnknown' ? execution : null;
  const envelope = useMemo(() => failure ? actionFailureEnvelope(failure, readTimeoutMessage) : null, [failure, readTimeoutMessage]);
  if (!envelope) return null;
  return <ActionFailureState failure={envelope} {...state} />;
}

function actionFailureEnvelope(failure: Failure, readTimeoutMessage: string | undefined): PluginUiActionFailureV1 {
  // The host dispatch sets retryable on an unknown Action timeout when its admitted effect is read-only.
  const readTimedOut = failure.status === 'outcomeUnknown' && failure.code === 'timeout' && failure.retryable === true;
  const message = (readTimedOut ? readTimeoutMessage : undefined) ?? failure.authoredMessage;
  return {
    ok: false,
    errorCode: failure.code,
    error: failure.message,
    ...(message === undefined ? {} : { message }),
    ...(failure.details === undefined ? {} : { details: failure.details }),
    ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
    ...(failure.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }),
    ...(failure.failureCause === undefined ? {} : { failureCause: failure.failureCause }),
    ...(failure.remediation === undefined ? {} : { remediation: failure.remediation }),
  };
}

/**
 * The host's words for an owner's typed failure envelope (an Action's, or one a host Resource carries beside its
 * value), with its safe technical details behind the disclosure. Pass a referentially stable envelope.
 */
export function ActionFailureState({ failure, title, kind, onRetry, retryLabel, layout = 'line', testID }: Readonly<{
  failure: PluginUiActionFailureV1;
}> & FailureStateProps) {
  const host = usePluginHostApi();
  const surfaceNotice = useContext(PluginUiSurfaceNoticeContext);
  const presentationHost = useOptionalPluginUiPresentationHost();
  const recovery = surfaceNotice === null ? presentationHost?.renderActionFailureRecovery?.(failure) : undefined;
  const hasRecovery = recovery !== undefined;
  const [presented, setPresented] = useState<Readonly<{
    failure: PluginUiActionFailureV1;
    host: typeof host;
    presentation: PluginUiActionFailurePresentationV1;
  }> | null>(null);

  useEffect(() => {
    if (hasRecovery) return;
    const controller = new AbortController();
    void presentActionFailure(host, failure, { signal: controller.signal }).then(presentation => {
      if (!controller.signal.aborted) setPresented({ failure, host, presentation });
    }, () => {
      // The synchronous reason and code remain available if presentation is withdrawn.
    });
    return () => controller.abort();
  }, [failure, hasRecovery, host]);

  if (recovery) return recovery;

  const presentation = presented?.failure === failure && presented.host === host ? presented.presentation : null;
  const inline = layout === 'line';
  const details = presentation?.technicalDetails.map(({ key, label, value }) =>
    inline && (key === 'code' || key === 'causePhase') ? value : `${label}: ${value}`,
  ).join(inline ? ' · ' : '\n');
  const reason = presentation?.reason ?? failure.message ?? failure.error ?? failure.errorCode;
  const nextStep = presentation?.nextStep ?? undefined;
  // `denied` draws a refusal by policy (editing turned off) without the failed colour; the caller reads the typed code.
  return <ErrorState layout={layout} kind={kind} testID={testID}
    title={title ?? reason}
    description={title === undefined ? nextStep : [reason, nextStep].filter(Boolean).join(' ')}
    details={details || failure.errorCode}
    onRetry={onRetry} retryLabel={retryLabel} />;
}
