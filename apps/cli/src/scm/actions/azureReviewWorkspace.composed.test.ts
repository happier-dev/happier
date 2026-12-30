import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import type { HostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { AZURE_DEVOPS_PLUGIN } from '@happier-dev/plugins-scm-azure-devops/manifest';
import { TriagePrepareReviewWorkspaceInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { expect, it, onTestFinished } from 'vitest';

import { createScmHostingProviderRegistry } from '@/scm/hostingProviders/registry';
import { startPrivateReviewWorkspaceFixture } from '@/testkit/scm/privateReviewWorkspaceFixture';
import { encodeAzureDevOpsPatAuthorization } from '../../../../../packages/plugins/scm-azure-devops/src/auth/azureDevopsConnectedAccountRuntime.js';
import { AZURE_DEVOPS_SCM_HOSTING_PROVIDER_ID } from '../../../../../packages/plugins/scm-azure-devops/src/detection/adapter.js';
import { encodeAzureSourceConfiguration } from '../../../../../packages/plugins/scm-azure-devops/src/triage/configuration.js';
import {
  AZURE_DEVOPS_CONNECTED_ACCOUNT_ID,
  AZURE_DEVOPS_TRIAGE_CONTRIBUTION_ID,
  AZURE_DEVOPS_TRIAGE_KIND_ID,
  AZURE_DEVOPS_TRIAGE_PURPOSE,
} from '../../../../../packages/plugins/scm-azure-devops/src/triage/descriptor.js';
import { buildAzureCollisionScope } from '../../../../../packages/plugins/scm-azure-devops/src/triage/identity.js';
import { runAzureTriagePrepareReviewWorkspace } from '../../../../../packages/plugins/scm-azure-devops/src/triage/operations.js';
import {
  buildAzureRepositoryKey,
  normalizeAzureDevOpsBaseUrl,
} from '../../../../../packages/plugins/scm-azure-devops/src/triage/origin.js';

const baseUrl = 'https://azure.example.test:8443/tfs/BuildCollection';
const cloneUrl = `${baseUrl}/Payments/_git/checkout`;
const branch = 'feature/review';
const repositoryId = 'f4b7c1a2-3d4e-4f50-9a6b-7c8d9e0f1a2b';
const privateRepositoryPat = 'fixture-azure-code-read';

it.each([
  { accountId: 'repository-reader', token: privateRepositoryPat, canReadRepository: true },
  { accountId: 'other-azure-account', token: 'fixture-azure-metadata-only', canReadRepository: false },
])('prepares an Azure Server review according to repository access for $accountId', async ({ accountId, token, canReadRepository }) => {
  const { manifest, activate } = AZURE_DEVOPS_PLUGIN;
  const kit = await createPluginTestkit({ manifest, module: { activate } });
  onTestFinished(() => kit.dispose());
  const contribution = manifest.contributes.scmHostingProviders[0];
  const registration = contribution && kit.registration('scmHostingProviders', contribution.id);
  if (!contribution || !registration) throw new Error('Azure DevOps hosting registration is unavailable');
  const registry = createScmHostingProviderRegistry({
    providers: [{ ...contribution, pluginId: manifest.id, displayName: 'Azure DevOps' }],
    configuredDeploymentsByProviderId: new Map([[AZURE_DEVOPS_SCM_HOSTING_PROVIDER_ID, { bases: [baseUrl], status: 'complete' }]]),
    runtimeRegistrations: [{ pluginId: manifest.id, occurrenceId: 'azure-review-test', registration: { id: contribution.id, ...registration } }],
  });
  const hostingServices: HostingProviderRuntimeServices = {
    resolveScmHostingProviderRegistry: async () => registry,
    async resolveScmHostingBasicAuthMaterialization({ provider }) {
      expect(provider.baseUrl).toBe(baseUrl);
      return { kind: 'available', username: '', password: token };
    },
  };
  const account = { service: { pluginId: manifest.id, localId: AZURE_DEVOPS_CONNECTED_ACCOUNT_ID }, accountId };
  const fixture = await startPrivateReviewWorkspaceFixture({
    cloneUrl, branch, hostingServices,
    authorizationHeader: encodeAzureDevOpsPatAuthorization(privateRepositoryPat),
    account: { providerId: AZURE_DEVOPS_SCM_HOSTING_PROVIDER_ID, account },
  });
  onTestFinished(() => fixture.close());

  const normalized = normalizeAzureDevOpsBaseUrl(baseUrl);
  if (!normalized.ok) throw new Error('Azure Server fixture address is invalid');
  const { origin } = normalized;
  const source = { pluginId: manifest.id, localId: AZURE_DEVOPS_TRIAGE_CONTRIBUTION_ID };
  const providerAuthorization = encodeAzureDevOpsPatAuthorization(token);
  const request = TriagePrepareReviewWorkspaceInputV1Schema.parse({
    v: 1,
    instance: {
      v: 1,
      instance: { source, sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05' },
      binding: { purpose: AZURE_DEVOPS_TRIAGE_PURPOSE, account },
      localInstanceKey: baseUrl,
      configuration: encodeAzureSourceConfiguration(origin),
    },
    entryRef: {
      source, kindId: AZURE_DEVOPS_TRIAGE_KIND_ID, entryId: '17',
      collisionScope: buildAzureCollisionScope({ origin, repositoryId }),
    },
    lastKnownLocator: { v: 1, routingToken: buildAzureRepositoryKey({
      organizationOrCollection: origin.organizationOrCollection, forgeHostId: origin.forgeHostId,
      projectName: 'Payments', repositoryName: 'checkout',
    }) },
    observed: { baseSha: fixture.baseSha, headSha: fixture.headSha, nativeRevision: fixture.headSha, observedAtMs: 1_760_000_000_000 },
    workspace: { serverId: 'server-1', machineId: 'machine-1', rootPath: fixture.rootPath },
  });

  const result = await runAzureTriagePrepareReviewWorkspace({
    request,
    signal: new AbortController().signal,
    services: {
      actions: { execute: fixture.execute as ActionsService['execute'] },
      connectedAccounts: {
        async listAccounts() {
          return { status: 'complete', accounts: [{ account, displayName: accountId, state: 'connected',
            connectedAccountOrigins: [origin.requestOrigin], connectedAccountBases: [baseUrl] }] };
        },
        async getBinding() { return null; },
        async materializeListedAccount(input) {
          expect(input.account).toEqual(account);
          return { kind: 'httpHeaders', headers: { authorization: providerAuthorization } };
        },
      },
      now: () => 1_760_000_000_000,
      async transport(input) {
        expect(input.url).toContain(`${baseUrl}/Payments/_apis/git/repositories/checkout/pullrequests/17?`);
        expect(new Headers(input.headers).get('authorization')).toBe(providerAuthorization);
        return { status: 200, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify({
          pullRequestId: 17,
          repository: { id: repositoryId, name: 'checkout', remoteUrl: cloneUrl,
            project: { id: '5feb1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d', name: 'Payments' } },
          status: 'active',
          sourceRefName: `refs/heads/${branch}`,
          targetRefName: 'refs/heads/main',
          lastMergeSourceCommit: { commitId: fixture.headSha },
          lastMergeTargetCommit: { commitId: fixture.baseSha },
        }) };
      },
    },
  });

  if (canReadRepository) {
    expect(result, JSON.stringify({ result, requests: fixture.requests })).toMatchObject({
      kind: 'prepared',
      branch,
      created: true,
      currentness: { kind: 'currentAtObservedHead' },
      pullRequest: { number: 17 },
    });
    if (result.kind !== 'prepared') throw new Error('Expected the review worktree');
    expect(fixture.headAt(result.repositoryPath)).toBe(fixture.headSha);
    expect(fixture.requests).toContainEqual(expect.objectContaining({ hadAuthorizationHeader: true, status: 200 }));
  } else {
    expect(result).toMatchObject({ kind: 'unavailable', reason: 'scmResolver' });
    expect(fixture.requests).toContainEqual(expect.objectContaining({ hadAuthorizationHeader: true, status: 401 }));
  }
  expect(fixture.headAt(fixture.rootPath)).toBe(fixture.baseSha);
});
