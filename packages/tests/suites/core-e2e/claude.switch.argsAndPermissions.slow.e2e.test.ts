import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { parsePermissionIntentAlias } from '@happier-dev/agents';
import { projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol';

import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { tryDecryptSessionOwnerMetadata } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { createSessionWithCiphertexts, fetchAllMessages, fetchSessionV2 } from '../../src/testkit/sessions';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { spawnLoggedProcess } from '../../src/testkit/process/spawnProcess';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { decryptLegacyBase64, encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { waitFor } from '../../src/testkit/timing';
import { writeTestManifestForServer } from '../../src/testkit/manifestForServer';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath, type FakeClaudeInvocation, waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { requestSessionSwitchRpc } from '../../src/testkit/sessionSwitchRpc';
import { writeCliSessionAttachFile } from '../../src/testkit/cliAttachFile';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';

const run = createRunDirs({ runLabel: 'core' });

/** Sends as the App does. A row posted straight into the transcript is only an observation and starts no Agent. */
async function sendPrompt(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
  secret: Uint8Array;
  text: string;
  metaExtras?: Record<string, unknown>;
}>): Promise<void> {
  const localId = randomUUID();
  const queued = await enqueuePendingQueueV2({
    baseUrl: params.baseUrl,
    token: params.token,
    sessionId: params.sessionId,
    localId,
    messageRole: 'user',
    ciphertext: encryptLegacyBase64({
      role: 'user',
      content: { type: 'text', text: params.text },
      localId,
      meta: { source: 'ui', sentFrom: 'e2e', ...params.metaExtras },
    }, params.secret),
  });
  expect(queued.status).toBe(200);
}

async function startClaudeSwitchCli(params: {
  testDir: string;
  cliHome: string;
  env: NodeJS.ProcessEnv;
  sessionId: string;
  flags?: string[];
}): Promise<() => Promise<void>> {
  const launch = await resolveCliTestLaunchSpec(params, { preferSourceEntrypoint: true });
  // The terminal command would start this computer's service itself; from source that start alone can
  // outlast the wait for the Agent, which is what this test is about.
  const { HAPPIER_SESSION_ATTACH_FILE: _attachFile, ...daemonEnv } = params.env;
  const daemon = await startTestDaemon({
    testDir: params.testDir, happyHomeDir: params.cliHome, env: daemonEnv, cliLaunchSpec: launch, requireMachineControlReady: true,
  });
  const proc = spawnLoggedProcess({
    command: launch.command,
    args: [...launch.args, 'claude', '--existing-session', params.sessionId, '--started-by', 'terminal',
      // Without a real screen a start follows the Session; this journey begins on the Agent's own screen.
      '--happy-starting-mode', 'terminal', ...(params.flags ?? [])],
    cwd: launch.cwd ?? repoRootDir(),
    env: { ...params.env, ...launch.env },
    stdoutPath: resolve(join(params.testDir, 'cli.stdout.log')),
    stderrPath: resolve(join(params.testDir, 'cli.stderr.log')),
  });
  return async () => {
    try {
      await proc.stop();
    } finally {
      await daemon.stop();
      await launch.cleanup?.();
    }
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

async function waitForSessionSwitchEvent(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
  secret: Uint8Array;
  mode: 'local' | 'remote';
}>): Promise<void> {
  await waitFor(async () => {
    const rows = await fetchAllMessages(params.baseUrl, params.token, params.sessionId);
    for (const row of rows) {
      const decrypted = asRecord(decryptLegacyBase64(row.content.c, params.secret));
      const content = asRecord(decrypted?.content);
      const eventData = asRecord(content?.data);
      if (decrypted?.role !== 'agent') continue;
      if (content?.type !== 'event') continue;
      if (eventData?.type !== 'switch') continue;
      if (eventData?.mode === params.mode) return true;
    }
    return false;
  }, {
    timeoutMs: 60_000,
    intervalMs: 500,
    context: `session switch event (${params.mode})`,
  });
}

describe('core e2e: Claude switching preserves permissions', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it('preserves bypassPermissions across local→remote→local switching', async () => {
    const testDir = run.testDir('claude-switch-permissions-preserved');
    const startedAt = new Date().toISOString();

    server = await startServerLight({ testDir });
    const auth = await createTestAuth(server.baseUrl);

    const cliHome = resolve(join(testDir, 'cli-home'));
    // Outside the run folder: that one lies in this repository, and reading all of its changes holds the start back.
    const workspace = await createTempDirHandle({ prefix: 'claude-switch-' });
    await mkdir(cliHome, { recursive: true });

    // A Session of this older kind is always sealed with the Account's own secret, which is what the computer opens it with.
    const secret = auth.accountSigningSeed;
    await seedCliAuthForTestAccount({ cliHome, serverUrl: server.baseUrl, auth, mode: 'legacy' });

    const metadataCiphertextBase64 = encryptLegacyBase64(
      { path: workspace.path, host: 'e2e', name: 'claude-switch-perms', createdAt: Date.now() },
      secret,
    );

    const { sessionId } = await createSessionWithCiphertexts({
      baseUrl: server.baseUrl,
      token: auth.token,
      tag: `e2e-claude-switch-perms-${randomUUID()}`,
      metadataCiphertextBase64,
      agentStateCiphertextBase64: null,
    });

    const attachFile = await writeCliSessionAttachFile({ cliHome, sessionId, secret });

    const fakeClaudePath = fakeClaudeFixturePath();

    const fakeLog = resolve(join(testDir, 'fake-claude.jsonl'));

    writeTestManifestForServer({
      testDir,
      server,
      startedAt,
      runId: run.runId,
      testName: 'claude-switch-permissions-preserved',
      sessionIds: [sessionId],
      env: {
        CI: process.env.CI,
        HAPPIER_CLAUDE_PATH: fakeClaudePath,
      },
    });

    const cliEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_HOME_DIR: cliHome,
      HAPPIER_SERVER_URL: server.baseUrl,
      HAPPIER_WEBAPP_URL: server.baseUrl,
      HAPPIER_SESSION_ATTACH_FILE: attachFile,
      HAPPIER_STACK_INVOKED_CWD: workspace.path,
      HAPPIER_CLAUDE_PATH: fakeClaudePath,
      HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLog,
      HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${randomUUID()}`,
    };

    const stopCli = await startClaudeSwitchCli({
      testDir,
      cliHome,
      env: cliEnv,
      sessionId,
      flags: ['--dangerously-skip-permissions'],
    });

    const ui = createUserScopedSocketCollector(server.baseUrl, auth.token);
    ui.connect();

    try {
      await waitFor(() => ui.isConnected(), { timeoutMs: 20_000 });

      const localInvocation1: FakeClaudeInvocation = await waitForFakeClaudeInvocation(
        fakeLog,
        (i) =>
          !i.argv.includes('--input-format') &&
          i.argv.includes('--permission-mode') &&
          i.argv.includes('bypassPermissions') &&
          i.argv.includes('--settings'),
      );
      expect(localInvocation1.argv).toContain('--permission-mode');
      expect(localInvocation1.argv).toContain('bypassPermissions');
      expect(localInvocation1.argv).not.toContain('--dangerously-skip-permissions');

      // Legacy remote runner: should still keep bypassPermissions.
      await requestSessionSwitchRpc({ ui, sessionId, to: 'remote', secret, timeoutMs: 20_000 });
      await waitForSessionSwitchEvent({ baseUrl: server.baseUrl, token: auth.token, sessionId, secret, mode: 'remote' });

      await sendPrompt({
        baseUrl: server.baseUrl,
        token: auth.token,
        sessionId,
        secret,
        text: 'FAKE_SWITCH_REMOTE_LEGACY_PROMPT',
      });

      const legacyRemoteInvocation: FakeClaudeInvocation = await waitForFakeClaudeInvocation(
        fakeLog,
        (i) =>
          i.argv.includes('--input-format') &&
          i.argv.includes('--permission-mode') &&
          i.argv.includes('bypassPermissions') &&
          i.argv.includes('--allow-dangerously-skip-permissions'),
      );
      expect(legacyRemoteInvocation.argv).toContain('--permission-mode');
      expect(legacyRemoteInvocation.argv).toContain('bypassPermissions');

      await requestSessionSwitchRpc({ ui, sessionId, to: 'local', secret, timeoutMs: 25_000 });
      await waitForSessionSwitchEvent({ baseUrl: server.baseUrl, token: auth.token, sessionId, secret, mode: 'local' });

      // The Agent's own screen is back before the person leaves it again.
      const localInvocation2 = await waitForFakeClaudeInvocation(
        fakeLog,
        (i) => !i.argv.includes('--input-format') && i.invocationId !== localInvocation1.invocationId,
      );
      expect(localInvocation2.argv).toContain('bypassPermissions');

      // Agent SDK remote runner: should also keep bypassPermissions.
      expect(await requestSessionSwitchRpc({ ui, sessionId, to: 'remote', secret, timeoutMs: 20_000 })).toBe(true);

      await sendPrompt({
        baseUrl: server.baseUrl,
        token: auth.token,
        sessionId,
        secret,
        text: 'FAKE_SWITCH_REMOTE_AGENT_SDK_PROMPT',
        metaExtras: {
          claudeRemoteAgentSdkEnabled: true,
        },
      });

      const agentSdkRemoteInvocation: FakeClaudeInvocation = await waitForFakeClaudeInvocation(
        fakeLog,
        (i) => i.argv.includes('--input-format') && i.invocationId !== legacyRemoteInvocation.invocationId,
        { timeoutMs: 120_000 },
      );
      expect(agentSdkRemoteInvocation.argv).toContain('--permission-mode');
      expect(agentSdkRemoteInvocation.argv).toContain('bypassPermissions');
    } finally {
      ui.close();
      await stopCli();
      await workspace.cleanup();
    }
  }, 240_000);

  it.each([
    { saved: 'bypassPermissions', claudeMode: 'bypassPermissions', switches: true },
    // Stricter than this computer's default, which must not replace it. Claude's own name for read-only is plan.
    { saved: 'read-only', claudeMode: 'plan', switches: false },
  ])('reopens a Session in a terminal with its saved permission $saved when nobody names one', async ({ saved, claudeMode, switches }) => {
    const testDir = run.testDir(`claude-switch-saved-${saved}`);
    const startedAt = new Date().toISOString();

    server = await startServerLight({ testDir });
    const auth = await createTestAuth(server.baseUrl);

    const cliHome = resolve(join(testDir, 'cli-home'));
    // Outside the run folder: that one lies in this repository, and reading all of its changes holds the start back.
    const workspace = await createTempDirHandle({ prefix: 'claude-switch-' });
    await mkdir(cliHome, { recursive: true });

    // A Session of this older kind is always sealed with the Account's own secret, which is what the computer opens it with.
    const secret = auth.accountSigningSeed;
    await seedCliAuthForTestAccount({ cliHome, serverUrl: server.baseUrl, auth, mode: 'legacy' });

    const metadataCiphertextBase64 = encryptLegacyBase64(
      {
        path: workspace.path,
        host: 'e2e',
        name: 'claude-switch-metadata-perms',
        createdAt: Date.now(),
        permissionMode: saved,
        permissionModeUpdatedAt: 1000,
      },
      secret,
    );

    const { sessionId } = await createSessionWithCiphertexts({
      baseUrl: server.baseUrl,
      token: auth.token,
      tag: `e2e-claude-switch-metadata-perms-${randomUUID()}`,
      metadataCiphertextBase64,
      agentStateCiphertextBase64: null,
    });

    const attachFile = await writeCliSessionAttachFile({ cliHome, sessionId, secret });

    const fakeClaudePath = fakeClaudeFixturePath();
    const fakeLog = resolve(join(testDir, 'fake-claude.jsonl'));

    writeTestManifestForServer({
      testDir,
      server,
      startedAt,
      runId: run.runId,
      testName: `claude-switch-saved-${saved}`,
      sessionIds: [sessionId],
      env: {
        CI: process.env.CI,
        HAPPIER_CLAUDE_PATH: fakeClaudePath,
      },
    });

    const cliEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_HOME_DIR: cliHome,
      HAPPIER_SERVER_URL: server.baseUrl,
      HAPPIER_WEBAPP_URL: server.baseUrl,
      HAPPIER_SESSION_ATTACH_FILE: attachFile,
      HAPPIER_STACK_INVOKED_CWD: workspace.path,
      HAPPIER_CLAUDE_PATH: fakeClaudePath,
      HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLog,
      HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${randomUUID()}`,
    };

    const stopCli = await startClaudeSwitchCli({ testDir, cliHome, env: cliEnv, sessionId });

    const ui = createUserScopedSocketCollector(server.baseUrl, auth.token);
    ui.connect();

    try {
      await waitFor(() => ui.isConnected(), { timeoutMs: 20_000 });

      const localInvocation: FakeClaudeInvocation = await waitForFakeClaudeInvocation(
        fakeLog,
        (i) => !i.argv.includes('--input-format') && i.argv.includes('--settings'),
      );
      const { argv } = localInvocation;
      expect(argv[argv.indexOf('--permission-mode') + 1]).toBe(claudeMode);
      const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth, mode: 'legacy' }));
      if (!credentials) throw new Error('Account credentials unavailable');
      const row = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
      const sharedMetadata = decryptLegacyBase64(row.metadata, secret);
      // The computer moves an older Session to today's layout, where the permission is the owner's private part.
      const ownerMetadata = tryDecryptSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee',
        rawSession: { metadataLayoutVersion: row.metadataLayoutVersion, ownerMetadata: row.ownerMetadata } });
      const kept = asRecord(ownerMetadata ? projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata }) : sharedMetadata);
      expect(kept, `layout ${row.metadataLayoutVersion}`).toHaveProperty('permissionMode');
      expect(parsePermissionIntentAlias(kept?.permissionMode)).toBe(parsePermissionIntentAlias(saved));
      if (!switches) return;

      await requestSessionSwitchRpc({ ui, sessionId, to: 'remote', secret, timeoutMs: 20_000 });

      await sendPrompt({
        baseUrl: server.baseUrl,
        token: auth.token,
        sessionId,
        secret,
        text: 'FAKE_SWITCH_REMOTE_PROMPT',
      });

      const legacyRemoteInvocation: FakeClaudeInvocation = await waitForFakeClaudeInvocation(
        fakeLog,
        (i) =>
          i.argv.includes('--input-format') &&
          i.argv.includes('--permission-mode') &&
          i.argv.includes('bypassPermissions') &&
          i.argv.includes('--allow-dangerously-skip-permissions'),
      );
      expect(legacyRemoteInvocation.argv).toContain('--permission-mode');
      expect(legacyRemoteInvocation.argv).toContain('bypassPermissions');
    } finally {
      ui.close();
      await stopCli();
      await workspace.cleanup();
    }
  }, 240_000);
});
