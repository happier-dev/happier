import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOCIAL_SCHEDULED_POST_ACTION_V1 } from '@happier-dev/protocol/growth/actionIdsSocialPostsV1';
import { holdSessionSignIn } from '@/api/client/sessionSignInToken';
import { requesterAccountEncryptionMode } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createCliCloudSocialPostAction } from './cloudSocialPosts';

type HomeRequest = Readonly<{ method: string; url: URL; authorization: string | undefined; body: unknown }>;

describe('CLI Cloud Social post Action host', () => {
  let server: Server;
  let home: string;
  let requests: HomeRequest[];
  let answer: (request: HomeRequest) => Readonly<{ status?: number; body: unknown }>;

  beforeEach(async () => {
    requests = [];
    answer = () => ({ status: 500, body: null });
    server = createServer((incoming, response) => {
      let text = '';
      incoming.on('data', chunk => { text += String(chunk); });
      incoming.on('end', () => {
        const request = { method: incoming.method ?? '', url: new URL(incoming.url ?? '/', 'http://home.test'),
          authorization: incoming.headers.authorization, body: text ? JSON.parse(text) as unknown : undefined };
        requests.push(request);
        const { status = 200, body } = answer(request);
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Home fixture did not listen');
    home = `http://127.0.0.1:${address.port}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const list = (authorization: string, openedPage = vi.fn()) => createCliCloudSocialPostAction({ home,
    admit: async () => null, resolveHeaders: async () => ({ Authorization: authorization }) })({
    actionId: SOCIAL_SCHEDULED_POST_ACTION_V1.list, input: JSON.parse('{"afterId":"post-1"}'),
    context: { cloudSocialPost: { openedPage } },
  });

  it('refuses to send the private post if requester authority is lost after admission', async () => {
    const execute = createCliCloudSocialPostAction({ home, admit: async () => null, resolveHeaders: async () => null });

    await expect(execute({ actionId: 'growth.social.post.create',
      input: { scheduledPostId: 'post-1', siteId: 'site-1', teamId: null, cloudDisclosureAccepted: true },
      context: { cloudSocialPost: { value: { id: 'post-1', siteId: 'site-1', parts: [{ text: 'private' }] } } },
    })).rejects.toMatchObject({ code: 'action_failed', details: { authorizationRefusalReason: 'authorization_headers_missing' } });
    expect(requests).toEqual([]);
  });

  it('uses the admitted requester HTTP projection for the private create body', async () => {
    const resolveHeaders = vi.fn(async (_context: unknown, _actionId: string, request: unknown) => {
      expect(request).toMatchObject({ method: 'POST', path: '/v1/growth/social/scheduled-posts' });
      return { Authorization: 'Bearer requester' };
    });
    answer = request => ({ status: 201, body: { value: (request.body as { value: unknown }).value, revision: 1 } });
    const value = { id: 'post-1', siteId: 'site-1', parts: [{ text: 'private' }] };
    const result = await createCliCloudSocialPostAction({ home, admit: async () => null, resolveHeaders })({
      actionId: 'growth.social.post.create',
      input: { scheduledPostId: 'post-1', siteId: 'site-1', teamId: null, cloudDisclosureAccepted: true },
      context: { cloudSocialPost: { value } },
    });
    expect(result).toEqual({ scheduledPostId: 'post-1', revision: 1 });
    expect(requests).toMatchObject([{ method: 'POST', authorization: 'Bearer requester',
      body: { value, serverReadableApproved: true } }]);
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('pages private Cloud posts using requester HTTP', async () => {
    const page = { rows: [{ value: { id: 'post-2', parts: [{ text: 'private draft' }] }, revision: 1 }], nextAfterId: 'post-2' };
    answer = () => ({ body: page });
    const openedPage = vi.fn();
    await expect(list('Bearer requester', openedPage)).resolves.toEqual({ count: 1, nextAfterId: 'post-2' });
    expect(openedPage).toHaveBeenCalledWith(page);
    expect(requests).toMatchObject([{ method: 'GET', authorization: 'Bearer requester' }]);
    expect(requests[0]!.url.searchParams.get('afterId')).toBe('post-1');
    expect(Number(requests[0]!.url.searchParams.get('take'))).toBeGreaterThan(0);
  });

  it.each([false, true])('opens the private Cloud post for its original requester (found=%s)', async found => {
    const row = { value: { id: 'post-2', parts: [{ text: 'private draft' }] }, revision: 1 };
    answer = () => found ? { body: row } : { status: 404, body: { error: 'scheduled_post_not_found' } };
    const opened = vi.fn();
    await expect(createCliCloudSocialPostAction({ home, admit: async () => null,
      resolveHeaders: async () => ({ Authorization: 'Bearer requester', [requesterAccountEncryptionMode]: 'plain' }) })({
      actionId: SOCIAL_SCHEDULED_POST_ACTION_V1.get,
      input: { scheduledPostId: row.value.id }, context: { cloudSocialPost: { opened } },
    })).resolves.toEqual(found ? { found: true, revision: row.revision } : { found: false });
    expect(opened).toHaveBeenCalledWith(found ? row : null);
    expect(requests).toMatchObject([{ method: 'GET', authorization: 'Bearer requester' }]);
  });

  it('works in a Session that outlived its launch token', async () => {
    const issue = (exp: number) => `e30.${Buffer.from(JSON.stringify({ sub: 'account-a', sid: 'sign-in-a', exp })).toString('base64url')}.signature`;
    const nowSeconds = Math.floor(Date.now() / 1_000);
    const launch = issue(nowSeconds - 60);
    const renewed = issue(nowSeconds + 3_600);
    answer = request => request.authorization === `Bearer ${renewed}` ? { body: { rows: [] } }
      : { status: 401, body: { error: 'unauthorized' } };
    const release = holdSessionSignIn({ token: launch, readServerUrl: () => home, resolveToken: async () => renewed });
    try {
      await expect(list(`Bearer ${launch}`)).resolves.toEqual({ count: 0 });
    } finally { release(); }
  });
});
