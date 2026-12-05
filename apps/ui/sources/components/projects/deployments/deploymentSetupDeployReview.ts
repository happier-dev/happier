import { z } from 'zod/mini';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentApprovalReviewV1Schema, type DeploymentApprovalReviewV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
  DeploymentPlatformSourceIntentV1Schema,
  DeploymentSourceMethodV1Schema,
  type DeploymentSourceMethodV1,
} from '@happier-dev/protocol/deployments/storedAppInputV1';
import { DeploymentTargetRoleCommonInputV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { isRecord, readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { projectDeploymentReviewRevisionV1, type DeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentSourceLabelV1';
import { readPlatformResourceName } from '@happier-dev/deployments';

import { readApprovalIncludedSteps } from '@/components/approvals/ApprovalIncludedSteps';

/** What Setup put on screen before its press: the Environment and link that press made, and the facts it named. */
export type DeploySetupFacts = Readonly<{
  environmentId: string;
  targetLinkId: string;
  /** The Machine Setup named (Uploads from / Reaches … from, or the Machine card); null when the Home deploys. */
  machineId: string | null;
  /** The delivery Setup chose for a platform, when it has one. */
  sourceMethod: DeploymentSourceMethodV1 | undefined;
  /** The branch Setup named ("then deploys main"); null for a definition that carries its own. */
  ref: string | null;
  /**
   * The exact connected account identifiers visibly rendered on Setup (in the D2
   * "Release on <Platform> · <account>" connector). Every non-empty carried account
   * identifier (`providerIdentity.providerAccountId` and `credentialPrincipal.target.account.accountId`)
   * must match what Setup rendered; any missing or differing identifier asks inline.
   */
  renderedProviderAccount?: Readonly<{
    credentialAccountId?: string;
    providerAccountId?: string;
  }>;
  /**
   * The full provider notice visibly rendered on Setup (a footer line, or Details auto-opened
   * when a notice exists). Never set when hidden inside a closed disclosure.
   */
  renderedProviderNotice?: string;
  /**
   * The exact Machine/Compose inspection review (`DeploymentApprovalReviewV1`) visibly rendered
   * on Setup (services, risks, storage, ports). When omitted or differing in any field, Setup asks.
   */
  renderedMachineReview?: DeploymentApprovalReviewV1;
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
 * What a platform deploy's carried review names for its confirmation headline (R10 D11): the commit it deploys and the
 * linked resource it lands on, read from the same carried review Setup answers. Null for any other preview.
 */
export function readPlatformDeploySubject(request: Readonly<{ actionId: string; preview: unknown }>):
  Readonly<{ revision: DeploymentReviewRevisionV1; resource: string | null }> | null {
  if (request.actionId !== DEPLOYMENT_DEPLOY_ACTION_ID_V1) return null;
  const parsed = PlatformDeployReviewSchema.safeParse(readRecord(request.preview).deploymentReview);
  if (!parsed.success) return null;
  const { sourceIntent, platform } = parsed.data;
  return { revision: projectDeploymentReviewRevisionV1(sourceIntent), resource: readPlatformResourceName(platform) };
}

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
  return readDeployReviewNews(request, shown).length === 0;
}

/**
 * One fact the carried review names that Setup did not show. `other` is only what this reader cannot attribute (another
 * Action, another Environment or link, a preview key or review shape it does not know).
 */
export type DeployReviewFact =
  | Readonly<{ kind: 'other' }>
  | Readonly<{ kind: 'teamCredential' }>
  | Readonly<{ kind: 'otherMachine'; machineIds: readonly string[] }>
  | Readonly<{ kind: 'machineReview' }>
  | Readonly<{ kind: 'controller'; machineId: string }>
  | Readonly<{ kind: 'delivery' }>
  | Readonly<{ kind: 'repositoryAccess' }>
  | Readonly<{ kind: 'providerAccount' }>
  | Readonly<{ kind: 'providerNotice'; notice: string }>
  | Readonly<{ kind: 'productionBranch' }>;

/**
 * Every fact the carried review names that Setup did not show, by the same rule as {@link setupShowedDeployReview}:
 * empty when Setup showed everything. The inline ask names each one (R7 #2, SEC-BATCH-7 L1/L2); the decision to ask is
 * this rule's alone (asks exactly when the list is not empty).
 */
export function readDeployReviewNews(
  request: Readonly<{ actionId: string; input: unknown; preview: unknown }>,
  shown: DeploySetupFacts,
): readonly DeployReviewFact[] {
  if (request.actionId !== DEPLOYMENT_DEPLOY_ACTION_ID_V1) return [{ kind: 'other' }];
  const input = readRecord(request.input);
  if (input.environmentId !== shown.environmentId || input.targetLinkId !== shown.targetLinkId) return [{ kind: 'other' }];
  const { preview } = request;
  if (!isRecord(preview)) return [{ kind: 'other' }];
  if (Object.keys(preview).some(key => !DEPLOY_PREVIEW_KEYS.has(key))) return [{ kind: 'other' }];
  const facts: DeployReviewFact[] = [];
  if (Array.isArray(preview.teamCredentialSources) && preview.teamCredentialSources.length > 0) {
    facts.push({ kind: 'teamCredential' });
  }
  const steps = readApprovalIncludedSteps(request.preview);
  if (preview.hostReviewedChildren !== undefined && steps.length === 0) return [...facts, { kind: 'other' }];
  const elsewhere = [...new Set(steps.flatMap(step => step.machineIds ?? []).filter(id => id !== shown.machineId))];
  if (elsewhere.length > 0) facts.push({ kind: 'otherMachine', machineIds: elsewhere });
  if (preview.deploymentReview === undefined) return facts;
  // A Machine's own review (services, risks, storage, ports) asks unless Setup visibly rendered the exact same review.
  const machineReview = DeploymentApprovalReviewV1Schema.safeParse(preview.deploymentReview);
  if (machineReview.success) {
    if (shown.renderedMachineReview && sameStrictJsonValue(machineReview.data, shown.renderedMachineReview)) {
      return facts;
    }
    return [...facts, { kind: 'machineReview' }];
  }
  const platform = PlatformDeployReviewSchema.safeParse(preview.deploymentReview);
  if (!platform.success) return [...facts, { kind: 'other' }];
  const review = platform.data;
  const principalTarget = 'target' in review.platform.credentialPrincipal ? review.platform.credentialPrincipal.target : null;
  const expectedProviderAccountId = review.platform.providerIdentity.providerAccountId || undefined;
  const expectedCredentialAccountId = principalTarget && principalTarget.kind === 'account' && principalTarget.account.accountId
    ? principalTarget.account.accountId : undefined;
  const providerAccountMismatch = expectedProviderAccountId !== undefined
    && shown.renderedProviderAccount?.providerAccountId !== expectedProviderAccountId;
  const credentialAccountMismatch = expectedCredentialAccountId !== undefined
    && shown.renderedProviderAccount?.credentialAccountId !== expectedCredentialAccountId;
  if (providerAccountMismatch || credentialAccountMismatch) {
    facts.push({ kind: 'providerAccount' });
  }
  if (review.controllerMachineId !== shown.machineId) facts.push({ kind: 'controller', machineId: review.controllerMachineId });
  if (shown.sourceMethod !== undefined && review.sourceMethod !== undefined && review.sourceMethod !== shown.sourceMethod) {
    facts.push({ kind: 'delivery' });
  }
  if (review.platform.repositoryAccess && review.platform.repositoryAccess.status !== 'ready') {
    facts.push({ kind: 'repositoryAccess' });
  }
  const native = review.platform.preparedNative;
  if (native?.reviewNotice && native.reviewNotice !== shown.renderedProviderNotice) {
    facts.push({ kind: 'providerNotice', notice: native.reviewNotice });
  }
  const branch = native?.productionBranchOutcome;
  if (branch && (branch.status !== 'set' || (shown.ref !== null && branch.branch !== shown.ref))) {
    facts.push({ kind: 'productionBranch' });
  }
  return facts;
}
