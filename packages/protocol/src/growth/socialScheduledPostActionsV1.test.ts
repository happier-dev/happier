import { describe, expect, it } from 'vitest';
import { SocialScheduledPostActionInputSchemasV1, SocialScheduledPostActionOutputSchemasV1 } from './socialScheduledPostActionsV1.js';
import { getActionSpec } from '../actions/actionSpecs.js';
import { bindHomeDomainActionHttpRequestV1 } from '../actions/homeDomainActionFamily.js';
import { executeSocialScheduledPostActionV1 } from './socialScheduledPostClientV1.js';
import { createActionExecutor } from '../actions/actionExecutor.js';
import { SOCIAL_SCHEDULED_POST_ACTION_V1 } from './actionIdsSocialPostsV1.js';

describe('Cloud Social post Action wire', () => {
  it('keeps post content out of Action JSON and requires explicit create disclosure', () => {
    expect(getActionSpec('growth.social.post.create').executionPlacement).toBe('account');
    expect(SocialScheduledPostActionInputSchemasV1['growth.social.post.create'].safeParse({
      scheduledPostId: 'post-1', siteId: 'site-1', teamId: null,
    }).success).toBe(false);
    expect(SocialScheduledPostActionInputSchemasV1['growth.social.post.create'].safeParse({
      scheduledPostId: 'post-1', siteId: 'site-1', teamId: null, cloudDisclosureAccepted: true, parts: [{ text: 'secret' }],
    }).success).toBe(false);
    expect(SocialScheduledPostActionInputSchemasV1['growth.social.post.create'].parse({
      scheduledPostId: 'post-1', siteId: 'site-1', teamId: null, cloudDisclosureAccepted: true,
    })).toMatchObject({ scheduledPostId: 'post-1' });
    expect(SocialScheduledPostActionInputSchemasV1['growth.social.post.put'].safeParse({
      scheduledPostId: 'post-1', expectedRevision: 1, parts: [{ text: 'secret' }],
    }).success).toBe(false);
    expect(SocialScheduledPostActionOutputSchemasV1['growth.social.post.get'].safeParse({
      found: true, revision: 1, value: { parts: [{ text: 'secret' }] },
    }).success).toBe(false);
  });

  it('sends an opted-in post privately and returns metadata without its content', async () => {
    const requests: unknown[] = [];
    const result = await executeSocialScheduledPostActionV1({
      actionId: 'growth.social.post.create',
      input: { scheduledPostId: 'post-1', siteId: 'site-1', teamId: null, cloudDisclosureAccepted: true },
      transfer: { value: { id: 'post-1', siteId: 'site-1', parts: [{ text: 'private draft' }] } },
      request: async request => {
        requests.push(request);
        return { status: 201, body: { value: request.body && 'value' in request.body ? request.body.value : null, revision: 1 } };
      },
    });
    expect(result).toEqual({ scheduledPostId: 'post-1', revision: 1 });
    expect(JSON.stringify(result)).not.toContain('private draft');
    expect(requests).toEqual([expect.objectContaining({ method: 'POST', body: expect.objectContaining({ serverReadableApproved: true }) })]);
  });

  it('returns a private read only through the in-process callback', async () => {
    let opened: unknown;
    const result = await executeSocialScheduledPostActionV1({
      actionId: 'growth.social.post.get', input: { scheduledPostId: 'post-1' },
      transfer: { opened: row => { opened = row; } },
      request: async () => ({ status: 200, body: { value: { id: 'post-1', parts: [{ text: 'private draft' }] }, revision: 2 } }),
    });
    expect(result).toEqual({ found: true, revision: 2 });
    expect(opened).toMatchObject({ value: { id: 'post-1' }, revision: 2 });
    expect(JSON.stringify(result)).not.toContain('private draft');
  });

  it('settles a conditional delete with metadata only', async () => {
    const result = await executeSocialScheduledPostActionV1({
      actionId: 'growth.social.post.delete',
      input: { scheduledPostId: 'post-1', expectedRevision: 2 },
      request: async request => {
        expect(request).toMatchObject({ method: 'DELETE', body: { expectedRevision: 2 } });
        return { status: 200, body: { ok: true } };
      },
    });
    expect(result).toEqual({ ok: true });
  });

  it('carries the authentication refusal without opening the private Social collection', async () => {
    const body = { error: 'invalid_token', authorizationRefusal: 'verification_purpose' };
    const openedPage = () => { throw new Error('Denied read must deliver no data'); };
    const executor = createActionExecutor({ cloudSocialPostAction: async args => executeSocialScheduledPostActionV1({
      actionId: args.actionId,
      input: args.input,
      transfer: args.context.cloudSocialPost,
      request: async () => ({ status: 401, body }),
    }) });
    await expect(executor.execute(SOCIAL_SCHEDULED_POST_ACTION_V1.list, {}, { surface: 'ui', cloudSocialPost: { openedPage } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_token', details: body });
  });

  it('dispatches signed Social metadata through the registered Home executor without private transfer', async () => {
    const requests: Array<{ method: string; path: string }> = [];
    const executor = createActionExecutor({ homeDomainAction: async ({ actionId, input }) => {
      requests.push(bindHomeDomainActionHttpRequestV1(actionId, input));
      return actionId === SOCIAL_SCHEDULED_POST_ACTION_V1.list ? { count: 2, nextAfterId: 'post-2' }
        : { found: true, revision: 3 };
    } });
    const context = { surface: 'cli' } as const;
    await expect(executor.execute(SOCIAL_SCHEDULED_POST_ACTION_V1.list, { take: 2 }, context))
      .resolves.toMatchObject({ ok: true, result: { count: 2, nextAfterId: 'post-2' } });
    await expect(executor.execute(SOCIAL_SCHEDULED_POST_ACTION_V1.get, { scheduledPostId: 'post-1' }, context))
      .resolves.toMatchObject({ ok: true, result: { found: true, revision: 3 } });
    expect(requests).toEqual([
      expect.objectContaining({ method: 'GET', path: '/v1/growth/social/scheduled-post-metadata?take=2' }),
      expect.objectContaining({ method: 'GET', path: '/v1/growth/social/scheduled-post-metadata/post-1' }),
    ]);
  });

  it('routes the metadata-only Action through the admitted host port', async () => {
    const executor = createActionExecutor({ cloudSocialPostAction: async args => {
      expect(args.input).toEqual({ scheduledPostId: 'post-1' });
      args.context.cloudSocialPost?.opened?.({ value: { id: 'post-1', parts: [{ text: 'private' }] }, revision: 1 });
      return { found: true, revision: 1 };
    } });
    let opened: unknown;
    const result = await executor.execute('growth.social.post.get', { scheduledPostId: 'post-1' }, {
      surface: 'ui', cloudSocialPost: { opened: row => { opened = row; } },
    });
    expect(result).toMatchObject({ ok: true, result: { found: true, revision: 1 } });
    expect(opened).toMatchObject({ value: { id: 'post-1' } });
    expect(JSON.stringify(result)).not.toContain('private');
  });
});
