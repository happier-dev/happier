import { deploymentRevisionLabelV1 as revisionText } from '@happier-dev/deployments';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
  DeploymentApprovalReviewV1Schema,
  DeploymentRemovalApprovalReviewV1Schema,
  type DeploymentApprovalReviewV1,
  type DeploymentPlatformCreateReviewV1,
  type DeploymentRemovalReviewV1,
  type DeploymentReviewRevisionV1,
  type DeploymentReviewV1,
} from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { deploymentEnvironmentSubject } from '@/components/projects/deployments/deploymentEnvironmentSubject';
import { t } from '@/text';

type PlatformReview =
  | Extract<DeploymentApprovalReviewV1, { platformRollback: unknown }>['platformRollback']
  | Extract<DeploymentApprovalReviewV1, { platformPromotion: unknown }>['platformPromotion'];

export type DeploymentReviewApproval = Readonly<{
  review: DeploymentReviewV1 | PlatformReview | DeploymentPlatformCreateReviewV1 | DeploymentRemovalReviewV1;
  promotion: Readonly<{ artifact?: 'image' | 'rebuild'; composeChanges?: boolean; sourceRevision?: DeploymentReviewRevisionV1 }> | null;
}>;

/**
 * The reviewed effect the installed host attached to a deploy, rollback, promotion or provider create approval. It
 * reads through the Deployment Protocol schema, from the deploy preparation's `deploymentReview` or, for an Action
 * whose host-reviewed children carry it (a provider create), from that host content; anything else (another Action's
 * preview, an older host) is simply not a deploy review and the page keeps its generic reading.
 */
export function readDeploymentReviewApproval(
  approval: Pick<ApprovalRequest, 'preview'>,
): DeploymentReviewApproval | null {
  const preview = readRecord(approval.preview);
  const carried = preview.deploymentReview ?? readRecord(preview.hostReviewedContent).deploymentReview;
  if (carried === undefined) return null;
  // A teardown carries what it removes (the Deployments program's typed removal facts, 8e4e19f0122).
  const removal = DeploymentRemovalApprovalReviewV1Schema.safeParse(carried);
  if (removal.success) return { review: removal.data.removal, promotion: null };
  const parsed = DeploymentApprovalReviewV1Schema.safeParse(carried);
  if (!parsed.success) return null;
  if ('platformCreate' in parsed.data) return { review: parsed.data.platformCreate, promotion: null };
  if ('platformRollback' in parsed.data) return { review: parsed.data.platformRollback, promotion: null };
  if ('platformPromotion' in parsed.data) return { review: parsed.data.platformPromotion, promotion: {} };
  return 'deployment' in parsed.data
    ? {
        review: parsed.data.deployment,
        promotion: {
          artifact: parsed.data.promotion.artifact,
          sourceRevision: parsed.data.promotion.sourceRevision,
          composeChanges: 'previousDocument' in parsed.data.promotion &&
            parsed.data.promotion.previousDocument !==
            parsed.data.promotion.candidateDocument,
        },
      }
    : { review: parsed.data, promotion: null };
}

export function readRollbackData(review: DeploymentReviewApproval['review']): 'keep' | 'restoreBackup' | undefined {
  if (isRemoval(review)) return undefined;
  return 'platformName' in review ? ('data' in review ? review.data : undefined) : review.rollbackData;
}

/** A provider create has no version or Environment of its own yet: it reads as the resource it makes. */
export function isPlatformCreate(review: DeploymentReviewApproval['review']): review is DeploymentPlatformCreateReviewV1 {
  return 'resourceName' in review;
}

/** A teardown: what it removes, never a version or a Machine of its own. */
export function isDeploymentRemovalReview(approval: DeploymentReviewApproval | null): boolean {
  return approval !== null && isRemoval(approval.review);
}

export function isRemoval(review: DeploymentReviewApproval['review']): review is DeploymentRemovalReviewV1 {
  return 'subject' in review;
}

export function describeRemovalProviderScope(scope: DeploymentRemovalReviewV1['providerScope']): string | null {
  return scope ? joinHappierFacts(scope.projectName, scope.environmentName) : null;
}

export type DeploymentReviewDecision = Readonly<{
  /** The decision as one sentence ("Deploy 7f3e2b1 to Production API"); the page's title. */
  title: string;
  /** What confirming does, in one line. */
  description: string;
  /** The approve button names the effect ("Deploy 7f3e2b1"). */
  approve: string | null;
}>;

