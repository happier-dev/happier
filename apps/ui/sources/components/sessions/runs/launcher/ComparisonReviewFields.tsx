import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** Keep the captured comparison's inventory refusal and retry with Start. */
export function ComparisonReviewFailure(props: Readonly<{
  error?: string | null;
  failure?: ActionExecuteFailure;
  onRetry?: () => void;
}>) {
  if (!props.error) return null;
  const failure = props.failure ? presentActionExecutionFailure(props.failure) : null;
  return <SurfaceStateCard
    size="line"
    kind="error"
    title={failure?.reason ?? props.error}
    diagnosticCode={props.failure?.errorCode}
    diagnosticDetail={failure?.technicalDetails.filter(detail => detail.key !== 'code')
      .map(detail => `${detail.label}: ${detail.value}`).join('\n') || undefined}
    action={props.onRetry ? { label: t('common.retry'), onPress: props.onRetry } : undefined}
  />;
}
