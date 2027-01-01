import { expect, it } from 'vitest';
import { DiscussionSettingsNegotiatedResponseV1Schema, DiscussionSettingsSetRequestV1Schema } from './settings.js';

it('reads newer Home settings without relaxing settings writes', () => {
  const page = { discussionId: 'discussion-a', settings: {} };
  const settings = { future: true };
  expect(DiscussionSettingsNegotiatedResponseV1Schema.parse({ ...page, settings, future: true })).toEqual(page);
  expect(DiscussionSettingsSetRequestV1Schema.safeParse({ settings }).success).toBe(false);
});
