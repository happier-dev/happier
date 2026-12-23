import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, type HomeDomainAnswer } from '@/dev/testkit/harness/homeGovernanceHarness';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

// Recipient-envelope APIs are network boundaries and are not used by Friends.
vi.mock('@/sync/api/session/sessionDataKeyEnvelopesApi', () => {
    const unused = () => { throw new Error('Friends reached recipient-envelope API'); };
    return { createSessionDataKeyEnvelopeClient: unused, readSessionDataKeyEnvelopeCollectionPage: unused,
        prepareSessionDataKeyEnvelopesForScope: unused, prepareSessionDataKeyEnvelopesDetached: unused };
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { presentApprovalFailureOutcome } = await import('@/components/tools/shell/approvals/approvalFailureOutcome');
const { resolveApprovalDisplayStatus } = await import('@/components/approvals/approvalStatusLabel');
const { t } = await import('@/text');

async function approveOnHome(actionId: string, input: unknown, path: string, answer: HomeDomainAnswer) {
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://friends-home.test',
        serverIdentityId: 'friends-home', accountId: 'alice' });
    harness.answer(serverId, path, answer);
    const executor = createDefaultActionExecutor();
    const asked = await executor.execute(actionId as 'friends.add', input, { surface: 'agent', authority: 'account_automation',
        serverId: resolveServerProfileScopeIdForIdentifier(serverId), expectedAccountId: 'alice', actionRequestId: 'request-1' });
    if (!asked.ok) throw new Error(JSON.stringify(asked));
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.result);
    await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
        surface: 'ui', serverId, expectedAccountId: 'alice' });
    expect(harness.requestsFor(path)).toHaveLength(1);
    const request = StoredApprovalRequestSchema.parse(JSON.parse(harness.artifacts(serverId).readPlainBody(artifactId) ?? 'null'));
    const failure = readApprovalExecutionFailure(request);
    if (!failure) throw new Error(JSON.stringify(request));
    return { request, status: resolveApprovalDisplayStatus(request), outcome: presentApprovalFailureOutcome(request, failure) };
}

describe('an approved Action the Home refuses', () => {
    beforeEach(async () => { await harness.reset(); setRuntimeFetch(harness.request); });
    afterEach(() => { resetRuntimeFetch(); standardCleanup(); });

    it.each([
        { body: { error: 'username-required' }, reason: 'friends.bothNeedUsername' },
        { body: { error: 'provider-required', provider: 'github' }, reason: 'friends.bothMustHaveGithub' },
    ] as const)('settles $body.error as not run and says what to do', async ({ body, reason }) => {
        const { request, status, outcome } = await approveOnHome('friends.add', { uid: 'bob' }, '/v1/friends/add', { status: 400, body });
        expect(request).toMatchObject({ status: 'failed', execution: { ok: false, errorCode: body.error, effectAttempted: false } });
        expect(status).toBe('not_run');
        expect(outcome.reason).toBe(t(reason));
    });

    // The same path for a refusal of another Action, and for a conflict, which proves no such thing.
    it.each([
        { actionId: 'friends.remove', input: { uid: 'bob' }, path: '/v1/friends/remove', status: 404, body: { error: 'User not found' }, shown: 'not_run' },
        { actionId: 'session.delete', input: { sessionId: 'session-1' }, path: '/v1/sessions/session-1', status: 409, body: { error: 'Session is active' }, shown: 'failed' },
    ] as const)('settles $actionId as $shown', async ({ actionId, input, path, status, body, shown }) => {
        const settled = await approveOnHome(actionId, input, path, { status, body });
        expect(settled.request.status).toBe('failed');
        expect(settled.status).toBe(shown);
        expect(settled.outcome.reason).toBeTruthy();
    });

    it('keeps a lost answer unknown', async () => {
        const { request, status } = await approveOnHome('friends.add', { uid: 'bob' }, '/v1/friends/add', { dispatchThenFail: true });
        expect(request.status).toBe('outcome_unknown');
        expect(status).toBe('outcome_unknown');
    });
});
