
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { parsePermissionIntentAlias } from '@happier-dev/agents';
import { resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol';

import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { openSessionForRead, tryDecryptSessionOwnerMetadata } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { createSessionWithCiphertexts, fetchSessionV2 } from '../../src/testkit/sessions';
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
import { resolveClaudeProjectId } from '../../src/testkit/claudeProjectId.cjs';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';

const run = createRunDirs({ runLabel: 'core' });

/** Sends as the App does. A row posted straight into the transcript is only an observation and starts no Agent. */
async function sendPrompt(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
  secret: Uint8Array;
  text: string;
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
      meta: { source: 'ui', sentFrom: 'e2e' },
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
  withInteractiveTerminal?: boolean;
}) {
  const launch = await resolveCliTestLaunchSpec(params, { preferSourceEntrypoint: true });
  // The terminal command would start this computer's service itself; from source that start alone can
  // outlast the wait for the Agent, which is what this test is about.
  const { HAPPIER_SESSION_ATTACH_FILE: _attachFile, ...daemonEnv } = params.env;
  const daemon = await startTestDaemon({
    testDir: params.testDir, happyHomeDir: params.cliHome, env: daemonEnv, cliLaunchSpec: launch, requireMachineControlReady: true,
  });
  const args = [...launch.args, 'claude', '--existing-session', params.sessionId, '--started-by', 'terminal',
    '--happy-starting-mode', 'terminal', ...(params.flags ?? [])];
  const cwd = launch.cwd ?? repoRootDir();
  const env = { ...params.env, ...launch.env };
  const stop = async (stopClient: () => void | Promise<void>) => {
    try {
      await stopClient();
    } finally {
      await daemon.stop();
      await launch.cleanup?.();
    }
  };
  if (params.withInteractiveTerminal) {
    const { spawn } = await import('@homebridge/node-pty-prebuilt-multiarch');
    const terminal = spawn(launch.command, args, {
      cwd, name: 'xterm-256color', cols: 110, rows: 35,
      env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    });
    let screen = '';
    let exited = false;
    terminal.onData(chunk => { screen += chunk; });
    terminal.onExit(() => { exited = true; });
    return {
      writeTerminal: (text: string) => terminal.write(text),
      stop: () => stop(async () => {
        if (!exited) terminal.kill();
        await writeFile(join(params.testDir, 'cli.terminal.log'), screen);
      }),
    };
  }
  const proc = spawnLoggedProcess({
    command: launch.command, args, cwd, env,
    stdoutPath: resolve(join(params.testDir, 'cli.stdout.log')),
    stderrPath: resolve(join(params.testDir, 'cli.stderr.log')),
  });
  return { writeTerminal: undefined, stop: () => stop(() => proc.stop()) };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

describe('core e2e: Claude switching preserves permissions', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it('preserves Claude launch options and bypassPermissions across local→remote→local switching', async () => {
    const testDir = run.testDir('claude-switch-permissions-preserved');
    const configPath = join(testDir, 'claude-mcp.json');
    await writeFile(configPath, JSON.stringify({ mcpServers: {} }));
    const launchOptions = ['--max-turns', '3', '--strict-mcp-config', '--append-system-prompt', 'E2E_APPEND_PROMPT'];
    const assertLaunchOptions = (invocation: FakeClaudeInvocation) => {
      expect(invocation.argv.filter(arg => launchOptions.includes(arg))).toEqual(launchOptions);
      expect(invocation.argv[invocation.argv.indexOf(configPath) - 1]).toBe('--mcp-config');
      expect(invocation.argv.filter(arg => arg === '--permission-mode')).toHaveLength(1);
    };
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

    const claudeSessionId = randomUUID();
    const claudeConfigDir = join(testDir, 'claude-home');
    const claudeProjectDir = join(claudeConfigDir, 'projects', resolveClaudeProjectId(workspace.path));
    const previousMessageId = randomUUID();
    const previousReplyId = randomUUID();
    // The first native launch uses --continue, which needs a conversation in this directory.
    const transcript = [
      { type: 'user', uuid: previousMessageId, parentUuid: null, timestamp: new Date(Date.parse(startedAt) - 2_000).toISOString(),
        message: { role: 'user', content: 'Keep this conversation for the next turn.' } },
      { type: 'assistant', uuid: previousReplyId, parentUuid: previousMessageId, timestamp: new Date(Date.parse(startedAt) - 1_000).toISOString(),
        message: { role: 'assistant', id: `msg-${previousReplyId}`, type: 'message', model: 'stand-in',
          content: [{ type: 'text', text: 'Ready to continue.' }] } },
    ];
    await mkdir(claudeProjectDir, { recursive: true });
    await writeFile(join(claudeProjectDir, `${claudeSessionId}.jsonl`), transcript
      .map(row => JSON.stringify({ ...row, sessionId: claudeSessionId, cwd: workspace.path })).join('\n') + '\n');
    const competingFlag = /^(?:-c|--continue|--session-id|--fork-session|--from-pr|-r)(?:=|$)/u;
    const assertManagedResume = (invocation: FakeClaudeInvocation) => {
      expect(invocation.argv.filter(arg => competingFlag.test(arg))).toEqual([]);
      const resumeFlags = invocation.argv.filter(arg => /^--resume(?:=|$)/u.test(arg));
      expect(resumeFlags).toEqual(['--resume']);
      expect(invocation.argv[invocation.argv.indexOf('--resume') + 1]).toBe(claudeSessionId);
    };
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
      HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'terminal-resume',
      CLAUDE_CONFIG_DIR: claudeConfigDir,
    };

    const cli = await startClaudeSwitchCli({
      testDir,
      cliHome,
      env: cliEnv,
      sessionId,
      withInteractiveTerminal: true,
      flags: ['--continue', '--dangerously-skip-permissions', ...launchOptions, '--mcp-config', configPath],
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
      ).catch(async error => {
        const stderr = await readFile(join(testDir, 'cli.stderr.log'), 'utf8').catch(() => '');
        throw new Error(`${error.message}\nTerminal stderr:\n${stderr.trim().split('\n').slice(-14).join('\n')}`, { cause: error });
      });
      expect(localInvocation1.argv).toContain('--permission-mode');
      assertLaunchOptions(localInvocation1);
      expect(localInvocation1.argv.filter(arg => competingFlag.test(arg))).toEqual(['--continue']);
      expect(localInvocation1.argv).toContain('bypassPermissions');
      expect(localInvocation1.argv).not.toContain('--dangerously-skip-permissions');

      if (!cli.writeTerminal) throw new Error('The Claude switch test needs a terminal input surface.');
      cli.writeTerminal('A native terminal message before switching.\r');
      const baseUrl = server.baseUrl;
      await waitFor(async () => {
        const { ownerMetadata } = await openSessionForRead({
          rawSession: await fetchSessionV2(baseUrl, auth.token, sessionId),
          accountEncryptionMode: 'e2ee',
          credentials: { token: auth.token, encryption: { type: 'legacy', secret } },
        });
        return resolveVendorResumeIdFromSessionMetadata('claude', ownerMetadata) === claudeSessionId;
      }, { timeoutMs: 30_000, context: 'the first terminal turn proves the Claude conversation identity' });

      expect(await requestSessionSwitchRpc({ ui, sessionId, to: 'remote', secret, timeoutMs: 20_000 })).toBe(true);

      await sendPrompt({
        baseUrl: server.baseUrl,
        token: auth.token,
        sessionId,
        secret,
        text: 'FAKE_SWITCH_OPTIONS_PROMPT',
      });

      const appInvocation: FakeClaudeInvocation = await waitForFakeClaudeInvocation(
        fakeLog,
        (i) =>
          i.argv.includes('--input-format') &&
          i.argv.includes('--permission-mode') &&
          i.argv.includes('bypassPermissions') &&
          i.argv.includes('--allow-dangerously-skip-permissions'),
      );
      expect(appInvocation.argv).toContain('--permission-mode');
      assertLaunchOptions(appInvocation);
      assertManagedResume(appInvocation);
      expect(appInvocation.argv).toContain('bypassPermissions');

      expect(await requestSessionSwitchRpc({ ui, sessionId, to: 'local', secret, timeoutMs: 25_000 })).toBe(true);

      // The Agent's own screen is back before the person leaves it again.
      const localInvocation2 = await waitForFakeClaudeInvocation(
        fakeLog,
        (i) => !i.argv.includes('--input-format') && i.invocationId !== localInvocation1.invocationId,
      );
      expect(localInvocation2.argv).toContain('bypassPermissions');
      assertLaunchOptions(localInvocation2);
      assertManagedResume(localInvocation2);
    } finally {
      ui.close();
      await cli.stop();
      await workspace.cleanup();
    }
  });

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

    const { stop: stopCli } = await startClaudeSwitchCli({ testDir, cliHome, env: cliEnv, sessionId });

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
