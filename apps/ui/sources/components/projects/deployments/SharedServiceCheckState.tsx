import * as React from 'react';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import type { SharedServiceChecks } from './sharedServiceChecks';

/**
 * What stands under the shared checks that could be read: room for the ones still being read, then one line for each
 * reason some could not, with Retry where asking again can help.
 */
export const SharedServiceCheckState = React.memo(function SharedServiceCheckState(props: Readonly<{
  checks: Pick<SharedServiceChecks, 'issues' | 'retry' | 'retrying'>;
  /** How many rows to hold for checks still being read. */
  rows: number;
  testID: string;
}>) {
  const { checks, rows, testID } = props;
  if (rows === 0 && checks.issues.length === 0) return null;
  return (
    <ItemGroup surface="none" header="none" testID={testID}>
      {rows > 0 ? <SkeletonRows rows={rows} /> : null}
      <SharedServiceCheckIssues checks={checks} testID={testID} />
    </ItemGroup>
  );
});

/** The reasons alone, as lines of the section they stand in. */
export function SharedServiceCheckIssues(props: Readonly<{ checks: Pick<SharedServiceChecks, 'issues' | 'retry' | 'retrying'>; testID: string }>) {
  return props.checks.issues.map((issue) => (
    <SurfaceStateCard key={issue.key} testID={`${props.testID}.issue.${issue.code}`} size="line" kind="unavailable" title={issue.text}
      diagnosticCode={issue.code} {...(issue.detail ? { diagnosticDetail: issue.detail } : {})}
      {...(issue.retryable ? { action: { label: t('common.retry'), onPress: props.checks.retry, busy: props.checks.retrying, testID: `${props.testID}.retry.${issue.code}` } } : {})} />
  ));
}
