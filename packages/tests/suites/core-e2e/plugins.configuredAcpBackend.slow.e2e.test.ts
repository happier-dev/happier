import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as personActionClient from '@happier-tests/ui-action-client';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { installVersionedPayload, resolveFirstPartyInstallLayout } from '@happier-dev/cli-common/firstPartyRuntime';

import { createRunDirs } from '../../src/testkit/runDir';
import { readEncryptedAccountWritePolicy } from '../../src/testkit/accountSettings';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { decryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { fetchMessagesSince } from '../../src/testkit/sessions';
import { unwrapSerializedJsonValue } from '../../src/testkit/unwrapSerializedJsonValue';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveAcpSdkTestRuntime } from '../../src/testkit/providers/acpSdkTestRuntime';
import { waitFor } from '../../src/testkit/timing';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { fetchJson } from '../../src/testkit/http';
import { runLoggedCommand } from '../../src/testkit/process/spawnProcess';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import {
  ACP_CATALOG_ROWS_ROUTE_V1,
  AcpCatalogRecordV1Schema,
  AcpCatalogRowMutationV1Schema,
  sealAcpCatalogContentV1,
} from '@happier-dev/protocol/acp/catalog/catalogRowsV1';

const run = createRunDirs({ runLabel: 'core' });

const ACP_STUB_PROVIDER_PATH = join(repoRootDir(), 'packages/tests/fixtures/acp-stub-provider/acp-stub-provider.mjs');
const { sdkEntry: ACP_SDK_ENTRY } = resolveAcpSdkTestRuntime(repoRootDir());
const seaExecutable = process.env.HAPPIER_E2E_CLI_SEA_SMOKE_EXECUTABLE;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

