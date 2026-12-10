import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { GITHUB_STAR_ACTION_ID_V1, GITHUB_STAR_STATUS_ACTION_ID_V1 } from '../actions/actionIds.js';
export { GITHUB_STAR_ACTION_ID_V1, GITHUB_STAR_STATUS_ACTION_ID_V1 } from '../actions/actionIds.js';
export const GITHUB_STAR_PLUGIN_ID_V1 = 'happier.scm.forge.github';
export const GITHUB_STAR_CONTRIBUTION_IDS_V1 = {
  [GITHUB_STAR_STATUS_ACTION_ID_V1]: 'github/stars/status',
  [GITHUB_STAR_ACTION_ID_V1]: 'github/stars/star',
} as const;

export function readGithubStarRootActionV1(pluginId: string, localId: string) {
  if (pluginId !== GITHUB_STAR_PLUGIN_ID_V1) return undefined;
  if (localId === GITHUB_STAR_CONTRIBUTION_IDS_V1[GITHUB_STAR_STATUS_ACTION_ID_V1]) return GITHUB_STAR_STATUS_ACTION_ID_V1;
  if (localId === GITHUB_STAR_CONTRIBUTION_IDS_V1[GITHUB_STAR_ACTION_ID_V1]) return GITHUB_STAR_ACTION_ID_V1;
  return undefined;
}

const settledStarStatus = z.strictObject({ status: z.enum(['starred', 'web', 'unknown']) });
const boundAccount = { login: z.string().check(z.regex(/^[a-zA-Z0-9-]{1,39}$/u)), source: z.enum(['gh', 'github']) };
/** The Machine's GitHub account is no longer the one the card named; nothing was starred. */
const accountChanged = z.strictObject({ status: z.literal('account_changed'), ...boundAccount });
export const GithubStarResultV1Schema = lazyZodSchema(() => z.union([settledStarStatus, accountChanged]));
export const GithubStarStatusResultV1Schema = lazyZodSchema(() => z.union([
  settledStarStatus,
  z.strictObject({ status: z.literal('unstarred'), ...boundAccount }),
]));
export type GithubStarResultV1 = z.infer<typeof GithubStarResultV1Schema>;
export type GithubStarStatusResultV1 = z.infer<typeof GithubStarStatusResultV1Schema>;

export const GithubStarResultProtocolSchema = projectZodProtocolSchema(GithubStarResultV1Schema);
export const GithubStarStatusResultProtocolSchema = projectZodProtocolSchema(GithubStarStatusResultV1Schema);
