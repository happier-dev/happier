import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '../artifacts/deploymentArtifactKindsV1.js';
import { DeploymentArtifactContentReferenceV1Schema, hasDeploymentArtifactContentV1, readDeploymentArtifactHeaderV1,
  RetainedDeploymentArtifactContentReferenceV1Schema, type RetainedDeploymentArtifactContentReferenceV1, type OpenedDeploymentArtifactV1 } from '../deployments/deploymentArtifactContentReferenceV1.js';
import { BrokerRentalClosePreviewV1Schema } from '../broker/brokerRentalCloseV1.js';
import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { readNonEmptyString, readRecord } from '../inputs/inputRecords.js';
import { ManagedResourceDependencyV1Schema } from '../machines/managed/managedResourceDependencyV1.js';
import { z } from '../zodRuntimePolicy.js';
import { AccountErasureStoreCancellationV1Schema, accountErasureRemainingDeploymentFieldsV1, accountErasureReviewUnavailable,
  accountErasureSharedEnvironmentDetailFieldsV1, accountErasureSharedEnvironmentFieldsV1, type OpenedAccountErasureReviewV1 } from './accountErasureReviewBindingV1.js';

export { ACCOUNT_ERASURE_REVIEW_UNAVAILABLE_CODE, AccountErasureReviewV1Schema, AccountErasureStoreCancellationV1Schema,
  AccountErasureSharedEnvironmentReviewV1Schema, accountErasureReviewUnavailable, deploymentTargetKindLabelV1,
  type AccountErasureReviewV1, type OpenedAccountErasureReviewV1 } from './accountErasureReviewBindingV1.js';

export const ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1 = '/v1/auth/account/delete/preview' as const;
export const ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_QUERY_V1 = { rentalClose: 'v1' } as const;
export const ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_HTTP_PATH_V1 =
  `${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}?rentalClose=${ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_QUERY_V1.rentalClose}` as const;
export const ACCOUNT_ERASURE_SHARED_ENVIRONMENTS_DETAIL_V1 = 'shared-environments-v1' as const;
export const ACCOUNT_ERASURE_TEAM_COMPUTER_LOSS_DETAIL_V1 = 'v1' as const;
export const ACCOUNT_ERASURE_TEAM_CONTENT_LOSS_DETAIL_V1 = 'v1' as const;
export const ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1 = 'v1' as const;
export const AccountErasurePreviewQueryV1Schema = lazyZodSchema(() => z.object({
  detail: z.optional(z.string()),
  rentalClose: z.optional(z.string()),
  teamComputerLoss: z.optional(z.string()),
  teamContentLoss: z.optional(z.string()),
  teamContentItems: z.optional(z.string()),
}));

/** The Home provides scope and counts. The owner opens Environment names via their Artifact keys. */
export const AccountErasurePreviewResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  sharedEnvironments: z.array(z.strictObject({ ...accountErasureSharedEnvironmentFieldsV1,
    ...accountErasureSharedEnvironmentDetailFieldsV1, ...DeploymentArtifactContentReferenceV1Schema.shape })),
  sharedEnvironmentsUnavailable: z.optional(z.boolean()),
  storeCancellations: z.optional(z.array(AccountErasureStoreCancellationV1Schema)),
  managedResources: z.optional(z.array(ManagedResourceDependencyV1Schema)),
  erasureBlocked: z.optional(z.boolean()),
  rentalClose: z.optional(BrokerRentalClosePreviewV1Schema),
  remainingDeployments: z.optional(z.array(z.strictObject({ ...accountErasureRemainingDeploymentFieldsV1,
    /** The Home already stores Project names in plain text; the titles below stay in their Artifacts. */
    projectName: z.string(),
    environmentContent: DeploymentArtifactContentReferenceV1Schema, targetContent: RetainedDeploymentArtifactContentReferenceV1Schema }))),
  teamEnvironmentsLosingOwnComputer: z.optional(z.array(z.strictObject({
    environmentId: DeploymentIdentifierV1Schema,
    projectName: z.string(),
    environmentContent: z.nullable(RetainedDeploymentArtifactContentReferenceV1Schema),
  }))),
  teamEnvironmentsLosingContent: z.optional(z.array(z.union([
    z.strictObject({
      environmentId: DeploymentIdentifierV1Schema,
      projectName: z.string(),
      environmentRemoved: z.optional(z.literal(true)),
      environmentContent: z.nullable(RetainedDeploymentArtifactContentReferenceV1Schema),
    }),
    z.strictObject({ artifactId: z.string().check(z.minLength(1)), teamName: z.string() }),
  ]))),
})));
export type AccountErasurePreviewResponseV1 = z.infer<typeof AccountErasurePreviewResponseV1Schema>;

