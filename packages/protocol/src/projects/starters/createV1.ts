import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ScmRepositoryCloneInputSchema } from '../../scm/repositoryClone.js';
import { ScmHostingRepositoryDescribePublishTargetsRequestSchema, ScmHostingRepositoryPublishRequestSchema, ScmRepositoryProvisioningRemediationSchema } from '../../scm/repositoryProvisioning.js';
import { ScmHostingProviderKindSchema } from '../../scm/pullRequests.js';
import { RegistryItemPointerV1Schema } from '../../registries/registryContentRefV1.js';
import { RegistryStarterV1Schema } from '../../registries/registryStarterV1.js';
import { WorkspaceAddressV1Schema } from '../../workspaces/workspaceRefV1.js';
import { ProjectSourceRepositorySelectorV1Schema } from '../sources/projectSourceV1.js';

const text = () => z.string().check(z.trim(), z.minLength(1));
export const DEFAULT_PROJECT_REPOSITORY_PROVIDER_KIND_V1 = 'github' as const;
/** Existing effects for a visible retry; the commit remains informational. */
export const ProjectStarterCreateResumeV1Schema = lazyZodSchema(() => {
  const checkout = {
    directory: ScmRepositoryCloneInputSchema.shape.destinationParentPath,
    commit: z.optional(text()),
    starterBuildGoal: z.optional(RegistryStarterV1Schema.shape.buildGoal),
  };
  return z.union([
    z.strictObject({ ...checkout, repositoryUrl: z.string().check(z.url()), repository: ProjectSourceRepositorySelectorV1Schema,
      publishPending: z.optional(z.literal(true)), sourceId: z.optional(text()) }),
    z.strictObject({ ...checkout, publishPending: z.literal(true),
      repositoryUrl: z.optional(z.never()), repository: z.optional(z.never()), sourceId: z.optional(z.never()) }),
  ]);
});
export type ProjectStarterCreateResumeV1 = z.infer<typeof ProjectStarterCreateResumeV1Schema>;
export const ProjectStarterCreateInputV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: text(), machineId: text(), requestKey: text(), starterId: z.optional(text()),
  source: z.optional(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('starter'), starterId: text(), sourceId: z.optional(text()),
      version: z.optional(RegistryItemPointerV1Schema.shape.version) }),
    z.strictObject({ kind: z.literal('scratch') }),
  ])),
  /** Exact registry provenance when the starter was selected from a catalog snapshot. */
  starterSourceId: z.optional(text()),
  resume: z.optional(ProjectStarterCreateResumeV1Schema),
  // Keep the person's first message byte-for-byte, including formatting.
  description: z.string().check(z.refine(value => value.trim().length > 0)),
  destinationParentPath: ScmRepositoryCloneInputSchema.shape.destinationParentPath,
  destinationDirectoryName: ScmRepositoryCloneInputSchema.shape.destinationDirectoryName,
  repository: z.strictObject({ providerKind: z._default(ScmHostingProviderKindSchema, DEFAULT_PROJECT_REPOSITORY_PROVIDER_KIND_V1),
    providerId: ScmHostingRepositoryDescribePublishTargetsRequestSchema.shape.providerId,
    providerBaseUrl: ScmHostingRepositoryPublishRequestSchema.shape.providerBaseUrl,
    owner: text(), name: text(), visibility: z._default(z.enum(['private', 'public']), 'private') }),
}).check(z.refine(input => input.source !== undefined || input.starterId !== undefined, {
  path: ['source'], message: 'Choose a starter or scratch source',
})));
export type ProjectStarterCreateInputV1 = z.infer<typeof ProjectStarterCreateInputV1Schema>;

/** A visible retry names the receipt on the original Machine. That Machine holds the reviewed operands. */
export const ProjectStarterReceiptRetryV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: text(), machineId: text(), resumeOperationId: text(),
}));
export type ProjectStarterReceiptRetryV1 = z.infer<typeof ProjectStarterReceiptRetryV1Schema>;
export const ProjectStarterCreateInvocationV1Schema = lazyZodSchema(() =>
  z.union([ProjectStarterCreateInputV1Schema, ProjectStarterReceiptRetryV1Schema]));

/** Preserve the selected Machine's path spelling instead of using this host's OS. */
export function projectStarterDestinationPathV1(parentPath: string, name: string): string {
  const separator = !parentPath.startsWith('/') && parentPath.includes('\\') ? '\\' : '/';
  const parent = parentPath.replace(separator === '\\' ? /[\\/]+$/ : /\/+$/, '');
  return `${parent}${separator}${name}`;
}

export const ProjectStarterCreateOutputV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('created'), projectId: text(), sourceId: text(), repositoryUrl: z.string().check(z.url()),
    starterId: z.optional(text()), commit: z.optional(text()), workspace: WorkspaceAddressV1Schema,
    sessionHandoff: z.strictObject({
      machineId: text(), directory: text(), initialMessage: z.string(),
      starterBuildGoal: z.optional(RegistryStarterV1Schema.shape.buildGoal),
    }) }),
  z.strictObject({ kind: z.enum(['failed', 'partial']), phase: z.enum(['starter', 'account', 'checkout', 'publish', 'source', 'project']),
    code: text(), directory: z.optional(text()), repositoryUrl: z.optional(z.string().check(z.url())), sourceId: z.optional(text()),
    workspace: z.optional(WorkspaceAddressV1Schema), resume: z.optional(ProjectStarterCreateResumeV1Schema), remediation: z.optional(ScmRepositoryProvisioningRemediationSchema) }),
]));
export type ProjectStarterCreateOutputV1 = z.infer<typeof ProjectStarterCreateOutputV1Schema>;
