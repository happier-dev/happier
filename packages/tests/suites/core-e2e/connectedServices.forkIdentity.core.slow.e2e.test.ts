import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  ConnectedServiceBindingsV2Schema,
  readBuiltInLegacyConnectedAccountServiceKeyIngress,
  RPC_METHODS,
  SessionForkRpcResultSchema,
} from '@happier-dev/protocol';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import {
  spawnConnectedCodexSession,
  startConnectedServicesCodexDaemon,
  startFakeTokenServer,
  type StartedConnectedServicesCodexDaemonFixture,
} from '../../src/testkit/connectedServicesCodexDaemon';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fetchJson } from '../../src/testkit/http';
import { type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { createTestAccountMachineRpcClient } from '../../src/testkit/syntheticAgent/rpcClient';

const run = createRunDirs({ runLabel: 'core' });

function readMaterializationIdentityId(metadata: Record<string, unknown>): string {
  const identity = metadata.connectedServiceMaterializationIdentityV1;
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) {
    throw new Error('Expected connectedServiceMaterializationIdentityV1 object');
  }
  const id = (identity as { id?: unknown }).id;
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new Error('Expected connectedServiceMaterializationIdentityV1.id');
  }
  return id;
}

async function postDataKeyUiTextMessage(params: {
  baseUrl: string;
  token: string;
  sessionId: string;
  sessionKey: Uint8Array;
  localId: string;
  text: string;
}): Promise<void> {
  const message = {
    role: 'user',
    content: { type: 'text', text: params.text },
    localId: params.localId,
    meta: { source: 'ui', sentFrom: 'e2e' },
  };
  const res = await fetchJson<{ didWrite?: unknown }>(`${params.baseUrl}/v2/sessions/${params.sessionId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': params.localId,
    },
    body: JSON.stringify({
      localId: params.localId,
      messageRole: 'user',
      ciphertext: encryptDataKeyBase64(message, params.sessionKey),
    }),
    timeoutMs: 20_000,
  });
  expect(res.status).toBe(200);
  expect(res.data?.didWrite).toBe(true);
}

describe('core e2e: connected-services fork materialization identity', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;
  let fakeTokenServer: Awaited<ReturnType<typeof startFakeTokenServer>> | null = null;

  afterEach(async () => {
    await daemon?.stop().catch(() => {});
    await server?.stop();
    await fakeTokenServer?.stop().catch(() => {});
    daemon = null;
    server = null;
    fakeTokenServer = null;
  });

  async function startFixture(): Promise<StartedConnectedServicesCodexDaemonFixture> {
    fakeTokenServer = await startFakeTokenServer({
      respond: () => ({
        status: 200,
        body: {
          access_token: 'fresh-access',
          refresh_token: 'fresh-refresh',
          id_token: 'fresh-id',
          expires_in: 3600,
        },
      }),
    });

    const testDir = run.testDir('connected-services-fork-identity');
    // replay fork starts a child from Machine configuration, without the parent's process overrides.
    const machineCodex = await writeFakeCodexAppServerScript({
      dir: testDir,
      requestLogPath: resolve(testDir, 'fork-codex-requests.jsonl'),
    });
    const fixture = await startConnectedServicesCodexDaemon({
      testDir,
      daemonExtraEnv: {
        HAPPIER_CODEX_PATH: machineCodex,
        HAPPIER_CODEX_APP_SERVER_BIN: machineCodex,
      },
      testName: 'connected-services-fork-identity',
      tokenUrl: fakeTokenServer.tokenUrl,
      accessToken: 'initial-access',
      refreshToken: 'initial-refresh',
      idToken: 'initial-id',
      expiresAt: Date.now() + 60 * 60_000,
      authMode: 'dataKey',
    });
    server = fixture.server;
    daemon = fixture.daemon;
    return fixture;
  }

  it('gives replay forks with inherited connected services a fresh child materialization identity', async () => {
    const fixture = await startFixture();
    const parentSpawn = await spawnConnectedCodexSession(fixture, 'connected-services-fork-parent');

    expect(parentSpawn.status).toBe(200);
    expect(parentSpawn.data?.success).toBe(true);
    expect(typeof parentSpawn.data?.sessionId).toBe('string');
    const parentSessionId = parentSpawn.data.sessionId!;
    const machineKey = fixture.machineKey;
    if (!machineKey) {
      throw new Error('Expected dataKey fixture machineKey');
    }

    const sessionAccess = {
      baseUrl: fixture.serverBaseUrl,
      token: fixture.auth.token,
      machineKeys: [machineKey],
      accountEncryptionMaterials: [{
        type: 'dataKey' as const,
        machineKey,
        contentRoot: deriveAccountContentRootV2(fixture.accountSecret),
      }],
    };
    const { metadata: parentMetadata, selectedSecret: parentSessionKey, selectedUsesDataKeyVariant } =
      await readDecryptedSessionMetadataV2({ ...sessionAccess, sessionId: parentSessionId });
    if (!parentSessionKey || !selectedUsesDataKeyVariant) {
      throw new Error('Expected the parent Session data key for UI messages');
    }

    await postDataKeyUiTextMessage({
      baseUrl: fixture.serverBaseUrl,
      token: fixture.auth.token,
      sessionId: parentSessionId,
      sessionKey: parentSessionKey,
      localId: 'connected-services-fork-identity-user-1',
      text: 'hello from connected-services fork identity e2e',
    });
    await postDataKeyUiTextMessage({
      baseUrl: fixture.serverBaseUrl,
      token: fixture.auth.token,
      sessionId: parentSessionId,
      sessionKey: parentSessionKey,
      localId: 'connected-services-fork-identity-user-2',
      text: 'second message for connected-services fork identity e2e',
    });

    const parent = await fetchSessionV2(fixture.serverBaseUrl, fixture.auth.token, parentSessionId);
    const codexServiceKey = readBuiltInLegacyConnectedAccountServiceKeyIngress('openai-codex');
    if (!codexServiceKey) throw new Error('Expected the bundled Codex connected-service key');
    const parentBindings = ConnectedServiceBindingsV2Schema.parse(parentMetadata.connectedServices);
    expect(parentBindings.bindingsByServiceId[codexServiceKey]).toMatchObject({
      source: 'connected',
      selection: 'profile',
      profileId: 'work',
    });
    const parentIdentityId = readMaterializationIdentityId(parentMetadata);

    const machineRpc = createTestAccountMachineRpcClient({ auth: fixture.auth, token: fixture.terminalToken, serverUrl: fixture.serverBaseUrl });
    const forkResponse = await machineRpc.call(
      `${fixture.machineId}:${RPC_METHODS.SESSION_FORK}`,
      {
        v: 1,
        parentSessionId,
        forkPoint: { type: 'seq', upToSeqInclusive: parent.seq },
        strategy: 'replay',
      },
      120_000,
      parentSessionId,
    );

    if (!forkResponse.ok) {
      throw new Error(`Expected session.fork RPC envelope to succeed: ${forkResponse.errorCode ?? forkResponse.error ?? 'unknown'}`);
    }
    const forkResult = SessionForkRpcResultSchema.parse(forkResponse.result);
    if (!forkResult.ok) {
      throw new Error(`Expected replay fork to succeed: ${forkResult.errorCode}: ${forkResult.errorMessage}`);
    }
    expect(forkResult).toMatchObject({ ok: true });

    const { metadata: childMetadata, sessionBefore: child } = await readDecryptedSessionMetadataV2({
      ...sessionAccess,
      sessionId: forkResult.childSessionId,
    });
    expect(childMetadata.forkV1).toMatchObject({
      v: 1,
      parentSessionId,
      strategy: 'replay',
    });
    expect(childMetadata.replaySeedV1).toMatchObject({
      v: 1,
      sourceSessionId: parentSessionId,
    });
    expect(childMetadata.connectedServices).toEqual(parentMetadata.connectedServices);
    const childIdentityId = readMaterializationIdentityId(childMetadata);
    expect(childIdentityId).toMatch(/^csm_/);
    expect(childIdentityId).not.toBe(parentIdentityId);
    expect(JSON.stringify(child.lastRuntimeIssue ?? {})).not.toContain('connected_service_materialization_identity_missing');

    await daemonControlPostJson({
      port: fixture.daemonPort,
      path: '/stop-session',
      body: { sessionId: forkResult.childSessionId },
      controlToken: fixture.controlToken,
      timeoutMs: 30_000,
    }).catch(() => {});
    await daemonControlPostJson({
      port: fixture.daemonPort,
      path: '/stop-session',
      body: { sessionId: parentSessionId },
      controlToken: fixture.controlToken,
      timeoutMs: 30_000,
    }).catch(() => {});
  }, 300_000);
});
