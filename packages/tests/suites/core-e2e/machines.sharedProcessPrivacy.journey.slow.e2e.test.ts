import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { DaemonTerminalEnsureResponseSchema } from '@happier-dev/protocol/daemon/terminal';
import { MachineProcessesAnswerV1Schema, MachineProcessesScopedWatchResultV1Schema, MachineProcessesWatchResultV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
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
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';

let fixture: ProjectDaemonFixture | undefined;
let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
afterEach(async () => {
  try { await fixture?.stop(); } finally { await postgres?.stop(); }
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
  function expectScopedRequesterLabelRead() {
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
  }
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
