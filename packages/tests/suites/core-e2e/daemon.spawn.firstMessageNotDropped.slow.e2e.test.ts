import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth, type TestAuth } from '../../src/testkit/auth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { fakeClaudeFixturePath, waitForFakeClaudeInvocation, type FakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { postEncryptedUiTextMessage } from '../../src/testkit/uiMessages';
import { waitFor } from '../../src/testkit/timing';
import { fetchAllMessages } from '../../src/testkit/sessions';
import { decryptDataKeyBase64, encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';

const run = createRunDirs({ runLabel: 'core' });

async function readSessionContentKey(baseUrl: string, auth: TestAuth, sessionId: string): Promise<Uint8Array> {
  const { selectedSecret, selectedUsesDataKeyVariant } = await readDecryptedSessionMetadataV2({
    baseUrl, token: auth.token, sessionId, machineKeys: [auth.accountMachineKey],
    accountEncryptionMaterials: [{ type: 'legacy', secret: auth.accountSigningSeed }],
  });
  if (!selectedSecret || !selectedUsesDataKeyVariant) throw new Error('Expected the committed Session content key');
  return selectedSecret;
}

describe('core e2e: daemon spawn does not drop the first UI message', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;

  afterEach(async () => {
    await daemon?.stop().catch(() => {});
    daemon = null;
    await server?.stop().catch(() => {});
    server = null;
  });

  afterAll(async () => {
    await daemon?.stop().catch(() => {});
    await server?.stop();
  });

  it('processes a UI message posted immediately after /spawn-session (no retry message needed)', async () => {
    const testDir = run.testDir('daemon-spawn-first-message-not-dropped');
    // Deterministic control-plane timing across environments.
    server = await startServerLight({ testDir, dbProvider: 'sqlite' });
    const auth = await createTestAuth(server.baseUrl);

    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(workspaceDir, { recursive: true });

    await seedCliAuthForTestAccount({ cliHome: daemonHomeDir, serverUrl: server.baseUrl, auth, mode: 'legacy' });

    const fakeClaudePath = fakeClaudeFixturePath();
    const fakeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      env: {
        ...process.env,
        CI: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_HOME_DIR: daemonHomeDir,
        HAPPIER_SERVER_URL: server.baseUrl,
        HAPPIER_WEBAPP_URL: server.baseUrl,
        HAPPIER_CLAUDE_PATH: fakeClaudePath,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      },
    });

    const controlToken = daemon.state.controlToken;
    const spawnRes = await daemonControlPostJson<{ success: boolean; sessionId?: string }>({
      port: daemon.state.httpPort,
      path: '/spawn-session',
      controlToken,
      body: {
        directory: workspaceDir,
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        terminal: { mode: 'plain' },
        environmentVariables: {
          HAPPIER_HOME_DIR: daemonHomeDir,
          HAPPIER_SERVER_URL: server.baseUrl,
          HAPPIER_WEBAPP_URL: server.baseUrl,
          HAPPIER_VARIANT: 'dev',
          HAPPIER_DISABLE_CAFFEINATE: '1',
          HAPPIER_CLAUDE_PATH: fakeClaudePath,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLogPath,
        },
      },
    });
    expect(spawnRes.status).toBe(200);
    expect(spawnRes.data.success).toBe(true);
    const sessionId = spawnRes.data.sessionId;
    expect(typeof sessionId).toBe('string');
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new Error('Missing sessionId from daemon spawn-session');
    }

    const secret = await readSessionContentKey(server.baseUrl, auth, sessionId);
    // Post the first message as soon as the UI can open the committed Session.
    const prompt = 'E2E_DAEMON_FIRST_MESSAGE_SHOULD_NOT_DROP';
    await postEncryptedUiTextMessage({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId,
      secret,
      encryptionVariant: 'dataKey',
      text: prompt,
      timeoutMs: 20_000,
    });

    const sdkInvocation: FakeClaudeInvocation = await waitForFakeClaudeInvocation(
      fakeLogPath,
      (i) => i.mode === 'sdk',
      { timeoutMs: 60_000, pollMs: 150 },
    );
    expect(sdkInvocation.argv.length).toBeGreaterThan(0);

    await waitFor(async () => {
      const rows = await fetchAllMessages(server!.baseUrl, auth.token, sessionId);
      const decrypted = rows
        .map((m) => decryptDataKeyBase64(m.content.c, secret))
        .filter((m) => !!m && typeof m === 'object') as any[];

      const sawUser = decrypted.some((m) => m?.role === 'user' && m?.content?.text === prompt);
      const sawAssistant = decrypted.some((m) => m?.role === 'agent' && typeof m?.content?.data?.message?.content?.[0]?.text === 'string');
      return sawUser && sawAssistant;
    }, { timeoutMs: 60_000 });
  }, 240_000);

  it('processes an initial Pending input sent after the daemon commits the Session', async () => {
    const testDir = run.testDir('daemon-spawn-initial-prompt-not-dropped');
    server = await startServerLight({ testDir, dbProvider: 'sqlite' });
    const auth = await createTestAuth(server.baseUrl);

    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(workspaceDir, { recursive: true });

    await seedCliAuthForTestAccount({ cliHome: daemonHomeDir, serverUrl: server.baseUrl, auth, mode: 'legacy' });

    const fakeClaudePath = fakeClaudeFixturePath();
    const fakeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      env: {
        ...process.env,
        CI: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_HOME_DIR: daemonHomeDir,
        HAPPIER_SERVER_URL: server.baseUrl,
        HAPPIER_WEBAPP_URL: server.baseUrl,
        HAPPIER_CLAUDE_PATH: fakeClaudePath,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      },
    });

    const daemonPort = daemon.state.httpPort;
    expect(daemonPort).toBeGreaterThan(0);
    const controlToken = daemon.state.controlToken;
    const prompt = 'E2E_SPAWN_FIRST_PENDING_INPUT_SHOULD_NOT_DROP';
    const spawnRes = await daemonControlPostJson<{ success: boolean; sessionId?: string }>({
      port: daemonPort,
      path: '/spawn-session',
      controlToken,
      body: {
        directory: workspaceDir,
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        terminal: { mode: 'plain' },
        environmentVariables: {
          HAPPIER_HOME_DIR: daemonHomeDir,
          HAPPIER_SERVER_URL: server.baseUrl,
          HAPPIER_WEBAPP_URL: server.baseUrl,
          HAPPIER_VARIANT: 'dev',
          HAPPIER_DISABLE_CAFFEINATE: '1',
          HAPPIER_CLAUDE_PATH: fakeClaudePath,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLogPath,
        },
      },
    });
    expect(spawnRes.status).toBe(200);
    expect(spawnRes.data.success).toBe(true);
    const sessionId = spawnRes.data.sessionId;
    expect(typeof sessionId).toBe('string');
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new Error('Missing sessionId from daemon spawn-session');
    }

    const secret = await readSessionContentKey(server.baseUrl, auth, sessionId);
    const localId = 'spawn-first-turn:e2e-daemon-initial-prompt';
    const pending = await enqueuePendingQueueV2({
      baseUrl: server.baseUrl, token: auth.token, sessionId, localId,
      ciphertext: encryptDataKeyBase64({
        role: 'user', localId, content: { type: 'text', text: prompt }, meta: { source: 'ui', sentFrom: 'e2e' },
      }, secret),
      messageRole: 'user', requestedAction: { v: 1, kind: 'send_now' },
    });
    expect(pending.status).toBe(200);

    const fakeClaudeInvocation = await waitForFakeClaudeInvocation(
      fakeLogPath,
      () => true,
      { timeoutMs: 60_000, pollMs: 150 },
    );
    expect(fakeClaudeInvocation.argv.length).toBeGreaterThan(0);

    await waitFor(async () => {
      const rows = await fetchAllMessages(server!.baseUrl, auth.token, sessionId);
      const decrypted = rows
        .map((m) => decryptDataKeyBase64(m.content.c, secret))
        .filter((m) => !!m && typeof m === 'object') as any[];

      const sawUser = decrypted.some((m) => m?.role === 'user' && m?.content?.text === prompt);
      const sawAssistant = decrypted.some((m) => m?.role === 'agent' && m?.content?.data?.message?.content?.[0]?.text === 'FAKE_CLAUDE_OK_1');
      return sawUser && sawAssistant;
    }, { timeoutMs: 60_000 });
  }, 240_000);
});
