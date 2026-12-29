import { AutomationCloudSocialAdditionalPostsSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { readAdmittedSocialBrokerPress } from './automationRunPresetPlacement';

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

/** A manual Run with sibling ids still selects one post unless its press names the whole group. */
export function readCloudSocialRunTarget(run: Parameters<typeof readCloudSocialScheduledPostIds>[0] & Readonly<{
    causeKind: string | null;
    admittedPresetPlacement: unknown;
}>) {
    const postIds = readCloudSocialScheduledPostIds(run);
    if (!postIds) return null;
    const press = run.causeKind === 'manual' ? readAdmittedSocialBrokerPress(run.admittedPresetPlacement) : undefined;
    return {
        postIds: run.causeKind === 'manual' && press?.request.entries.length !== postIds.length
            ? [postIds[0]] as const : postIds,
        press,
    };
}
