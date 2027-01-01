import * as React from 'react';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { usePreferredLanguage } from '@/text/usePreferredLanguage';

import { describeApprovalRequestFields } from './approvalFieldValues';
import { DeploymentEnvironmentUpdateApprovalFacts, DeploymentPreviewCreateApprovalFacts, DeploymentReviewApprovalFacts,
  readDeploymentEnvironmentUpdateApproval, readDeploymentPreviewCreateApproval, readDeploymentReviewApproval,
  type DeploymentFactsCard } from './DeploymentReviewApprovalFacts';

type DeploymentRequest = Pick<ApprovalRequest, 'actionId' | 'actionArgs' | 'preview'>;

/** A deployment request that reads by its own facts, or null for one that reads by its arguments. */
export function readDeploymentRequest(request: DeploymentRequest) {
  const review = readDeploymentReviewApproval(request);
  if (review) return { kind: 'review' as const, approval: review };
  // An Environment update has no host review: its own arguments are the exact change it makes.
  const update = readDeploymentEnvironmentUpdateApproval(request);
  if (update) return { kind: 'environmentUpdate' as const, approval: update };
  // A pull request's preview Create reads as the preview it makes (R20-D2), never as the Create form's fields.
  const previewCreate = readDeploymentPreviewCreateApproval(request);
  return previewCreate ? { kind: 'previewCreate' as const, approval: previewCreate } : null;
}
export type DeploymentRequestReading = NonNullable<ReturnType<typeof readDeploymentRequest>>;

/**
 * What a deployment request changes, by name, for its page and for its card in the Session. The request's own ids
 * stay one press away under Technical details.
 */
export const DeploymentRequestFacts = React.memo(function DeploymentRequestFacts(props: Readonly<{
  reading: DeploymentRequestReading;
  request: DeploymentRequest;
  serverId: string | null;
  testID: string;
  decided?: boolean;
  /** The person's own confirmation keeps the request's ids out. */
  technical?: 'all' | 'diagnostics';
  card?: DeploymentFactsCard;
}>) {
  const { reading, request, serverId, testID, card } = props;
  const language = usePreferredLanguage();
  const technicalRows = React.useMemo(() => props.technical === 'diagnostics' ? undefined
    : describeApprovalRequestFields(request).rows.flatMap(row => row.kind === 'value' ? [{ ...row, technical: true as const }] : []),
  [language, props.technical, request]);
  const shared = { serverId, technicalRows, card };
  switch (reading.kind) {
    case 'review': return <DeploymentReviewApprovalFacts {...shared} approval={reading.approval} actionId={request.actionId} decided={props.decided}
      testID={`${testID}.deployment-review`} />;
    case 'environmentUpdate': return <DeploymentEnvironmentUpdateApprovalFacts {...shared} approval={reading.approval}
      preview={request.preview} testID={`${testID}.environment-update`} />;
    case 'previewCreate': return <DeploymentPreviewCreateApprovalFacts {...shared} approval={reading.approval}
      preview={request.preview} testID={`${testID}.preview-create`} />;
  }
});
