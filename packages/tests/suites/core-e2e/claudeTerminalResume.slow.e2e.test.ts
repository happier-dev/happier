// @happier-test-preparation host-native

import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { sanitizeDaemonSpawnEnv } from '@happier-dev/cli-common/process';
import { ConnectedAccountServiceKeyIngressSchema, ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { expect, it, onTestFinished } from 'vitest';

import {
  createConnectedServiceProfile,
  createQualifiedConnectedAccountGroup,
  fetchQualifiedConnectedAccountGroup,
  startConnectedServicesClaudeDaemon,
} from '../../src/testkit/connectedServicesRecovery';
import {
  openSessionForRead,
  openSessionMessageContent,
} from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { applyNoInstalledAgentsEnv } from '../../src/testkit/providers/harness/harnessEnv';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesSince, fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { sendUserMessage } from '../../src/testkit/sessionUserMessage';
import { waitFor } from '../../src/testkit/timing';

const serviceId = 'anthropic' as const;
async function startClaudeTerminal(testName: string, groupId?: string) {
  const testDir = createRunDirs({ runLabel: 'claude-terminal-resume' }).testDir(testName);
  const agent = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'agent'),
    logFullStdin: false,
    captureEnvironmentKeys: [],
    scenario: 'terminal-resume',
    keepLaunchConfigDir: true,
  });
  const fixture = await startConnectedServicesClaudeDaemon({
    testDir, testName, terminalCredential: true,
    accountSettings: { claudeUnifiedTerminalEnabled: false },
    serverExtraEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
    tokenUrl: 'http://127.0.0.1:1/oauth/token',
    fakeClaudePath: agent.executablePath, fakeClaudeLogPath: agent.logPath,
    extraEnv: { CLAUDE_CONFIG_DIR: agent.configDir, HAPPIER_E2E_FAKE_CLAUDE_REQUIRE_NATIVE_OAUTH: '0' },
  });
  onTestFinished(() => fixture.server.stop());
  onTestFinished(() => fixture.daemon.stop());

  const profileId = 'terminal-test';
  const pool = {
    serverBaseUrl: fixture.serverBaseUrl, authToken: fixture.auth.token, legacyServiceId: serviceId,
    groupId: groupId ?? 'native-terminal-pool',
  };
  await createConnectedServiceProfile({
    fixture, serviceId, profileId, apiKey: 'test-claude-credential', providerEmail: 'claude@example.test',
  });
  if (groupId) {
    await createConnectedServiceProfile({
      fixture, serviceId, profileId: 'backup', apiKey: 'test-backup-credential', providerEmail: 'backup@example.test',
    });
    await createQualifiedConnectedAccountGroup({
      ...pool, activeConnectedAccountId: profileId, memberConnectedAccountIds: [profileId, 'backup'], preTurnProbeMode: 'never',
    });
  }
  const bindings = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
    [ConnectedAccountServiceKeyIngressSchema.parse(serviceId)]: groupId
      ? { source: 'connected', selection: 'group', groupId, profileId }
      : { source: 'connected', selection: 'profile', profileId },
  } });
  const env = {
    ...applyNoInstalledAgentsEnv({ home: join(testDir, 'agent-home'), env: sanitizeDaemonSpawnEnv(process.env) }),
    HAPPIER_VARIANT: 'dev',
    HAPPIER_HOME_DIR: fixture.daemonHomeDir,
    HAPPIER_SERVER_URL: fixture.serverBaseUrl,
    HAPPIER_WEBAPP_URL: fixture.serverBaseUrl,
    HAPPIER_CLAUDE_PATH: agent.executablePath,
    CLAUDE_CONFIG_DIR: agent.configDir,
    HAPPIER_DISABLE_CAFFEINATE: '1',
    HAPPIER_E2E_FAKE_CLAUDE_REQUIRE_NATIVE_OAUTH: '0',
  };
  const cli = await resolveCliTestLaunchSpec({ testDir, env: withWorkspaceSourceRuntime(env) }, { preferSourceEntrypoint: true });
  onTestFinished(() => cli.cleanup?.());
  const { spawn } = await import('@homebridge/node-pty-prebuilt-multiarch');

  const startTerminal = async (label: string, args: string[]) => {
    const terminal = spawn(cli.command, [...cli.args, ...args], {
      cwd: fixture.workspaceDir, name: 'xterm-256color', cols: 110, rows: 35,
      env: Object.fromEntries(Object.entries({ ...env, ...cli.env }).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    });
    let screen = '';
    let exitCode: number | undefined;
    terminal.onData(chunk => { screen += chunk; });
    terminal.onExit(event => { exitCode = event.exitCode; });
    onTestFinished(async () => {
      if (exitCode === undefined) terminal.kill();
      await writeFile(join(testDir, label + '.log'), screen);
    });
    await waitFor(() => exitCode !== undefined || screen.includes('Connect this computer') || screen.includes('Try "refactor <filepath>"'), {
      timeoutMs: 120_000, context: label + ' terminal input is ready',
    });
    if (exitCode !== undefined) throw new Error(label + ' terminal exited with ' + exitCode + ': ' + screen);
    if (screen.includes('Connect this computer')) throw new Error(label + ' terminal asked to sign in again');
    const leave = async () => {
      terminal.write('/exit\r');
      await waitFor(() => exitCode !== undefined, { timeoutMs: 30_000, context: label + ' terminal exits after /exit' });
      expect(exitCode).toBe(0);
    };
    return { terminal, leave, isRunning: () => exitCode === undefined, hasOutput: (text: string) => screen.includes(text) };
  };

  const initial = await startTerminal('initial', [
    'claude', '--auth-json', JSON.stringify(bindings), '--model', 'sonnet',
  ]);
  const home = { baseUrl: fixture.serverBaseUrl, token: fixture.auth.token };
  const { sessions } = await fetchSessionsV2(home.baseUrl, home.token);
  expect(sessions).toHaveLength(1);
  const [{ id: sessionId }] = sessions;
  const enqueue = async (text: string) => {
    const localId = randomUUID();
    await sendUserMessage({ fixture, sessionId, text, localId, requestedAction: { v: 1, kind: 'enqueue' } });
    return localId;
  };
  const readPending = async () => {
    const result = await listPendingQueueV2({ ...home, sessionId });
    expect(result.status).toBe(200);
    return result.data.pending;
  };

  const readSession = () => fetchSessionV2(home.baseUrl, home.token, sessionId);
  const openSession = async () => openSessionForRead({
    rawSession: await readSession(),
    accountEncryptionMode: 'e2ee',
    credentials: { token: home.token, encryption: { type: 'legacy', secret: fixture.accountSecret } },
  });
  const waitForResumeIdentity = () => waitFor(async () => {
    const { ownerMetadata } = await openSession();
    return !!resolveVendorResumeIdFromSessionMetadata('claude', ownerMetadata);
  }, { timeoutMs: 30_000, context: 'native transcript proves resumability in the Home session' });
  const readTranscript = async () => {
    const { crypto } = await openSession();
    if (!crypto) throw new Error('Expected to open the Claude session transcript');
    return (await fetchMessagesSince({ ...home, sessionId, afterSeq: 0 }))
      .map(row => JSON.stringify(openSessionMessageContent({ ...crypto, content: row.content })) ?? '');
  };

  return {
    initial, sessionId, enqueue, readPending, readSession, readTranscript, waitForResumeIdentity, startTerminal,
    readPool: () => fetchQualifiedConnectedAccountGroup(pool),
    fakeClaudeLogPath: agent.logPath,
  };
}

