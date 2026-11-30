import { defineProtocolObject, defineProtocolString, ScmHostingRepositoryIdentityV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { GITHUB_PROJECT_READ_ACTIONS_V1 } from '@happier-dev/triage-protocol/ci/v1';
export { GithubOverviewRepositoryIdsV1Schema, GithubOverviewTargetResultV1Schema } from '@happier-dev/triage-protocol/ci/v1';

export const GITHUB_OVERVIEW_TARGET_ACTION_ID = GITHUB_PROJECT_READ_ACTIONS_V1.resolveDefaultTarget;
export const GithubOverviewTargetInputV1Schema = defineProtocolObject({ repository: ScmHostingRepositoryIdentityV1ProtocolSchema,
  ref: defineProtocolString({ minLength: 1 }).optional(),
}, { policy: 'closed' });
