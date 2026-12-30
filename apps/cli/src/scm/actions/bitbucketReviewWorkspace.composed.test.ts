import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { ScmHostingProviderContributionSchema } from '@happier-dev/protocol';
import type {
  ScmReviewWorkspaceMaterializePreparedRequest,
  ScmReviewWorkspaceMaterializePreparedResponse,
} from '@happier-dev/protocol/scm/reviewWorkspace';
import { TriagePrepareReviewWorkspaceInputV1Schema, TriageVerifyReviewWorkspaceInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { describe, expect, it, onTestFinished } from 'vitest';

import { createScmHostingProviderRegistry } from '@/scm/hostingProviders/registry';
import { startPrivateReviewWorkspaceFixture } from '@/testkit/scm/privateReviewWorkspaceFixture';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { BITBUCKET_URL_SAFETY } from '../../../../../packages/plugins/scm-bitbucket/src/adapter.js';
import { BITBUCKET_PLUGIN_ID, BITBUCKET_SCM_HOSTING_PROVIDER_ID } from '../../../../../packages/plugins/scm-bitbucket/src/bitbucketContracts.js';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/scm-bitbucket/src/manifest.js';
import { bitbucketApiAdapter } from '../../../../../packages/plugins/scm-bitbucket/src/operations/bitbucketApiAdapter.js';
import pullRequestSelf from '../../../../../packages/plugins/scm-bitbucket/src/triage/fixtures/pullRequestSelf.json';
import { encodeBitbucketConfiguration } from '../../../../../packages/plugins/scm-bitbucket/src/triage/instance.js';
import { BITBUCKET_CONNECTED_ACCOUNT_PURPOSE } from '../../../../../packages/plugins/scm-bitbucket/src/triage/source/descriptor.js';
import { prepareBitbucketReviewWorkspace, verifyBitbucketReviewWorkspace } from '../../../../../packages/plugins/scm-bitbucket/src/triage/source/prepareReviewWorkspace.js';
import { accountRef, createConnectedAccountsStub, createHttpStub, createRuntime } from '../../../../../packages/plugins/scm-bitbucket/src/triage/source/testSupport.js';

function preparationInput(rootPath: string, baseSha: string, headSha: string, nativeRevision: string, accountId: string) {
  const workspaceUuid = '{4b2f0e6c-8a71-4f2e-9d51-6c3b70a19d44}';
  const encoded = encodeBitbucketConfiguration({ v: 1, workspaceUuid });
  if (!encoded.ok) throw new Error('Bitbucket fixture configuration could not be encoded');
  const source = { pluginId: BITBUCKET_PLUGIN_ID, localId: 'bitbucket-forge' };
  return TriagePrepareReviewWorkspaceInputV1Schema.parse({
    v: 1,
    instance: {
      v: 1,
      instance: { source, sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05' },
      binding: { purpose: BITBUCKET_CONNECTED_ACCOUNT_PURPOSE, account: accountRef(accountId) },
      localInstanceKey: workspaceUuid,
      configuration: { v: 1, token: encoded.token },
      locator: { v: 1, displayLabel: 'Example Workspace' },
    },
    entryRef: { source, kindId: 'pull-request', collisionScope: `bitbucket:${pullRequestSelf.destination.repository.uuid}`, entryId: '42' },
    lastKnownLocator: { v: 1, routingToken: 'example-workspace/deploy-tools' },
    observed: { baseSha, headSha, nativeRevision, observedAtMs: 1_760_000_000_000 },
    workspace: { serverId: 'server-1', machineId: 'machine-1', rootPath },
  });
}

function workspaceRuntime(
  pullRequest: unknown,
  execute: (actionId: string, input: ScmReviewWorkspaceMaterializePreparedRequest) => Promise<ScmReviewWorkspaceMaterializePreparedResponse>,
  headSha: string,
  accountId: string,
) {
  const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId }] });
  const { http, requests } = createHttpStub(url => {
    if (url.includes('/pullrequests/42')) return { body: pullRequest };
    if (url.includes('/commit/')) return { body: { hash: headSha } };
    throw new Error(`Unexpected Bitbucket request: ${url}`);
  });
  return { runtime: { ...createRuntime(connectedAccounts, http), actions: { execute } as unknown as ActionsService }, requests };
}