it('answers Home input after leaving and resuming a native Claude terminal', async () => {
  const { initial, sessionId, enqueue, readPending, readTranscript, waitForResumeIdentity, startTerminal } =
    await startClaudeTerminal('resume-native-turn');
  const warmup = 'a completed native terminal prompt';
  initial.terminal.write(warmup + '\r');
  await waitFor(() => initial.hasOutput(fakeClaudeEchoResponseText(warmup)), { timeoutMs: 20_000, context: 'native terminal answers the first prompt' });
  await waitForResumeIdentity();
  await initial.leave();
  await startTerminal('resumed', ['resume', sessionId]);
  const prompt = 'a Home prompt after native resume';
  await enqueue(prompt);
  await waitFor(async () => (await readTranscript()).some(row => row.includes('FAKE_CLAUDE_OK')), {
    timeoutMs: 20_000, context: 'Claude answers the queued Home prompt after native resume',
  });
  expect(await readPending()).toEqual([]);
}, 240_000);

it.each([
  { name: 'exhausted credits', prompt: 'test exhausted credits', dated: false },
  { name: 'dated usage limit', prompt: 'test dated usage limit', dated: true },
])('moves the pool after a native Claude turn is refused for $name', async ({ name, prompt, dated }) => {
  const { initial, readPending, readPool, readSession, readTranscript, waitForResumeIdentity, fakeClaudeLogPath } =
    await startClaudeTerminal(name, 'native-terminal-pool');
  expect((await readPool()).activeConnectedAccountId).toBe('terminal-test');

  const warmup = 'a completed native terminal prompt';
  initial.terminal.write(warmup + '\r');
  await waitFor(() => initial.hasOutput(fakeClaudeEchoResponseText(warmup)), { timeoutMs: 20_000, context: 'native terminal answers the first prompt' });
  await waitForResumeIdentity();

  initial.terminal.write(prompt + '\r');
  await waitFor(async () => !!(await readSession()).lastRuntimeIssue, { timeoutMs: 30_000, context: 'the native failure reaches Home' });
  expect((await readSession()).lastRuntimeIssue).toMatchObject({
    source: 'usage_limit',
    ...(!dated ? { failureCause: { providerErrorCode: 'billing_error' } } : {}),
    usageLimit: {
      limitCategory: 'usage_limit', quotaScope: 'account',
      resetAtMs: dated ? expect.any(Number) : null,
    },
  });
  await waitFor(async () => (await readPool()).activeConnectedAccountId === 'backup', {
    timeoutMs: 30_000, context: 'the daemon moves the pool to the backup account',
  });
  const readResumeNotices = async () => (await readTranscript()).filter(row =>
    row.includes('"type":"connected-service-account-switch-attempt"')
    && row.includes('"errorCode":"restart_disallowed_by_execution_policy"'));
  await waitFor(async () => (await readResumeNotices()).length > 0, {
    timeoutMs: 30_000, context: 'Home receives the manual resume notice',
  });
  expect(await readResumeNotices()).toHaveLength(1);
  expect(await readPending()).toEqual([]);
  expect(initial.isRunning()).toBe(true);
  await initial.leave();
  expect((await readFakeClaudeLogEvents(fakeClaudeLogPath)).filter(event => event.type === 'sdk_stdin' && event.hasUserText === true))
    .toEqual([]);
}, 240_000);
