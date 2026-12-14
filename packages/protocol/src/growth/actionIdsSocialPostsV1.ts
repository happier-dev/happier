export const SOCIAL_SCHEDULED_POST_ACTION_V1 = {
  create: 'growth.social.post.create',
  get: 'growth.social.post.get',
  list: 'growth.social.post.list',
  put: 'growth.social.post.put',
  delete: 'growth.social.post.delete',
} as const;
export const SOCIAL_SCHEDULED_POST_ACTION_IDS_V1 = Object.values(SOCIAL_SCHEDULED_POST_ACTION_V1);
export const SOCIAL_SCHEDULED_POST_METADATA_ACTION_IDS_V1 = [
  SOCIAL_SCHEDULED_POST_ACTION_V1.list, SOCIAL_SCHEDULED_POST_ACTION_V1.get,
] as const;

export type SocialScheduledPostActionIdV1 = typeof SOCIAL_SCHEDULED_POST_ACTION_IDS_V1[number];

export function isSocialScheduledPostActionIdV1(actionId: string): actionId is SocialScheduledPostActionIdV1 {
  return SOCIAL_SCHEDULED_POST_ACTION_IDS_V1.some(id => id === actionId);
}
