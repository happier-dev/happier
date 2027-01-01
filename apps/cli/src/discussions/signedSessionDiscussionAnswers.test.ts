import { beforeEach, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import type { DiscussionAgentPublisherPublicationInputV1 } from '@happier-dev/protocol/discussions/api';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createSignedSessionDiscussionAnswers } from './signedSessionDiscussionAnswers';

const http = vi.hoisted(() => ({
  defaults: {}, interceptors: { request: { use: vi.fn() } },
  getUri: (config?: { url?: string }) => config?.url ?? '',
  get: vi.fn(), post: vi.fn(), request: vi.fn(),
}));
vi.mock('axios', () => ({ default: http }));

const features = { status: 'ready' as const, features: FeaturesResponseSchema.parse({
  features: { sessions: { enabled: true, conversations: { enabled: true } }, sharing: { enabled: true, session: { enabled: true } } },
  capabilities: { serverIdentity: { serverIdentityId: 'srv_signed_reply' } },
}) };
const homeUrl = 'https://signed-reply.test';
const sessionId = 'c123456789012345678901234';
const addressing = { discussionId: 'discussion', messageId: 'question', throughSeq: 3, participantSessionId: sessionId };

/** The Home's own answer about the question. A Session that came without a sign-in can't read its answer policy itself. */
function homeSays(awaitsPersonReview: boolean) {
  http.get.mockResolvedValue({ status: 200, data: {
    v: 1, status: 'available', ...(awaitsPersonReview ? { awaitsPersonReview } : {}), progress: {
      v: 1, mode: 'return', disposition: 'return_pending', acceptedTurnId: 'turn', discussion: addressing,
      outcome: { kind: 'answer', result: { sessionId, messageId: 'final' } },
    },
  } });
}

function signedSession() {
  const post = vi.fn(async (_publication: DiscussionAgentPublisherPublicationInputV1) =>
    ({ v: 1, ok: false, error: 'discussion_post_denied' }) as const);
  const readAnswer = vi.fn(async () => 'The stand-in finished with plain text.');
  const answers = createSignedSessionDiscussionAnswers({
    own: { sessionId, accountId: 'guest', encryptionMode: 'e2ee',
      readDiscussionKey: async () => Buffer.alloc(32, 1).toString('base64') },
    deps: { credentials: { token: 'scoped-session-token', encryption: null },
      serverId: 'home', serverHttpBaseUrl: homeUrl, serverIdentityId: 'srv_signed_reply',
      resolveServerFeaturesSnapshot: () => features },
    readServerIdentityId: () => 'srv_signed_reply',
    readAnswer, post, signal: new AbortController().signal,
  });
  answers.observe({ localId: 'input', addressing });
  return { post, settle: () => runWithServerHttpBaseUrl(homeUrl, () => answers.settle()) };
}

beforeEach(() => { vi.clearAllMocks(); });

it('returns the answer of a reviewer that answers directly', async () => {
  homeSays(false);
  const { post, settle } = signedSession();
  await settle();
  expect(post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    discussionId: addressing.discussionId, terminalReturn: true,
    replyReturn: { serverId: 'srv_signed_reply', requestLocalId: 'input', acceptedTurnId: 'turn' },
  }));
});

it('leaves the answer of a reviewer set to drafts to its person, also after a change to direct answers', async () => {
  homeSays(true);
  const { post, settle } = signedSession();
  await settle();
  expect(post).not.toHaveBeenCalled();
  homeSays(false);
  await settle();
  expect(post).not.toHaveBeenCalled();
});
