import { describe, expect, it } from 'vitest';
import { SocialScheduledPostActionInputSchemasV1, SocialScheduledPostActionOutputSchemasV1 } from './socialScheduledPostActionsV1.js';
import { getActionSpec } from '../actions/actionSpecs.js';
import { executeSocialScheduledPostActionV1 } from './socialScheduledPostClientV1.js';
import { createActionExecutor } from '../actions/actionExecutor.js';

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
