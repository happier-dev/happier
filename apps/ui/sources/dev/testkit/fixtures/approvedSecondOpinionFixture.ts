import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';

/** An own Agent's second opinion whose reviewer the approving App starts; approved, and ready to post again. */
export function createApprovedSecondOpinionFixture(): ApprovalRequestV2 {
    const source = { kind: 'session', message: { kind: 'session', session: { serverId: 'home', sessionId: 'source' }, messageId: 'answer' } } as const;
    const reviewer = { participantSlotId: 'seat', selection: { kind: 'model', launch: {
        executionTarget: { serverId: 'home', machineId: 'colleague' }, directory: { kind: 'path', path: '/review' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agents', localId: 'reviewer' } },
    } } } as const;
    return ApprovalRequestV2Schema.parse({
        v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 3, createdBy: { surface: 'agent', sessionId: 'source' },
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
}
