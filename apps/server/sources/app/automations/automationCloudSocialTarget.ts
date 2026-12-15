import { AutomationCloudSocialAdditionalPostsSchema } from '@happier-dev/protocol/automations/automationApiV3';

/** Reopen the frozen occurrence binding. Previously admitted single-post rows have no additional targets. */
export function readCloudSocialScheduledPostIds(row: Readonly<{
    cloudScheduledPostId: string | null;
    cloudGrowthTarget: unknown;
}>): readonly [string, ...string[]] | null {
    const first = row.cloudScheduledPostId;
    if (!first) return null;
    if (row.cloudGrowthTarget === null) return [first];
    const additional = AutomationCloudSocialAdditionalPostsSchema.safeParse(row.cloudGrowthTarget);
    if (!additional.success) return null;
    const postIds = [first, ...additional.data.additionalScheduledPostIds] as const;
    return new Set(postIds).size === postIds.length ? postIds : null;
}
