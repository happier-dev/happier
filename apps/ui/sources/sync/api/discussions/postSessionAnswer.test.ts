import { beforeEach, expect, it, vi } from 'vitest';
import { answerDiscussionThreadForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { createDiscussionClient } from './discussionActions';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
beforeEach(() => homes.reset());

/** Through the App's real Account capture and request path; only the Home's HTTP answers are written here. */
it('posts the answer of the person\'s own Session with their sign-in, under the Home\'s own name', async () => {
    const serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://answer.test', serverIdentityId: 'srv_answer', accountId: 'guest', currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'sharing.session', true);
    tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true);
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const home = answerDiscussionThreadForTests(homes, serverId, { accountId: 'guest', loseCreate: false, loseFirstRejoin: false });
    const client = createDiscussionClient({ scope: { serverId, accountId: 'guest' }, availability: 'available' });
    const text = (value: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text: value }] });
    expect(await client.create({ creationLocalId: 'new', messageLocalId: 'question', title: 'Review', content: text('Is this right?') }))
        .toMatchObject({ kind: 'succeeded' });
    const discussionId = home.stored()!.discussion.id;

    const sessionAnswer = { sessionId: 'reviewer', requestLocalId: 'asked', acceptedTurnId: 'turn' };
    expect(await client.post({ discussionId, localId: 'answer', content: text('Looks good.'), replyTarget: { kind: 'message', messageId: 'committed-root' }, sessionAnswer }))
        .toMatchObject({ kind: 'succeeded', value: { message: { content: text('Looks good.') } } });

    const posts = homes.requestsFor(`/v1/discussions/${discussionId}/messages`).filter(request => request.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.input).toMatchObject({ localId: 'answer', replyTarget: { kind: 'message', messageId: 'committed-root' },
        sessionAnswer: { ...sessionAnswer, serverId: 'srv_answer' } });
    expect(posts[0]?.token).toBeTruthy();
    // No private request is kept beside it.
    expect(homes.requests.filter(request => request.method === 'POST' && request.path.startsWith('/v1/artifacts'))).toEqual([]);
});
