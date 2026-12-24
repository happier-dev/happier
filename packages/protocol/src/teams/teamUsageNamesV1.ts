import { PrivateLabelReadV1Schema, PrivateLabelStoredV1Schema, type PrivateLabelBindingV1 } from '../crypto/privateLabelSchemaV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ScmHostingRepositoryIdentityV1Schema } from '../scm/hostingRepositoryIdentity.js';
import { z } from '../zodRuntimePolicy.js';
import { TeamRefInputV1Schema } from './team.js';
import { TeamUsageSharingV1Schema, type TeamUsageSharingLevelV1 } from './teamUsageSharingV1.js';

/**
 * The names behind shared Team usage. Numbers carry only Project keys and Session ids. The names are two lists,
 * written by the sharing member's own App as private labels for that member and the Team's owners and admins.
 */

/** The member's own lists: what is written, and which keys they must cover. */
export const TEAM_USAGE_NAMES_PATH_V1 = '/v1/teams/usage/sharing/names';
/** The lists of the members who share names, for the Team's owners and admins. */
export const TEAM_SHARED_USAGE_NAMES_PATH_V1 = '/v1/teams/usage/shared/names';

export type TeamUsageNameListV1 = 'projects' | 'sessions';

/** Which lists a choice covers. */
export const TEAM_USAGE_NAME_LISTS_V1: Readonly<Record<TeamUsageSharingLevelV1, readonly TeamUsageNameListV1[]>> = {
  none: [], totals: [], projects: ['projects'], sessions: ['projects', 'sessions'],
};

/** The immutable cipher binding of one list, shared by its writer and its readers. */
export function teamUsageNamesBindingV1(membershipId: string, list: TeamUsageNameListV1): PrivateLabelBindingV1 {
  return { entity: 'team_membership', field: list === 'projects' ? 'usageProjectNames' : 'usageSessionTitles', id: membershipId };
}

const KeySchema = z.string().check(z.minLength(1));

/**
 * What the Projects list says, by the Project key of the usage. A key that is missing was not known when the list was
 * written; a null name is a Project the member's App has no name for.
 */
export const TeamUsageProjectNamesV1Schema = lazyZodSchema(() => z.record(KeySchema, z.object({
  name: z.nullable(z.string()),
  /** The Project this key belongs to now, so older keys of one Project add up. */
  anchor: KeySchema,
  /** Lets a reader see that two members work in the same repository. */
  repository: z.optional(ScmHostingRepositoryIdentityV1Schema),
})));
export type TeamUsageProjectNamesV1 = z.infer<typeof TeamUsageProjectNamesV1Schema>;

/** What the Sessions list says, by Session id. `version` is the Session metadata the title was read from. */
export const TeamUsageSessionTitlesV1Schema = lazyZodSchema(() => z.record(KeySchema, z.object({
  title: z.nullable(z.string()),
  version: z.number().check(z.int(), z.minimum(0)),
})));
export type TeamUsageSessionTitlesV1 = z.infer<typeof TeamUsageSessionTitlesV1Schema>;

/** The member's own lists. `sessions` is there exactly when the choice covers Session titles. */
export const TeamUsageNamesV1Schema = lazyZodSchema(() => z.object({
  membershipId: KeySchema,
  sharing: TeamUsageSharingV1Schema,
  projects: z.optional(z.object({ label: z.nullable(PrivateLabelReadV1Schema), keys: z.array(KeySchema) })),
  sessions: z.optional(z.object({
    label: z.nullable(PrivateLabelReadV1Schema),
    versions: z.record(KeySchema, z.number().check(z.int(), z.minimum(0))),
  })),
}));
export type TeamUsageNamesV1 = z.infer<typeof TeamUsageNamesV1Schema>;

/**
 * Always complete lists for the choice they were written under: the Home refuses them once the choice is another one,
 * so a late write can't bring withdrawn names back.
 */
export const TeamUsageNamesWriteV1Schema = lazyZodSchema(() => z.strictObject({
  ...TeamRefInputV1Schema.shape,
  sharing: TeamUsageSharingV1Schema,
  projects: PrivateLabelStoredV1Schema,
  sessions: z.optional(PrivateLabelStoredV1Schema),
}));
export type TeamUsageNamesWriteV1 = z.infer<typeof TeamUsageNamesWriteV1Schema>;

export const TeamSharedUsageNamesV1Schema = lazyZodSchema(() => z.object({
  members: z.array(z.object({
    accountId: KeySchema,
    membershipId: KeySchema,
    /** Null until the member's App has written it. */
    projects: z.nullable(PrivateLabelReadV1Schema),
    /** Only when one member was asked for, and only when they share Session titles. */
    sessions: z.optional(z.nullable(PrivateLabelReadV1Schema)),
  })),
}));
export type TeamSharedUsageNamesV1 = z.infer<typeof TeamSharedUsageNamesV1Schema>;
