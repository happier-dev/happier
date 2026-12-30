import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { createSessionWithCiphertexts } from '../../src/testkit/sessions';
import { connectExternalMcp, parseToolJson, type ExternalMcpClient } from '../../src/testkit/externalMcp';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { resolveCliTestLaunchSpec, shouldUseCliSourceEntrypoint, type CliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

async function createScenario(): Promise<{
  authToken: string;
  cliLaunch: CliTestLaunchSpec;
  cliHome: string;
  secret: Uint8Array;
  person: Awaited<ReturnType<typeof connectUiPersonActionClient>>;
  server: StartedServer;
  serverBaseUrl: string;
  sessionId: string;
}> {
  const testDir = run.testDir(`external-mcp-approvals-${randomUUID()}`);

  const server = await startServerLight({ testDir, dbProvider: 'sqlite' });
  const serverBaseUrl = server.baseUrl;
  const auth = await createTestAuth(serverBaseUrl);

  const cliHome = resolve(join(testDir, 'cli-home'));
  const workspaceDir = resolve(join(testDir, 'workspace'));
  await mkdir(cliHome, { recursive: true });
  await mkdir(workspaceDir, { recursive: true });

  const secret = auth.accountSigningSeed;
  await seedCliAuthForTestAccount({ cliHome, serverUrl: serverBaseUrl, auth, mode: 'legacy' });

  await upsertEncryptedAccountSettingsV2({
    baseUrl: serverBaseUrl,
    token: auth.token,
    secret,
    settings: {
      schemaVersion: 2,
      actionsSettingsV1: {
        v: 1,
        actions: {
          'session.status.get': {
            enabled: true,
            disabledSurfaces: [],
            disabledPlacements: [],
            approvalRequiredSurfaces: ['mcp'],
          },
        },
      },
    },
  });

  const metadataCiphertextBase64 = encryptLegacyBase64(
    {
      path: workspaceDir,
      host: 'e2e',
      name: 'external-mcp-approvals',
      createdAt: Date.now(),
    },
    secret,
  );
  const { sessionId } = await createSessionWithCiphertexts({
    baseUrl: serverBaseUrl,
    token: auth.token,
    tag: `e2e-external-mcp-approvals-${randomUUID()}`,
    metadataCiphertextBase64,
    agentStateCiphertextBase64: null,
  });

  const cliLaunch = await resolveCliTestLaunchSpec(
    { testDir, env: shouldUseCliSourceEntrypoint(process.env) ? withWorkspaceSourceRuntime(process.env) : process.env },
    { snapshotDir: resolve(testDir, 'cli-runtime'), lockPath: resolve(testDir, 'cli-dist-build.lock') },
  );

  const person = await connectUiPersonActionClient({ serverUrl: serverBaseUrl, accountSecret: secret });

  return {
    person,
    authToken: auth.token,
    cliLaunch,
    cliHome,
    secret,
    server,
    serverBaseUrl,
    sessionId,
  };
}

type Scenario = Awaited<ReturnType<typeof createScenario>>;

const STATUS_CALL = 'session.status.get';

/** The caller gets the saved question at once; no tool call stays open until a person answers. */
async function askForStatus(scenario: Scenario, client: ExternalMcpClient): Promise<string> {
  const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(parseToolJson(await client.callTool({
    name: 'action_execute',
    arguments: { actionId: STATUS_CALL, input: { sessionId: scenario.sessionId, live: false } },
  })));
  // As the person's own App opens it.
  expect(await scenario.person.readStoredApproval(artifactId)).toMatchObject({
    status: 'open', actionId: STATUS_CALL, actionArgs: { sessionId: scenario.sessionId },
  });
  return artifactId;
}

async function decide(scenario: Scenario, artifactId: string, decision: 'approve' | 'reject'): Promise<void> {
  const decided = await scenario.person.executeConfirmed('approval.request.decide', { artifactId, decision }, {
    surface: 'ui', authority: 'present_user', serverId: scenario.person.serverId, actionCaller: { kind: 'host' },
  });
  if (!decided.ok) throw new Error(`Person decision refused (${decided.errorCode})`);
}

async function waitForExecutedOnce(scenario: Scenario, artifactId: string): Promise<void> {
  await waitFor(async () => (await scenario.person.readStoredApproval(artifactId))?.status === 'executed',
    { timeoutMs: 30_000, intervalMs: 250, context: 'approved session status read has run' });
  const request = await scenario.person.readStoredApproval(artifactId);
  expect(request).toMatchObject({ execution: { ok: true, result: { ok: true, session: { id: scenario.sessionId } } } });
  expect(request).not.toHaveProperty('executions');
}

describe('core e2e: external MCP approvals for session.status.get', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop().catch(() => {});
    server = null;
  });

  async function withCaller(use: (scenario: Scenario, client: ExternalMcpClient, disconnect: () => Promise<void>) => Promise<void>) {
    const scenario = await createScenario();
    server = scenario.server;
    const { client, transport, stderrLines } = await connectExternalMcp({
      cliLaunch: scenario.cliLaunch,
      sessionId: scenario.sessionId,
      cliHome: scenario.cliHome,
      serverBaseUrl: scenario.serverBaseUrl,
    });
    const disconnect = async () => {
      await transport.close().catch(() => {});
      await client.close().catch(() => {});
    };
    try {
      await use(scenario, client, disconnect);
    } catch (error) {
      throw Object.assign(new Error(`external mcp stdio server failed (stderr follows)\n\n${stderrLines.join('')}`), { cause: error });
    } finally {
      await scenario.person.close();
      await disconnect();
      await scenario.cliLaunch.cleanup?.();
    }
  }

  it('gives the caller the saved question at once and its result after a person approves', async () => {
    await withCaller(async (scenario, client) => {
      expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('action_execute');
      const artifactId = await askForStatus(scenario, client);
      await decide(scenario, artifactId, 'approve');
      await waitForExecutedOnce(scenario, artifactId);

      expect(parseToolJson(await client.callTool({
        name: 'action_execute', arguments: { actionId: 'approval.request.get', input: { artifactId } },
      }))).toMatchObject({ request: { status: 'executed', execution: { ok: true, result: { session: { id: scenario.sessionId } } } } });
    });
  }, 240_000);

  it('tells the caller about a rejection and never reads the status', async () => {
    await withCaller(async (scenario, client) => {
      const artifactId = await askForStatus(scenario, client);
      await decide(scenario, artifactId, 'reject');

      const request = await scenario.person.readStoredApproval(artifactId);
      expect(request).toMatchObject({ status: 'rejected' });
      expect(request).not.toHaveProperty('execution');
      expect(parseToolJson(await client.callTool({
        name: 'action_execute', arguments: { actionId: 'approval.request.get', input: { artifactId } },
      }))).toMatchObject({ request: { status: 'rejected' } });
    });
  }, 240_000);

  it('runs the approved request when its caller disconnected before the approval', async () => {
    await withCaller(async (scenario, client, disconnect) => {
      const artifactId = await askForStatus(scenario, client);
      await disconnect();
      await decide(scenario, artifactId, 'approve');
      await waitForExecutedOnce(scenario, artifactId);
    });
  }, 240_000);
});
