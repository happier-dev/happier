import { describe, expect, it, vi } from 'vitest';
import { createCliCloudSocialPostAction } from './cloudSocialPosts';

describe('CLI Cloud Social post Action host', () => {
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
});
