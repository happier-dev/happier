import { describe, expect, it, vi } from 'vitest';
import { createUiCloudSocialPostAction } from './cloudSocialPostActionDeps';

describe('UI Cloud Social post Action host', () => {
    it('sends an opted-in draft to the captured Home and exposes only its receipt', async () => {
        const request = vi.fn(async (_path: string, init?: RequestInit) => new Response(JSON.stringify({
            value: JSON.parse(String(init?.body)).value, revision: 1,
        }), { status: 201 }));
        const execute = createUiCloudSocialPostAction({ request } as never);
        const result = await execute({ actionId: 'growth.social.post.create',
            input: { scheduledPostId: 'post-1', siteId: 'site-1', teamId: null, cloudDisclosureAccepted: true },
            context: { cloudSocialPost: { value: { id: 'post-1', siteId: 'site-1', parts: [{ text: 'private' }] } } },
        } as never);
        expect(result).toEqual({ scheduledPostId: 'post-1', revision: 1 });
        expect(request).toHaveBeenCalledWith('/v1/growth/social/scheduled-posts', expect.objectContaining({ method: 'POST' }));
        expect(JSON.stringify(result)).not.toContain('private');
    });
});