/** The decision leads both an immediate confirmation and a saved approval, using the host's captured facts. */
export function describeDeploymentReviewDecision(
  approval: DeploymentReviewApproval | null,
  actionId: string | null,
  machine: string | null,
  /** A teardown's Project, once read (`useDeploymentRemovalProjectName`): "Stop and remove field-guide-site Staging". */
  projectName: string | null = null,
  /** The Action's own input: a rollback names the release it runs. */
  actionArgs: unknown = null,
): DeploymentReviewDecision | null {
  if (!approval) return null;
  const { review } = approval;
  if (isPlatformCreate(review)) return {
    title: t('projects.deployments.review.decisionCreate', { name: review.resourceName, platform: review.platformName }),
    description: t('projects.deployments.review.consequence'),
    approve: t('projects.deployments.review.approveCreate', { name: review.resourceName }),
  };
  if (isRemoval(review)) {
    const { subject } = review;
    if (subject.kind === 'platformResource') {
      const providerScope = describeRemovalProviderScope(review.providerScope);
      return {
        title: providerScope ? t('projects.deployments.review.removalDeletesProviderScope', { scope: providerScope })
          : t('projects.deployments.review.decisionDeletePlatform', { name: subject.name, platform: subject.platform }),
        // The decision bar supplies the irreversible Action's footnote.
        description: t('projects.deployments.review.consequence'),
        approve: t('projects.deployments.platformLink.confirmDelete', { resource: providerScope ?? subject.name }),
      };
    }
    if (subject.kind === 'domain') return {
      title: t('projects.deployments.review.decisionRemoveDomain', { hostname: subject.hostname }),
      description: t('projects.deployments.review.consequence'),
      approve: t('projects.deployments.review.decisionRemoveDomain', { hostname: subject.hostname }),
    };
    if (!review.environment) return null;
    const removeOwn = t('projects.deployments.deleteConfirmRemove', {
      name: deploymentEnvironmentSubject(projectName, review.environment) ?? review.environment });
    return { title: removeOwn, description: t('projects.deployments.review.consequence'), approve: removeOwn };
  }
  const { revision, environment } = review;
  if (!revision || !environment) return null;
  const vars = { version: revisionText(approval.promotion?.sourceRevision ?? revision), environment: environment.name };
  const data = readRollbackData(approval.review);
  // Running the serving release again is no way back: it says it deploys that version, with the same data promise.
  const servesAlready = data !== 'restoreBackup' && 'replaces' in review && review.replaces != null
    && review.replaces.deploymentId === readRecord(actionArgs).deploymentId;
  const rollback = actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1;
  const title = approval.promotion ? t('projects.deployments.review.decisionPromote', vars)
    : rollback && !servesAlready ? t('projects.deployments.review.decisionRollback', vars)
      : t('projects.deployments.review.decisionDeploy', vars);
  const description = rollback && data
    ? t(data === 'restoreBackup' ? 'projects.deployments.review.rollbackRestoresBackup' : 'projects.deployments.review.rollbackKeepsData', { machine })
    : machine ? t('projects.deployments.review.consequenceOn', { machine }) : t('projects.deployments.review.consequence');
  return {
    title,
    description,
    approve: approval.promotion ? t('projects.deployments.review.approvePromote', vars)
      : rollback && !servesAlready ? t('projects.deployments.review.approveRollback', vars)
        : t('projects.deployments.review.approveDeploy', vars),
  };
}

/**
 * A platform deploy's confirmation leads with what it deploys and where (R10 D11: the Environment page's Deploy opened a
 * sheet with an empty headline): "Deploy 4ce40d5 to field-guide-site", from the carried review's own facts.
 */
export function describePlatformDeployDecision(
  subject: Readonly<{ revision: DeploymentReviewRevisionV1; resource: string | null }> | null,
): DeploymentReviewDecision | null {
  if (!subject) return null;
  const version = revisionText(subject.revision);
  return {
    title: subject.resource ? t('projects.deployments.review.decisionDeploy', { version, environment: subject.resource })
      : t('projects.deployments.review.approveDeploy', { version }),
    description: t('projects.deployments.review.consequence'),
    approve: t('projects.deployments.review.approveDeploy', { version }),
  };
}

/**
 * A backup setup review is titled by what that press does (R15-D3): a Test saves nothing, so it never reads as
 * "Configure deployment backups". The consequence sentence stays the Action's own summary.
 */
export function describeDeploymentBackupConfigureDecision(
  actionId: string | null,
  input: unknown,
): Readonly<{ title: string; approve: string }> | null {
  if (actionId !== DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1) return null;
  switch (readRecord(input).intent) {
    case 'test': return { title: t('projects.deployments.review.decisionBackupTest'), approve: t('projects.deployments.review.approveBackupTest') };
    case 'initializeAndSave': return { title: t('projects.deployments.review.decisionBackupInitialize'),
      approve: t('projects.deployments.review.approveBackupInitialize') };
    case 'save': return { title: t('projects.deployments.review.decisionBackupSave'), approve: t('projects.deployments.review.approveBackupSave') };
    default: return null;
  }
}
