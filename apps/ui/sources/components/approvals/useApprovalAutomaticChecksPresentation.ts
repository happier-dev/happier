import * as React from 'react';
import type { StoredApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import type { ArtifactAccessGrantsListResponseV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { readApprovalAutomaticConsentCanAllowV1 } from '@happier-dev/protocol/actions/executor/automaticApprovalContinuation';
import { readActionAutomationSkipReasonV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { projectApprovalArtifactAccountActor } from '@/sync/domains/artifacts/approvalArtifactAccountActor';
import { useApprovalAccountLabel } from './useApprovalAccountLabel';

type AutomaticCheckSkipNotice = Extract<
  NonNullable<NonNullable<(StoredApprovalRequestV2 | TargetActionApprovalRequestV1)['automaticChecks']>['notices']>[number],
  { code: 'action_automation_skipped' }
>;

const EMPTY_AUTOMATIC_CHECK_SKIPS: readonly Readonly<{
  notice: AutomaticCheckSkipNotice;
  reason: ReturnType<typeof readActionAutomationSkipReasonV1>;
}>[] = Object.freeze([]);

/** Both card families consume the request they already hold; this projection never fetches it again. */
export function useApprovalAutomaticChecksPresentation(input: Readonly<{
  request: StoredApprovalRequestV2 | TargetActionApprovalRequestV1 | null;
  serverId: string | null;
  scope: ServerAccountScope | null;
  artifactId: string;
  accessGrants?: ArtifactAccessGrantsListResponseV1 | null;
  unavailable?: boolean;
}>) {
  const { request, serverId, artifactId, accessGrants } = input;
  const automaticCheckSkips = React.useMemo(() => {
    const notices = request?.automaticChecks?.notices;
    if (!notices || notices.length === 0) return EMPTY_AUTOMATIC_CHECK_SKIPS;
    const skips = notices.flatMap(notice =>
      notice.code === 'action_automation_skipped' ? [{ notice, reason: readActionAutomationSkipReasonV1(notice) }] : [],
    );
    return skips.length === 0 ? EMPTY_AUTOMATIC_CHECK_SKIPS : skips;
  }, [request]);
  const executionOriginAccountId = request?.executionOriginV1?.accountId;
  const otherExecutionAccountId = input.scope && input.scope.accountId !== executionOriginAccountId
    ? executionOriginAccountId : undefined;
  const executionAccountId = request?.requesterConfirmation?.executionAccountId
    ?? (request?.automaticChecks?.phase === 'consent' ? otherExecutionAccountId : undefined);
  const executionAccountActor = React.useMemo(() => (
    executionAccountId
      ? projectApprovalArtifactAccountActor({ artifactId, serverId, accountId: executionAccountId, accessGrants: accessGrants ?? null })
      : null
  ), [accessGrants, artifactId, executionAccountId, serverId]);
  const automaticChecksExecutionAccountName = useApprovalAccountLabel(
    executionAccountId ? serverId : null,
    executionAccountId,
    'value',
    executionAccountActor,
  );
  return {
    automaticCheckSkips,
    automaticChecksExecutionAccountName,
    canAllow: input.unavailable !== true && input.scope !== null && readApprovalAutomaticConsentCanAllowV1(
      request, { surface: 'ui', authority: 'present_user', runtimeAccountId: input.scope.accountId },
    ),
  };
}

export type ApprovalAutomaticChecksPresentation = ReturnType<typeof useApprovalAutomaticChecksPresentation>;
