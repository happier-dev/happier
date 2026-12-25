import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentTargetLinkHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { updateSettings } from '@/persistence';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createCliActionDeps } from './createCliActionDeps';

afterEach(() => vi.restoreAllMocks());

const DEPLOYED_SHA = '1c8e35ee3ce2cf6ad832a858e6ae251c71e2897e';
const REPOSITORY = {
  kind: 'github' as const,
  deployment: 'https://github.com',
  repository: 'hapier-qa/platforms-qa-1210-fork-133454',
};

function plainArtifactResponse(id: string, kind: string, title: string, body: unknown) {
  return {
    id,
    ownerAccountId: 'owner',
    access: 'owner',
    publicAudience: 'none',
    encryptionMode: 'plain',
    header: encodePlainArtifactStoredContent({ kind, title }),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }),
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('createCliActionDeps previewHead projection', () => {
  it('projects previewHead from the serving preview receipt for the plugin observer without exposing raw artifacts', async () => {
    await withConfiguredDaemonTestHome({
      prefix: 'happier-plugin-preview-head-',
      env: { HAPPIER_SERVER_URL: 'https://home.test', HAPPIER_WEBAPP_URL: 'https://home.test' },
    }, async () => {
      const profileId = configuration.activeServerId;
      await updateSettings(settings => ({
        ...settings,
        servers: {
          ...settings.servers,
          [profileId]: {
            id: profileId,
            name: 'Home',
            serverUrl: 'https://home.test',
            webappUrl: 'https://home.test',
            createdAt: 1,
            updatedAt: 1,
            lastUsedAt: 1,
            homeConnectionDescriptorAuthority: 'exact',
            homeConnectionDescriptor: {
              v: 1,
              homeServerIdentityId: 'srv_home',
              canonicalServerUrl: 'https://home.test',
              revision: 1,
              endpoints: [{ kind: 'https', url: 'https://home.test' }],
            },
          },
        },
      }));

      const provenance = {
        v: 1 as const,
        templateEnvironmentId: 'env-template',
        runtimeTargetLinkId: 'link-template',
        repository: REPOSITORY,
        pullRequestId: '5766841033',
        pullRequestNumber: 6,
        author: { id: 'author-1', login: 'qa-bot' },
        headRepository: REPOSITORY,
      };
      const baseEnv = createDeploymentEnvironmentDetailV1();
      const envDetail = createDeploymentEnvironmentDetailV1({
        environment: createDeploymentEnvironmentHeaderV1({
          id: 'env-preview',
          serverId: 'srv_home',
          projectSourceId: 'src-preview',
          owner: { kind: 'account', accountId: 'owner' },
          purpose: 'preview',
          runtimeTargetLinkId: 'link-preview',
          previewTemplateEnvironmentId: 'env-template',
          previewRepositoryId: 'src-preview',
          previewPullRequestId: '5766841033',
          previewTargetLinkId: 'link-template',
          contentArtifactId: 'art-env-preview',
        }),
        content: {
          ...baseEnv.content,
          previewProvenance: provenance,
        },
      });
      const receiptHeader = createDeploymentReceiptHeaderV1({
        id: 'dep-serving',
        environmentId: 'env-preview',
        targetLinkId: 'link-preview',
        operation: 'deploy',
        state: 'succeeded',
        contentArtifactId: 'art-dep-serving',
      });
      const baseReceipt = createDeploymentReceiptDetailV1();
      const receiptDetail = createDeploymentReceiptDetailV1({
        deployment: { ...receiptHeader, contentArtifactId: 'art-dep-serving' },
        content: {
          ...baseReceipt.content,
          sourceIntent: {
            kind: 'repository',
            projectSourceId: 'src-preview',
            sourceRevision: 1,
            sha: DEPLOYED_SHA,
            compose: { path: 'compose.yaml', services: ['web'], profiles: [] },
            pullRequestHead: { number: 6 },
          },
        },
      });
      const runtimeLink = DeploymentTargetLinkHeaderV1Schema.parse({
        v: 1,
        id: 'link-preview',
        environmentId: 'env-preview',
        revision: 1,
        role: 'runtime',
        source: { kind: 'host', id: 'own-server' },
        targetKind: 'ownServer',
        state: 'deployed',
        machines: ['machine-runtime'],
        members: [{ machineId: 'machine-runtime', installationId: 'inst-1', state: 'active' }],
        activeDeploymentId: 'dep-serving',
        contentArtifactId: 'art-link-preview',
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
        createdByAccountId: 'owner',
        createdAtMs: 1,
        updatedAtMs: 1,
      });

      const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
      const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };

      vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith('/account/encryption/currentness')) {
          return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
        }
        if (path.endsWith('/account/encryption')) {
          return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        }
        if (path === '/v1/artifacts/art-env-preview') {
          return {
            status: 200,
            data: plainArtifactResponse('art-env-preview', DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, envDetail.content.name, envDetail.content),
          };
        }
        if (path === '/v1/artifacts/art-dep-serving') {
          return {
            status: 200,
            data: plainArtifactResponse('art-dep-serving', DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, 'Deployment receipt', receiptDetail.content),
          };
        }
        throw new Error(`Unexpected GET ${path}`);
      });

      let activeDeploymentId: string | undefined = 'dep-serving';
      vi.spyOn(axios, 'request').mockImplementation(async request => {
        const path = new URL(request.url!).pathname;
        if (request.method?.toUpperCase() === 'GET' && path === '/v1/deployments/receipts/dep-serving') {
          return { status: 200, data: { ok: true, deployment: receiptHeader } };
        }
        if (request.method?.toUpperCase() === 'GET' && path === '/v1/deployments/environments/env-preview') {
          return {
            status: 200,
            data: {
              ok: true,
              environment: envDetail.environment,
              targetLinks: [{ ...runtimeLink, ...(activeDeploymentId ? { activeDeploymentId } : {}) }],
            },
          };
        }
        throw new Error(`Unexpected request ${request.method} ${path}`);
      });

      const deps = createCliActionDeps({
        token,
        credentials,
        sessionId: '',
        mode: 'plain',
        ctx: null,
        serverId: profileId,
        serverIdentityId: 'srv_home',
        serverHttpBaseUrl: 'https://home.test',
      });
      const context: ActionExecutorContext = {
        surface: 'plugin',
        authority: 'account_automation',
        runtimeAccountId: 'owner',
        actionRequestId: 'preview-head-check',
        actionCaller: {
          kind: 'plugin',
          pluginId: 'happier.scm.github',
          contributionLocalId: 'automation/run-repository-event-source-attempt-v1',
          contributionQualifiedId: 'happier.scm.github/actions/automation/run-repository-event-source-attempt-v1',
          occurrenceId: 'current',
        },
      };

      const projected = await deps.deploymentAction!('deployments.receipts.get', {
        serverId: 'srv_home',
        environmentId: 'env-preview',
        deploymentId: 'dep-serving',
        projection: 'previewHead',
      }, context);

      expect(projected).toMatchObject({
        ok: true,
        deployment: { id: 'dep-serving', state: 'succeeded' },
        previewHead: {
          templateEnvironmentId: 'env-template',
          repository: REPOSITORY,
          pullRequestId: '5766841033',
          pullRequestNumber: 6,
          deployedSha: DEPLOYED_SHA,
        },
      });

      // Superseded serving deployment omits previewHead.
      activeDeploymentId = 'dep-newer';
      const superseded = await deps.deploymentAction!('deployments.receipts.get', {
        serverId: 'srv_home',
        environmentId: 'env-preview',
        deploymentId: 'dep-serving',
        projection: 'previewHead',
      }, context);

      expect(superseded).toMatchObject({ ok: true, deployment: { id: 'dep-serving' } });
      expect(superseded).not.toHaveProperty('previewHead');
    });
  });
});
