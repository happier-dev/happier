import { computeCanonicalDomainSeparatedDigest, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { NotificationBatchResult } from '@happier-dev/plugin-sdk/notifications';
import { buildTriageEntryRouteSegmentV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol';
import { readTriageConfiguredSourceDisplayLabelV1, type TriageConfiguredSourceInstanceV1 } from '@happier-dev/triage-protocol/v1';

import type { TriageIssueTransitionV1 } from './issueSource.js';

type AttentionIdentity =
  | Readonly<{ entryRef: TriageEntryRefV1; reason: string }>
  | Readonly<{ watchedIssue: Pick<TriageIssueTransitionV1, 'sourceInstanceId' | 'issueFingerprint'> }>;

type AttentionNotice = Omit<Parameters<PluginInvocationContext['services']['notifications']['send']>[0], 'itemId'>;

/** One identity/envelope owner for feed arrivals and the existing Event observer. */
export async function publishTriageAttentionV1(
  context: Readonly<{ services: Pick<PluginInvocationContext['services'], 'notifications'>; signal: AbortSignal }>,
  input: AttentionIdentity & Readonly<{ notice: AttentionNotice; instance?: TriageConfiguredSourceInstanceV1 }>,
): Promise<NotificationBatchResult & Readonly<{ itemId: string }>> {
  const itemId = 'watchedIssue' in input
    ? `${input.watchedIssue.sourceInstanceId}:${input.watchedIssue.issueFingerprint}`
    : computeCanonicalDomainSeparatedDigest('happier.triage.attention.v1', [
        buildTriageEntryRouteSegmentV1(input.entryRef), input.reason,
      ]);
  const noticeActivity = input.notice.noticeActivity ?? (input.instance && !input.notice.reviewAttention && {
    kind: 'triage' as const, sourceLabel: readTriageConfiguredSourceDisplayLabelV1(input.instance),
  });
  const result = await context.services.notifications.send({ ...input.notice, itemId,
    ...(noticeActivity && { noticeActivity }),
  }, { signal: context.signal });
  return { ...result, itemId };
}
