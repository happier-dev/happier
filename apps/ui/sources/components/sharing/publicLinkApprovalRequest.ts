import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { ApprovalActionFieldsPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { resolveApprovalRequestExecutionInput } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ArtifactPublicLinkCreateInputV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { SessionPublicLinkCreateActionInputV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessActionsV1';

export type PublicLinkApprovalRequest =
    | Readonly<{ kind: 'session'; input: ReturnType<typeof SessionPublicLinkCreateActionInputV1Schema.parse> }>
    | Readonly<{ kind: 'artifact'; input: ReturnType<typeof ArtifactPublicLinkCreateInputV1Schema.parse> }>;

/**
 * A waiting request to publish something to anyone with the link: its approval also decides the visuals' network access.
 * A signed-in link has no such choice, and an answered request already holds the one made with it.
 */
export function readPublicLinkApprovalRequest(request: ApprovalRequest | null): PublicLinkApprovalRequest | null {
    if (request?.status !== 'open'
        || request.actionId !== 'session.public_link.create' && request.actionId !== 'artifact.public_link.create') return null;
    const execution = resolveApprovalRequestExecutionInput(request);
    if (!execution.ok) return null;
    if (request.actionId === 'session.public_link.create') {
        const input = SessionPublicLinkCreateActionInputV1Schema.safeParse(execution.input);
        return input.success && input.data.updateSettings === undefined ? { kind: 'session', input: input.data } : null;
    }
    const input = ArtifactPublicLinkCreateInputV1Schema.safeParse(execution.input);
    return input.success && input.data.audience !== 'signed_in' ? { kind: 'artifact', input: input.data } : null;
}

/** The asked network access is the switch's to say: beside it, the request's own fact would contradict a changed choice. */
export function withoutPublicLinkNetworkFact(presentation: ApprovalActionFieldsPresentation): ApprovalActionFieldsPresentation {
    return presentation.rows.some(row => row.path === 'networkOff')
        ? { ...presentation, rows: presentation.rows.filter(row => row.path !== 'networkOff') } : presentation;
}