describe('Bitbucket review workspaces', () => {
  const { title: _title, ...definition } = ScmHostingProviderContributionSchema.parse(
    PLUGIN_MANIFEST.contributes.scmHostingProviders[0],
  );
  const registry = createScmHostingProviderRegistry({
    providers: [{ ...definition, pluginId: BITBUCKET_PLUGIN_ID, displayName: 'Bitbucket', urlSafety: BITBUCKET_URL_SAFETY }],
    runtimeRegistrations: [{
      pluginId: BITBUCKET_PLUGIN_ID,
      occurrenceId: 'bitbucket-review-fixture',
      registration: { id: definition.id, adapter: { routing: bitbucketApiAdapter, repositoryClone: bitbucketApiAdapter } },
    }],
  });

  it.each(['prepare', 'verify', 'expand', 'mismatch', 'another-account'] as const)(
    'prepares a private Bitbucket fork on a machine without Git credentials (%s)', async operation => {
      const branch = 'fix/poller-deadline';
      const cloneUrl = 'https://bitbucket.org/contributor/fork-tools.git';
      const token = 'private-fork-token';
      const anotherAccount = operation === 'another-account';
      const accountId = anotherAccount ? 'account-2' : 'account-1';
      const forge = await startPrivateReviewWorkspaceFixture({
        cloneUrl,
        branch,
        authorizationHeader: `Basic ${Buffer.from(`x-bitbucket-api-token-auth:${token}`).toString('base64')}`,
        account: { providerId: BITBUCKET_SCM_HOSTING_PROVIDER_ID, account: accountRef(accountId) },
        hostingServices: {
          resolveScmHostingProviderRegistry: async () => registry,
          resolveScmHostingBasicAuthMaterialization: async () => ({
            kind: 'available',
            username: 'test@example.test',
            password: anotherAccount ? 'another-accounts-token' : token,
          }),
        },
      });
      onTestFinished(forge.close);
      const { rootPath, baseSha, headSha } = forge;
      const prefix = headSha.slice(0, 12);
      const pullRequest = {
        ...pullRequestSelf,
        destination: { ...pullRequestSelf.destination, commit: { hash: baseSha.slice(0, 12) } },
        source: { ...pullRequestSelf.source, branch: { name: branch }, commit: { hash: prefix },
          repository: { ...pullRequestSelf.source.repository, uuid: '{8f3f4e1d-b55d-4bd1-af79-8b8a0c8dfd7c}',
            name: 'fork-tools', full_name: 'contributor/fork-tools',
            links: { clone: [{ name: 'https', href: cloneUrl }] } } },
      };
      const expands = operation === 'expand' || operation === 'mismatch';
      const seam = workspaceRuntime(pullRequest, forge.execute, headSha, accountId);
      const nativeRevision = operation === 'mismatch' ? prefix + (headSha[12] === '0' ? '1' : '0') : prefix;
      const input = preparationInput(rootPath, baseSha, expands ? prefix : headSha, expands ? nativeRevision : headSha, accountId);

      const result = await prepareBitbucketReviewWorkspace(input, seam.runtime);
      expect(forge.headAt(rootPath)).toBe(baseSha);
      expect(seam.requests.filter(request => request.url.includes('/commit/')).map(request => new URL(request.url).pathname))
        .toEqual(expands ? [`/2.0/repositories/contributor/fork-tools/commit/${prefix}`] : []);

      if (operation === 'mismatch') {
        expect(result).toEqual({ kind: 'refused', reason: 'observedHeadMoved' });
        expect(forge.requests).toEqual([]);
        return;
      }
      if (anotherAccount) {
        expect(forge.requests, JSON.stringify(result))
          .toContainEqual(expect.objectContaining({ status: 401, hadAuthorizationHeader: true }));
        expect(result).toMatchObject({ kind: 'unavailable', reason: 'scmResolver', failure: { code: 'REMOTE_AUTH_REQUIRED' } });
        return;
      }

      expect(forge.requests, JSON.stringify(result)).toContainEqual(expect.objectContaining({
        path: '/repository.git/git-upload-pack', status: 200, hadAuthorizationHeader: true,
      }));
      expect(result).toMatchObject({ kind: 'prepared', branch, created: true,
        currentness: { kind: 'currentAtObservedHead' } });
      if (result.kind !== 'prepared') throw new Error('Expected a prepared Git worktree');
      expect(forge.headAt(result.repositoryPath)).toBe(headSha);
      expect(runScmExecutable(result.repositoryPath, 'git', ['rev-parse', '--abbrev-ref', '@{upstream}']).trim())
        .toBe(`origin/${branch}`);

      if (operation === 'verify') {
        const gitRequests = forge.requests.length;
        const request = TriageVerifyReviewWorkspaceInputV1Schema.parse({ ...input,
          prepared: { kind: 'acceptedCheckout', repositoryPath: result.repositoryPath } });
        await expect(verifyBitbucketReviewWorkspace(request, seam.runtime)).resolves.toMatchObject({
          kind: 'verified', pullRequest: { number: 42 },
        });
        expect(forge.headAt(result.repositoryPath)).toBe(headSha);
        expect(forge.requests).toHaveLength(gitRequests);
      }
    },
  );
});