export async function openAccountErasureReviewV1(preview: AccountErasurePreviewResponseV1,
  readHeaders: (ids: readonly string[]) => Promise<readonly OpenedDeploymentArtifactV1[]>,
): Promise<OpenedAccountErasureReviewV1 | ReturnType<typeof accountErasureReviewUnavailable>> {
  const remaining = preview.remainingDeployments ?? [];
  const teamComputerLoss = preview.teamEnvironmentsLosingOwnComputer ?? [];
  const teamContentLoss = preview.teamEnvironmentsLosingContent ?? [];
  const environmentLoss = teamContentLoss.filter(row => 'environmentId' in row);
  const itemsEnding = teamContentLoss.filter(row => 'artifactId' in row);
  const contents = [...preview.sharedEnvironments, ...remaining.flatMap(row => [row.environmentContent, row.targetContent]),
    ...[...teamComputerLoss, ...environmentLoss].flatMap(({ environmentContent }) => environmentContent ? [environmentContent] : [])];
  const ids = [...new Set([...contents.filter(hasDeploymentArtifactContentV1).map(content => content.contentArtifactId),
    ...itemsEnding.map(({ artifactId }) => artifactId)])];
  const headers = new Map((ids.length ? await readHeaders(ids) : []).map(artifact => [artifact.artifactId, artifact]));
  const readTitle = (content: RetainedDeploymentArtifactContentReferenceV1 | null, kind: string) => {
    if (!content || !hasDeploymentArtifactContentV1(content)) return '';
    const opened = readDeploymentArtifactHeaderV1(content, headers.get(content.contentArtifactId) ?? null, kind);
    return opened.ok ? opened.title.trim() : '';
  };
  const sharedEnvironments: OpenedAccountErasureReviewV1['sharedEnvironments'] = [];
  const details: NonNullable<OpenedAccountErasureReviewV1['sharedEnvironmentDetails']>['environments'] = [];
  let sharedEnvironmentsUnavailable = preview.sharedEnvironmentsUnavailable;
  for (const environment of preview.sharedEnvironments) {
    const name = readTitle(environment, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1);
    if (!name) {
      if (sharedEnvironmentsUnavailable === undefined) return accountErasureReviewUnavailable();
      sharedEnvironmentsUnavailable = true;
      continue;
    }
    const { environmentId, memberCount, projectName, memberNames } = environment;
    sharedEnvironments.push({ environmentId, memberCount, name });
    if (projectName !== undefined || memberNames) details.push({ environmentId, projectName, memberNames });
  }
  // Environments are "Production" by default, so the Project leads and a target adds its title only when it differs.
  const displayName = (...titles: string[]) => [...new Set(titles.filter(Boolean))].join(' · ');
  const remainingDeployments = remaining.map(({ projectName, environmentContent, targetContent, ...row }) => ({ ...row,
    name: displayName(projectName.trim(), readTitle(environmentContent, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1),
      readTitle(targetContent, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1)) }));
  const teamEnvironmentsLosingOwnComputer = teamComputerLoss.map(({ projectName, environmentContent }) =>
    displayName(projectName.trim(), readTitle(environmentContent, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1)));
  const teamEnvironmentsLosingContent: string[] = [];
  const teamEnvironmentsEnding: string[] = [];
  const teamItemsEnding = itemsEnding.map(({ artifactId, teamName }) => {
    const header = readRecord(headers.get(artifactId)?.header);
    return { artifactId, name: displayName(teamName.trim(), readNonEmptyString(header.title) ?? readNonEmptyString(header.name) ?? artifactId) };
  });
  for (const { projectName, environmentContent, environmentRemoved } of environmentLoss) {
    const names = environmentRemoved ? teamEnvironmentsEnding : teamEnvironmentsLosingContent;
    names.push(displayName(projectName.trim(), readTitle(environmentContent, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1)));
  }
  return { sharedEnvironments, ...(sharedEnvironmentsUnavailable !== undefined || teamEnvironmentsLosingOwnComputer.length || teamContentLoss.length
    ? { sharedEnvironmentDetails: {
      unavailable: sharedEnvironmentsUnavailable ?? false,
      environments: details,
      ...(teamEnvironmentsEnding.length ? { teamEnvironmentsEnding } : {}),
      ...(teamEnvironmentsLosingContent.length ? { teamEnvironmentsLosingContent } : {}),
      ...(teamEnvironmentsLosingOwnComputer.length ? { teamEnvironmentsLosingOwnComputer } : {}),
    } } : {}),
    ...(teamItemsEnding.length ? { teamItemsEnding } : {}),
    ...(preview.storeCancellations ? { storeCancellations: preview.storeCancellations } : {}),
    ...(remainingDeployments.length ? { remainingDeployments } : {}) };
}
