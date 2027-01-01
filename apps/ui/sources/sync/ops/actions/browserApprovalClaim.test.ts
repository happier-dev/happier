import { expect, it, onTestFinished } from 'vitest';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createApprovedSecondOpinionFixture } from '@/dev/testkit/fixtures/approvedSecondOpinionFixture';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readApprovedRequestContinuation } from '@/sync/domains/artifacts/approvalContinuation';
import { recoverBrowserApprovalClaim, retainBrowserApprovalClaim } from './browserApprovalClaim';

it('keeps an interrupted second opinion postable from the same approval', async () => {
    onTestFinished(installLocalStorageMock().restore);
    const closedDocument = installWebLockManagerMock();
    const scope = { serverId: 'home', accountId: 'alice' };
    const claim = await retainBrowserApprovalClaim(scope, 'opinion');
    const request = ApprovalRequestV2Schema.parse({ ...createApprovedSecondOpinionFixture(), status: 'executing' });
    const header = { ...buildApprovalRequestArtifactHeaderV1(request), ...claim?.header };
    const artifact: DecryptedArtifact = { id: 'opinion', isDecrypted: true, title: request.summary, header, rawHeader: header,
        body: JSON.stringify(request), headerVersion: 2, bodyVersion: 2, seq: 2, createdAt: 1, updatedAt: 3 };
    // The page went away during Post: its lock is released, its stored claim stays.
    closedDocument.restore();
    onTestFinished(installWebLockManagerMock().restore);
    const recovered = await recoverBrowserApprovalClaim({ scope, artifact,
        write: async (basis, nextHeader, body) => ({ ...artifact, ...basis, isDecrypted: true, availability: undefined, title: request.summary,
            header: nextHeader, rawHeader: nextHeader, body }) });
    const saved = ApprovalRequestV2Schema.parse(JSON.parse(String(recovered?.body)));
    expect(saved).toMatchObject({ status: 'approved', decision: request.decision, actionArgs: request.actionArgs });
    expect(saved).not.toHaveProperty('execution');
    expect(recovered?.rawHeader).not.toHaveProperty('browserApprovalClaimId');
    expect(readApprovedRequestContinuation(saved)).toBe('app');
});
