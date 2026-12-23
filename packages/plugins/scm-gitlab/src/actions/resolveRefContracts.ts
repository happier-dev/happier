import {
  defineProtocolObject,
  defineProtocolString,
  ScmHostingRepositoryIdentityV1ProtocolSchema,
} from '@happier-dev/plugin-sdk/protocol';
import {
  GithubOverviewRepositoryIdsV1Schema,
  GithubOverviewTargetResultV1Schema,
} from '@happier-dev/triage-protocol/ci/v1';

/** The existing resolver result is source-neutral despite its original GitHub name. */
export const GitlabResolveRefRepositoryIdsV1Schema = GithubOverviewRepositoryIdsV1Schema;
export const GitlabResolveRefResultV1Schema = GithubOverviewTargetResultV1Schema;

export const GitlabResolveRefInputV1Schema = defineProtocolObject({
  repository: ScmHostingRepositoryIdentityV1ProtocolSchema,
  ref: defineProtocolString({ minLength: 1 }).optional(),
}, { policy: 'closed' });
