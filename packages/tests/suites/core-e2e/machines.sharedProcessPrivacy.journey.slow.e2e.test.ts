import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { isProcessAlive } from '../../src/testkit/process/processTree';
import { DaemonTerminalEnsureResponseSchema } from '@happier-dev/protocol/daemon/terminal';
import { MachineProcessesAnswerV1Schema, MachineProcessesScopedWatchResultV1Schema, MachineProcessesWatchResultV1Schema,
  type MachineProcessesAnswerV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readMachineRpcFailureReply, readRpcErrorCode, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { MachineWorkSummaryV1Schema } from '@happier-dev/protocol/machines/machineWorkSummaryV1';
import { MachineAccessGrantsListResponseV1Schema, MachineAccessMutationResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { TerminalStreamReadResponseSchema, decodeTerminalStreamBytesFrame } from '@happier-dev/protocol/terminal/stream';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { PUBLIC_RELEASE_RING_IDS } from '@happier-dev/release-runtime/releaseRings';
import { findSessionMarkerTrackingKey, readSessionMarker } from '../../../../apps/cli/src/daemon/sessionRegistry';
import { callExactMachineRpc } from '../../../../apps/cli/src/session/transport/rpc/machineRpc';
import { readTrackedRunnerPid } from '../../src/testkit/providers/harness/daemonRunnerContinuity';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import {
  createIsolatedFakeClaudeControlShim,
  FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
  readFakeClaudeLogEvents,
} from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { selectOwnAgentKey, SYNTHETIC_CREDENTIAL_MARKER } from '../../src/testkit/ownAgentKey';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { waitFor } from '../../src/testkit/timing';

let fixture: ProjectDaemonFixture | undefined;
let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
afterEach(async () => {
  // The second case starts no database, so it must not find the first one's here.
  const [home, database] = [fixture, postgres];
  fixture = undefined;
  postgres = undefined;
  try { await home?.stop(); } finally { await database?.stop(); }
}, 0);

async function holdResourcesTurn(
  account: Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>,
  sessionId: string,
  logPath: string,
  marker: string,
  signal?: AbortSignal,
): Promise<number> {
  const message = `DAEMON_RUNTIME_CONTINUITY_HOLD_RESOURCES_${marker}`;
  expect(await account.executeAsPerson('session.message.send', { sessionId, message, reply: 'none' }, { signal }))
    .toMatchObject({ ok: true });
  let providerPid: number | undefined;
  await waitFor(async () => {
    const entered = (await readFakeClaudeLogEvents(logPath)).find(event =>
      event.type === 'runtime_continuity_provider_effect_entered'
      && typeof event.userTextPreview === 'string'
      && event.userTextPreview.startsWith(message));
    if (typeof entered?.pid === 'number') providerPid = entered.pid;
    return providerPid !== undefined;
  }, { context: 'the Session has a live provider child', timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
  if (providerPid === undefined) throw new Error('The active provider should report its native PID');
  return providerPid;
}

// Quotes here are literal argv bytes, exercising the Windows command display
// forms through a real native census on Linux too. Native Windows OS collection
// remains the platform release check; no census or projection is substituted.
it.skipIf(process.platform === 'win32')('L12.J20.J53 shares work counts while keeping terminal content private and CLI credentials masked', async () => {
  const testDir = createRunDirs({ runLabel: 'l12-process-journey' }).testDir('shared-process-privacy');
  console.info(JSON.stringify({ journey: 'L12.J20.J53', testDir }));
  postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  console.info(JSON.stringify({ journey: 'L12.J20.J53', postgresContainerId: postgres.containerId }));
  fixture = await startProjectDaemonFixture({ testDir, advertiseRequestObservationEndpoint: true,
    requestObservation: { captureResponseBody: ({ method, path }) => method === 'GET'
      && /^\/v1\/machines\/[^/]+\/access(?:\?|$)/.test(path) },
    serverEnv: { ...process.env, DATABASE_URL: postgres.homeDatabaseUrl,
    HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1' } });
  const { actionServerApiUrl, requestProxy } = fixture;
  if (!requestProxy) throw new Error('The Machine grant observation proxy is missing');
  const owner = await fixture.createAccount('custodian');
  const member = await fixture.createAccount('member');
  const observer = await fixture.createAccount('observer');
  const outsider = await fixture.createAccount('ungranted');
  const releaseTurn = join(testDir, 'release-resources-turn');
  const provider = await createIsolatedFakeClaudeControlShim({
    testDir,
    scenario: 'daemon-runtime-continuity',
    runtimeContinuityReleaseFile: releaseTurn,
    captureEnvironmentKeys: [],
    logFullStdin: false,
  });
  const machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: provider.executablePath } });
  const ownerId = readAccountIdFromToken(owner.credentials.token);
  if (!ownerId) throw new Error('Machine custodian Account identity unavailable');
  await setUsername(fixture.server.baseUrl, owner.credentials.token, 'privacy_custodian');
  for (const account of [member, observer]) {
    const accountId = readAccountIdFromToken(account.credentials.token);
    if (!accountId) throw new Error('Machine recipient Account identity unavailable');
    await setUsername(fixture.server.baseUrl, account.credentials.token, `privacy_${account.name}`);
    await addFriend(fixture.server.baseUrl, owner.credentials.token, accountId);
    await addFriend(fixture.server.baseUrl, account.credentials.token, ownerId);
    const granted = await owner.executeAsPerson('machines.access.grant.set', { ...machine.target,
      principal: { kind: 'account', accountId }, level: 'admin' });
    expect(granted, JSON.stringify(granted)).toMatchObject({ ok: true });
    if (!granted.ok) throw new Error(`Machine share refused (${granted.errorCode})`);
    expect(MachineAccessMutationResultV1Schema.parse(granted.result)).toMatchObject({ kind: 'saved' });
  }
  const prepared = await owner.executeAsPerson('machines.access.prepareKeys', machine.target);
  expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true, result: { kind: 'prepared' } });
  const memberId = readAccountIdFromToken(member.credentials.token);
  const observerId = readAccountIdFromToken(observer.credentials.token);
  async function workSummary() {
    const result = await observer.execute('machines.work.summary.get', machine.target);
    if (!result.ok) throw new Error(`Shared work summary refused (${result.errorCode}); error=${JSON.stringify(result.error)}`);
    return MachineWorkSummaryV1Schema.parse(result.result);
  }
  expect(await workSummary()).toMatchObject({ kind: 'current', requesters: [], finiteLoad: { kind: 'known', running: 0, queued: 0 } });
  const worker = join(machine.workspaceDir, 'private-worker.cjs');
  const pidFile = join(machine.workspaceDir, 'worker.pid');
  await writeFile(worker, `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nprocess.stdout.write('L12_MEMBER_PTY_READY\\n');\nprocess.stdin.resume();\n`);
  const secrets = ['l12-api-value', 'l12-key-value', 'l12-invite-value', 'l12-verification-value',
    'l12-current-value', 'l12-proof-value', 'l12-windows-key-value', 'l12-windows-password-value', 'l12-recovery-value'];
  const argv = [process.execPath, worker, '--api-token', secrets[0]!, `--key=${secrets[1]}`,
    '--invitation-token', secrets[2]!, '--verification-token', secrets[3]!, '--current-password', secrets[4]!,
    `--reauth-proof-json={"proof":"${secrets[5]}"}`, `"--key=${secrets[6]}"`,
    `'--current-password=${secrets[7]} words'`, '--recovery-key', secrets[8]!, '--port=5173'];
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const opened = await member.executeAsPerson('machines.terminal.open', { ...machine.target,
    cwd: machine.workspaceDir, terminalKey: `l12-private-${randomUUID()}`,
    launch: { kind: 'shell_command', command: `exec ${argv.map(quote).join(' ')}` } });
  if (!opened.ok) throw new Error(`Member terminal Action refused (${opened.errorCode})`);
  const terminal = DaemonTerminalEnsureResponseSchema.parse(opened.result);
  if (!terminal.ok) throw new Error(`Member terminal unavailable (${terminal.errorCode})`);
  const terminalTarget = { ...machine.target, terminalId: terminal.terminalId };
  let output = '';
  let byteOffset = 0;
  let controlCursor: number | undefined;
  await waitFor(async () => {
    const result = await member.executeAsPerson('machines.terminal.read', { ...terminalTarget, byteOffset,
      ...(controlCursor === undefined ? {} : { controlCursor }) });
    if (!result.ok) throw new Error(`Member terminal read refused (${result.errorCode}); phase=${result.failureCause?.phase ?? 'unreported'}; causeCode=${result.failureCause?.errorCode ?? 'unreported'}`);
    const stream = TerminalStreamReadResponseSchema.parse(result.result);
    if (!stream.ok) throw new Error(`Member terminal stream unavailable (${stream.code})`);
    output += stream.frames.filter(frame => frame.t === 'bytes')
      .map(frame => Buffer.from(decodeTerminalStreamBytesFrame(frame)).toString('utf8')).join('');
    byteOffset = stream.nextByteOffset;
    controlCursor = stream.nextControlCursor;
    return output.includes('L12_MEMBER_PTY_READY');
  }, { context: 'real member PTY output' });
  const workerPid = Number(await readFile(pidFile, 'utf8'));
  requestProxy.clear();
  async function processes(account: typeof owner) {
    const result = await account.executeAsPerson('machines.processes.list', { ...machine.target, scope: 'happier', view: 'tree' });
    if (!result.ok) throw new Error(`Process view refused (${result.errorCode})`);
    return MachineProcessesAnswerV1Schema.parse(result.result);
  }
  for (const account of [owner, member]) {
    let view: Awaited<ReturnType<typeof processes>>;
    await waitFor(async () => { view = await processes(account);
      return view.state === 'live' && view.owners.some(row => row.members.some(process => process.pid === workerPid));
    }, { context: `${account.name} sees legitimate member process` });
    const row = view!.owners.flatMap(owner => owner.members).find(process => process.pid === workerPid)!;
    expect(row.command).toContain('--port=5173');
    expect(row.command).toContain('[REDACTED]');
    for (const secret of secrets) expect(row.command).not.toContain(secret);
    if (account === owner) expect(view!.owners.find(row => row.members.some(process => process.pid === workerPid))?.requester)
      .toEqual({ accountId: memberId, displayName: 'privacy_member' });
  }
  const hidden = await processes(observer);
  expect(hidden.state).toBe('live');
  expect(hidden.owners.flatMap(row => row.members).some(process => process.pid === workerPid)).toBe(false);
  expect(hidden.othersWork?.count).toBeGreaterThan(0);
  const observerRead = await observer.executeAsPerson('machines.terminal.read', { ...terminalTarget, byteOffset: 0 });
  expect(observerRead).toMatchObject({ ok: false, errorCode: 'terminal_forbidden' });
  async function watch(account: typeof owner, method: string, request: Readonly<Record<string, unknown>>) {
    return callExactMachineRpc({ credentials: account.credentials, serverUrl: actionServerApiUrl,
      machineId: machine.target.machineId, method, request: { ...machine.target, ...request } });
  }
  const broadInput = { scope: 'happier', view: 'tree' };
  const broad = MachineProcessesWatchResultV1Schema.parse(await watch(member, RPC_METHODS.DAEMON_PROCESSES_WATCH, broadInput));
  expect(broad).toMatchObject({ changed: true, answer: { owners: expect.arrayContaining([
    expect.objectContaining({ members: expect.arrayContaining([expect.objectContaining({ pid: workerPid })]) }),
  ]) } });
  const refusalCode = await watch(outsider, RPC_METHODS.DAEMON_PROCESSES_WATCH, broadInput).then(
    () => { throw new Error('Unadmitted requester reached the ordinary Processes watch'); },
    error => readRpcErrorCode(error),
  );
  expect(refusalCode).toEqual(expect.any(String));
  const grantRosterPath = `/v1/machines/${machine.target.machineId}/access`;
  const expectScopedRequesterLabelRead = () => {
    const reads = requestProxy.entries().filter(({ method, path, statusCode }) =>
      method === 'GET' && new URL(path, actionServerApiUrl).pathname === grantRosterPath && statusCode === 200);
    expect(reads.filter(read => read.path === grantRosterPath), 'Showing the member’s label must not fetch the full Machine grant roster').toHaveLength(0);
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect(new URL(read.path, actionServerApiUrl).searchParams.getAll('requesterAccountIds')).toEqual([memberId]);
      expect(read.responseBody).toMatchObject({ complete: true, truncated: false });
      const access = MachineAccessGrantsListResponseV1Schema.parse(JSON.parse(read.responseBody!.text));
      expect(access.grants).toEqual([]);
      expect(access.currentRequesterDisplayIdentities).toEqual([{ accountId: memberId, displayName: 'privacy_member' }]);
    }
    requestProxy.clear();
  };
  expectScopedRequesterLabelRead();
  // Session Resources on these post-quantum Accounts (SR7 encrypted leg): the custodian's own Session, read through the
  // scoped watch and the finite summary. A granted non-custodian and an outsider get no processes or totals from it.
  const { sessionId: ownSessionId } = await fixture.assertKnownGoodSessionControl(owner, machine, { surface: 'person' });
  const scopedMethod = RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1;
  const scoped = async (account: typeof owner, request: Readonly<Record<string, unknown>>) =>
    MachineProcessesScopedWatchResultV1Schema.parse(await watch(account, scopedMethod, request));
  const providerPid = await holdResourcesTurn(owner, ownSessionId, provider.logPath, 'CUSTODIAN');
  const runnerPid = await readTrackedRunnerPid({ daemon: machine.daemon.state, sessionId: ownSessionId });
  const marker = await (async () => {
    for (const publicReleaseRing of PUBLIC_RELEASE_RING_IDS) {
      const scope = { happyHomeDir: machine.homeDir, publicReleaseRing };
      const key = await findSessionMarkerTrackingKey({ pid: runnerPid, sessionId: ownSessionId }, scope);
      if (key) return await readSessionMarker(key, scope);
    }
    return null;
  })();
  expect(marker?.requesterWorkAttributionV1, 'accepted runner marker retains the signed Session requester').toMatchObject({
    accountId: ownerId, machineId: machine.target.machineId, serverId: machine.cliServerId,
  });
  await waitFor(async () => {
    const own = await scoped(owner, { kind: 'detail', sessionId: ownSessionId });
    return own.changed && own.answer.kind === 'detail' && own.answer.state === 'live'
      && own.answer.sessionOwner?.members.some(process => process.pid === providerPid) === true;
  }, { context: 'the custodian reads their own Session’s processes' });
  expect(await scoped(owner, { kind: 'summary', sessionIds: [ownSessionId] })).toMatchObject({ changed: true,
    answer: { kind: 'summary', sessions: [{ sessionId: ownSessionId, result: { state: 'live' } }] } });
  expect(await owner.executeAsPerson('machines.processes.list', { ...machine.target, sessionId: ownSessionId,
    view: 'session-summary' })).toMatchObject({ ok: true,
    result: { kind: 'session-summary', sessionId: ownSessionId, result: { state: 'live' } } });
  expect(await scoped(observer, { kind: 'detail', sessionId: ownSessionId })).toMatchObject({ changed: true,
    answer: { kind: 'detail', state: 'empty', sessionId: ownSessionId } });
  expect(await scoped(observer, { kind: 'summary', sessionIds: [ownSessionId] })).toMatchObject({ changed: true,
    answer: { kind: 'summary', sessions: [{ sessionId: ownSessionId, result: { state: 'empty' } }] } });
  expect(await observer.executeAsPerson('machines.processes.list', { ...machine.target, sessionId: ownSessionId,
    view: 'session-summary' })).toMatchObject({ ok: true,
    result: { kind: 'session-summary', sessionId: ownSessionId, result: { state: 'empty' } } });
  for (const request of [{ kind: 'detail', sessionId: ownSessionId }, { kind: 'summary', sessionIds: [ownSessionId] }]) {
    const code = await watch(outsider, scopedMethod, request).then(
      () => { throw new Error('Unadmitted requester reached the scoped Processes watch'); },
      error => readRpcErrorCode(error),
    );
    expect(code).toEqual(expect.any(String));
  }
  const outsiderSummary = await outsider.executeAsPerson('machines.processes.list', { ...machine.target, sessionId: ownSessionId,
    view: 'session-summary' });
  expect(outsiderSummary.ok).toBe(false);
  await writeFile(releaseTurn, '');
  requestProxy.clear();
  const summary = await workSummary();
  expect(summary).toMatchObject({ kind: 'current', requesters: expect.arrayContaining([
    expect.objectContaining({ accountId: memberId, displayName: 'privacy_member', terminals: 1 }),
  ]) });
  expectScopedRequesterLabelRead();
  expect(JSON.stringify(summary)).not.toContain('L12_MEMBER_PTY_READY');
  expect(await member.executeAsPerson('machines.terminal.close', terminalTarget)).toMatchObject({ ok: true });
  await waitFor(async () => !(await processes(owner)).owners.some(row => row.members.some(process => process.pid === workerPid)),
    { context: 'closed terminal process leaves Machine view' });
  await waitFor(async () => {
    const current = await workSummary();
    return current.kind === 'current' && !current.requesters.some(row => row.accountId === memberId && row.terminals > 0);
  }, { context: 'shared live terminal count returns to zero' });
  for (const accountId of [memberId, observerId]) {
    expect(await owner.executeAsPerson('machines.access.grant.remove', { ...machine.target,
      principal: { kind: 'account', accountId } })).toMatchObject({ ok: true });
  }
  const remaining = await owner.execute('machines.access.grants.list', machine.target);
  if (!remaining.ok) throw new Error(`Grant removal observation refused (${remaining.errorCode})`);
  const grants = MachineAccessGrantsListResponseV1Schema.parse(remaining.result);
  expect(grants.grants.some(grant => grant.principal.kind === 'account'
    && [memberId, observerId].includes(grant.principal.accountId))).toBe(false);
});

it.skipIf(process.platform === 'win32')('scoped detail returns only the selected disclosed Session through Machine Use', async ({ signal }) => {
  const testDir = createRunDirs({ runLabel: 'session-resources' }).testDir('scoped-detail');
  fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: { HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1' } });
  const { actionServerApiUrl } = fixture;
  const owner = await fixture.createAccount('custodian');
  const member = await fixture.createAccount('member');
  const outsider = await fixture.createAccount('ungranted');
  const releaseTurn = join(testDir, 'release-scoped-resources-turns');
  const provider = await createIsolatedFakeClaudeControlShim({
    testDir,
    scenario: 'daemon-runtime-continuity',
    runtimeContinuityReleaseFile: releaseTurn,
    captureEnvironmentKeys: [],
    logFullStdin: false,
  });
  const machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: provider.executablePath } });
  const ownerId = readAccountIdFromToken(owner.credentials.token);
  const memberId = readAccountIdFromToken(member.credentials.token);
  if (!ownerId || !memberId) throw new Error('Account identity unavailable');
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  await setUsername(fixture.server.baseUrl, owner.credentials.token, `src${suffix}`);
  await setUsername(fixture.server.baseUrl, member.credentials.token, `srm${suffix}`);
  const scopedMethod = RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1;
  // The ungranted Account cannot fetch the Machine's content key. Use its real
  // Account socket to check the admission refusal before content can be relayed.
  async function checkUngrantedRefusal(sessionId: string) {
    const outsideSocket = createUserScopedSocketCollector(actionServerApiUrl, outsider.credentials.token,
      { declareCurrentAccountStoredContentCompatibility: true });
    try {
      outsideSocket.connect();
      await waitFor(() => outsideSocket.isConnected(), { context: 'ungranted Account socket connects to Home' });
      const controlRefusal = await outsideSocket.rpcCall(`${machine.target.machineId}:${RPC_METHODS.DAEMON_PROCESSES_WATCH}`,
        { ...machine.target, scope: 'happier', view: 'tree' });
      expect(controlRefusal).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN,
        failureCause: { phase: 'rpc.admission.machine', errorCode: expect.any(String) }, effectAttempted: false });
      const scopedRefusal = await outsideSocket.rpcCall(`${machine.target.machineId}:${scopedMethod}`,
        { ...machine.target, kind: 'detail', sessionId });
      expect(scopedRefusal).toEqual(controlRefusal);
    } finally {
      outsideSocket.close();
    }
  }
  await addFriend(fixture.server.baseUrl, owner.credentials.token, memberId);
  await addFriend(fixture.server.baseUrl, member.credentials.token, ownerId);
  expect(await owner.executeAsPerson('machines.access.grant.set', { ...machine.target,
    principal: { kind: 'account', accountId: memberId }, level: 'view' })).toMatchObject({ ok: true, result: { kind: 'saved' } });
  expect(await owner.executeAsPerson('machines.access.prepareKeys', machine.target)).toMatchObject({ ok: true });
  // The host can serve multiple Sessions. Use signed Session starts and wait for
  // each provider's own process before testing per-Session disclosure.
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const { sessionId: otherSessionId } = await fixture.assertKnownGoodSessionControl(owner, machine, { surface: 'person' });
  const memberCredential = await selectOwnAgentKey(member, `${SYNTHETIC_CREDENTIAL_MARKER}resources-member`);
  const started = await joinSessionStart(member, machine.target.serverId, await member.executeAsPerson('session.spawn_new', {
    executionTarget: machine.target,
    directory: { kind: 'path', path: machine.workspaceDir },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    permissionMode: 'read-only', approvalProfileId: null, terminal: { mode: 'plain' },
    connectedServices: { v: 2, bindingsByServiceId: {} }, ...memberCredential,
  }, { signal }));
  if (!started.ok) throw new Error(`Member Session creation refused (${started.errorCode})`);
  const selected = SessionSpawnNewActionResultV1Schema.parse(started.result);
  if (selected.type !== 'success') throw new Error(`Member Session creation settled as ${selected.type}`);
  expect(await member.readSessionMetadata(selected.sessionId)).toMatchObject({ machineId: machine.target.machineId });
  const title = 'Same title, distinct Session ownership';
  expect(await member.executeAsPerson('session.title.set', { serverId: machine.target.serverId,
    sessionId: selected.sessionId, title }, { signal })).toMatchObject({ ok: true });
  expect(await owner.executeAsPerson('session.title.set', { serverId: machine.target.serverId,
    sessionId: otherSessionId, title }, { signal })).toMatchObject({ ok: true });
  const parseScopedWatchResult = (value: unknown) => {
    const refusal = readMachineRpcFailureReply(value);
    if (refusal) throw refusal;
    return MachineProcessesScopedWatchResultV1Schema.parse(value);
  };
  const watch = (account: typeof owner, sessionId: string, ref?: string, cursor?: string) => callExactMachineRpc({
    credentials: account.credentials, serverUrl: actionServerApiUrl, machineId: machine.target.machineId,
    method: scopedMethod, signal, request: { ...machine.target, kind: 'detail', sessionId,
      ...(ref ? { process: { ref } } : {}), ...(cursor ? { cursor } : {}) },
  }).then(parseScopedWatchResult);
  // The Person Action client uses the one active Account connection in this
  // worker. The provider turns stay held while each signed client closes.
  const custodianPid = await holdResourcesTurn(owner, otherSessionId, provider.logPath, 'SCOPED_CUSTODIAN', signal);
  const memberPid = await holdResourcesTurn(member, selected.sessionId, provider.logPath, 'SCOPED_MEMBER', signal);
  expect(custodianPid).not.toBe(memberPid);
  const processFor = (view: MachineProcessesAnswerV1, id: string, pid: number) => view.owners
    .find(row => row.owner.kind === 'session' && row.owner.sessionId === id)?.members.find(row => row.pid === pid);
  const listFor = async (account: typeof owner) => {
    const list = await account.executeAsPerson('machines.processes.list', { ...machine.target, scope: 'happier', view: 'tree' }, { signal });
    if (!list.ok) throw new Error(`Ordinary Machine Processes refused (${list.errorCode})`);
    return MachineProcessesAnswerV1Schema.parse(list.result);
  };
  let selectedProcess: ReturnType<typeof processFor>;
  let otherProcess: ReturnType<typeof processFor>;
  await waitFor(async () => {
    const aliveBefore = [isProcessAlive(custodianPid), isProcessAlive(memberPid)];
    const broad = await listFor(owner);
    selectedProcess = processFor(broad, selected.sessionId, memberPid);
    otherProcess = processFor(broad, otherSessionId, custodianPid);
    console.info(JSON.stringify({ observation: 'custodian-processes-list', state: broad.state, reason: broad.reason,
      runners: [{ role: 'custodian', pid: custodianPid, aliveBefore: aliveBefore[0], aliveAfter: isProcessAlive(custodianPid), rowPresent: Boolean(otherProcess) },
        { role: 'member', pid: memberPid, aliveBefore: aliveBefore[1], aliveAfter: isProcessAlive(memberPid), rowPresent: Boolean(selectedProcess) }] }));
    return broad.state === 'live' && Boolean(selectedProcess && otherProcess);
  }, { context: 'ordinary Machine Processes exposes both live provider processes to the custodian' });
  if (!selectedProcess || !otherProcess) throw new Error('Both real Session providers must appear in ordinary Machine Processes');
  const memberBroad = await listFor(member);
  expect(processFor(memberBroad, selected.sessionId, memberPid)).toMatchObject({ ref: selectedProcess.ref });
  expect(JSON.stringify(memberBroad)).not.toContain(otherProcess.ref);
  expect(await watch(owner, selected.sessionId, selectedProcess.ref)).toMatchObject({ changed: true,
    answer: { kind: 'detail', state: 'live', sessionId: selected.sessionId, process: { row: { ref: selectedProcess.ref } } } });

  const result = await watch(member, selected.sessionId, selectedProcess.ref);
  expect(result).toMatchObject({ changed: true, cursor: expect.any(String), answer: { kind: 'detail', state: 'live',
    sessionId: selected.sessionId, sessionOwner: { owner: { kind: 'session', sessionId: selected.sessionId } },
    process: { row: { ref: selectedProcess.ref } } } });
  expect(JSON.stringify(result)).not.toContain(otherProcess.ref);
  if (!result.changed) throw new Error('Expected the cursor for the selected process');
  const sampled = await watch(member, selected.sessionId, selectedProcess.ref, result.cursor);
  expect(sampled).toMatchObject({ changed: true, answer: { kind: 'detail', state: 'live',
    process: { row: { ref: selectedProcess.ref }, history: expect.arrayContaining([expect.objectContaining({ capturedAtMs: expect.any(Number) })]) } } });
  expect(JSON.stringify(sampled)).not.toContain(otherProcess.ref);
  expect(await watch(member, selected.sessionId, otherProcess.ref)).toMatchObject({ changed: true,
    answer: expect.not.objectContaining({ process: expect.anything() }) });
  const inaccessible = await watch(member, otherSessionId);
  expect(inaccessible).toMatchObject({ changed: true, answer: { kind: 'detail', state: 'empty', sessionId: otherSessionId } });
  await checkUngrantedRefusal(selected.sessionId);
  if (!inaccessible.changed) throw new Error('Expected the hidden Session to return an empty cursor');
  const readyToSend = Promise.withResolvers<void>();
  const waiting = callExactMachineRpc({ credentials: member.credentials, serverUrl: actionServerApiUrl,
    machineId: machine.target.machineId, method: scopedMethod, timeoutMs: null, signal,
    prepareRequest() {
      readyToSend.resolve();
      return { ...machine.target, kind: 'detail', sessionId: otherSessionId, cursor: inaccessible.cursor };
    },
  }).then(parseScopedWatchResult).then(result => ({ result }), error => {
    const refusal = readRpcErrorCode(error);
    if (!refusal) throw error;
    return { refusal };
  });
  // The attachment test verifies the receiving wait is registered before teardown.
  // With the actual connection here, closing the daemon settles the open invocation.
  await Promise.race([readyToSend.promise, waiting.then(() => { throw new Error('Scoped watch exited before dispatch'); })]);
  await writeFile(releaseTurn, '');
  await machine.daemon.stop();
  const settled = await waiting;
  if ('result' in settled) expect(settled.result).toEqual({ changed: false });
  else expect(settled.refusal).toEqual(expect.any(String));
});
