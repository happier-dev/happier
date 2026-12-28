import { defineProtocolNumber, defineProtocolObject, defineProtocolString, ScmHostingRepositoryIdentityV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { defineTriageValueResultV1 } from '../../v1/diagnostics.js';

export const GithubWorkflowShaV1Schema = defineProtocolString({ pattern: '^[0-9a-fA-F]{40}$' });
const githubNumericId = defineProtocolNumber({ integer: true, minimum: 1 });
export const GithubOverviewRepositoryIdsV1Schema = defineProtocolObject({
    repositoryId: githubNumericId,
    ownerId: githubNumericId,
}, { policy: 'closed' });

export const GithubOverviewTargetResultV1Schema = defineTriageValueResultV1(defineProtocolObject({
    repository: ScmHostingRepositoryIdentityV1ProtocolSchema,
    canonicalRepository: ScmHostingRepositoryIdentityV1ProtocolSchema.optional(),
    branch: defineProtocolString({ minLength: 1 }),
    headSha: GithubWorkflowShaV1Schema,
    repositoryIds: GithubOverviewRepositoryIdsV1Schema.optional(),
}, { policy: 'closed' }));