describe('core e2e: Account-configured Custom ACP Agent', () => {
  const testDir = run.testDir('account-configured-acp');
  let fixture: ProjectDaemonFixture;

  beforeAll(async () => {
    fixture = await startProjectDaemonFixture({
      testDir,
      dbProvider: 'sqlite',
      daemonAuthentication: 'existing-terminal',
      personActionSurface: 'coreAction',
      personActionClient,
    });
  });

  afterAll(async () => {
    await fixture?.stop();
  });

  it('uses the Account definition to launch the Custom ACP Agent and settles the first Pending input', async () => {
    const backendId = 'review-bot';
    const selection = buildConfiguredAcpAgentSelectionV1(backendId);

    const { server } = fixture;
    const account = await fixture.createAccount('custom-acp-owner');
    const { auth } = account;

    const catalogUrl = `${server.baseUrl}${ACP_CATALOG_ROWS_ROUTE_V1}`;
    const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
    const settings = await fetchJson<{ version: number }>(`${server.baseUrl}/v2/account/settings`, { headers });
    expect(settings.status).toBe(200);
    const writePolicy = await readEncryptedAccountWritePolicy({ baseUrl: server.baseUrl, token: auth.token });
    const material = {
      type: 'dataKey' as const,
      machineKey: auth.accountMachineKey,
      contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed),
    };
    const record = AcpCatalogRecordV1Schema.parse({
      v: 1,
      definitions: [{
        id: backendId,
        name: backendId,
        title: 'Review Bot',
        launch: { kind: 'command', command: process.execPath, args: [ACP_STUB_PROVIDER_PATH] },
        env: { HAPPIER_E2E_ACP_SDK_ENTRY: { t: 'literal', v: ACP_SDK_ENTRY } },
        capabilities: {
          supportsLoadSession: true,
          supportsModes: 'yes',
          supportsModels: 'yes',
          supportsConfigOptions: 'unknown',
          promptImageSupport: 'unknown',
        },
        createdAt: 1,
        updatedAt: 1,
      }],
    });
    const mutation = AcpCatalogRowMutationV1Schema.parse({
      expectedRevision: 'absent',
      source: 'fresh',
      sourceSettingsVersion: settings.data.version,
      content: sealAcpCatalogContentV1({
        writePolicy,
        record,
        mode: 'e2ee',
        material,
      }),
    });
    const saved = await fetchJson<unknown>(catalogUrl, { method: 'POST', headers, body: JSON.stringify(mutation) });
    expect(saved.status).toBe(200);
    expect(saved.data).toMatchObject({ status: 'updated' });

    const seaEnvironment = {
      NODE_OPTIONS: undefined,
      NODE_PATH: undefined,
      NODE_DISABLE_COMPILE_CACHE: undefined,
      NODE_COMPILE_CACHE: undefined,
      HAPPIER_STACK_QA_CLI_COMPILE_CACHE_DIR: undefined,
      HAPPIER_CLI_PACKAGE_ROOT: undefined,
      HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: undefined,
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: undefined,
      HAPPIER_FIRST_PARTY_INSTALL_HOME: join(testDir, 'install'),
    };
    let binary: string | undefined;
    if (seaExecutable) {
      // The shipped daemon activates bundled plugins only from a managed install.
      const processEnv = { ...process.env, HAPPIER_FIRST_PARTY_INSTALL_HOME: join(testDir, 'install') };
      const install = { componentId: 'happier-cli', releaseRing: 'stable', processEnv } as const;
      const { version: versionId } = JSON.parse(await readFile(join(repoRootDir(), 'apps/cli/package.json'), 'utf8')) as { version: string };
      await installVersionedPayload({ ...install, versionId, payloadRoot: dirname(resolve(seaExecutable)) });
      binary = join(resolveFirstPartyInstallLayout(install).versionsDir, versionId, basename(seaExecutable));
    }
    const machine = await fixture.enrollDaemon(account, binary
      ? { cliLaunchSpec: { command: binary, args: [], cwd: dirname(binary), env: seaEnvironment } }
      : undefined);
    const { daemon, workspaceDir } = machine;
    const controlToken = daemon.state.controlToken;
    if (!controlToken) throw new Error('Missing daemon control token');
    const daemonHeaders = { 'x-happier-daemon-token': controlToken, 'Content-Type': 'application/json' };
    const spawnUrl = `http://127.0.0.1:${daemon.state.httpPort}/spawn-session`;
    const absentSelection = buildConfiguredAcpAgentSelectionV1('absent-review-bot');
    const missingDefinitionRequest: RequestInit = {
      method: 'POST',
      headers: daemonHeaders,
      body: JSON.stringify({ directory: workspaceDir, agentTarget: absentSelection.agentTarget, spawnNonce: 'absent-acp-definition' }),
    };
    const refused = await fetchJson<unknown>(spawnUrl, missingDefinitionRequest);
    expect(refused.status, JSON.stringify(refused.data)).toBe(400);
    expect(refused.data).toMatchObject({
      success: false,
      errorCode: 'SPAWN_VALIDATION_FAILED',
      errorDetail: { kind: 'launch_error', code: 'ACP_CATALOG_UNAVAILABLE' },
    });
    const replayed = await fetchJson<unknown>(spawnUrl, missingDefinitionRequest);
    expect(replayed.status).toBe(refused.status);
    expect(replayed.data).toEqual(refused.data);

    const initialPrompt = 'ACP_STUB_USAGE_UPDATE=account-configured-acp-e2e';
    const spawned = await account.executeAsPerson('session.spawn_new', {
      executionTarget: machine.target,
      directory: { kind: 'path', path: workspaceDir },
      agentTarget: selection.agentTarget,
      connectedServices: { v: 2, bindingsByServiceId: {} },
      terminal: { mode: 'plain' },
      initialInput: { text: initialPrompt },
    });
    if (!spawned.ok) throw new Error(`Session spawn Action refused: ${spawned.errorCode}`);
    const created = SessionSpawnNewActionResultV1Schema.parse(spawned.result);
    if (created.type !== 'success') throw new Error(`Session launch failed: ${created.type}`);
    if (created.initialInput.status !== 'accepted') throw new Error(`Initial input: ${created.initialInput.status}`);
    const { sessionId } = created;
    const firstInputLocalId = created.initialInput.localId;

    const sessionAccess = {
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId,
      machineKeys: [material.machineKey],
      accountEncryptionMaterials: [material],
    };
    await waitFor(async () => {
      const { metadata } = await readDecryptedSessionMetadataV2(sessionAccess);
      const acpConfiguredBackend = metadata.acpConfiguredBackendV1;
      if (!isRecord(acpConfiguredBackend)) return false;
      return acpConfiguredBackend.backendId === backendId
        && acpConfiguredBackend.title === 'Review Bot'
        && metadata.flavor === selection.flavor;
    }, {
      timeoutMs: 60_000,
      intervalMs: 250,
      context: 'configured ACP owner metadata',
    });
    const { selectedSecret, selectedUsesDataKeyVariant } = await readDecryptedSessionMetadataV2(sessionAccess);
    if (!selectedSecret || !selectedUsesDataKeyVariant) {
      throw new Error('Expected the spawned Session to have its own content key');
    }

    await waitFor(async () => {
      const rows = await fetchMessagesSince({
        baseUrl: server.baseUrl,
        token: auth.token,
        sessionId,
        afterSeq: 0,
      });

      let matchingPromptRows = 0;
      let sawAcpResponse = false;

      for (const row of rows) {
        const decoded = unwrapSerializedJsonValue(decryptDataKeyBase64(row.content.c, selectedSecret));
        if (!isRecord(decoded)) continue;

        const content = isRecord(decoded.content) ? decoded.content : null;
        if (
          row.localId === firstInputLocalId
          && decoded.role === 'user'
          && content?.type === 'text'
          && content.text === initialPrompt
        ) {
          matchingPromptRows += 1;
        }

        if (decoded.role !== 'agent') continue;
        if (content?.type !== 'acp' || content.agentId !== selection.agentId) continue;
        const data = isRecord(content.data) ? content.data : null;
        if (data?.type !== 'message' || typeof data.message !== 'string') continue;
        if (data.message.includes('ACP_STUB_USAGE_UPDATE_DONE account-configured-acp-e2e')) {
          sawAcpResponse = true;
        }
      }

      return matchingPromptRows === 1 && sawAcpResponse;
    }, {
      timeoutMs: 90_000,
      intervalMs: 250,
      context: 'Account-configured ACP transcript markers',
    });

    await waitFor(async () => {
      const pending = await listPendingQueueV2({
        baseUrl: server.baseUrl,
        token: auth.token,
        sessionId,
      });
      return pending.status === 200
        && Array.isArray(pending.data.pending)
        && pending.data.pending.every((row) => row.localId !== firstInputLocalId);
    }, {
      timeoutMs: 60_000,
      intervalMs: 250,
      context: 'Account-configured ACP exact Pending first-input settlement',
    });

    if (binary) {
      const tmp = join(daemon.happyHomeDir, 'tmp');
      const candidates = (await readdir(tmp, { withFileTypes: true }))
        .filter(entry => entry.isDirectory() && /^agent-runtime-daemon-service-authorities(?:\.|$)/.test(entry.name));
      const matchingAuthorities: string[] = [];
      for (const candidate of candidates) {
        const directory = join(tmp, candidate.name);
        for (const file of await readdir(directory)) {
          if (!file.endsWith('.json')) continue;
          const path = join(directory, file);
          const document: unknown = JSON.parse(await readFile(path, 'utf8'));
          if (isRecord(document) && document.sessionId === sessionId) matchingAuthorities.push(path);
        }
      }
      expect(matchingAuthorities).toHaveLength(1);
      const [authority] = matchingAuthorities;
      if (!authority) throw new Error('SEA smoke Session has no active daemon authority');
      const smoke = join(repoRootDir(), 'scripts/pipeline/release/cli-sea-daemon-services-smoke.mjs');
      await runLoggedCommand({
        command: binary,
        args: [smoke, dirname(binary), authority, workspaceDir],
        cwd: dirname(binary),
        env: { ...process.env, ...seaEnvironment, HAPPIER_HOME_DIR: daemon.happyHomeDir },
        stdoutPath: join(testDir, 'sea-daemon-services.stdout.log'),
        stderrPath: join(testDir, 'sea-daemon-services.stderr.log'),
      });

      const workflow = 'plugin:happier.design/panel';
      const workflowStdout = join(testDir, 'sea-bundled-workflow.stdout.log');
      await runLoggedCommand({
        command: binary,
        args: ['workflow', 'definition', 'list', '--workflow', workflow, '--json'],
        cwd: workspaceDir,
        env: {
          ...process.env,
          ...seaEnvironment,
          HAPPIER_HOME_DIR: daemon.happyHomeDir,
          HAPPIER_SERVER_URL: server.baseUrl,
        },
        stdoutPath: workflowStdout,
        stderrPath: join(testDir, 'sea-bundled-workflow.stderr.log'),
      });
      const workflowResult: unknown = JSON.parse(await readFile(workflowStdout, 'utf8'));
      expect(workflowResult).toMatchObject({
        ok: true,
        data: { pluginWorkflows: [expect.objectContaining({
          workflow,
          pluginId: 'happier.design',
          definition: expect.any(Object),
        })] },
      });
      console.log('[cli-sea-daemon-services] bundled Design Workflow passed');
    }
  }, 240_000);
});
