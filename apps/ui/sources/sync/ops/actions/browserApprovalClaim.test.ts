import { expect, it, onTestFinished } from 'vitest';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readApprovedRequestContinuation } from '@/sync/domains/artifacts/approvalContinuation';
import { recoverBrowserApprovalClaim, retainBrowserApprovalClaim } from './browserApprovalClaim';

it('keeps an interrupted second opinion postable from the same approval', async () => {
    onTestFinished(installLocalStorageMock().restore);
    const closedDocument = installWebLockManagerMock();
    const scope = { serverId: 'home', accountId: 'alice' };
    const claim = await retainBrowserApprovalClaim(scope, 'opinion');
    const source = { kind: 'session', message: { kind: 'session', session: { serverId: 'home', sessionId: 'source' }, messageId: 'answer' } } as const;
    const reviewer = { participantSlotId: 'seat', selection: { kind: 'model', launch: {
        executionTarget: { serverId: 'home', machineId: 'colleague' }, directory: { kind: 'path', path: '/review' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agents', localId: 'reviewer' } },
    } } } as const;
    const request = ApprovalRequestV2Schema.parse({
        v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 3, createdBy: { surface: 'agent', sessionId: 'source' },
        requestedSurface: 'agent', approval: { flow: 'deferred', result: 'required' }, deciderRequirement: 'person',
        summary: 'Get a second opinion', decision: { kind: 'approve', decidedAtMs: 2 }, preview: { requesterAppStartsReviewers: true },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'session', sessionId: 'source', starterDepth: 0, turnDepth: 0 },
            serverId: 'home', serverIdentityId: 'srv_home', accountId: 'alice', machineId: 'own', sessionId: 'source',
            actionId: 'discussion.second_opinion.start', requestId: 'opinion-request' },
        actionId: 'discussion.second_opinion.start',
        actionArgs: { intent: 'ask', source, title: 'Opinion', question: 'Is this right?', reviewers: [reviewer],
            retry: { creationLocalId: 'create', quoteLocalId: 'quote', questionLocalId: 'question' },
            confirmedPreview: { source, sourceContentReady: true, sourceAudienceAccountIds: ['alice'], discussionAudienceAccountIds: ['alice'],
                missingDiscussionSourceAccountIds: [], discussionDisclosure: { ok: true }, canGrantSource: true, requesterAppStartsReviewers: true,
                publisher: { sessionId: 'source', answerPolicy: 'when_addressed', audienceAccountIds: ['alice'], disclosure: { ok: true } },
                reviewers: [{ ...reviewer, sourceAccess: 'read', runtimeAccountId: null, audienceAccountIds: ['alice'],
                    missingSourceAccountIds: [], canGrantSource: true, disclosure: { ok: true } }] } },
    });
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
