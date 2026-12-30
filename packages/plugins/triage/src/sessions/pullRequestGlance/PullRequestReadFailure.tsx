import * as React from 'react';
import { ActionFailureDetails } from '../../ui/ActionFailureDetails.js';
import { readPluginErrorRequestIdV1, type PluginError } from '@happier-dev/plugin-sdk';
import { ErrorState, Stack, Text, usePluginTranslation } from '@happier-dev/plugin-ui';

import type { TriageSessionPullRequestProjectionSnapshotV1 } from '../sessionPullRequestStatus.js';

/** Both PR surfaces consume the shared Resource's refusal, including its diagnostic codes. */
export function PullRequestReadFailure(props: Readonly<{
  snapshot: TriageSessionPullRequestProjectionSnapshotV1;
  refresh(): unknown;
  testID: string;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const { error, pending, value } = props.snapshot;
  const readError = pending === 'idle' ? error : undefined;
  const unavailable = value?.kind === 'unavailable' ? value : undefined;
  if (readError === undefined && unavailable === undefined) return null;
  const retryable = readError === undefined ? unavailable?.failure.class === 'transient' : readError.retryable !== false;
  const codes = readError === undefined ? [unavailable?.failure.code]
    : [readError.code, ...(readError.diagnostics ?? [])];
  const requestId = readError === undefined ? unavailable?.failure.requestId : readPluginErrorRequestIdV1(readError);
  return <Stack gap="small">
    <ErrorState
      kind={readError === undefined ? 'unavailable' : 'error'}
      layout="line"
      testID={`${props.testID}.${readError === undefined ? 'unavailable' : 'error'}`}
      title={readError === undefined
        ? text('plugins.triage.prGlance.unavailable.title', 'Pull request status can’t be read')
        : text('plugins.triage.prGlance.readFailed', 'Couldn’t read this session’s pull request')}
      {...(readError === undefined ? {
        description: text('plugins.triage.prGlance.sessionUnavailable',
          'This session’s linked pull requests can’t be read right now. Links and watching are unchanged.'),
      } : {})}
      {...(retryable ? {
        onRetry: props.refresh,
        retryLabel: text('plugins.triage.prGlance.retry', 'Try again'),
      } : {})}
    />
    <PullRequestFailureDetails codes={codes} requestId={requestId} />
  </Stack>;
}

export function PullRequestWatchFailure({ refusal, fallback }: Readonly<{
  refusal?: PluginError;
  fallback?: string;
}>): React.ReactElement {
  const text = usePluginTranslation();
  return <Stack gap="small">
    <Text variant="meta" tone="danger" value={fallback ?? text('plugins.triage.prGlance.configureFailed',
      'That didn’t go through. The pull request and its watch are unchanged.')} />
    {refusal === undefined ? null : <PullRequestFailureDetails refusal={refusal} />}
  </Stack>;
}

export function PullRequestFailureDetails(props: Readonly<{
  codes: readonly (string | undefined)[];
  requestId?: string;
  detail?: string;
  title?: string;
}> | Readonly<{ refusal: PluginError }>): React.ReactElement | null {
  if ('refusal' in props) {
    const { refusal } = props;
    return <ActionFailureDetails code={refusal.code} message={refusal.message} details={refusal.details}
      requestId={readPluginErrorRequestIdV1(refusal)} detail={refusal.message} showReason={false} />;
  }
  const details = [...new Set(props.codes.filter(code => code !== undefined))].join('\n');
  return !details ? null : <ActionFailureDetails code={details} requestId={props.requestId} detail={props.detail}
    title={props.title} showReason={false} />;
}
