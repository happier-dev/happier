import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { randomUUID } from 'node:crypto';
import { HomeConnectionDescriptorV1Schema, V2SessionRecordSchema } from '@happier-dev/protocol';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { currentSessionContentHeaders, fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { spawnLoggedProcess, type SpawnedProcess } from '../../src/testkit/process/spawnProcess';
import {
  createIsolatedFakeClaudeControlShim,
  fakeClaudeEchoResponseText,
  fakeClaudeFixturePath,
  waitForFakeClaudeInvocation,
} from '../../src/testkit/fakeClaude';
import { buildTestAccountCliAuthCredentials, readTestHomeServerIdentityId, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import {
  fetchEncryptedTranscriptMessagesPage,
  MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE,
} from '../../../../apps/cli/src/session/replay/fetchEncryptedTranscriptMessages';
import { writeTestManifestForServer } from '../../src/testkit/manifestForServer';
import { readDaemonDiagnostics, startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startHttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { startInterruptibleTcpProxy } from '../../src/testkit/network/interruptibleTcpProxy';
import { fetchJson } from '../../src/testkit/http';
import { sendUserMessage } from '../../src/testkit/sessionUserMessage';
import { waitFor, waitForApi } from '../../src/testkit/timing';
import {
  openSessionForRead,
  openSessionMessageContent,
} from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: foreground Claude attachment', () => {
  let server: StartedServer | null = null;
  let proc: SpawnedProcess | null = null;
  let daemon: StartedDaemon | null = null;

  afterEach(async () => {
    await proc?.stop();
    proc = null;
    await daemon?.stop();
    daemon = null;
    await server?.stop();
    server = null;
  });

  it('starts local Claude after the daemon commits a delayed Session', async () => {
    const testDir = run.testDir('claude-fast-start-create-session-delay');
    const startedAt = new Date().toISOString();

    server = await startServerLight({ testDir, dbProvider: 'sqlite' });
    const auth = await createTestAuth(server.baseUrl);

    const cliHome = resolve(join(testDir, 'cli-home'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    await mkdir(cliHome, { recursive: true });
    await mkdir(workspaceDir, { recursive: true });

    await seedCliAuthForTestAccount({ cliHome, serverUrl: server.baseUrl, auth, mode: 'dataKey' });

    const fakeClaudePath = fakeClaudeFixturePath();
    const fakeLog = resolve(join(testDir, 'fake-claude.jsonl'));

    writeTestManifestForServer({
      testDir,
      server,
      startedAt,
      runId: run.runId,
      testName: 'claude-fast-start-create-session-delay',
      sessionIds: [],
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
      HAPPIER_CLAUDE_PATH: fakeClaudePath,
      HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLog,
      HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${randomUUID()}`,
      // Exercise a create that outlasts the generic daemon control wait.
      HAPPIER_E2E_DELAY_CREATE_SESSION_MS: '30000',
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
    };

    const cliLaunchSpec = await resolveCliTestLaunchSpec(
      { testDir, env: cliEnv },
      { snapshotDir: resolve(join(testDir, 'cli-dist')), preferSourceEntrypoint: true },
    );

    daemon = await startTestDaemon({ testDir, happyHomeDir: cliHome, env: cliEnv, cliLaunchSpec });

    proc = spawnLoggedProcess({
      command: cliLaunchSpec.command,
      args: [
        ...cliLaunchSpec.args,
        'claude',
        '--started-by',
        'terminal',
        '--happy-starting-mode',
        'local',
      ],
      cwd: workspaceDir,
      env: {
        ...cliEnv,
        ...(cliLaunchSpec.env ?? {}),
      },
      stdoutPath: resolve(join(testDir, 'cli.stdout.log')),
      stderrPath: resolve(join(testDir, 'cli.stderr.log')),
    });

    const invocation = await waitForFakeClaudeInvocation(
      fakeLog,
      (i) => i.mode === 'local',
      { timeoutMs: 90_000, pollMs: 25 },
    );

    expect(invocation.argv).toEqual(expect.any(Array));
    const result = await fetchSessionsV2(server.baseUrl, auth.token, { limit: 2 });
    expect(result.sessions).toHaveLength(1);
  }, 240_000);

  it.each([
    { mode: 'e2ee', recovery: 'lost-receipt' },
    { mode: 'plain', recovery: 'second-outage' },
    { mode: 'plain', recovery: 'refused-unread-inventory' },
    { mode: 'plain', recovery: 'silent-unread-inventory' },
    { mode: 'e2ee', recovery: 'end' },
    { mode: 'e2ee', recovery: 'first-start-online' },
    { mode: 'e2ee', recovery: 'acp' },
    { mode: 'e2ee', recovery: 'private-known' },
    { mode: 'e2ee', recovery: 'private-refused' },
    { mode: 'e2ee', recovery: 'private-online' },
  ] as const)('starts a Session from the terminal ($mode, $recovery)', async ({ mode, recovery }) => {
    const testDir = run.testDir(`claude-offline-before-first-connection-${mode}-${recovery}`);
    const workspaceDir = join(testDir, 'workspace');
    const cliHome = join(testDir, 'cli-home');
    await mkdir(workspaceDir);
    await mkdir(cliHome);
    const acp = recovery === 'acp';
    const unreadInventory = recovery === 'refused-unread-inventory' || recovery === 'silent-unread-inventory';
    const gemini = join(testDir, 'gemini');
    if (acp) {
      const fixture = fileURLToPath(new URL('../../fixtures/acp-stub-provider/acp-stub-provider.mjs', import.meta.url));
      await writeFile(gemini, [
        '#!/bin/sh',
        'if [ "$1" = "--help" ]; then echo "  --acp  Start the ACP service"; exit 0; fi',
        'if [ "$1" = "--version" ]; then echo "0.33.0"; exit 0; fi',
        `exec "${process.execPath}" "${fixture}" --session-commands "${join(testDir, 'acp.jsonl')}" 10 5`,
        '',
      ].join('\n'), { mode: 0o700 });
    }
    const agent = await createIsolatedFakeClaudeControlShim({
      testDir: join(testDir, 'agent'),
      captureEnvironmentKeys: [],
      logFullStdin: false,
      scenario: 'terminal-resume',
      keepLaunchConfigDir: true,
    });
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      ...(mode === 'plain' ? { extraEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      } } : {}),
    });
    const home = server.baseUrl;
    const isSessionCreate = (request: { method: string; path: string }) =>
      request.method === 'POST' && request.path === '/v1/sessions';
    let interrupt: (() => void) | undefined;
    let lostReceipt = false;
    const recorder = await startHttpRequestRecordingProxy({
      targetBaseUrl: home,
      captureRequestBody: isSessionCreate,
      ...(unreadInventory ? { rewriteResponseBody: {
        when: request => request.method === 'GET'
          && request.path === '/v1/account/entity-rows/prompt-library',
        statusCode: 503,
        rewrite: () => JSON.stringify({ error: 'unavailable' }),
      } } : {}),
      beforeForwardResponse(request) {
        if (recovery === 'lost-receipt' && !lostReceipt && isSessionCreate(request)
          && request.statusCode !== null && request.statusCode >= 200 && request.statusCode < 300) {
          lostReceipt = true;
          interrupt?.();
        }
      },
    });
    onTestFinished(() => recorder.stop());
    const privateTiming = recovery.startsWith('private-');
    let completeUnansweredFeatures!: () => void;
    const unansweredFeatures = new Promise<void>(resolve => { completeUnansweredFeatures = resolve; });
    const proxy = await startInterruptibleTcpProxy(recorder.baseUrl, { onUnansweredFeatures: completeUnansweredFeatures });
    onTestFinished(() => proxy.close());
    interrupt = () => {
      proxy.interrupt();
      proxy.resume();
    };
    const account = mode === 'plain'
      ? { auth: await createTestAuth(home, { allowPlain: true }), mode: 'tokenOnly' as const }
      : { auth: await createTestAuth(home), mode: 'dataKey' as const };
    const { auth } = account;
    const { serverId } = await seedCliAuthForTestAccount({ cliHome, serverUrl: proxy.baseUrl, ...account });
    if (privateTiming) {
      const settingsPath = join(cliHome, 'settings.json');
      const settings = JSON.parse(await readFile(settingsPath, 'utf8'));
      settings.servers[serverId].homeConnectionDescriptor = HomeConnectionDescriptorV1Schema.parse({
        v: 1,
        homeServerIdentityId: await readTestHomeServerIdentityId(home),
        canonicalServerUrl: proxy.baseUrl,
        revision: 1,
        endpoints: [{ kind: 'https', url: proxy.baseUrl }, { kind: 'iroh', endpointId: 'a'.repeat(64) }],
      });
      settings.servers[serverId].homeConnectionDescriptorAuthority = 'exact';
      await writeFile(settingsPath, JSON.stringify(settings));
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_HOME_DIR: cliHome,
      HAPPIER_SERVER_URL: proxy.baseUrl,
      HAPPIER_WEBAPP_URL: proxy.baseUrl,
      HAPPIER_CLAUDE_PATH: agent.executablePath,
      CLAUDE_CONFIG_DIR: agent.configDir,
      ...(privateTiming ? { HAPPIER_HOME_CARRIER_POLICY: 'standard_only' } : {}),
      ...(acp ? { HAPPIER_GEMINI_PATH: gemini, GEMINI_CLI_HOME: join(testDir, 'gemini-home'),
        GEMINI_API_KEY: 'test-acp-agent-key' } : {}),
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
    };
    const cli = await resolveCliTestLaunchSpec(
      { testDir, env },
      { snapshotDir: join(testDir, 'cli-dist'), preferSourceEntrypoint: true },
    );
    onTestFinished(() => cli.cleanup?.());
    const firstStartOnline = recovery === 'first-start-online' || recovery === 'private-online';
    daemon = await startTestDaemon({
      testDir, happyHomeDir: cliHome, env, cliLaunchSpec: cli,
      requireMachineControlReady: privateTiming || !firstStartOnline,
    });
    if (!firstStartOnline && !unreadInventory) {
      const readFromHome = (path: string) => recorder.entries().some(request => request.method === 'GET'
        && request.path === path && request.statusCode === 200 && request.endedAtMs !== null);
      await waitFor(() => readFromHome('/v1/account/entity-rows/prompt-library')
        && (acp || readFromHome('/v1/account/plugin-settings/happier.agent.claude')), {
        timeoutMs: 30_000,
        context: 'Home has answered the daemon’s Account prompt inventory and Claude settings reads before transport is cut',
      });
    }
    if (recovery === 'private-known') {
      proxy.silence();
      await unansweredFeatures;
      // The daemon records the completed probe as it unwinds after closing its socket.
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    else if (recovery === 'private-refused') await proxy.refuse();
    else if (recovery === 'silent-unread-inventory') proxy.silence();
    else if (recovery === 'refused-unread-inventory') await proxy.refuse();
    else if (!firstStartOnline) proxy.interrupt();
    const { spawn } = await import('@homebridge/node-pty-prebuilt-multiarch');
    const started = performance.now();
    const terminal = spawn(cli.command, [...cli.args, acp ? 'gemini' : 'claude', ...(firstStartOnline ? [] : ['--auth', 'native'])], {
      cwd: workspaceDir,
      name: 'xterm-256color',
      cols: 110,
      rows: 35,
      env: Object.fromEntries(Object.entries({ ...env, ...cli.env }).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    });
    let screen = '';
    let exitCode: number | undefined;
    terminal.onData(chunk => { screen += chunk; });
    terminal.onExit(event => { exitCode = event.exitCode; });
    onTestFinished(() => { if (exitCode === undefined) terminal.kill(); });
    const readStartupPhases = async () => {
      const logsDir = join(cliHome, 'logs');
      const logs = await readdir(logsDir).catch(() => []);
      const phaseTails = await Promise.all(logs.filter(name => name.endsWith('.log') && !name.endsWith('-daemon.log'))
        .map(async name => {
          const content = await readFile(join(logsDir, name), 'utf8').catch(() => '');
          return content.split('\n').filter(line => line.includes('Startup phase'));
        }));
      return phaseTails.flat();
    };
    try {
      // Ink holds the logs-only frame in CI. The foreground Host records this phase
      // after opening the Agent and preparing its terminal presentation.
      await waitFor(async () => exitCode !== undefined || (acp
        ? (await readStartupPhases()).some(line => line.includes('[Gemini] Startup phase {"phase":"startup_presentation"'))
        : screen.includes('Try "refactor <filepath>"')), {
        timeoutMs: 90_000,
        context: 'the foreground Agent opens and is ready to present or reports a refusal',
      });
    } catch (error) {
      const diagnostics = await readDaemonDiagnostics(daemon);
      const phaseTails = (await readStartupPhases()).slice(-4);
      throw new Error(`The terminal did not settle: ${screen}
Startup phases: ${phaseTails.filter(Boolean).join('\n') || 'no Host startup phase recorded'}
${diagnostics.internal ?? diagnostics.stderr ?? ''}`, { cause: error });
    }
    if (unreadInventory) {
      expect(exitCode).toBe(1);
      expect(screen).toMatch(/preparation_pending.*unavailable|context_source_unavailable: Account prompt inventory could not be (?:reached|read)/s);
      expect((await fetchSessionsV2(home, auth.token, { limit: 2 })).sessions).toHaveLength(0);
      return;
    }
    if (exitCode !== undefined) {
      const diagnostics = await readDaemonDiagnostics(daemon);
      throw new Error(`The terminal exited before local input (exit ${exitCode}): ${screen}
${diagnostics.internal ?? diagnostics.stderr ?? ''}`);
    }
    if (privateTiming) {
      console.info('PRIVATE_HOME_TIMING ' + JSON.stringify({
        recovery,
        seconds: (performance.now() - started) / 1000,
        waitedForHome: screen.includes('Connecting to '),
      }));
      if (recovery === 'private-known') expect(screen).not.toContain('Connecting to ');
      return;
    }
    const first = `offline one ${randomUUID()}`;
    const second = `offline two ${randomUUID()}`;
    for (const prompt of acp ? [] : [first, second]) {
      terminal.write(`${prompt}\r`);
      await waitFor(() => screen.includes(fakeClaudeEchoResponseText(prompt)), {
        timeoutMs: 30_000,
        context: 'stand-in Agent replies while Home is unreachable',
      });
    }
    if (firstStartOnline) {
      expect(screen).not.toContain('Connect to your Home once before starting a Session offline.');
      expect(screen).not.toContain('Your Home is away');
      await waitFor(async () => (await fetchSessionsV2(home, auth.token, { limit: 2 })).sessions.length === 1,
        { timeoutMs: 30_000, context: 'one Session was published on a cold online daemon' });
      return;
    }
    expect((await fetchSessionsV2(home, auth.token)).sessions).toHaveLength(0);

    if (recovery === 'end') {
      terminal.write('\x03');
      await waitFor(() => exitCode !== undefined, { timeoutMs: 30_000, context: 'the terminal closes before birth' });
      expect(screen.match(/Session ended before its Home confirmed the start/g)).toHaveLength(1);
      const nativeTranscripts = (await readdir(join(agent.configDir, 'projects'), { recursive: true }))
        .filter(path => path.endsWith('.jsonl'));
      expect(nativeTranscripts).toHaveLength(1);
      const nativeSessionId = basename(nativeTranscripts[0]!, '.jsonl');
      expect(screen).toContain(`happier claude --resume ${nativeSessionId}`);
      const journals = await readdir(join(cliHome, 'servers'), { recursive: true });
      expect(journals.some(path => path.includes('session-mutations') && path.endsWith('.json'))).toBe(true);
      const upgraded = () => recorder.entries().filter(request => request.upgraded && request.upgradedResponseWireBytes > 0).length;
      const before = upgraded();
      proxy.resume();
      await waitFor(() => upgraded() > before, { timeoutMs: 60_000, context: 'the daemon returns after the terminal ends' });
      expect((await fetchSessionsV2(home, auth.token, { limit: 2 })).sessions).toHaveLength(0);
      expect(recorder.entries().filter(isSessionCreate)).toHaveLength(0);
      return;
    }
    proxy.resume();
    let sessionId: string | undefined;
    await waitForApi(async () => {
      const { sessions } = await fetchSessionsV2(home, auth.token, { limit: 2 });
      if (sessions.length !== 1) return false;
      sessionId = sessions[0].id;
      return true;
    }, { timeoutMs: 60_000, context: 'the first connection creates one Session' });
    if (!sessionId) throw new Error('Expected the Home Session ID');
    if (recovery === 'second-outage') {
      const firstReturn = recorder.entries().filter(request => request.upgraded && request.upgradedResponseWireBytes > 0).length;
      proxy.interrupt();
      const outage = `during second outage ${randomUUID()}`;
      terminal.write(`${outage}\r`);
      await waitFor(() => screen.includes(fakeClaudeEchoResponseText(outage)), {
        timeoutMs: 30_000, context: 'the same Agent continues during a second outage',
      });
      proxy.resume();
      await waitFor(() => recorder.entries().filter(request => request.upgraded && request.upgradedResponseWireBytes > 0).length > firstReturn, {
        timeoutMs: 60_000, context: 'the daemon reconnects after the second outage',
      });
    }

    const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials(account));
    if (!credentials) throw new Error('Home outage fixture credentials could not be decoded');
    const transcript = async (id: string) => {
      const session = await fetchSessionV2(home, auth.token, id);
      const { crypto } = await openSessionForRead({
        rawSession: { ...session, runtimePlacement: V2SessionRecordSchema.shape.runtimePlacement.parse(session.runtimePlacement) },
        accountEncryptionMode: mode,
        credentials,
      });
      if (!crypto) throw new Error('Expected the Session transcript to be readable');
      return await runWithServerHttpBaseUrl(home, async () => {
        const transcript: string[] = [];
        let afterSeq: number | null = 0;
        while (afterSeq !== null) {
          const page: Awaited<ReturnType<typeof fetchEncryptedTranscriptMessagesPage>> = await fetchEncryptedTranscriptMessagesPage({
            token: auth.token, sessionId: id, afterSeq, limit: MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE,
          });
          transcript.push(...page.messages.map(row =>
            JSON.stringify(openSessionMessageContent({ ...crypto,
              content: row.content as Parameters<typeof openSessionMessageContent>[0]['content'] })) ?? ''));
          afterSeq = page.nextAfterSeq;
        }
        return transcript;
      });
    };
    if (acp) {
      await sendUserMessage({
        fixture: { serverBaseUrl: home, auth, accountSecret: auth.accountSigningSeed },
        credentials,
        sessionId,
        text: 'Send a reply after reconnect',
      });
      await waitForApi(async () => (await transcript(sessionId!)).some(row => row.includes('ACP_STUB_COMMAND_DONE')), {
        timeoutMs: 60_000,
        context: 'the already admitted ACP Session answers after Home returns',
      });
      expect((await fetchSessionsV2(home, auth.token, { limit: 2 })).sessions.map(row => row.id)).toEqual([sessionId]);
      expect(exitCode).toBeUndefined();
      return;
    }
    const firstReply = fakeClaudeEchoResponseText(first);
    const secondReply = fakeClaudeEchoResponseText(second);
    await waitForApi(async () => (await transcript(sessionId!)).some(row => row.includes(secondReply)), {
      timeoutMs: 60_000,
      context: 'the pre-birth transcript arrives',
    });
    const third = `from App ${randomUUID()}`;
    const thirdReply = fakeClaudeEchoResponseText(third);
    if (mode === 'plain') {
      const queued = await fetchJson(`${home}/v2/sessions/${sessionId}/pending`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json', ...currentSessionContentHeaders },
        body: JSON.stringify({
          localId: randomUUID(), messageRole: 'user',
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: third } } },
          requestedAction: { v: 1, kind: 'send_now' },
        }),
      });
      expect(queued.status).toBe(200);
    } else {
      await sendUserMessage({
        fixture: { serverBaseUrl: home, auth, accountSecret: auth.accountSigningSeed },
        credentials,
        sessionId,
        text: third,
      });
    }
    await waitForApi(async () => (await transcript(sessionId!)).some(row => row.includes(thirdReply)), {
      timeoutMs: 60_000,
      context: 'the App prompt reaches the already-running Agent',
    });
    const replies = [firstReply, secondReply, thirdReply];
    expect((await transcript(sessionId)).flatMap(row => replies.filter(reply => row.includes(reply)))).toEqual(replies);
    expect((await fetchSessionsV2(home, auth.token, { limit: 2 })).sessions.map(row => row.id)).toEqual([sessionId]);
    if (recovery === 'lost-receipt') {
      expect(lostReceipt).toBe(true);
      const creates = recorder.entries().filter(isSessionCreate);
      expect(creates.length).toBeGreaterThanOrEqual(2);
      expect(creates.every(request => request.body !== null && request.body.complete && !request.body.truncated)).toBe(true);
      expect(new Set(creates.map(request => request.body?.text)).size).toBe(1);
    }
    expect(exitCode).toBeUndefined();
  }, 360_000);
});
