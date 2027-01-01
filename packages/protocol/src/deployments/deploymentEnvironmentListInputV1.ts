import { BrokerJobV1Schema } from '../broker/brokerJobV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentTargetFindPreviewPullRequestRefV1Schema } from '../plugins/contributions/deploymentTargetRolesV1.js';
import { ProjectSourcesListInputV1Schema } from '../projects/sources/projectSourceV1.js';
import { ScmCommitOidSchema } from '../scm/commitPublication.js';
import { ScmHostingRepositoryIdentityV1Schema } from '../scm/hostingRepositoryIdentity.js';
import { ScmBranchSourceRefSchema } from '../scm/remoteNormalization.js';
import { z } from '../zodRuntimePolicy.js';
import { DeploymentIdentifierV1Schema } from './deploymentIdentifiersV1.js';
import { DeploymentPreviewPullRequestIdV1Schema as deploymentPreviewPullRequestIdV1Schema } from './deploymentPreviewReferenceV1.js';

const home = { serverId: DeploymentIdentifierV1Schema };

export const DeploymentNativePreviewLookupInputV1Schema = lazyZodSchema(() => z.strictObject({
  /** Optional Environment scope (e.g. Environment detail view targeting one specific standard Environment). */
  environmentId: z.optional(DeploymentIdentifierV1Schema),
  pullRequestNumber: z.optional(z.number().check(z.int(), z.positive())),
  headBranch: z.optional(ScmBranchSourceRefSchema),
  headSha: z.optional(ScmCommitOidSchema),
  pullRequests: z.optional(z.array(DeploymentTargetFindPreviewPullRequestRefV1Schema).check(z.minLength(1))),
}).check(z.refine(
  input => input.pullRequests !== undefined || (input.headBranch !== undefined && input.headSha !== undefined),
  { message: 'Native preview lookup requires pullRequests or headBranch and headSha.' },
)));
export type DeploymentNativePreviewLookupInputV1 = z.infer<typeof DeploymentNativePreviewLookupInputV1Schema>;

export const DeploymentEnvironmentListInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...home, projectSourceId: z.optional(DeploymentIdentifierV1Schema), machineId: z.optional(DeploymentIdentifierV1Schema),
  // Services, Source moves, and exact preview reads can request retained Environments.
  includeDeleted: z.optional(z.literal(true)),
  /** Explicit full-selection header census; ordinary pages do not request it. */
  includeTotal: z.optional(z.literal(true)),
  /** Explicit opt-in for native preview availability; legacy PR-list callers omit it. */
  includeNativePreviewAvailability: z.optional(z.literal(true)),
  /** Account/Source activity, serving preview heads, native preview lookup, or Hosted Insights for the visible inventory page. */
  projection: z.optional(z.enum(['activity', 'previewHead', 'insights', 'findPreview'])),
  /** Move destination choice: the page's live data links this requester may read, admitted like the exact reader. */
  dataTargetLinks: z.optional(z.literal(true)),
  // Exact visible owner headers, not an inventory crawl. All inventory omits
  // this field; an empty public vector must not disappear in GET encoding.
  environmentIds: z.optional(z.array(DeploymentIdentifierV1Schema).check(z.minLength(1))),
  previewRepositoryId: z.optional(DeploymentIdentifierV1Schema),
  previewRepository: z.optional(ScmHostingRepositoryIdentityV1Schema),
  previewPullRequestIds: z.optional(z.array(deploymentPreviewPullRequestIdV1Schema).check(z.minLength(1))),
  previewTemplateEnvironmentId: z.optional(DeploymentIdentifierV1Schema),
  previewCompanionOfEnvironmentId: z.optional(DeploymentIdentifierV1Schema),
  /** Exact PR head coordinates for read-only native provider preview lookup (projection: 'findPreview'). */
  findPreview: z.optional(DeploymentNativePreviewLookupInputV1Schema),
  /** Opt in to receiving candidates for the Account's Broker-held preview credentials. */
  includeNativePreviewCandidates: z.optional(z.literal(true)),
  /** Signed repeat of that lookup on the Action POST transport. */
  previewBrokerJob: z.optional(BrokerJobV1Schema),
  cursor: ProjectSourcesListInputV1Schema.shape.cursor, limit: ProjectSourcesListInputV1Schema.shape.limit,
}).check(z.refine(input => input.includeDeleted !== true || input.projectSourceId !== undefined
    || input.previewRepository !== undefined && input.previewPullRequestIds !== undefined
    || input.previewCompanionOfEnvironmentId !== undefined
    || (input.machineId === undefined && input.environmentIds === undefined && input.previewRepositoryId === undefined
      && input.previewRepository === undefined && input.previewTemplateEnvironmentId === undefined && input.dataTargetLinks === undefined)),
  z.refine(input => (input.previewRepositoryId !== undefined || input.previewRepository !== undefined) === (input.previewPullRequestIds !== undefined)
    && !(input.previewRepositoryId !== undefined && input.previewRepository !== undefined),
    { message: 'Preview reads select one repository relation or identity and exact pull request ids together.' }),
  z.refine(input => input.projection !== 'activity' || (input.machineId === undefined && input.environmentIds === undefined
    && input.previewRepositoryId === undefined && input.previewRepository === undefined && input.previewTemplateEnvironmentId === undefined
    && input.previewCompanionOfEnvironmentId === undefined && input.findPreview === undefined
    && input.cursor === undefined && input.limit === undefined && input.includeDeleted === undefined && input.includeTotal === undefined
    && input.includeNativePreviewAvailability === undefined
    && input.dataTargetLinks === undefined),
    { message: 'Activity selects one Home or Source, without an inventory page or Machine filter.' }),
  z.refine(input => input.projection !== 'previewHead' || (input.previewTemplateEnvironmentId !== undefined
    && input.environmentIds === undefined && input.includeDeleted === undefined),
    { message: 'Preview head projection selects one preview template inventory page.' }),
  z.refine(input => (input.projection === 'findPreview') === (input.findPreview !== undefined)
    && (input.projection !== 'findPreview' || (input.previewRepository !== undefined && input.previewPullRequestIds !== undefined
      && input.environmentIds === undefined)),
    { message: 'Native preview lookup requires projection: findPreview with exact previewRepository, previewPullRequestIds, and findPreview head coordinates.' }),
  z.refine(input => (input.includeNativePreviewCandidates !== true
    || (input.projection === 'findPreview' && input.machineId === undefined))
    && (input.previewBrokerJob === undefined || input.includeNativePreviewCandidates === true),
    { message: 'A signed native preview repeat requires the Home preview candidate projection.' })));
