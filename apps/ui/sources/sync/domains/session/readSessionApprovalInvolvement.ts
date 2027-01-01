import { readSessionApprovalInvolvementV1 } from '@happier-dev/protocol/actions/approvalProfiles';

export function readSessionApprovalInvolvement(
    metadata: Parameters<typeof readSessionApprovalInvolvementV1>[0] | null,
    consents?: Parameters<typeof readSessionApprovalInvolvementV1>[1],
) {
    return metadata ? readSessionApprovalInvolvementV1(metadata, consents) : 'own_rules';
}
