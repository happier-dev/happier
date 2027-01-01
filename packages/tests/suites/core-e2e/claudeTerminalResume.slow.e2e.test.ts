
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { sanitizeDaemonSpawnEnv } from '@happier-dev/cli-common/process';
import { readConnectedServicesAccountChangeV1 } from '@happier-dev/protocol/changes';
import { ConnectedAccountServiceKeyIngressSchema, ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { MachineResourcesPolicyGetResultV1Schema, MachineResourcesPolicyMutationResultV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { MACHINE_RESOURCES_ACTION_IDS } from '@happier-dev/protocol/actions/specs/machineResourcesActionIdsV1';
import { expect, it, onTestFinished } from 'vitest';

import {
  createConnectedServiceProfile,
  createQualifiedConnectedAccountGroup,
  fetchQualifiedConnectedAccountGroup,
  readRuntimeAuthRecoveryIntent,
  startConnectedServicesClaudeDaemon,
} from '../../src/testkit/connectedServicesRecovery';
import {
  openSessionForRead,
  openSessionMessageContent,
} from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { createCliActionExecutorFromCredentials } from '../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials';
import { callSessionRpc } from '../../../../apps/cli/src/session/transport/rpc/sessionRpc';
import { readTestHomeServerIdentityId } from '../../src/testkit/cliAuth';
import { fetchChanges, fetchCursor } from '../../src/testkit/changes';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { applyNoInstalledAgentsEnv } from '../../src/testkit/providers/harness/harnessEnv';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesSince, fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { sendUserMessage } from '../../src/testkit/sessionUserMessage';
import { waitFor } from '../../src/testkit/timing';

const serviceId = 'anthropic' as const;
const backupApiKey = 'test-backup-credential';
async function startClaudeTerminal(testName: string, groupId?: string) {
  const testDir = createRunDirs({ runLabel: 'claude-terminal-resume' }).testDir(testName);
  const agent = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'agent'),
    logFullStdin: false,
    captureEnvironmentKeys: ['ANTHROPIC_API_KEY'],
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
      fixture, serviceId, profileId: 'backup', apiKey: backupApiKey, providerEmail: 'backup@example.test',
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

  const startTerminal = async (label: string, args: string[], homeAnswerReceived?: () => Promise<boolean>) => {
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
    await waitFor(async () => exitCode !== undefined
      || screen.includes('Connect this computer')
      || (homeAnswerReceived ? await homeAnswerReceived()
        : screen.includes('Try "refactor <filepath>"')
          || screen.includes('Write to Claude in the Happier app or on the web.')), {
      timeoutMs: 120_000, context: label + (homeAnswerReceived ? ' answers the held Home input' : ' terminal input is ready'),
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
  const restoreTerminal = async () => {
    const { crypto } = await openSession();
    if (crypto?.mode !== 'e2ee') throw new Error('Expected the Claude session to be encrypted');
    return await runWithServerHttpBaseUrl(home.baseUrl, () => callSessionRpc({
      token: home.token, sessionId, method: 'switch', request: { to: 'local', includeRefusal: true }, ctx: crypto.ctx,
    }));
  };
  const readTranscript = async () => {
    const { crypto } = await openSession();
    if (!crypto) throw new Error('Expected to open the Claude session transcript');
    return (await fetchMessagesSince({ ...home, sessionId, afterSeq: 0 }))
      .map(row => JSON.stringify(openSessionMessageContent({ ...crypto, content: row.content })) ?? '');
  };

  return {
    initial, sessionId, enqueue, readPending, readSession, readTranscript, waitForResumeIdentity, startTerminal, restoreTerminal,
    readPool: () => fetchQualifiedConnectedAccountGroup(pool),
    openSession,
    readPoolRecovery: () => readRuntimeAuthRecoveryIntent({
      fixture, sessionId, serviceId, profileId: null, groupId: pool.groupId,
    }),
    enableIdleStop: async () => {
      const { ownerMetadata } = await openSession();
      const machineId = ownerMetadata?.machineId;
      if (typeof machineId !== 'string') throw new Error('Expected the terminal Session to identify its computer');
      const serverIdentityId = await readTestHomeServerIdentityId(home.baseUrl);
      const cli = createCliActionExecutorFromCredentials({
        credentials: { token: home.token, encryption: { type: 'legacy', secret: fixture.accountSecret },
          credentialProvenance: 'stored_session' },
        externalActionClient: true, serverId: fixture.serverId, serverIdentityId, serverApiUrl: home.baseUrl,
      });
      const context = { surface: 'cli', externalActionTarget: { kind: 'machine', machineId } } as const;
      const [getPolicy, setPolicy] = MACHINE_RESOURCES_ACTION_IDS;
      const read = await runWithServerHttpBaseUrl(home.baseUrl, () => cli.execute(getPolicy, { machineId }, context));
      if (!read.ok) throw new Error('Idle policy read refused: ' + read.errorCode);
      const policy = MachineResourcesPolicyGetResultV1Schema.parse(read.result);
      if (policy.status !== 'ready') throw new Error('Idle policy unavailable: ' + policy.status);
      const saved = await runWithServerHttpBaseUrl(home.baseUrl, () => cli.execute(setPolicy, {
        machineId, expectedRevision: policy.revision,
        patch: { guard: { idleSessions: { enabled: true, afterMs: 60_000, warnBeforeMs: 0 } } },
      }, { ...context, presentUserConfirmation: { actionId: setPolicy } }));
      if (!saved.ok) throw new Error('Idle policy write refused: ' + saved.errorCode);
      expect(MachineResourcesPolicyMutationResultV1Schema.parse(saved.result).status).toBe('applied');
    },
    createOtherPool: async () => {
      const { cursor: before } = await fetchCursor(home.baseUrl, home.token);
      const group = await createQualifiedConnectedAccountGroup({
        ...pool, groupId: 'other-terminal-pool', activeConnectedAccountId: profileId,
        memberConnectedAccountIds: [profileId, 'backup'], preTurnProbeMode: 'never',
      });
      const { changes } = await fetchChanges(home.baseUrl, home.token, { after: before });
      const serviceChanges = changes.filter(change => readConnectedServicesAccountChangeV1(change));
      expect(serviceChanges.length).toBeGreaterThan(0);
      const cursor = Math.max(...serviceChanges.map(change => change.cursor));
      const accountId = readAccountIdFromToken(home.token);
      if (!accountId) throw new Error('Expected the Home credential to identify the test Account');
      // The Home write returns before the daemon handles the change feed.
      await waitFor(async () => {
        const acknowledged: Record<string, Record<string, number>> =
          JSON.parse(await readFile(join(fixture.daemonHomeDir, 'changes-cursors.json'), 'utf8'));
        return (acknowledged[fixture.serverId]?.[accountId] ?? 0) >= cursor;
      }, { timeoutMs: 30_000, context: 'the daemon has consumed the other pool changes' });
      return group;
    },
    fakeClaudeLogPath: agent.logPath,
  };
}

it('answers Home input after leaving and resuming a native Claude terminal', async () => {
  const { initial, sessionId, enqueue, readPending, readTranscript, waitForResumeIdentity, startTerminal, restoreTerminal } =
    await startClaudeTerminal('resume-native-turn');
  const warmup = 'a completed native terminal prompt';
  initial.terminal.write(warmup + '\r');
  await waitFor(() => initial.hasOutput(fakeClaudeEchoResponseText(warmup)), { timeoutMs: 20_000, context: 'native terminal answers the first prompt' });
  await waitForResumeIdentity();
  const waitForAnswer = (text: string) => waitFor(async () =>
    (await readTranscript()).some(row => row.includes(fakeClaudeEchoResponseText(text))), {
    timeoutMs: 20_000, context: 'Home receives the Claude answer to: ' + text,
  });
  const userRows = async (text: string) => (await readTranscript()).filter(row => {
    const message = row ? JSON.parse(row) : null;
    return message?.role === 'user' && message.content?.text === text;
  });
  await waitForAnswer(warmup);
  expect(await userRows(warmup)).toHaveLength(1);
  await initial.leave();
  const resumed = await startTerminal('resumed', ['resume', sessionId]);
  const prompt = 'a Home prompt after native resume';
  await enqueue(prompt);
  await waitForAnswer(prompt);
  expect(await readPending()).toEqual([]);
  expect(await userRows(warmup)).toHaveLength(1);
  expect(await userRows(prompt)).toHaveLength(1);

  let returnedOutput = '';
  const returned = resumed.terminal.onData(chunk => { returnedOutput += chunk; });
  try {
    expect(await restoreTerminal()).toBe(true);
    await waitFor(() => returnedOutput.includes('Try "refactor <filepath>"'), {
      timeoutMs: 30_000, context: 'Claude opens the native composer again',
    });
  } finally {
    returned.dispose();
  }
  const typedAfterReturn = 'typed after taking back the native terminal';
  resumed.terminal.write(typedAfterReturn + '\r');
  await waitForAnswer(typedAfterReturn);
  expect(await userRows(typedAfterReturn)).toHaveLength(1);
  expect(await userRows(warmup)).toHaveLength(1);
  expect(await userRows(prompt)).toHaveLength(1);
});

it('answers Home input when another pool is created with the same Claude account', async () => {
  const {
    initial, sessionId, enqueue, readPending, readPool, readTranscript, waitForResumeIdentity, startTerminal, createOtherPool,
  } = await startClaudeTerminal('resume-with-another-pool', 'native-terminal-pool');
  const warmup = 'a completed native terminal prompt';
  initial.terminal.write(warmup + '\r');
  await waitFor(() => initial.hasOutput(fakeClaudeEchoResponseText(warmup)), {
    timeoutMs: 20_000, context: 'the initial terminal answers using the selected pool',
  });
  await waitForResumeIdentity();
  await initial.leave();
  await startTerminal('resumed', ['resume', sessionId]);

  const waitForAnswer = (prompt: string) => waitFor(async () =>
    (await readTranscript()).some(row => row.includes(fakeClaudeEchoResponseText(prompt))), {
    timeoutMs: 20_000, intervalMs: 250, context: 'Home receives the Claude answer to: ' + prompt,
  });
  const control = 'a Home prompt before creating another pool';
  await enqueue(control);
  await waitForAnswer(control);

  const ownPool = await readPool();
  const otherPool = await createOtherPool();
  expect(otherPool.activeConnectedAccountId).toBe(ownPool.activeConnectedAccountId);
  const prompt = 'a Home prompt after creating another pool';
  await enqueue(prompt);
  await expect.soft(waitForAnswer(prompt)).resolves.toBeUndefined();
  expect.soft((await readPending())?.map(({ localId, status }) => ({ localId, status }))).toEqual([]);
  expect.soft((await readTranscript()).filter(row =>
    row.includes('"type":"connected-service-account-switch-attempt"')
    && row.includes('"errorCode":"restart_disallowed_by_execution_policy"'))).toEqual([]);
  expect(await readPool()).toMatchObject({
    activeConnectedAccountId: ownPool.activeConnectedAccountId,
    generation: ownPool.generation,
  });
});

it.each([
  { name: 'exhausted credits', prompt: 'test exhausted credits', dated: false },
  { name: 'dated usage limit', prompt: 'test dated usage limit', dated: true },
  { name: 'exhausted credits followed by a new terminal turn', prompt: 'test exhausted credits', dated: false, newTerminalTurn: true },
])('moves the pool after a native Claude turn is refused for $name', async ({ name, prompt, dated, newTerminalTurn }) => {
  const {
    initial, sessionId, enqueue, readPending, readPool, readSession, readTranscript,
    waitForResumeIdentity, startTerminal, fakeClaudeLogPath, openSession, enableIdleStop, readPoolRecovery,
  } = await startClaudeTerminal(name, 'native-terminal-pool');
  expect((await readPool()).activeConnectedAccountId).toBe('terminal-test');

  const warmup = 'a completed native terminal prompt';
  initial.terminal.write(warmup + '\r');
  await waitFor(() => initial.hasOutput(fakeClaudeEchoResponseText(warmup)), { timeoutMs: 20_000, context: 'native terminal answers the first prompt' });
  await waitForResumeIdentity();
  await waitFor(async () => (await readSession()).latestTurnStatus === 'completed', {
    timeoutMs: 20_000, context: 'Home receives the completed native warmup turn',
  });
  const originalPool = await readPool();
  expect(originalPool.activeConnectedAccountId).toBe('terminal-test');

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
  const queuedPrompt = 'a Home prompt after the selected pool changes accounts';
  if (!dated && !newTerminalTurn) {
    const localId = await enqueue(queuedPrompt);
    expect(await readPending()).toEqual([expect.objectContaining({ localId, status: 'queued' })]);
  }
  await initial.leave();
  expect((await readFakeClaudeLogEvents(fakeClaudeLogPath)).filter(event => event.type === 'sdk_stdin' && event.hasUserText === true))
    .toEqual([]);

  if (!dated && !newTerminalTurn) {
    expect(await readPending()).toHaveLength(1);
    // A held Home prompt may start the resumed SDK turn before an interactive vendor prompt appears.
    await startTerminal('resumed-after-pool-move', ['resume', sessionId], async () =>
      (await readTranscript()).some(row => row.includes(fakeClaudeEchoResponseText(queuedPrompt))));
    expect(await readPending()).toEqual([]);
    const events = await readFakeClaudeLogEvents(fakeClaudeLogPath);
    const inputs = events.filter(event => event.type === 'sdk_stdin' && event.hasUserText === true);
    expect(inputs).toEqual([expect.objectContaining({ invocationId: expect.any(String) })]);
    const answeringInvocation = events.find(event => event.type === 'invocation' && event.invocationId === inputs[0]?.invocationId);
    expect(answeringInvocation?.environmentAttestation?.ANTHROPIC_API_KEY?.sha256)
      .toBe(createHash('sha256').update(backupApiKey).digest('hex'));
  }

  if (newTerminalTurn) {
    await waitFor(async () => (await readPoolRecovery())?.status === 'waiting', {
      timeoutMs: 30_000, context: 'the refused turn remains pending after the terminal leaves',
    });
    const resumed = await startTerminal('resumed-after-pool-move', ['resume', sessionId]);
    const newPrompt = 'a new message typed after the pool moved';
    const reply = fakeClaudeEchoResponseText(newPrompt);
    resumed.terminal.write(newPrompt + '\r');
    await waitFor(() => resumed.hasOutput(reply), {
      timeoutMs: 20_000, context: 'the resumed terminal answers the new typed message',
    });
    await waitFor(async () => (await readTranscript()).some(row => row.includes(reply)), {
      timeoutMs: 30_000, context: 'Home receives the new terminal answer',
    });
    await waitFor(async () => (await readSession()).latestTurnStatus === 'completed', {
      timeoutMs: 15_000, context: 'Home accepts the resumed terminal turn as a completion after the refusal',
    });
    await enableIdleStop();
    await waitFor(() => !resumed.isRunning(), {
      timeoutMs: 120_000, context: 'the computer stops the idle terminal',
    });
    await waitFor(async () => {
      const { ownerMetadata } = await openSession();
      const guard = ownerMetadata?.sessionGuardStateV1;
      return typeof guard === 'object' && guard !== null && 'kind' in guard && guard.kind === 'stopped';
    }, { timeoutMs: 30_000, context: 'Home receives the computer idle stop' });
    expect((await readSession()).latestTurnStatus).toBe('completed');
    expect((await readTranscript()).some(row => row.includes('Continue where you left off'))).toBe(false);
  }
  expect(await readPool()).toMatchObject({
    activeConnectedAccountId: 'backup',
    generation: originalPool.generation + 1,
  });
  expect(await readResumeNotices()).toHaveLength(1);
});
