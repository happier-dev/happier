import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/**
 * The Team role of one membership. Like the Home role this is a fixed,
 * scope-specific enum: holding a Home role never implies a Team role, and no
 * role authority is ever carried in a bearer token.
 */
export const TeamRoleV1Schema = lazyZodSchema(() => z.enum(['owner', 'admin', 'member', 'guest']));
export type TeamRoleV1 = z.infer<typeof TeamRoleV1Schema>;

/**
 * The one shared Team/Group membership-history vocabulary. `all_existing` means
 * every otherwise applicable existing grant; `from_membership` means only grants
 * strictly after the actual activation cutoff minted by the membership owner.
 */
export const SessionHistoryAccessV1Schema = lazyZodSchema(() => z.enum(['all_existing', 'from_membership']));
export type SessionHistoryAccessV1 = z.infer<typeof SessionHistoryAccessV1Schema>;
