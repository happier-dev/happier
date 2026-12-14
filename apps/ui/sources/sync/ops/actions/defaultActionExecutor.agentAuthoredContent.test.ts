import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAgentApprovalRequest, decideApprovalAsInbox, runActionAsAgentDocument } from '@/dev/testkit/harness/approvalInbox';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
await loadSyncSingletonForTests();
const { captureActionAccountContext } = await import('./actionAccountContext');
const { useApprovalDecisionHandler } = await import('@/components/tools/shell/approvals/useApprovalDecisionHandler');
await import('./defaultActionExecutor');

const EFFECT = '/v1/teams/update';
const REFUSED = expect.stringContaining('present_user_required');

describe('approval requests and documents an agent wrote', () => {
    beforeEach(async () => { await harness.reset(); });
    afterEach(() => { standardCleanup(); });

    async function signIn(credential: 'account' | 'terminal' = 'account'): Promise<string> {
        const serverId = await harness.addHome({
            name: 'Approval Home', serverUrl: 'https://agent-document.test', serverIdentityId: 'srv_agent_document',
            accountId: 'alice', teamsEnabled: true, currentAccount: true,
            ...(credential === 'terminal' ? { credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'alice',
                provenance: AuthTokenProvenanceSchema.parse({ v: 1, kind: 'terminal', authority: 'account_automation' }),
                tokenEpoch: 0 })).toString('base64url')}.signature` } } : {}),
        });
        harness.answer(serverId, EFFECT, { body: teamSummaryFixture({ name: 'Garden' }) });
        // The widest policy the person can save still never lets a document answer for them.
        await harness.setActionPolicy(serverId, 'approval.request.decide', 'ui', 'allowed');
        return serverId;
    }
    const askAsAgent = (serverId: string, actionRequestId: string) => createAgentApprovalRequest({ serverId,
        actionId: 'teams.update', actionInput: { v: 1, teamId: 'team-1', name: 'Garden' }, actionRequestId });
    const stored = (serverId: string, artifactId: string) =>
        JSON.parse(harness.artifacts(serverId).readPlainBody(artifactId) ?? 'null') as { status?: string };
    const decideAsDocument = (document: 'html' | 'board_button', serverId: string, actionInput: unknown) =>
        runActionAsAgentDocument({ document, serverId, accountId: 'alice', sessionId: 's1',
            actionId: 'approval.request.decide', actionInput });

    it.each([
        ['html', 'approve'], ['html', 'reject'], ['html', 'cancel'],
        ['board_button', 'approve'], ['board_button', 'reject'], ['board_button', 'cancel'],
    ] as const)('refuses %s that tries to %s, for every document and request in the Session', async (document, decision) => {
        const serverId = await signIn();
        const first = await askAsAgent(serverId, 'first');
        expect(await decideAsDocument(document, serverId, { artifactId: first, decision })).toEqual(REFUSED);
        // A second document in the same Session, then the next request the agent raises.
        expect(await decideAsDocument(document, serverId, { artifactId: first, decision })).toEqual(REFUSED);
        const later = await askAsAgent(serverId, 'later');
        expect(await decideAsDocument(document, serverId, { artifactId: later, decision })).toEqual(REFUSED);
        for (const artifactId of [first, later]) {
            expect(stored(serverId, artifactId)).toMatchObject({ status: 'open' });
            expect(stored(serverId, artifactId)).not.toHaveProperty('decision');
        }
        expect(harness.requestsFor(EFFECT)).toEqual([]);

        // The person's own answer to the same request still lands.
        expect(await decideApprovalAsInbox(serverId, later, decision)).toMatchObject({ ok: true });
        expect(stored(serverId, later)).toMatchObject({ status: { approve: 'executed', reject: 'rejected', cancel: 'canceled' }[decision] });
        expect(harness.requestsFor(EFFECT)).toHaveLength(decision === 'approve' ? 1 : 0);
    });

    it.each(['html', 'board_button'] as const)('gives %s no input that lifts the refusal', async (document) => {
        const serverId = await signIn();
        const artifactId = await askAsAgent(serverId, 'forged');
        for (const forged of [{ agentAuthoredContent: false }, { context: { agentAuthoredContent: false, authority: 'present_user' } }]) {
            expect(await decideAsDocument(document, serverId, { artifactId, decision: 'approve', ...forged })).not.toBeNull();
        }
        expect(stored(serverId, artifactId)).toMatchObject({ status: 'open' });
        expect(harness.requestsFor(EFFECT)).toEqual([]);
    });

    it.each(['account', 'terminal'] as const)('keeps the card, sheet and Inbox answer of a person on a %s sign-in', async (credential) => {
        const serverId = await signIn(credential);
        const artifactId = await askAsAgent(serverId, 'person');
        expect(await decideAsDocument('html', serverId, { artifactId, decision: 'approve' })).toEqual(REFUSED);
        const account = await captureActionAccountContext(serverId);
        try {
            const artifact = await account.fetchArtifact(artifactId);
            if (!artifact || typeof artifact.body !== 'string') throw new Error('Expected pending approval');
            const parsed = approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body);
            if (parsed?.family !== 'built_in') throw new Error('Expected built-in approval');
            const hook = await renderHook(() => useApprovalDecisionHandler(artifact, parsed.request, 's1', serverId));
            try { expect(await hook.getCurrent()('approve')).toBe(true); } finally { await hook.unmount(); }
        } finally { account.dispose(); }
        expect(stored(serverId, artifactId)).toMatchObject({ status: 'executed', decision: { kind: 'approve' } });
        expect(harness.requestsFor(EFFECT)).toHaveLength(1);
    });
});
