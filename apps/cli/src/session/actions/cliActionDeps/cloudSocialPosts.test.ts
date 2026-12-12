import { describe, expect, it, vi } from 'vitest';
import { SOCIAL_SCHEDULED_POST_ACTION_V1 } from '@happier-dev/protocol/growth/actionIdsSocialPostsV1';
import { requesterAccountEncryptionMode } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createCliCloudSocialPostAction } from './cloudSocialPosts';

describe('CLI Cloud Social post Action host', () => {
  it('refuses to send the private post if requester authority is lost after admission', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 401 }));
    const execute = createCliCloudSocialPostAction({ home: 'https://home.example',
      admit: async () => null, resolveHeaders: async () => null, fetchImpl });

    await expect(execute({ actionId: 'growth.social.post.create',
      input: { scheduledPostId: 'post-1', siteId: 'site-1', teamId: null, cloudDisclosureAccepted: true },
      context: { cloudSocialPost: { value: { id: 'post-1', siteId: 'site-1', parts: [{ text: 'private' }] } } },
    })).rejects.toMatchObject({ code: 'action_failed', details: { authorizationRefusalReason: 'authorization_headers_missing' } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('uses the admitted requester HTTP projection for the private create body', async () => {
    const resolveHeaders = vi.fn(async (_context: unknown, _actionId: string, request: unknown) => {
      expect(request).toMatchObject({ method: 'POST', path: '/v1/growth/social/scheduled-posts' });
      return { Authorization: 'Bearer requester' };
    });
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer requester' });
      return new Response(JSON.stringify({ value: JSON.parse(String(init?.body)).value, revision: 1 }), { status: 201 });
    });
    const execute = createCliCloudSocialPostAction({ home: 'https://home.example',
      admit: async () => null, resolveHeaders, fetchImpl });
    const result = await execute({ actionId: 'growth.social.post.create',
      input: { scheduledPostId: 'post-1', siteId: 'site-1', teamId: null, cloudDisclosureAccepted: true },
      context: { cloudSocialPost: { value: { id: 'post-1', siteId: 'site-1', parts: [{ text: 'private' }] } } },
    } as never);
    expect(result).toEqual({ scheduledPostId: 'post-1', revision: 1 });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it.each([false, true])('pages Cloud posts using requester HTTP with a private callback present=%s', async withCallback => {
    const page = { rows: [{ value: { id: 'post-2', parts: [{ text: 'private draft' }] }, revision: 1 }], nextAfterId: 'post-2' };
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const request = new Request(url, init);
      expect(request.method).toBe('GET');
      expect(request.headers.get('authorization')).toBe('Bearer requester');
      expect(new URL(url).searchParams.get('afterId')).toBe('post-1');
      expect(Number(new URL(url).searchParams.get('take'))).toBeGreaterThan(0);
      return Response.json(page);
    });
    const execute = createCliCloudSocialPostAction({ home: 'https://home.example',
      admit: async () => null, resolveHeaders: async () => ({ Authorization: 'Bearer requester' }), fetchImpl });
    const openedPage = vi.fn();
    const result = await execute({ actionId: SOCIAL_SCHEDULED_POST_ACTION_V1.list,
      input: JSON.parse('{"afterId":"post-1"}'),
      context: withCallback ? { cloudSocialPost: { openedPage } } : {},
    });
    expect(result).toEqual({ count: 1, nextAfterId: 'post-2' });
    if (withCallback) expect(openedPage).toHaveBeenCalledWith(page);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each([
    { withCallback: false, found: false },
    { withCallback: false, found: true },
    { withCallback: true, found: false },
    { withCallback: true, found: true },
  ])('reads Cloud post metadata with the original requester (callback=$withCallback, found=$found)', async ({ withCallback, found }) => {
    const row = { value: { id: 'post-2', parts: [{ text: 'private draft' }] }, revision: 1 };
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const request = new Request(url, init);
      expect(request.method).toBe('GET');
      expect(request.headers.get('authorization')).toBe('Bearer requester');
      return found ? Response.json(row) : Response.json({ error: 'scheduled_post_not_found' }, { status: 404 });
    });
    const execute = createCliCloudSocialPostAction({ home: 'https://home.example',
      admit: async () => null,
      resolveHeaders: async () => ({ Authorization: 'Bearer requester', [requesterAccountEncryptionMode]: 'plain' }),
      fetchImpl });

    const opened = vi.fn();
    await expect(execute({ actionId: SOCIAL_SCHEDULED_POST_ACTION_V1.get,
      input: { scheduledPostId: row.value.id }, context: withCallback ? { cloudSocialPost: { opened } } : {},
    })).resolves.toEqual(found ? { found: true, revision: row.revision } : { found: false });
    if (withCallback) expect(opened).toHaveBeenCalledWith(found ? row : null);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
