import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '../artifacts/deploymentArtifactKindsV1.js';
import { DeploymentArtifactContentReferenceV1Schema, readDeploymentArtifactHeaderV1,
  type OpenedDeploymentArtifactV1 } from '../deployments/deploymentArtifactContentReferenceV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ManagedResourceDependencyV1Schema } from '../machines/managed/managedResourceDependencyV1.js';
import { z } from '../zodRuntimePolicy.js';
import { AccountErasureStoreCancellationV1Schema, accountErasureReviewUnavailable, accountErasureSharedEnvironmentFieldsV1,
  type AccountErasureReviewV1 } from './accountErasureReviewBindingV1.js';

export { ACCOUNT_ERASURE_REVIEW_UNAVAILABLE_CODE, AccountErasureReviewV1Schema, AccountErasureStoreCancellationV1Schema,
  accountErasureReviewUnavailable, type AccountErasureReviewV1 } from './accountErasureReviewBindingV1.js';

export const ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1 = '/v1/auth/account/delete/preview' as const;
/** Query flag asking the Home to read the Repair Broker for each of the Account's servers. */
export const ACCOUNT_ERASURE_PREVIEW_REPAIR_CLEANUP_QUERY_V1 = 'includeRepairCleanup' as const;

/**
 * Machines whose Repair key may still sit on the server, so the installed app withdraws each binding with its own
 * signature before erasure. `unknown` means the Broker did not answer for that Machine.
 */
export const AccountErasureRepairCleanupV1Schema = lazyZodSchema(() => z.strictObject({
  machines: z.array(z.strictObject({
    machineId: z.string().check(z.minLength(1)),
    state: z.enum(['active', 'pending_activation', 'cleanup_pending', 'unknown']),
  })),
}));
export type AccountErasureRepairCleanupV1 = z.infer<typeof AccountErasureRepairCleanupV1Schema>;

/** The Home provides scope and counts. The owner opens names via their Artifact keys. */
export const AccountErasurePreviewResponseV1Schema = lazyZodSchema(() => z.strictObject({
  sharedEnvironments: z.array(z.strictObject({ ...accountErasureSharedEnvironmentFieldsV1, ...DeploymentArtifactContentReferenceV1Schema.shape })),
  storeCancellations: z.optional(z.array(AccountErasureStoreCancellationV1Schema)),
  managedResources: z.optional(z.array(ManagedResourceDependencyV1Schema)),
  erasureBlocked: z.optional(z.boolean()),
  repairCleanup: z.optional(AccountErasureRepairCleanupV1Schema),
}));
export type AccountErasurePreviewResponseV1 = z.infer<typeof AccountErasurePreviewResponseV1Schema>;

export async function openAccountErasureReviewV1(preview: AccountErasurePreviewResponseV1,
  readHeaders: (ids: readonly string[]) => Promise<readonly OpenedDeploymentArtifactV1[]>,
): Promise<AccountErasureReviewV1 | ReturnType<typeof accountErasureReviewUnavailable>> {
  if (preview.sharedEnvironments.length === 0) return { sharedEnvironments: [], ...(preview.storeCancellations ? { storeCancellations: preview.storeCancellations } : {}) };
  const ids = [...new Set(preview.sharedEnvironments.map(environment => environment.contentArtifactId))];
  const headers = new Map((await readHeaders(ids)).map(artifact => [artifact.artifactId, artifact]));
  const sharedEnvironments: AccountErasureReviewV1['sharedEnvironments'] = [];
  for (const environment of preview.sharedEnvironments) {
    const opened = readDeploymentArtifactHeaderV1(environment, headers.get(environment.contentArtifactId) ?? null,
      DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1);
    if (!opened.ok || !opened.title.trim()) return accountErasureReviewUnavailable();
    sharedEnvironments.push({ environmentId: environment.environmentId, memberCount: environment.memberCount, name: opened.title.trim() });
  }
  return { sharedEnvironments, ...(preview.storeCancellations ? { storeCancellations: preview.storeCancellations } : {}) };
}
