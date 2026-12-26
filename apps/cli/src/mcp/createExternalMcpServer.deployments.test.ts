import { installationRecipientAnswerFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, projectDeploymentPreparationAdmissionV1, projectExternalActionDeploymentMetadataEnvironmentIdV1, projectExternalActionDeploymentNativeEnvelopeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { DeploymentMoveToRepositoryInputV1Schema, DeploymentTemplateInstantiateInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { ed25519 } from '@noble/curves/ed25519';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createExternalMcpServer } from './createExternalMcpServer';
import { readControllerDeploymentDispatch } from '@/session/actions/controllerDeploymentDispatch';

const accountToken = `header.${Buffer.from(JSON.stringify({
  sub: 'deployment-owner',
  tokenEpoch: 1,
  provenance: { v: 1, kind: 'account', authority: 'present_user' },
})).toString('base64url')}.signature`;
const accountCredentials = { token: accountToken, encryption: null, credentialProvenance: 'stored_session' } as const;

const controller = {
  id: 'native-controller',
  kind: 'persistent',
  active: true,
  installationId: 'native-installation',
  installationPublicKey: Buffer.from(ed25519.getPublicKey(new Uint8Array(32).fill(21))).toString('base64'),
  revokedAt: null,
  replacedByMachineId: null,
  storageMode: 'plain',
  access: { custodian: { accountId: 'deployment-owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
};

const workspaceMachine = {
  ...controller,
  id: 'repository-daemon',
  installationId: 'repository-installation',
};

const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/app' };

describe('standalone non-PAT MCP deployment controller dispatch', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
    withdrawActiveProjectAccountRowsSnapshot();
  });

  it.each([
    'deployments.templates.instantiate',
    'deployments.environments.moveToRepository',
    'deployments.backups.run',
    'deployments.backups.restore',
    'deployments.environments.create:preview',
    'deployments.environments.create:authored',
  ] as const)('dispatches %s to its resolved controller via Home signed root on non-PAT External MCP', async scenario => {
    const serverId = configuration.activeServerId;
    const actionId = scenario.startsWith('deployments.environments.create')
      ? 'deployments.environments.create'
      : scenario;
    const expectedMachine = scenario === 'deployments.environments.moveToRepository' ? workspaceMachine : controller;
    const environment = createDeploymentEnvironmentHeaderV1({
      id: 'staging',
      serverId,
      projectSourceId: 'source',
      controllerMachineId: controller.id,
    });
    const workspace = {
      id: 'repository-workspace',
      serverId,
      machineId: workspaceMachine.id,
      rootPath: '/repository/app',
      createdAtMs: 1,
      repositoryIdentity: repository,
      source: { sourceId: 'source', revision: 1 },
    };
    const input = scenario === 'deployments.templates.instantiate'
      ? DeploymentTemplateInstantiateInputV1Schema.parse({
          mode: 'apply',
          serverId,
          machineId: 'remote-runtime',
          projectSourceId: 'source',
          templateRef: { sourceId: 'apps', itemId: 'app', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
          environment: { kind: 'create', name: 'App', requestKey: 'create-app', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: controller.id },
          target: { kind: 'new', installationId: 'runtime-installation' },
          bindings: [],
          destination: { kind: 'stored' },
        })
      : scenario === 'deployments.environments.moveToRepository'
      ? DeploymentMoveToRepositoryInputV1Schema.parse({
          mode: 'preview',
          serverId,
          environmentId: environment.id,
          definition: { contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` },
          path: 'compose.yaml',
          workspace: { kind: 'workspace-ref', serverId, id: workspace.id },
          repository,
          baseCommit: 'a'.repeat(40),
          baseBranch: 'main',
        })
      : scenario === 'deployments.backups.run'
      ? {
          serverId,
          environmentId: environment.id,
          machineId: controller.id,
          installationId: controller.installationId,
          targetLinkId: 'managed-postgres-link',
          expectedRevision: 1,
          configRevision: 1,
        }
      : scenario === 'deployments.backups.restore'
      ? {
          mode: 'prepare',
          serverId,
          environmentId: environment.id,
          machineId: controller.id,
          installationId: controller.installationId,
          targetLinkId: 'runtime-link',
          deploymentId: 'dep-1',
          expectedRevision: 1,
          source: { kind: 'repository', snapshotId: 'snap-1' },
          destination: { kind: 'volume', service: 'app', volume: 'data' },
        }
      : scenario === 'deployments.environments.create:preview'
      ? {
          mode: 'apply',
          serverId,
          projectSourceId: 'source',
          requestKey: 'create-preview',
          name: 'pr-17',
          protection: 'nonProduction',
          purpose: 'preview',
          deployerMode: 'managers',
          preview: {
            templateEnvironmentId: environment.id,
            expectedTemplateRevision: 1,
            runtimeTargetLinkId: 'template-runtime',
            pullRequestId: '17',
            headSha: 'a'.repeat(40),
            provenance: {
              v: 1,
              templateEnvironmentId: environment.id,
              runtimeTargetLinkId: 'template-runtime',
              repository,
              headRepository: { ...repository, repository: 'contributor/app' },
              pullRequestId: '17',
              pullRequestNumber: 17,
              author: { id: 'contributor', login: 'contributor' },
            },
          },
        }
      : {
          mode: 'apply',
          serverId,
          projectSourceId: 'source',
          name: 'App',
          requestKey: 'create-authored',
          protection: 'nonProduction',
          purpose: 'standard',
          deployerMode: 'managers',
          controllerMachineId: controller.id,
          definition: {
            from: 'catalogApp',
            templateRef: { sourceId: 'apps', itemId: 'app', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
          },
          firstTargetLink: { machines: [{ machineId: controller.id, installationId: controller.installationId }] },
          bindings: [],
          domainBindings: [],
        };

    const deliveries: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>[] = [];
    const explicitlyAddressed = scenario === 'deployments.backups.run' || scenario === 'deployments.backups.restore';
    const home = createServer(async (request, response) => {
      try {
        response.setHeader('content-type', 'application/json');
        const path = new URL(request.url ?? '/', 'http://localhost').pathname;
        if (path === '/v1/account/encryption/currentness') {
          response.end(JSON.stringify({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
        } else if (path === '/v1/account/encryption') {
          response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
        } else if (path === '/v1/machines') {
          response.end(JSON.stringify([controller, workspaceMachine]));
        } else if (path === `/v1/machines/${expectedMachine.id}`) {
          response.end(JSON.stringify({ machine: expectedMachine }));
        } else if (path === `/v1/deployments/environments/${environment.id}`) {
          response.end(JSON.stringify({ ok: true, environment, targetLinks: [] }));
        } else if (path === '/v1/deployments/environments' && request.method === 'GET') {
          response.end(JSON.stringify({ ok: true, items: [], coverage: 'complete', nextCursor: null }));
        } else if (path.startsWith('/v1/account/project-rows/')) {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(Buffer.from(chunk));
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const rows = projectAccountRowsReadHttpResponse([createPlainProjectAccountRefRow(workspace)], `http://localhost${path}`, body);
          response.statusCode = rows.status;
          response.end(JSON.stringify(rows.data));
        } else if (path.startsWith(`/v1/actions/${actionId}`)) {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(Buffer.from(chunk));
          const carrier = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          const requestId = carrier.envelope.requestId!;
          if (path.endsWith('/execution-authorization')) {
            const deploymentNativeAdmission = projectExternalActionDeploymentNativeEnvelopeAdmissionV1({ actionId, envelope: carrier.envelope });
            const environmentId = deploymentNativeAdmission?.environmentId
              ?? projectExternalActionDeploymentMetadataEnvironmentIdV1(actionId, input);
            response.end(JSON.stringify(ExternalActionExecutionAuthorizationV1Schema.parse({
              v: 1,
              token: 'native-home-proof',
              installationRecipient: installationRecipientAnswerFixture({ publicKey: ed25519.getPublicKey(new Uint8Array(32).fill(21)) }, expectedMachine.installationId),
              binding: {
                accountId: 'deployment-owner',
                authentication: { kind: 'account', tokenEpoch: 1 },
                accountEncryptionMode: 'plain',
                serverIdentityId: 'srv_relay',
                custodianAccountId: 'deployment-owner',
                machineId: expectedMachine.id,
                installationId: expectedMachine.installationId,
                actionId,
                requestId,
                target: carrier.envelope.target,
                ...(environmentId ? { environmentId } : {}),
                ...(deploymentNativeAdmission ? { deploymentNativeAdmission } : {}),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(carrier.envelope),
                ...(actionId === 'deployments.environments.create' || actionId === 'deployments.templates.instantiate'
                  ? { deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input) } : {}),
              },
            })));
          } else {
            deliveries.push(carrier);
            response.end(JSON.stringify({
              v: 1,
              actionId,
              requestId,
              execution: { ok: true, result: { kind: 'approval_request_created', artifactId: `review-${actionId}`, actionId } },
            }));
          }
        } else {
          request.resume();
          response.statusCode = 404;
          response.end(JSON.stringify({ error: `unexpected_route:${request.method}:${path}` }));
        }
      } catch (error) {
        response.statusCode = 500;
        response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Missing Home address');
    const serverHttpBaseUrl = `http://127.0.0.1:${address.port}`;
    const { mcp } = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createExternalMcpServer({
      credentials: accountCredentials,
      machineId: 'ambient-invoker',
      daemonControlTarget: null,
      serverFeaturesSnapshot: {
        status: 'ready',
        features: FeaturesResponseSchema.parse({
          features: { deployments: { enabled: true } },
          capabilities: { serverIdentity: { serverIdentityId: 'srv_relay' } },
        }),
      },
    }));
    const client = new Client({ name: `mcp-deploy-${scenario}`, version: '1' });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    try {
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);
      const result = CallToolResultSchema.parse(await client.callTool({
        name: 'action_execute',
        arguments: { actionId, input, ...(explicitlyAddressed ? { machineId: expectedMachine.id } : {}) },
      }));
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      const content = result.content.find(item => item.type === 'text');
      expect(content?.type === 'text' ? JSON.parse(content.text) : null).toEqual({
        kind: 'approval_request_created',
        artifactId: `review-${actionId}`,
        actionId,
      });
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]!.machineId).toBe(expectedMachine.id);
      expect(deliveries[0]!.envelope.target).toEqual({ kind: 'machine', machineId: expectedMachine.id });
      if (scenario === 'deployments.backups.run') {
        expect(deliveries[0]!.executionAuthorization?.binding).toMatchObject({
          requestId: deliveries[0]!.envelope.requestId,
          deploymentNativeAdmission: {
            kind: 'backup', environmentId: environment.id, targetLinkId: 'managed-postgres-link',
            machineId: controller.id, installationId: controller.installationId,
          },
        });
        const refused = await client.callTool({ name: 'action_execute', arguments: {
          actionId, input, machineId: workspaceMachine.id,
        } });
        expect(refused).toMatchObject({ isError: true, content: [expect.objectContaining({ text: expect.stringContaining('target_not_local') })] });
        expect(deliveries).toHaveLength(1);
      }
    } finally {
      await client.close();
      await mcp.close();
      home.closeAllConnections();
      await new Promise<void>(resolve => home.close(() => resolve()));
    }
  });

  it('never admits PAT (api_token) credentials into host controller deployment dispatch on MCP', () => {
    const patCredentials = { token: accountToken, encryption: null, credentialProvenance: 'api_token' } as const;
    const serverId = configuration.activeServerId;
    const input = { serverId, environmentId: 'staging', targetLinkId: 'runtime-link', requestKey: 'pat-deploy' };
    expect(readControllerDeploymentDispatch({ credentials: patCredentials }, 'deployments.deploy', input, { surface: 'mcp' })).toBeNull();
    expect(readControllerDeploymentDispatch({ credentials: patCredentials }, 'deployments.backups.restore', {
      mode: 'prepare', serverId, environmentId: 'staging', machineId: controller.id,
      installationId: controller.installationId, targetLinkId: 'runtime-link', deploymentId: 'dep-1',
      expectedRevision: 1, source: { kind: 'repository', snapshotId: 'snap-1' },
    }, { surface: 'mcp' })).toBeNull();
  });

  it('admits agent surface for host controller deployment updates while still rejecting PAT credentials', () => {
    const patCredentials = { token: accountToken, encryption: null, credentialProvenance: 'api_token' } as const;
    const serverId = configuration.activeServerId;
    const updateInput = {
      serverId, environmentId: 'staging', expectedRevision: 1,
      contentArtifactId: 'artifact-1', contentHeaderVersion: 1, contentBodyVersion: 1,
      patch: { previewTemplate: { enabled: false } },
    };
    expect(readControllerDeploymentDispatch({ credentials: accountCredentials }, 'deployments.environments.update', updateInput, { surface: 'agent' }))
      .toEqual({ actionId: 'deployments.environments.update', caller: 'host' });
    expect(readControllerDeploymentDispatch({ credentials: patCredentials }, 'deployments.environments.update', updateInput, { surface: 'agent' }))
      .toBeNull();
  });
});
