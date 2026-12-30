import { waitForDaemonMachineId } from '../../src/testkit/uiE2e/daemonMachineId';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
  deriveBoxPublicKeyFromSeed,
  openEncryptedDataKeyEnvelopeV1,
  sealEncryptedDataKeyEnvelopeV1,
  SessionContinueWithReplayRpcResultSchema,
} from '@happier-dev/protocol';

import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { createTestAccountMachineRpcClient } from '../../src/testkit/syntheticAgent/rpcClient';
import { encryptDataKeyBase64, decryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { fetchJson } from '../../src/testkit/http';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { runLoggedCommand } from '../../src/testkit/process/spawnProcess';
import { waitFor, waitForApi } from '../../src/testkit/timing';
import { createSessionWithCiphertexts, fetchAllMessages, fetchSessionV2 } from '../../src/testkit/sessions';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { fakeClaudeFixturePath, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';

const run = createRunDirs({ runLabel: 'core' });

/** The request is answered when the new Session's process has started. The product gives it no deadline of its own; the test's limit is the only one. */
const REPLAY_START_TIMEOUT_MS = 240_000;

/** A Session in the present layout is given only to a caller that says it can read it, as the App does. */
async function readEncryptedSession(baseUrl: string, token: string, sessionId: string) {
  const session = await fetchSessionV2(baseUrl, token, sessionId);
  if (typeof session.dataEncryptionKey !== 'string' || !session.dataEncryptionKey) throw new Error('Missing session.dataEncryptionKey');
  return { dataEncryptionKeyBase64: session.dataEncryptionKey };
}

async function postEncryptedMessage(params: {
  baseUrl: string;
  token: string;
  sessionId: string;
  sessionKey: Uint8Array;
  message: unknown;
}): Promise<void> {
  const ciphertext = encryptDataKeyBase64(params.message, params.sessionKey);
  const endpoint = `${params.baseUrl}/v2/sessions/${params.sessionId}/messages`;
  const res = await fetchJson<any>(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${params.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ciphertext }),
    timeoutMs: 20_000,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Failed to post message to ${endpoint} (status=${res.status})`);
  }
}

async function enqueueEncryptedUiTextMessage(params: {
  baseUrl: string;
  token: string;
  sessionId: string;
  sessionKey: Uint8Array;
  text: string;
}): Promise<{ localId: string }> {
  const localId = randomUUID();
  const message = {
    role: 'user',
    content: { type: 'text', text: params.text },
    localId,
    meta: { source: 'ui', sentFrom: 'e2e' },
  };
  const ciphertext = encryptDataKeyBase64(message, params.sessionKey);
  const enqueue = await enqueuePendingQueueV2({
    baseUrl: params.baseUrl,
    token: params.token,
    sessionId: params.sessionId,
    localId,
    ciphertext,
    timeoutMs: 20_000,
  });
  if (enqueue.status !== 200) {
    throw new Error(`Failed to enqueue pending UI message (status=${enqueue.status})`);
  }
  return { localId };
}

describe('core e2e: replaySeedV1 is applied to the first provider prompt but not committed to transcript', () => {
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

  it('prefixes the first provider prompt with replay seed and consumes metadata exactly once', async () => {
    const testDir = run.testDir('session-continue-with-replay-seed-applied');
    server = await startServerLight({ testDir, dbProvider: 'sqlite' });
    const auth = await createTestAuth(server.baseUrl);

    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(workspaceDir, { recursive: true });

    const seeded = await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      auth,
      mode: 'dataKey',
    });

    // The seed is in the owner's private part of the Session, which the computer's own sign-in opens.
    const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }));
    if (!credentials) throw new Error('Expected the sign-in of the test Account');

    const sessionDekPlain = Uint8Array.from(randomBytes(32));
    const sealedDek = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'machine',
      suite: 'legacy',
      dataKey: sessionDekPlain,
      recipientPublicKey: deriveBoxPublicKeyFromSeed(auth.accountMachineKey),
      randomBytes: (length) => Uint8Array.from(randomBytes(length)),
    });
    const { sessionId: previousSessionId } = await createSessionWithCiphertexts({
      baseUrl: server.baseUrl,
      token: auth.token,
      metadataCiphertextBase64: encryptDataKeyBase64({ path: workspaceDir, host: 'e2e' }, sessionDekPlain),
      dataEncryptionKeyBase64: Buffer.from(sealedDek).toString('base64'),
    });

    const previous = await readEncryptedSession(server.baseUrl, auth.token, previousSessionId);
    const openedPrevDek = openEncryptedDataKeyEnvelopeV1({
      envelope: new Uint8Array(Buffer.from(previous.dataEncryptionKeyBase64, 'base64')),
      recipientSecretKeyOrSeed: auth.accountMachineKey,
    });
    if (!openedPrevDek || openedPrevDek.length !== 32) throw new Error('Failed to open previous session DEK');

    const prevContext = `PREV_CTX_${randomUUID()}`;
    await postEncryptedMessage({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId: previousSessionId,
      sessionKey: openedPrevDek,
      message: { role: 'user', content: { type: 'text', text: prevContext } },
    });
    const toolCmd = `echo REPLAY_TOOL_USE_${randomUUID()}`;
    const toolResultText = `REPLAY_TOOL_RESULT_${randomUUID()}`;
    await postEncryptedMessage({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId: previousSessionId,
      sessionKey: openedPrevDek,
      message: {
        role: 'agent',
        content: {
          type: 'output',
          data: {
            type: 'assistant',
            uuid: randomUUID(),
            message: {
              role: 'assistant',
              content: [
                {
                  type: 'tool_use',
                  id: `toolu_${randomUUID()}`,
                  name: 'Bash',
                  input: { command: toolCmd, description: 'Replay seed tool-use coverage' },
                },
              ],
            },
          },
        },
      },
    });
    await postEncryptedMessage({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId: previousSessionId,
      sessionKey: openedPrevDek,
      message: {
        role: 'agent',
        content: {
          type: 'output',
          data: {
            type: 'assistant',
            uuid: randomUUID(),
            message: {
              role: 'user',
              content: [{ type: 'tool_result', tool_use_id: `toolu_${randomUUID()}`, content: toolResultText }],
            },
          },
        },
      },
    });

    const fakeClaudePath = fakeClaudeFixturePath();
    const fakeChildLogPath = resolve(join(testDir, 'fake-claude-child.jsonl'));

    const daemonEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_HOME_DIR: daemonHomeDir,
      HAPPIER_SERVER_URL: server.baseUrl,
      HAPPIER_WEBAPP_URL: server.baseUrl,
      HAPPIER_CLAUDE_PATH: fakeClaudePath,
      HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeChildLogPath,
      // Happier's own instructions come before the seed and the message; the short preview ends inside them.
      HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
      HAPPIER_E2E_DAEMON_CLI_SNAPSHOT_MODE: 'testdir',
    };
    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      env: daemonEnv,
    });

    const controlToken = (daemon.state as any)?.controlToken as string | undefined;
    await waitFor(
      async () => {
        const res = await daemonControlPostJson({ port: daemon!.state.httpPort, path: '/list', body: {}, controlToken });
        return res.status === 200;
      },
      { timeoutMs: 20_000 },
    );

    const daemonMachineId = await waitForDaemonMachineId({ cliHomeDir: daemonHomeDir });

    const machineRpc = createTestAccountMachineRpcClient({ auth, token: seeded.token, serverUrl: server.baseUrl });

    const replay = await machineRpc.call(`${daemonMachineId}:${RPC_METHODS.SESSION_CONTINUE_WITH_REPLAY}`, {
      directory: workspaceDir,
      agent: 'claude',
      approvedNewDirectoryCreation: true,
      replay: {
        previousSessionId,
        strategy: 'recent_messages',
        recentMessagesCount: 16,
        seedMode: 'draft',
      },
    }, REPLAY_START_TIMEOUT_MS, previousSessionId);
    expect(replay.ok).toBe(true);
    if (!replay.ok) throw new Error(replay.error ?? 'continueWithReplay failed');
    const parsed = SessionContinueWithReplayRpcResultSchema.safeParse(replay.result);
    expect(parsed.success).toBe(true);
    if (!parsed.success || parsed.data.type !== 'success') throw new Error('Expected success continueWithReplay response');
    const childSessionId = parsed.data.sessionId;

    const childSession = await readEncryptedSession(server.baseUrl, auth.token, childSessionId);
    const openedChildDek = openEncryptedDataKeyEnvelopeV1({
      envelope: new Uint8Array(Buffer.from(childSession.dataEncryptionKeyBase64, 'base64')),
      recipientSecretKeyOrSeed: auth.accountMachineKey,
    });
    if (!openedChildDek || openedChildDek.length !== 32) throw new Error('Failed to open child session DEK');

    const childPrompt = `CHILD_CTX_CHECK_${randomUUID()}`;
    const firstUi = await enqueueEncryptedUiTextMessage({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId: childSessionId,
      sessionKey: openedChildDek,
      text: childPrompt,
    });

    const providerPrompt = await waitForFakeClaudeUserText(
      fakeChildLogPath,
      (text) => text.includes(prevContext) && text.includes(childPrompt),
    );
    expect(providerPrompt).toContain(prevContext);
    expect(providerPrompt).toContain(toolCmd);
    expect(providerPrompt).toContain(toolResultText);
    expect(providerPrompt).toContain(childPrompt);

    await waitForApi(async () => {
      const rows = await fetchAllMessages(server!.baseUrl, auth.token, childSessionId);
      const decrypted = rows
        .map((m) => decryptDataKeyBase64(m.content.c, openedChildDek))
        .filter((m) => m && typeof m === 'object') as any[];
      const sawUser = decrypted.some((m) => m?.role === 'user' && m?.content?.text === childPrompt);
      const sawSeedLeak = decrypted.some((m) =>
        m?.role === 'user' &&
        typeof m?.content?.text === 'string' &&
        String(m.content.text).includes(prevContext) &&
        String(m.content.text).includes(childPrompt) &&
        String(m.content.text).length > childPrompt.length + 20,
      );
      return sawUser && !sawSeedLeak;
    }, { timeoutMs: 60_000 });

    await waitForApi(async () => {
      const meta = await fetchSessionMetadataV2({ baseUrl: server!.baseUrl, token: auth.token, sessionId: childSessionId, credentials });
      const seed = meta.replaySeedV1 as any;
      if (!seed || seed.v !== 1) return false;
      if (typeof seed.seedText !== 'string') return false;
      if (seed.seedText !== '') return false;
      if (seed.appliedToLocalId !== firstUi.localId) return false;
      return true;
    }, { timeoutMs: 60_000 });

    // Restart-safety: repeat the flow but interrupt the auto-spawned runner before first prompt.
    const replay2 = await machineRpc.call(`${daemonMachineId}:${RPC_METHODS.SESSION_CONTINUE_WITH_REPLAY}`, {
      directory: workspaceDir,
      agent: 'claude',
      approvedNewDirectoryCreation: true,
      // The same request again would be a retry and return the first Session.
      spawnNonce: randomUUID(),
      replay: {
        previousSessionId,
        strategy: 'recent_messages',
        recentMessagesCount: 16,
        seedMode: 'draft',
      },
    }, REPLAY_START_TIMEOUT_MS, previousSessionId);
    expect(replay2.ok).toBe(true);
    if (!replay2.ok) throw new Error(replay2.error ?? 'continueWithReplay failed');
    const parsed2 = SessionContinueWithReplayRpcResultSchema.safeParse(replay2.result);
    expect(parsed2.success).toBe(true);
    if (!parsed2.success || parsed2.data.type !== 'success') throw new Error('Expected success continueWithReplay response');
    const childSessionId2 = parsed2.data.sessionId;
    expect(childSessionId2).not.toBe(childSessionId);

    const childSession2 = await readEncryptedSession(server.baseUrl, auth.token, childSessionId2);
    const openedChildDek2 = openEncryptedDataKeyEnvelopeV1({
      envelope: new Uint8Array(Buffer.from(childSession2.dataEncryptionKeyBase64, 'base64')),
      recipientSecretKeyOrSeed: auth.accountMachineKey,
    });
    if (!openedChildDek2 || openedChildDek2.length !== 32) throw new Error('Failed to open child session DEK');

    const stopRes2 = await daemonControlPostJson<{ success: boolean }>({
      port: daemon.state.httpPort,
      path: '/stop-session',
      controlToken,
      body: { sessionId: childSessionId2 },
    });
    expect(stopRes2.status).toBe(200);

    // The person stopped it, so only their own reopening starts it again; an automatic start is refused.
    const launch = await resolveCliTestLaunchSpec({ testDir, env: daemonEnv }, { preferSourceEntrypoint: true });
    await runLoggedCommand({
      command: launch.command,
      args: [...launch.args, 'session', 'open', childSessionId2, '--intent', 'resume'],
      cwd: launch.cwd ?? repoRootDir(),
      env: { ...daemonEnv, ...launch.env },
      stdoutPath: resolve(join(testDir, 'session-open.stdout.log')),
      stderrPath: resolve(join(testDir, 'session-open.stderr.log')),
    });

    const childPrompt2 = `CHILD_CTX_RESTART_${randomUUID()}`;
    const firstUi2 = await enqueueEncryptedUiTextMessage({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId: childSessionId2,
      sessionKey: openedChildDek2,
      text: childPrompt2,
    });

    const providerPrompt2 = await waitForFakeClaudeUserText(
      fakeChildLogPath,
      (text) => text.includes(prevContext) && text.includes(childPrompt2),
    );
    expect(providerPrompt2).toContain(prevContext);
    expect(providerPrompt2).toContain(childPrompt2);

    await waitForApi(async () => {
      const meta = await fetchSessionMetadataV2({ baseUrl: server!.baseUrl, token: auth.token, sessionId: childSessionId2, credentials });
      const seed = meta.replaySeedV1 as any;
      if (!seed || seed.v !== 1) return false;
      if (typeof seed.seedText !== 'string') return false;
      if (seed.seedText !== '') return false;
      if (seed.appliedToLocalId !== firstUi2.localId) return false;
      return true;
    }, { timeoutMs: 60_000 });
  }, 240_000);
});
