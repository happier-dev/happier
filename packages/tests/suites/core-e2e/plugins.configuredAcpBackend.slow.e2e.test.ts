import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { afterAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

describe('core e2e: Account-configured Custom ACP Agent', () => {
  let fixture: ProjectDaemonFixture | undefined;

  afterAll(async () => {
    await fixture?.stop();
  });

  it('uses the Account definition to launch the Custom ACP Agent and settles the first Pending input', async () => {
    const testDir = run.testDir('account-configured-acp');
    const backendId = 'review-bot';
    const selection = buildConfiguredAcpAgentSelectionV1(backendId);

    fixture = await startProjectDaemonFixture({
      testDir,
      dbProvider: 'sqlite',
      daemonAuthentication: 'existing-terminal',
      personActionSurface: 'coreAction',
    });
    const { server } = fixture;
    const account = await fixture.createAccount('custom-acp-owner');
    const { auth } = account;

    const catalogUrl = `${server.baseUrl}${ACP_CATALOG_ROWS_ROUTE_V1}`;
    const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
    const settings = await fetchJson<{ version: number }>(`${server.baseUrl}/v2/account/settings`, { headers });
    expect(settings.status).toBe(200);
    const writePolicy = await readEncryptedAccountWritePolicy({ baseUrl: server.baseUrl, token: auth.token });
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
        material: {
          type: 'dataKey',
          machineKey: auth.accountMachineKey,
          contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed),
        },
      }),
    });
    const saved = await fetchJson<unknown>(catalogUrl, { method: 'POST', headers, body: JSON.stringify(mutation) });
    expect(saved.status).toBe(200);
    expect(saved.data).toMatchObject({ status: 'updated' });

    const machine = await fixture.enrollDaemon(account);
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
      machineKeys: [auth.accountMachineKey],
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
  }, 240_000);
});
