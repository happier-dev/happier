import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { ApprovalRequestPublicReadSchema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import type { ServerFetch } from '@/sync/http/client';
import { executeApiTokenAction } from '@/sync/ops/actions/apiTokenActionTransport';

import type { DecryptedArtifact } from './artifactTypes';

const APPROVAL_PAGE_SIZE = 100;

type ApprovalListItem = Readonly<{ artifactId: string; sessionId?: string | null; request?: unknown }>;
type ApprovalListPage = Readonly<{
    items: readonly ApprovalListItem[];
    nextCursor?: string | null;
}>;

/**
 * Project the mounted Session's public approval reads into the incumbent Artifact
 * presentation owner. The child credential never receives raw Account Artifact access.
 */
export async function fetchEmbedSessionApprovalArtifacts(input: Readonly<{
    request: ServerFetch;
    serverId: string;
    accountId: string;
    sessionId: string;
}>): Promise<DecryptedArtifact[]> {
    const transport = { request: input.request, target: { kind: 'session' as const, sessionId: input.sessionId } };
    const context = { surface: 'ui' as const, serverId: input.serverId };
    const items: ApprovalListItem[] = [];
    let cursor: string | null | undefined;
    do {
        const listed = await executeApiTokenAction(transport, 'approval.request.list', {
            status: 'open', limit: APPROVAL_PAGE_SIZE, includeRequests: true, ...(cursor ? { cursor } : {}),
        }, context);
        if (!listed.ok) throw Object.assign(new Error(listed.error), { code: listed.errorCode });
        const page = listed.result as ApprovalListPage;
        items.push(...page.items.filter(item => item.sessionId === input.sessionId));
        cursor = page.nextCursor;
    } while (cursor);

    const artifacts = items.map((item): DecryptedArtifact | null => {
        const parsed = ApprovalRequestPublicReadSchema.safeParse(item.request);
        if (!parsed.success || parsed.data.status !== 'open') return null;
        const approval = parsed.data;
        // The authorized list has already admitted the stored body and bound
        // this row to the mounted Session.
        const kindHint = 'kind' in approval ? APPROVAL_ARTIFACT_KINDS_V1.targetAction : APPROVAL_ARTIFACT_KINDS_V1.builtIn;
        const header = {
            v: 1,
            kind: kindHint,
            title: approval.summary,
            approvalStatus: approval.status,
            sessionId: input.sessionId,
            sessions: [input.sessionId],
            serverId: input.serverId,
            ...('kind' in approval ? { qualifiedActionId: approval.qualifiedActionId } : { actionId: approval.actionId }),
        };
        return {
            id: item.artifactId,
            sourceServerId: input.serverId,
            kind: 'other',
            kindHint,
            access: 'view',
            ownerAccountId: input.accountId,
            publicAudience: 'none',
            header,
            title: approval.summary,
            sessions: [input.sessionId],
            embeddedPublicApproval: approval,
            headerVersion: 1,
            seq: 0,
            createdAt: approval.createdAtMs,
            updatedAt: approval.updatedAtMs,
            storageMode: 'plain',
            isDecrypted: true,
        } satisfies DecryptedArtifact;
    });
    return artifacts.filter((artifact): artifact is DecryptedArtifact => artifact !== null);
}
