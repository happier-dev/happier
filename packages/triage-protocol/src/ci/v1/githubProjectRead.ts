import { defineProtocolObject, defineProtocolString, ScmHostingRepositoryIdentityV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { defineTriageValueResultV1 } from '../../v1/diagnostics.js';

export const GithubWorkflowShaV1Schema = defineProtocolString({ pattern: '^[0-9a-fA-F]{40}$' });

export const GithubOverviewTargetResultV1Schema = defineTriageValueResultV1(defineProtocolObject({
    repository: ScmHostingRepositoryIdentityV1ProtocolSchema,
    branch: defineProtocolString({ minLength: 1 }),
    headSha: GithubWorkflowShaV1Schema,
}, { policy: 'closed' }));
