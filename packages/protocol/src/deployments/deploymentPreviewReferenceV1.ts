import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from './deploymentIdentifiersV1.js';
import { DeploymentTextV1Schema } from './storedAppInputV1.js';

/** The four-part live preview key fits its portable storage index boundary. */
export const DeploymentPreviewPullRequestIdV1Schema = lazyZodSchema(() => DeploymentIdentifierV1Schema.check(
  z.refine(value => Array.from(value).length <= 191,
    { message: 'Preview pull request identity exceeds its portable storage character boundary.' }),
));
/** Public relation references only; private preview settings remain in Environment content. */
export const DeploymentPreviewReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  templateEnvironmentId: DeploymentIdentifierV1Schema,
  expectedTemplateRevision: DeploymentRevisionV1Schema,
  pullRequestId: DeploymentPreviewPullRequestIdV1Schema,
  runtimeTargetLinkId: DeploymentIdentifierV1Schema,
}));

const PreviewReferenceProjectionV1Schema = lazyZodSchema(() => z.object(DeploymentPreviewReferenceV1Schema.shape));

/** Selects the public relation from an authored preview operand. */
export function projectDeploymentPreviewReferenceV1(value: unknown) {
  return PreviewReferenceProjectionV1Schema.parse(value);
}

/** Captured selected TEMPLATE Domain identity, not the allocated child Domain id. */
export const DeploymentPreviewDomainFactV1Schema = lazyZodSchema(() => z.strictObject({ domainId: DeploymentIdentifierV1Schema, url: DeploymentTextV1Schema }));
export type DeploymentPreviewDomainFactV1 = z.infer<typeof DeploymentPreviewDomainFactV1Schema>;
