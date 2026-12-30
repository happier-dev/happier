import { afterEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { questionSet, type QuestionSetMember } from './questionSet';
import { retainQuestionForm } from './useQuestionForm';

const execute = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    // Replace the Action transport, which loses the reply. The read that checks again stays real, down to the Home's response.
    createFrontDoorActionExecute: () => execute,
}));

let homes: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
afterEach(async () => {
    questionSet.close();
    standardCleanup();
    retireActiveServerAccountScopeLifetime();
    await homes?.dispose();
    homes = undefined;
});

it('makes an unconfirmed answer ready to send again when its Home still lists the question as open', async () => {
    const asked = { tool: 'AskUserQuestion', kind: 'user_action' as const, turnId: 'turn-1', createdAt: 1, arguments: { questions: [{ question: 'Where?' }] } };
    homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://check-again.test', accountId: 'alice' }],
        route: createSessionReadBatchHttpBoundary(async incoming => incoming.path === '/v2/sessions/s1'
            ? Response.json({ session: { ...createPlainSessionCurrentProjectionRecordFixture({ id: 's1' }), agentState: JSON.stringify({ requests: { where: asked } }) } })
            : undefined).handle });
    const { id: serverId, serverUrl } = homes.homes.a!;
    publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 0 });
    const bound = await resolveServerCredentialAccountScope(serverId);
    if (bound.kind !== 'bound') throw new Error('The Home must be signed in');
    captureServerCredentialAccountScopeLifetime(bound);

    const member: QuestionSetMember = { key: 'where', address: { serverId, sessionId: 's1' }, sessionTitle: 'Route', request: { id: 'where', ...asked } };
    questionSet.start([member]);
    const form = retainQuestionForm(bound.scope, 's1', member.request);
    form.update(state => ({ ...state, freeformAnswers: new Map([[0, 'Oslo']]) }));
    form.dispose();
    execute.mockResolvedValue({ ok: false, errorCode: 'outcome_unknown', error: 'The reply was lost' });
    await questionSet.send();
    expect(questionSet.readState().entries).toMatchObject([{ outcome: 'unconfirmed' }]);

    await questionSet.checkAgain('where');
    expect(questionSet.readState().entries).toMatchObject([{ outcome: null, ready: true, sending: false, words: ['Oslo'] }]);
});
