import { installationRecipientAnswerFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { accountSettingsParse } from '@happier-dev/protocol';
import { listActionSpecs, getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import {
  createDeploymentCandidatePublicationV1,
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { ed25519 } from '@noble/curves/ed25519';

import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createHappierMcpServer } from './createHappierMcpServer';
import { createExternalMcpServer } from './createExternalMcpServer';
import { createSessionDaemonAuthorityFixture } from './runtime/sessionDaemonAuthority.testkit';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { handleActionsCommand } from '@/cli/commands/actions';

const installedAccountToken = `header.${Buffer.from(JSON.stringify({
  sub: 'installed-account',
  tokenEpoch: 1,
  provenance: { v: 1, kind: 'account', authority: 'present_user' },
})).toString('base64url')}.signature`;

const controller = {
  id: 'native-controller',
  kind: 'persistent',
  active: true,
  installationId: 'native-installation',
  installationPublicKey: Buffer.from(ed25519.getPublicKey(new Uint8Array(32).fill(21))).toString('base64'),
  revokedAt: null,
  replacedByMachineId: null,
  storageMode: 'plain',
  access: { custodian: { accountId: 'installed-account', displayName: 'Installed' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
};

const CORE_ACTION_IDS = [
  'projects.readiness.read',
  'deployments.environments.create',
  'deployments.deploy',
  'deployments.teardown',
  'deployments.observation.get',
  'deployments.logs.read',
  'deployments.targets.check',
] as const;

const TYPED_REFUSALS = [
  ['deployment_in_progress', { activeDeploymentId: 'dep-active-1' }],
  ['deployment_access_denied', { requesterAccountId: 'other-account', reason: 'cross_person_refused' }],
  ['stale_revision', { expectedRevision: 1, actualRevision: 4 }],
] as const;

function readJsonToolText(result: ReturnType<typeof CallToolResultSchema.parse>) {
  const part = result.content.find(item => item.type === 'text');
  if (!part || part.type !== 'text') throw new Error(`Missing text content: ${JSON.stringify(result)}`);
  return JSON.parse(part.text) as unknown;
}

describe('Deployments & Readiness surface parity across Internal MCP, External MCP, and CLI', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
  });

  it('exposes deployment and readiness Actions on both Internal MCP and External MCP via action_spec_search & action_spec_get', async () => {
    const allSpecs = listActionSpecs().filter(
      spec => spec.id.startsWith('deployments.') || spec.id.startsWith('projects.readiness.'),
    );
    expect(allSpecs).toHaveLength(57);

    const serverFeaturesSnapshot = {
      status: 'ready' as const,
      features: FeaturesResponseSchema.parse({
        features: { deployments: { enabled: true } },
        capabilities: { serverIdentity: { serverIdentityId: 'srv_relay' } },
      }),
    };
    const daemonExecutor = createActionExecutor({
      listContributedActionDefinitions: () => [],
      isActionEnabled: () => true,
    });
    const daemon = await createSessionDaemonAuthorityFixture({
      sessionId: 'agent-session-requester',
      execute: async (operation) => daemonExecutor.execute(operation.actionId as never, operation.input, {
        surface: operation.surface ?? 'agent',
        serverId: configuration.activeServerId,
        serverFeaturesSnapshot,
      }),
    });
    const internal = createHappierMcpServer(
      {
        sessionId: 'agent-session-requester',
        getServerBinding: () => ({ serverId: configuration.activeServerId, serverUrl: 'https://home.test' }),
        getServerFeaturesSnapshot: () => serverFeaturesSnapshot,
        getMetadataSnapshot: () => createTestMetadata(),
        rpcHandlerManager: { invokeLocal: async () => null, registerHandler() {} },
        updateMetadata() {},
        getActiveTurnAdmissionWitness: () => ({
          turnId: 'turn-search',
          inputId: 'input-search',
          userMessageSeq: 1,
          userMessageSeqs: [1],
          agentStartCaller: { kind: 'session', sessionId: 'agent-session-requester', starterDepth: 0, turnDepth: 0 },
        }),
      } as Parameters<typeof createHappierMcpServer>[0],
      {
        credentials: { token: installedAccountToken, encryption: null, credentialProvenance: 'stored_session' },
        authorityScope: 'account',
        accountSettings: accountSettingsParse({}),
        pluginToolCatalog: [],
      },
    );

    const external = createExternalMcpServer({
      credentials: { token: installedAccountToken, encryption: null, credentialProvenance: 'stored_session' },
      machineId: controller.id,
      daemonControlTarget: null,
      serverFeaturesSnapshot,
    });

    const internalClient = new Client({ name: 'internal-mcp-parity', version: '1' });
    const externalClient = new Client({ name: 'external-mcp-parity', version: '1' });
    const [intServerT, intClientT] = InMemoryTransport.createLinkedPair();
    const [extServerT, extClientT] = InMemoryTransport.createLinkedPair();
    try {
      await internal.mcp.connect(intServerT);
      await internalClient.connect(intClientT);
      await external.mcp.connect(extServerT);
      await externalClient.connect(extClientT);

      const deploySearch = readJsonToolText(CallToolResultSchema.parse(await internalClient.callTool({
        name: 'action_spec_search',
        arguments: { query: 'deployments.deploy', limit: 20 },
      }))) as { actionSpecs?: Array<{ id: string }>; items?: Array<{ id: string }> };
      const deployList = deploySearch.actionSpecs ?? deploySearch.items ?? [];
      expect(deployList.some(s => s.id === 'deployments.deploy'), `internal search deployments.deploy: ${JSON.stringify(deploySearch)}`).toBe(true);

      const readinessSearch = readJsonToolText(CallToolResultSchema.parse(await internalClient.callTool({
        name: 'action_spec_search',
        arguments: { query: 'projects.readiness.read', limit: 20 },
      }))) as { actionSpecs?: Array<{ id: string }>; items?: Array<{ id: string }> };
      const readinessList = readinessSearch.actionSpecs ?? readinessSearch.items ?? [];
      expect(readinessList.some(s => s.id === 'projects.readiness.read'), `internal search readiness: ${JSON.stringify(readinessSearch)}`).toBe(true);

      for (const actionId of CORE_ACTION_IDS) {
        for (const [label, client] of [['internal', internalClient], ['external', externalClient]] as const) {
          const reply = CallToolResultSchema.parse(await client.callTool({
            name: 'action_spec_get',
            arguments: { id: actionId },
          }));
          expect(reply.isError, `${label} action_spec_get ${actionId}: ${JSON.stringify(reply)}`).not.toBe(true);
          const payload = readJsonToolText(reply) as { actionSpec?: { id: string } };
          expect(payload.actionSpec?.id).toBe(actionId);
        }
      }
    } finally {
      await internalClient.close();
      await externalClient.close();
      await internal.mcp.close();
      await external.mcp.close();
      await daemon.close();
    }
  });

  it('propagates agent session requester context and passes typed refusals unchanged through Internal MCP', async () => {
    const receivedOperations: Array<{ actionId: string; surface?: string; turnId?: string }> = [];
    let nextOutcome: unknown = { ok: true, result: { serverId: configuration.activeServerId, projectId: 'proj-1', status: 'ready', facts: [] } };

    const daemon = await createSessionDaemonAuthorityFixture({
      sessionId: 'agent-session-requester',
      execute: async (operation) => {
        receivedOperations.push({
          actionId: operation.actionId,
          surface: operation.surface,
          turnId: operation.witness?.turnId,
        });
        return nextOutcome as never;
      },
    });

    const internal = createHappierMcpServer(
      {
        sessionId: 'agent-session-requester',
        getServerBinding: () => ({ serverId: configuration.activeServerId, serverUrl: 'https://home.test' }),
        getServerFeaturesSnapshot: () => ({
          status: 'ready',
          features: FeaturesResponseSchema.parse({
            features: { deployments: { enabled: true } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_relay' } },
          }),
        }),
        rpcHandlerManager: { invokeLocal: async () => null, registerHandler() {} },
        updateMetadata() {},
        getActiveTurnAdmissionWitness: () => ({
          turnId: 'turn-requester',
          inputId: 'input-requester',
          userMessageSeq: 1,
          userMessageSeqs: [1],
          agentStartCaller: { kind: 'session', sessionId: 'agent-session-requester', starterDepth: 0, turnDepth: 0 },
        }),
      } as Parameters<typeof createHappierMcpServer>[0],
      {
        credentials: { token: installedAccountToken, encryption: null, credentialProvenance: 'stored_session' },
        authorityScope: 'account',
        accountSettings: accountSettingsParse({}),
        pluginToolCatalog: [],
      },
    );

    const client = new Client({ name: 'internal-mcp-requester', version: '1' });
    const [serverT, clientT] = InMemoryTransport.createLinkedPair();
    try {
      await internal.mcp.connect(serverT);
      await client.connect(clientT);

      const readinessInput = getActionSpec('projects.readiness.read').inputSchema.parse({
        serverId: configuration.activeServerId,
        machineId: controller.id,
        projectId: 'proj-1',
        environments: [],
      });
      const readinessReply = CallToolResultSchema.parse(await client.callTool({
        name: 'action_execute',
        arguments: { actionId: 'projects.readiness.read', input: readinessInput },
      }));
      expect(readinessReply.isError, JSON.stringify(readinessReply)).not.toBe(true);
      expect(readJsonToolText(readinessReply)).toEqual({
        serverId: configuration.activeServerId,
        projectId: 'proj-1',
        status: 'ready',
        facts: [],
      });
      expect(receivedOperations.at(-1)).toEqual({
        actionId: 'projects.readiness.read',
        surface: 'agent',
        turnId: 'turn-requester',
      });

      for (const [errorCode, details] of TYPED_REFUSALS) {
        nextOutcome = { ok: false, errorCode, error: `Refused: ${errorCode}`, details };
        const deployInput = getActionSpec('deployments.deploy').inputSchema.parse({
          serverId: configuration.activeServerId,
          environmentId: 'staging',
          targetLinkId: 'runtime-link',
          requestKey: `req-${errorCode}`,
        });
        const refused = CallToolResultSchema.parse(await client.callTool({
          name: 'action_execute',
          arguments: { actionId: 'deployments.deploy', input: deployInput },
        }));
        expect(refused.isError).toBe(true);
        expect(readJsonToolText(refused)).toMatchObject({
          errorCode,
          error: `Refused: ${errorCode}`,
          details,
        });
      }
    } finally {
      await client.close();
      await internal.mcp.close();
      await daemon.close();
    }
  });

  it('passes typed deployment refusals unchanged through External MCP without generic masking', async () => {
    const serverId = configuration.activeServerId;
    const environment = createDeploymentEnvironmentHeaderV1({
      id: 'staging',
      serverId,
      projectSourceId: 'source',
      controllerMachineId: controller.id,
    });
    let currentRefusal: readonly [string, Record<string, unknown>] = TYPED_REFUSALS[0];

    const home = createServer(async (request, response) => {
      response.setHeader('content-type', 'application/json');
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      if (path === '/v1/account/encryption/currentness') {
        response.end(JSON.stringify({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
      } else if (path === '/v1/account/encryption') {
        response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
      } else if (path === `/v1/machines/${controller.id}`) {
        response.end(JSON.stringify({ machine: controller }));
      } else if (path === `/v1/deployments/environments/${environment.id}`) {
        response.end(JSON.stringify({ ok: true, environment, targetLinks: [] }));
      } else if (path.startsWith('/v1/actions/deployments.deploy')) {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const carrier = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        const requestId = carrier.envelope.requestId!;
        if (path.endsWith('/execution-authorization')) {
          const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(carrier.envelope);
          response.end(JSON.stringify(ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: 'native-home-proof',
            installationRecipient: installationRecipientAnswerFixture({ publicKey: ed25519.getPublicKey(new Uint8Array(32).fill(21)) }, controller.installationId),
            binding: {
              accountId: 'installed-account',
              authentication: { kind: 'account', tokenEpoch: 1 },
              accountEncryptionMode: 'plain',
              serverIdentityId: 'srv_relay',
              custodianAccountId: 'installed-account',
              machineId: controller.id,
              installationId: controller.installationId,
              actionId: 'deployments.deploy',
              requestId,
              target: carrier.envelope.target,
              requestEnvelopeDigest,
              deploymentCandidatePublication: createDeploymentCandidatePublicationV1({
                accountId: 'installed-account',
                serverIdentityId: 'srv_relay',
                actionId: 'deployments.deploy',
                requestId,
                requestEnvelopeDigest,
                environmentId: environment.id,
                source: { id: environment.projectSourceId, revision: 1 },
              }),
            },
          })));
        } else {
          const [errorCode, details] = currentRefusal;
          response.end(JSON.stringify({
            v: 1,
            actionId: 'deployments.deploy',
            requestId,
            execution: { ok: false, errorCode, error: `Refused: ${errorCode}`, details },
          }));
        }
      } else {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: `unexpected:${request.method}:${path}` }));
      }
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Missing Home address');
    const serverHttpBaseUrl = `http://127.0.0.1:${address.port}`;

    const { mcp } = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createExternalMcpServer({
      credentials: { token: installedAccountToken, encryption: null, credentialProvenance: 'stored_session' },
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
    const client = new Client({ name: 'external-mcp-refusal-parity', version: '1' });
    const [serverT, clientT] = InMemoryTransport.createLinkedPair();
    try {
      await mcp.connect(serverT);
      await client.connect(clientT);
      for (const refusal of TYPED_REFUSALS) {
        currentRefusal = refusal;
        const [errorCode, details] = refusal;
        const reply = CallToolResultSchema.parse(await client.callTool({
          name: 'action_execute',
          arguments: {
            actionId: 'deployments.deploy',
            input: { serverId, environmentId: environment.id, targetLinkId: 'runtime-link', requestKey: `req-${errorCode}` },
          },
        }));
        expect(reply.isError).toBe(true);
        expect(readJsonToolText(reply)).toMatchObject({
          errorCode,
          error: `Refused: ${errorCode}`,
          details,
        });
      }
    } finally {
      await client.close();
      await mcp.close();
      home.closeAllConnections();
      await new Promise<void>(resolve => home.close(() => resolve()));
    }
  });

  it('passes typed deployment refusals unchanged through CLI actions invoke --json without generic masking', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(FeaturesResponseSchema.parse({
      features: { deployments: { enabled: true } },
      capabilities: { serverIdentity: { serverIdentityId: 'srv_relay' } },
    }))));
    for (const [errorCode, details] of TYPED_REFUSALS) {
      let stdout = '';
      vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, ...rest: unknown[]) => {
        stdout += String(chunk);
        const cb = rest.find(arg => typeof arg === 'function') as (() => void) | undefined;
        if (cb) cb();
        return true;
      }) as typeof process.stdout.write);
      const prevExitCode = process.exitCode;
      process.exitCode = undefined;
      try {
        await handleActionsCommand(
          [
            'invoke',
            'deployments.deploy',
            '--input-json',
            JSON.stringify({
              serverId: configuration.activeServerId,
              environmentId: 'staging',
              targetLinkId: 'runtime-link',
              requestKey: `cli-req-${errorCode}`,
            }),
            '--json',
          ],
          {
            readCredentialsFn: async () => ({ token: installedAccountToken, encryption: null, credentialProvenance: 'stored_session' }),
            readCredentialsForServerIdFn: async () => ({ token: installedAccountToken, encryption: null, credentialProvenance: 'stored_session' }),
            createExecutorFn: () => ({
              execute: async () => ({
                ok: false as const,
                errorCode,
                error: `Refused: ${errorCode}`,
                details,
              }),
              resolveSessionTarget: async () => { throw new Error('Unexpected session target read'); },
            }),
          },
        );
      } finally {
        process.exitCode = prevExitCode;
        vi.restoreAllMocks();
      }
      const envelope = JSON.parse(stdout) as Record<string, unknown>;
      expect(envelope).toMatchObject({
        ok: false,
        error: {
          code: errorCode,
          message: `Refused: ${errorCode}`,
          details,
        },
      });
    }
  });
});
