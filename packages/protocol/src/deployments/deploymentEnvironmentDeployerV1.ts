import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { PrincipalRefV1Schema, type PrincipalRefV1 } from '../teams/principal.js';
import { EMPTY_ITEM_SHARE_AUDIENCE_V1, itemShareAudienceOfV1, narrowItemShareAudienceV1, type ItemShareAudienceV1 } from '../teams/itemShareRecordV1.js';

/** Who may act on an Environment: its managers, every deploying member, or the chosen principals.
 * Deployers and database editors share this one mode, its member predicate and its copy. */
const PEOPLE_MODES = ['managers', 'members', 'chosen'] as const;
export const DeploymentEnvironmentPeopleModeV1Schema = lazyZodSchema(() => z.enum(PEOPLE_MODES));
export type DeploymentEnvironmentPeopleModeV1 = z.infer<typeof DeploymentEnvironmentPeopleModeV1Schema>;
/** Database editing on an Environment: off (the default), or the same people choice as deployers. */
export const DeploymentEnvironmentDataEditorModeV1Schema = lazyZodSchema(() => z.enum(['off', ...PEOPLE_MODES]));
export type DeploymentEnvironmentDataEditorModeV1 = z.infer<typeof DeploymentEnvironmentDataEditorModeV1Schema>;

/** The D13 agent level a database owner chooses. The Environment stores it and the approval-scope admission
 * hands it to the approval applier as an Action-time target input. Owned here because the Environment record
 * stores it; `@happier-dev/database-protocol` re-exports it for every other database consumer. */
export const DatabaseAgentLevelV1Schema = lazyZodSchema(() => z.enum(['none', 'read', 'readWriteAsk', 'readWriteNoApproval']));
export type DatabaseAgentLevelV1 = z.infer<typeof DatabaseAgentLevelV1Schema>;
/** Machine-local (manual/worktree) database levels. The executing daemon hands the stored level to the approval
 * applier through `withMachineLocalDatabaseAgentLevelV1`, as an Environment's is, so all four D13 levels apply. */
export const DatabaseAgentAccessV1Schema = DatabaseAgentLevelV1Schema;
export type DatabaseAgentAccessV1 = z.infer<typeof DatabaseAgentAccessV1Schema>;

/** One stable identity per principal, shared by uniqueness, deltas and the admission matcher. */
export function deploymentEnvironmentPrincipalKeyV1(principal: PrincipalRefV1): string {
  return principal.kind === 'account' ? `account:${principal.accountId}`
    : principal.kind === 'team' ? `team:${principal.teamId}` : `group:${principal.teamId}:${principal.groupId}`;
}

/** The entry for an Environment's deployers in its owner's record of shared Artifacts, under a name no Artifact has. */
export const environmentDeployersShareIdV1 = (environmentId: string) => `environment-deployers:${environmentId}`;
/** Stands in that entry for whoever the Project is shared with, and is never read as a person's own id. */
export const PROJECT_MEMBERS_DEPLOY_V1 = 'project-members:deploy';

/** Whom a choice of deployers names. A mode without its list, or a list without its mode, only ever takes people away. */
export function chooseEnvironmentDeployersV1(before: ItemShareAudienceV1, choice: Readonly<{
  deployerMode?: DeploymentEnvironmentPeopleModeV1; deployerPrincipals?: readonly PrincipalRefV1[] }>): ItemShareAudienceV1 {
  const { deployerMode, deployerPrincipals } = choice;
  if (deployerMode === 'managers') return EMPTY_ITEM_SHARE_AUDIENCE_V1;
  if (deployerMode === 'members') return { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, accountIds: [PROJECT_MEMBERS_DEPLOY_V1] };
  const chosen = deployerPrincipals && itemShareAudienceOfV1(deployerPrincipals.filter(row => row.kind !== 'account' || row.accountId !== PROJECT_MEMBERS_DEPLOY_V1));
  if (deployerMode && chosen) return chosen;
  if (deployerMode) return { ...before, accountIds: before.accountIds.filter(id => id !== PROJECT_MEMBERS_DEPLOY_V1) };
  return !chosen || before.accountIds.includes(PROJECT_MEMBERS_DEPLOY_V1) ? before : narrowItemShareAudienceV1(before, chosen);
}

/** Exact chosen identities; membership and Source access are always resolved at admission. */
export const DeploymentEnvironmentPrincipalsV1Schema = lazyZodSchema(() => z.array(PrincipalRefV1Schema).check(
  z.refine(principals => new Set(principals.map(deploymentEnvironmentPrincipalKeyV1)).size === principals.length,
    { message: 'Chosen principals must be unique.' })));
