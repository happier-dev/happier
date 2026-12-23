import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
export { GITHUB_SCM_HOSTING_PROVIDER_ID, githubHostingProviderAdapter } from '../adapter.js';

export const GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1 = 'github/repositories/list';

export const GithubRepositoryDirectoryInputV1Schema = defineProtocolObject({
  credentialRef: QualifiedConnectedAccountRefSchema,
  query: defineProtocolString().optional(),
  cursor: defineProtocolString().optional(),
}, { policy: 'closed' });

export const GithubRepositoryDirectoryResultV1Schema = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('page'), repositories: defineProtocolArray(defineProtocolObject({
    repositoryId: defineProtocolString(), repositoryKey: defineProtocolString(), defaultBranch: defineProtocolString().nullable(),
  }, { policy: 'closed' })), nextCursor: defineProtocolString().nullable(), partial: defineProtocolUnion([
    defineProtocolLiteral(true), defineProtocolLiteral(false),
  ]) }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('failed'), code: defineProtocolString() }, { policy: 'closed' }),
]);
