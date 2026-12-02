import { z } from 'zod/mini';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentApprovalReviewV1Schema } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import {
  DeploymentPlatformSourceIntentV1Schema,
  DeploymentSourceMethodV1Schema,
  type DeploymentSourceMethodV1,
} from '@happier-dev/protocol/deployments/storedAppInputV1';
import { DeploymentTargetRoleCommonInputV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { readApprovalIncludedSteps } from '@/components/approvals/ApprovalIncludedSteps';

/** What Setup put on screen before its press: the Environment and link that press made, and the facts it named. */
export type DeploySetupFacts = Readonly<{
  environmentId: string;
  targetLinkId: string;
  /** The Machine Setup named (Uploads from / Reaches … from, or the Machine card). */
  machineId: string;
  /** The delivery Setup chose for a platform, when it has one. */
  sourceMethod: DeploymentSourceMethodV1 | undefined;
  /** The branch Setup named ("then deploys main"); null for a definition that carries its own. */
  ref: string | null;
  /** The full provider notice rendered in Details before this press. */
  renderedProviderNotice?: string;
}>;

/**
 * A platform host's carried deploy review (`contributedDeploymentTargetForHost` prepare): the source it deploys, the
 * delivery, the linked provider identities and the controller. Strict, so a host that starts carrying another fact
 * is read as new and asks again instead of being answered unseen.
 */
const PlatformDeployReviewSchema = z.strictObject({
  summary: z.optional(z.string()),
  sourceIntent: DeploymentPlatformSourceIntentV1Schema,
  sourceMethod: z.optional(DeploymentSourceMethodV1Schema),
  platform: z.extend(
    z.pick(DeploymentTargetRoleCommonInputV1Schema, {
      credentialPrincipal: true,
      providerIdentity: true,
      providerEnvironment: true,
      repositoryAccess: true,
      preparedNative: true,
    }),
    { targetLinkRevision: z.number() },
  ),
  controllerMachineId: z.string(),
});

/**
 * The deploy approval preview the executor wraps (`approvalPreparation.ts`, deployment branch). Any other key is a fact
 * this reader cannot say was on Setup, so the review asks.
 */
const DEPLOY_PREVIEW_KEYS: ReadonlySet<string> = new Set(['actionId', 'actionArgs', 'summary', 'deploymentReview',
  'deploymentRolloutSemanticInput', 'hostReviewedChildren', 'teamCredentialSources']);

/**
 * Deploy an app (R6 D4, ORCH-TOP ruling 12-02): Setup is the review, so the deploy its press dispatches after Create is
 * answered by that same press when everything its carried review names was on Setup: the Environment and link the
 * press just made, the Machine Setup named, its delivery and branch, and steps that run only on that Machine. A fact
 * Setup never showed (a Compose inspection's services and risks, a new provider notice, a production branch it kept,
 * missing Git access, a step on another Machine) is new, and the review asks inline. The Deploy's credential
 * (`platform.credentialPrincipal`) is the connected account Setup's Account field showed, because the link this press
 * made was built from that choice. Only the after-Create Deploy uses this rule; any other Deploy asks.
 */
export function setupShowedDeployReview(
  request: Readonly<{ actionId: string; input: unknown; preview: unknown }>,
  shown: DeploySetupFacts,
): boolean {
  return readDeployReviewNews(request, shown) === null;
}

/**
 * What the carried review names that Setup did not show, by the same rule as {@link setupShowedDeployReview}: null when
 * Setup showed everything, the provider notice when that is the new fact, and `other` for any other new fact. The inline
 * ask says it in one line (R7 #2); the decision to ask is this rule's alone.
 */
export type DeployReviewNews = Readonly<{ kind: 'providerNotice'; notice: string }> | Readonly<{ kind: 'other' }>;

const OTHER_NEWS: DeployReviewNews = { kind: 'other' };

export function readDeployReviewNews(
  request: Readonly<{ actionId: string; input: unknown; preview: unknown }>,
  shown: DeploySetupFacts,
): DeployReviewNews | null {
  if (request.actionId !== DEPLOYMENT_DEPLOY_ACTION_ID_V1) return OTHER_NEWS;
  const input = readRecord(request.input);
  if (
    input.environmentId !== shown.environmentId ||
    input.targetLinkId !== shown.targetLinkId
  )
    return OTHER_NEWS;
  const preview = readRecord(request.preview);
  if (Object.keys(preview).some(key => !DEPLOY_PREVIEW_KEYS.has(key))) return OTHER_NEWS;
  if (
    Array.isArray(preview.teamCredentialSources) &&
    preview.teamCredentialSources.length > 0
  )
    return OTHER_NEWS;
  const steps = readApprovalIncludedSteps(request.preview);
  if (preview.hostReviewedChildren !== undefined && steps.length === 0)
    return OTHER_NEWS;
  if (
    steps.some(
      (step) =>
        step.machineIds !== null &&
        step.machineIds.some((id) => id !== shown.machineId),
    )
  )
    return OTHER_NEWS;
  if (preview.deploymentReview === undefined) return null;
  // A Machine's own review (services, risks, storage, ports) comes from inspecting what Create made: always new.
  if (
    DeploymentApprovalReviewV1Schema.safeParse(preview.deploymentReview).success
  )
    return OTHER_NEWS;
  const platform = PlatformDeployReviewSchema.safeParse(
    preview.deploymentReview,
  );
  if (!platform.success) return OTHER_NEWS;
  const review = platform.data;
  if (review.controllerMachineId !== shown.machineId) return OTHER_NEWS;
  if (
    shown.sourceMethod !== undefined &&
    review.sourceMethod !== undefined &&
    review.sourceMethod !== shown.sourceMethod
  )
    return OTHER_NEWS;
  if (
    review.platform.repositoryAccess &&
    review.platform.repositoryAccess.status !== 'ready'
  )
    return OTHER_NEWS;
  const native = review.platform.preparedNative;
  if (native?.reviewNotice && native.reviewNotice !== shown.renderedProviderNotice)
    return { kind: 'providerNotice', notice: native.reviewNotice };
  const branch = native?.productionBranchOutcome;
  if (
    branch &&
    (branch.status !== 'set' ||
      (shown.ref !== null && branch.branch !== shown.ref))
  )
    return OTHER_NEWS;
  return null;
}
