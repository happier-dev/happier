import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, it, onTestFailed, onTestFinished } from 'vitest';

import { StopSessionResultSchema } from '@happier-dev/protocol';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { SessionRuntimeScheduledWakeSchema } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';

import type { SessionExitReport } from '../../../../apps/cli/src/session/diagnostics/sessionExitReport';
import { openSessionForRead, openSessionMessageContent } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { readTerminalHostAttachmentState } from '../../../../apps/cli/src/terminal/attachment/terminalAttachmentInfo';
import { readEncryptedAccountWritePolicy, upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { replaceTestDaemonWithoutStoppingSessions, sanitizeDaemonEnvForSpawn, startTestDaemon, stopDaemonFromHomeDir, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, readFakeClaudeLogEvents, waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { inspectOwnedProcess } from '../../src/testkit/process/processOwnershipLease';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesSince, fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

it.runIf(process.platform === 'linux')('hands an active stale Session host over after a native Claude scheduled wake, then follows the same terminal transcript', async () => {
  const testDir = await run.testDir('daemon-terminal-handover');
  const happyHomeDir = join(testDir, 'daemon-home');
  const workspace = join(testDir, 'workspace');
  const release = join(testDir, 'finish-turn');
  const releaseReply = `${release}.reply`;
  const socketDir = await mkdtemp(join(tmpdir(), 'happier-handover-'));
  const socket = join(socketDir, 'tmux.sock');
  const tmux = (...args: string[]) => execFileSync('tmux', ['-S', socket, ...args], { encoding: 'utf8' });
  onTestFinished(() => { spawnSync('tmux', ['-S', socket, 'kill-server']); });
  // Route the actual tmux binary from the daemon into this test's private socket, too.
  const realTmux = execFileSync('which', ['tmux'], { encoding: 'utf8' }).trim();
  await writeFile(join(socketDir, 'tmux'), '#!/bin/sh\nexec ' + JSON.stringify(realTmux) + ' -S ' + JSON.stringify(socket) + ' "$@"\n', { mode: 0o700 });
  await Promise.all([mkdir(happyHomeDir), mkdir(workspace)]);
  execFileSync('git', ['init', '--quiet', workspace]);

  const vendor = await createIsolatedFakeClaudeControlShim({
    testDir, scenario: 'terminal-resume', captureEnvironmentKeys: [], logFullStdin: false,
    runtimeContinuityReleaseFile: release, keepLaunchConfigDir: true,
  });
  const stages: Record<string, unknown> = { vendorReady: Date.now() };
  const logs = join(happyHomeDir, 'logs');
  const readRunnerLogs = async (pid?: number) => {
    const names = await readdir(logs).catch(() => []);
    const suffix = pid === undefined ? '.log' : `-pid-${pid}.log`;
    return await Promise.all(names.filter(name => name.endsWith(suffix))
      .map(name => readFile(join(logs, name), 'utf8').catch(() => '')));
  };
  let readOldHostExit: (() => Promise<unknown>) | undefined;
  let readAfterAdoptionFailure: (() => Promise<unknown>) | undefined;
  onTestFailed(async () => {
    const processLogs = await readRunnerLogs();
    const nativeEvents = await readFakeClaudeLogEvents(vendor.logPath).catch(() => []);
    const checks = [
      ['sourceAuthorityTransition', /runner_agent_runtime_daemon_service_authority_transition/g],
      ['sourceFollowUnavailable', /plugin_external_follow_unavailable/g],
      ['sourceFollowRefused', /source transcript follow failed|ordered source transcript baseline failed/gi],
      ['retainedIdentityFailure', /retained.*identity.*(mismatch|failed|not observed)/gi],
      ['turnComplete', /turn completion provenance/g],
      ['handoverRequested', /Session host that is no longer current asked to hand over/g],
      ['handoverAccepted', /handingOver["']?\s*:\s*true/g],
    ] as const;
    console.info('Terminal handover fixture evidence:', {
      testDir,
      nativePromptCount: nativeEvents.filter(event => event.type === 'terminal_handover_prompt').length,
      nativeScheduledStopCount: nativeEvents.filter(event => event.type === 'terminal_handover_stop_reported').length,
      nativeScheduledStopDelivery: nativeEvents.filter(event => event.type === 'terminal_handover_stop_reported').map(event => event.deliveryStatus),
      nativeReplyAppendCount: nativeEvents.filter(event => event.type === 'terminal_handover_reply_appended').length,
      nativeHookErrors: nativeEvents.filter(event => ['hook_forwarder_error', 'hook_forwarder_nonzero_exit', 'hook_skipped'].includes(String(event.type))).length,
      stages,
      oldHostExitReport: await readOldHostExit?.(),
      ...Object.fromEntries(checks.map(([name, pattern]) => [name, processLogs.reduce((count, log) => count + [...log.matchAll(pattern)].length, 0)])),
    });
    console.info('Terminal handover after adoption:', JSON.stringify(await readAfterAdoptionFailure?.()));
  });
  const server = await startServerLight({
    testDir, dbProvider: 'sqlite', extraEnv: { HAPPIER_FEATURE_AGENTS_CLAUDE_UNIFIED_TERMINAL__ENABLED: '1' },
  });
  onTestFinished(() => server.stop());
  stages.serverReady = Date.now();
  const auth = await createTestAuth(server.baseUrl);
  const home = { baseUrl: server.baseUrl, token: auth.token };
  await seedCliAuthForTestAccount({ cliHome: happyHomeDir, serverUrl: home.baseUrl, auth, mode: 'legacy' });
  await upsertEncryptedAccountSettingsV2({
    ...home, writePolicy: await readEncryptedAccountWritePolicy(home),
    material: { type: 'legacy', secret: auth.accountSigningSeed, contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed) },
    settings: { claudeUnifiedTerminalEnabled: true, claudeUnifiedTerminalHost: 'tmux', claudeRemoteAgentSdkEnabled: false },
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env, CI: '1', HOME: happyHomeDir, HAPPIER_HOME_DIR: happyHomeDir,
    HAPPIER_SERVER_URL: home.baseUrl, HAPPIER_WEBAPP_URL: home.baseUrl, HAPPIER_VARIANT: 'dev',
    HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_LOG_LEVEL: 'debug', HAPPIER_CLAUDE_PATH: vendor.executablePath,
    // The test launcher normally disables respawn; stale-host handover requires it.
    HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '1',
    // Both the native program and the daemon's external transcript source must use the same test root.
    CLAUDE_CONFIG_DIR: vendor.configDir,
    PATH: socketDir + delimiter + process.env.PATH,
  };
  delete env.TMUX;
  delete env.TMUX_PANE;
  delete env.HAPPIER_SOURCE_RUNTIME_LOADED_FILES;
  let daemon = await startTestDaemon({ testDir, happyHomeDir, env, cleanupDescendantsOnExit: false, requireMachineControlReady: true });
  const originalDaemon = daemon;
  stages.originalDaemonPid = originalDaemon.state.pid;
  stages.firstDaemonReady = Date.now();
  onTestFinished(async () => {
    await Promise.all([writeFile(release, ''), writeFile(releaseReply, '')]);
    await daemon.stop();
    await stopDaemonFromHomeDir(happyHomeDir);
  });
  const tracked = async (target: StartedDaemon, sessionId: string) => {
    const listed = await daemonControlPostJson<{ children: Array<{ happySessionId: string; pid: number }> }>({
      port: target.state.httpPort, controlToken: target.state.controlToken, path: '/list',
    });
    expect(listed.status).toBe(200);
    return listed.data.children.find(child => child.happySessionId === sessionId)?.pid;
  };
  const spawned = await daemonControlPostJson<{ success: boolean; sessionId?: string }>({
    port: daemon.state.httpPort, controlToken: daemon.state.controlToken, path: '/spawn-session',
    body: {
      directory: workspace, backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      terminal: { mode: 'tmux', tmux: { sessionName: 'handover', isolated: true, tmpDir: socketDir } },
      environmentVariables: { PATH: env.PATH, CLAUDE_CONFIG_DIR: vendor.configDir },
    },
  });
  expect(spawned.status).toBe(200);
  expect(spawned.data.success).toBe(true);
  const sessionId = spawned.data.sessionId;
  if (!sessionId) throw new Error('Daemon did not create its own Session');

  const provider = await waitForFakeClaudeInvocation(vendor.logPath, event => event.mode === 'local');
  const providerPid = provider.pid;
  if (typeof providerPid !== 'number') throw new Error('Cannot identify the owned native vendor');
  const providerProcess = inspectOwnedProcess(providerPid);
  expect(providerProcess.ok).toBe(true);
  const readSession = () => fetchSessionV2(home.baseUrl, home.token, sessionId);
  const openSession = async (rawSession?: Awaited<ReturnType<typeof readSession>>) => openSessionForRead({
    rawSession: rawSession ?? await readSession(), accountEncryptionMode: 'e2ee',
    credentials: { token: home.token, encryption: { type: 'legacy', secret: auth.accountSigningSeed } },
  });
  const nativeId = async () => (await openSession()).ownerMetadata?.claudeSessionId;
  const readRows = async (afterSeq = 0, rawSession?: Awaited<ReturnType<typeof readSession>>) => {
    const { crypto } = await openSession(rawSession);
    if (!crypto) throw new Error('Cannot read the owned Home Session transcript');
    return (await fetchMessagesSince({ ...home, sessionId, afterSeq })).map(row => ({
      seq: row.seq,
      text: JSON.stringify(openSessionMessageContent({ ...crypto, content: row.content })) ?? '',
    }));
  };

  const promptA = 'TERMINAL_HANDOVER_BEFORE_' + randomUUID();
  const promptB = 'TERMINAL_HANDOVER_HOLD_' + randomUUID();
  const promptC = 'TERMINAL_HANDOVER_AFTER_' + randomUUID();
  const expected = [promptA, fakeClaudeEchoResponseText(promptA), promptB, fakeClaudeEchoResponseText(promptB), promptC, fakeClaudeEchoResponseText(promptC)];
  const markers = (rows: Awaited<ReturnType<typeof readRows>>) => rows.flatMap(row => expected.filter(marker => row.text.includes(marker)));
  const observe = (check: () => Promise<boolean>, context: string) => waitFor(check, { timeoutMs: 35_000, context });
  let pane: string | undefined;
  await observe(async () => {
    try {
      const panes = tmux('list-panes', '-a', '-F', '#{pane_id}').trim().split('\n').filter(Boolean);
      pane = panes.find(candidate => tmux('capture-pane', '-t', candidate, '-p').includes('Try "refactor <filepath>"'));
      return !!pane && typeof await nativeId() === 'string';
    } catch { return false; }
  }, 'real local terminal pane and retained native Claude conversation');
  const retainedNativeId = await nativeId();
  if (!pane) throw new Error('Private terminal pane was not ready');
  const send = (text: string) => {
    tmux('send-keys', '-t', pane!, '-l', text);
    tmux('send-keys', '-t', pane!, 'Enter');
  };
  send(promptA);
  await observe(async () => (await readFakeClaudeLogEvents(vendor.logPath)).some(event =>
    event.type === 'terminal_handover_prompt' && event.prompt === promptA && event.pid === providerPid && event.sessionId === retainedNativeId,
  ), 'the original vendor consumes the baseline terminal input');
  await observe(async () => tmux('capture-pane', '-t', pane!, '-p').includes(expected[1]!),
    'the original vendor emits the baseline reply within its private terminal');
  await observe(async () => markers(await readRows()).includes(expected[1]!), 'baseline native answer is visible in the Home transcript');
  const baseline = await readRows();
  const cursor = baseline.at(-1)?.seq;
  if (!cursor) throw new Error('Home did not return an existing transcript cursor');
  expect(markers(baseline)).toEqual(expected.slice(0, 2));
  const before = await readSession();
  expect(before.runtimeActivityScheduledWake ?? null).toBeNull();

  const oldPid = await tracked(originalDaemon, sessionId);
  if (!oldPid) throw new Error('Daemon failed to track its original Session host');
  const oldHost = inspectOwnedProcess(oldPid);
  expect(oldHost).toMatchObject({ ok: true, command: expect.stringContaining('session-host') });

  send(promptB);
  await observe(async () => (await readFakeClaudeLogEvents(vendor.logPath)).some(event =>
    event.type === 'terminal_handover_prompt' && event.prompt === promptB && event.pid === providerPid && event.sessionId === retainedNativeId,
  ), 'the original vendor consumes the gated prompt');
  stages.nativeHeldInput = Date.now();
  await observe(async () => {
    const snapshot = await readSession();
    const currentRows = markers(await readRows(cursor));
    const newTurn = typeof snapshot.latestTurnId === 'string' && snapshot.latestTurnId !== before.latestTurnId;
    stages.heldHome = {
      status: snapshot.latestTurnStatus, thinking: snapshot.thinking, nativeTaskInventory: snapshot.runtimeActivityState,
      newTurn, userSeen: currentRows.includes(promptB), replySeen: currentRows.includes(expected[3]!),
    };
    // Runtime Activity is the task inventory; the foreground turn has its own Home fact.
    return newTurn && snapshot.latestTurnStatus === 'in_progress' && snapshot.thinking === true
      && currentRows.includes(promptB) && !currentRows.includes(expected[3]!);
  }, 'Home sees the distinct held native turn in progress before any daemon replacement');
  stages.heldHomeProven = Date.now();
  const heldTurnId = (await readSession()).latestTurnId;
  expect(inspectOwnedProcess(oldPid)).toEqual(oldHost);
  expect(inspectOwnedProcess(providerPid)).toEqual(providerProcess);

  // Source-runtime's import trace intentionally marks old Session hosts as no longer current.
  const successorEnv = { ...env, HAPPIER_SOURCE_RUNTIME_LOADED_FILES: join(testDir, 'successor-source-imports') };
  stages.successorRespawnOptIn = sanitizeDaemonEnvForSpawn(successorEnv).HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED === '1';
  expect(stages.successorRespawnOptIn).toBe(true);
  daemon = await replaceTestDaemonWithoutStoppingSessions({
    testDir, happyHomeDir, originalDaemon, shutdown: 'graceful', cleanupDescendantsOnExit: false, requireMachineControlReady: true,
    env: successorEnv,
  });
  expect(daemon.state.pid).not.toBe(originalDaemon.state.pid);
  stages.successorReady = Date.now();
  stages.successorDaemonPid = daemon.state.pid;
  stages.hostAliveAtSuccessorReady = inspectOwnedProcess(oldPid).ok;
  await observe(async () => {
    const logDir = join(happyHomeDir, 'logs');
    const files = (await readdir(logDir)).filter(name => name.endsWith('-pid-' + daemon.state.pid + '-daemon.log'));
    const lines = (await Promise.all(files.map(name => readFile(join(logDir, name), 'utf8')))).join('\n').split('\n');
    const accepted = lines.find(line => line.includes('Session host that is no longer current asked to hand over')
      && line.includes(String(oldPid)) && /handingOver["']?\s*:\s*true/.test(line));
    if (!accepted) return false;
    stages.acceptedObserved = Date.now();
    stages.hostAliveAtAcceptedObservation = inspectOwnedProcess(oldPid).ok;
    return true;
  }, 'successor asked its stale Session host to hand over and the host accepted');
  expect(await tracked(daemon, sessionId)).toBe(oldPid);
  const beforeRelease = inspectOwnedProcess(oldPid);
  stages.hostBeforeRelease = beforeRelease.ok ? 'present' : beforeRelease.reason;
  expect(beforeRelease).toEqual(oldHost);
  expect(inspectOwnedProcess(providerPid)).toEqual(providerProcess);
  expect(markers(await readRows())).not.toContain(expected[3]);

  await writeFile(release, '');
  stages.stopPermitted = Date.now();
  await observe(async () => (await readFakeClaudeLogEvents(vendor.logPath)).some(event => {
    if (event.type !== 'terminal_handover_stop_reported' || event.pid !== providerPid || event.sessionId !== retainedNativeId) return false;
    stages.stopForwarderStatus = event.deliveryStatus;
    return true;
  }), 'the same retained vendor returns from its generated native Stop forwarder');
  expect(stages.stopForwarderStatus).toBe('no_failure_reported');
  // The actual Home projection is the delivery witness, not the forwarder exit code.
  await observe(async () => {
    const wake = SessionRuntimeScheduledWakeSchema.safeParse((await readSession()).runtimeActivityScheduledWake);
    return wake.success && wake.data.pendingUntil === null && wake.data.outcome === undefined;
  }, 'native Stop hook publishes the scheduled wake to Home before the reply row is visible');
  stages.nativeWakeObserved = Date.now();
  expect(await tracked(daemon, sessionId)).toBe(oldPid);
  expect(inspectOwnedProcess(oldPid)).toEqual(oldHost);
  expect(inspectOwnedProcess(providerPid)).toEqual(providerProcess);
  expect(await readSession()).toMatchObject({ latestTurnId: heldTurnId, latestTurnStatus: 'in_progress', thinking: true });
  expect(markers(await readRows(cursor))).not.toContain(expected[3]);

  await writeFile(releaseReply, '');
  stages.replyPermitted = Date.now();
  if (!oldHost.ok) throw new Error('The original Session host process identity was not recorded');
  const originalHost = oldHost;
  const oldHostState = () => {
    const process = inspectOwnedProcess(oldPid);
    if (!process.ok) return process.reason;
    return process.startTime === originalHost.startTime && process.command.includes('session-host') ? 'original' : 'different_process';
  };
  const readHostExit = async (pid: number) => {
    try {
      const report = JSON.parse(await readFile(join(happyHomeDir, 'logs', 'session-exit', `session-${sessionId}-pid-${pid}.json`), 'utf8')) as Partial<SessionExitReport>;
      return {
        observedBy: report.observedBy === 'daemon' || report.observedBy === 'session' ? report.observedBy : null,
        observedAt: typeof report.observedAt === 'number' ? report.observedAt : null,
        reason: report.reason === 'process-missing' || report.reason === 'process-exited' || report.reason === 'runner-termination' ? report.reason : 'other',
        code: typeof report.code === 'number' ? report.code : null,
        signal: typeof report.signal === 'string' && /^SIG[A-Z0-9]+$/u.test(report.signal) ? report.signal : null,
        terminationKind: report.terminationKind === 'exit' || report.terminationKind === 'signal' || report.terminationKind === 'kill'
          ? report.terminationKind : report.terminationKind ? 'other' : null,
      };
    } catch { return null; }
  };
  readOldHostExit = () => readHostExit(oldPid);
  await observe(async () => {
    const hostAtStart = oldHostState();
    const oldHostExited = hostAtStart === 'not_found' || hostAtStart === 'different_process';
    if (oldHostExited) stages.oldHostExited ??= Date.now();
    const [events, pid, snapshot] = await Promise.all([readFakeClaudeLogEvents(vendor.logPath), tracked(daemon, sessionId), readSession()]);
    const replySeen = await readRows(cursor, snapshot).then(rows => markers(rows).includes(expected[3]!)).catch(() => null);
    if (events.some(event => event.type === 'terminal_handover_reply_appended' && event.pid === providerPid && event.sessionId === retainedNativeId)) {
      stages.nativeReplyAppended ??= Date.now();
    }
    const hostAtEnd = oldHostState();
    const provider = inspectOwnedProcess(providerPid);
    const terminal = spawnSync(realTmux, ['-S', socket, 'display-message', '-p', '-t', pane!, '#{pane_id} #{pane_dead}'], { encoding: 'utf8' });
    const paneReport = terminal.stdout?.trim();
    const sameTurn = snapshot.latestTurnId === heldTurnId;
    const issue = sameTurn ? snapshot.lastRuntimeIssue : null;
    const issueCode = issue?.code === 'session_host_lost' || issue?.code === 'claude.process_exited'
      || issue?.code === 'runtime_transcript_required_admission_failed' ? issue.code : issue ? 'other' : null;
    const checkpoint = {
      observedAt: Date.now(), hostAtStart, hostAtEnd, sameTurn, status: snapshot.latestTurnStatus, thinking: snapshot.thinking,
      issueCode, issueSource: issue?.source ?? null, issueAt: issue?.occurredAt ?? null,
      hasIssueAgentTurnId: issue?.agentTurnId !== undefined,
      replySeen,
      provider: provider.ok
        ? providerProcess.ok && provider.startTime === providerProcess.startTime && provider.command === providerProcess.command ? 'original' : 'different_process'
        : provider.reason,
      pane: paneReport === `${pane} 0` ? 'live' : paneReport === `${pane} 1` ? 'dead' : 'unavailable',
    } as const;
    if (hostAtStart === 'original' && hostAtEnd === 'original') stages.lastBeforeHostExit = checkpoint;
    if (sameTurn && snapshot.latestTurnStatus === 'failed') stages.firstHeldTurnFailure ??= checkpoint;
    if (replySeen) stages.firstHeldReplyInHome ??= checkpoint;
    if (oldHostExited) stages.firstAfterHostExit ??= checkpoint;
    stages.postReleaseHome = checkpoint;
    stages.postReleaseTracking = !pid ? 'absent' : pid === oldPid ? 'old-host' : 'different-pid';
    const fresh = pid && pid !== oldPid ? inspectOwnedProcess(pid) : undefined;
    if (fresh?.ok && fresh.command.includes('session-host')) {
      stages.freshHostPid = pid;
      stages.freshHostTracked ??= Date.now();
    }
    return stages.nativeReplyAppended !== undefined && oldHostExited && !!fresh?.ok && fresh.command.includes('session-host');
  }, 'the retained vendor appends its gated reply, the old Session host exits, and a successor is tracked for the same Happier Session');
  expect(await nativeId()).toBe(retainedNativeId);
  expect(inspectOwnedProcess(providerPid)).toEqual(providerProcess);
  await observe(async () => {
    const snapshot = await readSession();
    const replySeen = markers(await readRows(cursor)).includes(expected[3]!);
    const issue = snapshot.latestTurnId === heldTurnId ? snapshot.lastRuntimeIssue : null;
    stages.postAdoptionHome = { sameTurn: snapshot.latestTurnId === heldTurnId, status: snapshot.latestTurnStatus,
      thinking: snapshot.thinking, replySeen, issueCode: issue?.code === 'session_host_lost'
        || issue?.code === 'claude.process_exited' || issue?.code === 'runtime_transcript_required_admission_failed'
        ? issue.code : issue ? 'other' : null, issueSource: issue?.source ?? null };
    return snapshot.latestTurnId === heldTurnId && snapshot.latestTurnStatus === 'completed' && snapshot.thinking === false && replySeen;
  }, 'the same held turn completes in Home and its gated reply reaches the existing cursor across host handover');
  stages.gatedReplyResumed = Date.now();

  const successorPid = stages.freshHostPid;
  if (typeof successorPid !== 'number') throw new Error('The successor Session host process identity was not recorded');
  const successor = inspectOwnedProcess(successorPid);
  const processState = (pid: number, expectedProcess: ReturnType<typeof inspectOwnedProcess>) => {
    const process = inspectOwnedProcess(pid);
    if (!process.ok) return process.reason;
    if (!expectedProcess.ok || process.startTime !== expectedProcess.startTime || process.command !== expectedProcess.command) return 'different_process';
    return 'same_process';
  };
  const census = () => {
    const terminal = spawnSync(realTmux, ['-S', socket, 'display-message', '-p', '-t', pane!, '#{pane_id} #{pane_dead}'], { encoding: 'utf8' });
    const paneReport = terminal.stdout?.trim();
    return {
      observedAt: Date.now(),
      provider: processState(providerPid, providerProcess),
      successor: processState(successorPid, successor),
      pane: paneReport === `${pane} 0` ? 'live' : paneReport === `${pane} 1` ? 'dead' : 'unavailable',
    };
  };
  const homeTurn = (snapshot: Awaited<ReturnType<typeof readSession>>) => {
    const nextTurn = typeof snapshot.latestTurnId === 'string' && snapshot.latestTurnId !== heldTurnId;
    const issue = nextTurn ? snapshot.lastRuntimeIssue : null;
    return {
      nextTurn, status: snapshot.latestTurnStatus, thinking: snapshot.thinking,
      issueAt: issue?.occurredAt ?? null, issueSource: issue?.source ?? null,
      issueCode: issue?.code === 'session_host_lost' || issue?.code === 'claude.process_exited'
        || issue?.code === 'runtime_transcript_required_admission_failed' ? issue.code : issue ? 'other' : null,
      reason: issue?.failureCause?.failureReason ?? null,
      exactTurnIssue: issue?.agentTurnId !== undefined && issue.agentTurnId === snapshot.latestTurnId,
    };
  };
  readAfterAdoptionFailure = async () => {
    const [events, snapshot, exit, runnerLogs] = await Promise.all([
      readFakeClaudeLogEvents(vendor.logPath).catch(() => []), readSession().catch(() => null),
      readHostExit(successorPid), readRunnerLogs(successorPid),
    ]);
    const rows = snapshot ? await readRows(cursor, snapshot).then(markers).catch(() => null) : null;
    const runner = runnerLogs.find(log => log.includes('[Session] Runner failed'));
    const ownerTrace = runner?.split('[FATAL] Unhandled CLI error ')[1]?.split(/\n(?=\[)/u, 1)[0];
    const firstOwnerLocation = /^\s+at [^\n]*(?:\/|\()((?:apps\/cli|packages\/(?:agent-session-host|plugins\/claude))\/src\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:[cm]?ts|[cm]?js):\d+):\d+/mu;
    // The adoption owner shares a single typed refusal across several exact
    // custody checks. Attribute the checked branch through its same-file callsite only.
    const adoptionOwnerLocation = /^\s+at [^\n]*(?:\/|\()(apps\/cli\/src\/plugins\/runtime\/context\/terminalHost\.ts:\d+):\d+/gmu;
    const adoptionPredicateLocation = ownerTrace
      ? Array.from(ownerTrace.matchAll(adoptionOwnerLocation), match => match[1])[1] ?? null
      : null;
    const runnerClass = /"errorClass"\s*:\s*"(Error|TypeError|RangeError|AbortError|AggregateError|SessionStartupHomeReadInterruptedError)"/u;
    const runnerCode = /"errorCode"\s*:\s*"(EADDRINUSE|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOENT|EACCES|EPERM|ABORT_ERR)"/u;
    const saw = (line: string) => runnerLogs.some(log => log.includes(line));
    return {
      census: census(),
      exit,
      terminalHooks: {
        statuslineReceived: saw('[sessionHookServer] Received statusline hook'),
        statuslineForbidden: saw('[sessionHookServer] Forbidden statusline hook request'),
        statuslineGrantFailed: saw('[sessionHookServer] Statusline transcript grant failed'),
        statuslineConsumerFailed: saw('[sessionHookServer] Statusline hook consumer failed'),
        fileFollowDenied: saw('PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED'),
      },
      failedRunner: runner ? {
        errorClass: runnerClass.exec(runner)?.[1] ?? 'other',
        errorCode: runnerCode.exec(runner)?.[1] ?? null,
        firstOwnerLocation: ownerTrace ? firstOwnerLocation.exec(ownerTrace)?.[1] ?? null : null,
        adoptionPredicateLocation,
      } : null,
      native: events.filter(event => event.type === 'terminal_handover_after_adoption').map(event => ({
        phase: event.phase, ts: event.ts,
        sameProcess: event.pid === providerPid && event.invocationId === provider.invocationId,
        sameConversation: event.sessionId === retainedNativeId,
        deliveryStatus: event.deliveryStatus, code: event.code, persisted: event.persisted,
      })),
      home: snapshot ? homeTurn(snapshot) : null,
      cursorRowCounts: rows && { user: rows.filter(row => row === promptC).length, reply: rows.filter(row => row === expected[5]).length },
    };
  };
  // This hosted phase is emitted only after the actual retained terminal is
  // adopted and prepared. Tracking and the earlier listener open precede it.
  expect(successor).toMatchObject({ ok: true, command: expect.stringContaining('session-host') });
  await waitFor(async () => {
    const [exit, runnerLogs] = await Promise.all([readHostExit(successorPid), readRunnerLogs(successorPid)]);
    if (exit) {
      stages.firstSuccessorReport = { exit, ...census() };
      throw new Error('The successor exited before completing startup presentation');
    }
    const phase = 'startup_presentation';
    // The logger redacts the structured sessionId field, not its hosted log tag.
    const prepared = runnerLogs.some(log => log.split('\n').some(line => line.includes(' Startup phase ')
      && line.includes(`"phase":"${phase}"`) && line.trimEnd().endsWith(` [session ${sessionId}]`)));
    if (!prepared) return false;
    stages.successorPreparedRetainedTerminal = { pid: successorPid, phase, ...census() };
    return true;
  }, { timeoutMs: 35_000, intervalMs: 500, failFast: true, context: 'successor prepares the adopted terminal for the existing Session' });

  const atCInput = census();
  stages.atCInput = atCInput;
  expect(atCInput).toMatchObject({ provider: 'same_process', successor: 'same_process', pane: 'live' });
  send(promptC);
  await observe(async () => {
    const [snapshot, exit] = await Promise.all([readSession(), readHostExit(successorPid)]);
    const turn = homeTurn(snapshot);
    if (turn.nextTurn && stages.firstCHomeTurn === undefined) stages.firstCHomeTurn = { ...turn, ...census() };
    if (exit && stages.firstSuccessorReport === undefined) stages.firstSuccessorReport = { exit, ...census() };
    if (stages.firstCProviderLoss === undefined) {
      const native = processState(providerPid, providerProcess);
      if (native === 'not_found' || native === 'different_process') {
        stages.firstCProviderLoss = { exit, ...census() };
      }
    }
    return typeof snapshot.latestTurnId === 'string' && snapshot.latestTurnId !== heldTurnId
      && snapshot.latestTurnStatus === 'completed' && snapshot.thinking === false
      && markers(await readRows(cursor)).includes(expected[5]!);
  }, 'same native pane answers once and Home completes its new turn after the Session host changes');
  expect(markers(await readRows(cursor))).toEqual(expected.slice(2));
  expect(markers(await readRows())).toEqual(expected);
  const nativeEvents = await readFakeClaudeLogEvents(vendor.logPath);
  expect(nativeEvents.filter(event => event.type === 'terminal_handover_prompt')
    .map(event => [event.prompt, event.pid, event.invocationId, event.sessionId]))
    .toEqual([promptA, promptB, promptC].map(prompt => [prompt, providerPid, provider.invocationId, retainedNativeId]));
  expect(nativeEvents.filter(event => event.type === 'terminal_handover_after_adoption'
    && (event.phase === 'user_appended' || event.phase === 'assistant_appended'))
    .map(event => [event.phase, event.pid, event.sessionId, event.persisted])).toEqual([
    ['user_appended', providerPid, retainedNativeId, true],
    ['assistant_appended', providerPid, retainedNativeId, true],
  ]);
  expect(await nativeId()).toBe(retainedNativeId);
  expect(inspectOwnedProcess(providerPid)).toEqual(providerProcess);
  stages.cursorOrderAndNativeIdentityVerified = Date.now();

  const stop = await daemonControlPostJson<unknown>({
    port: daemon.state.httpPort, controlToken: daemon.state.controlToken, path: '/stop-session', body: { sessionId },
  });
  expect(stop.status).toBe(200);
  expect(StopSessionResultSchema.parse(stop.data)).toEqual({ status: 'stopped' });
  await observe(async () => {
    const [trackedPid, attachment] = await Promise.all([tracked(daemon, sessionId), readTerminalHostAttachmentState({ happyHomeDir, sessionId })]);
    const process = inspectOwnedProcess(providerPid);
    const terminal = spawnSync(realTmux, ['-S', socket, 'list-panes', '-a', '-F', '#{pane_id}'], { encoding: 'utf8' });
    const paneAbsent = !terminal.error && terminal.signal === null && (terminal.status === 0
      ? !terminal.stdout.split('\n').includes(pane!)
      : /no server running|No such file or directory/u.test(terminal.stderr));
    return trackedPid === undefined && attachment.status === 'absent'
      && !process.ok && process.reason === 'not_found'
      && paneAbsent;
  }, 'explicit Stop retires this exact retained native process, tmux pane and attachment without a replacement Session');
  expect(markers(await readRows(cursor))).toEqual(expected.slice(2));
  expect(markers(await readRows())).toEqual(expected);
  stages.explicitStopRetired = Date.now();
  console.info('Terminal handover fixture evidence:', { stages });
});
