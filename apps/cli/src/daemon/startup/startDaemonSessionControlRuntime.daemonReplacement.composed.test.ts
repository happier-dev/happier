import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { activatePendingInactiveSession } from '@/daemon/sessions/activatePendingInactiveSession';
import { readStoredCredentialsForServerId } from '@/persistence';
import { sendSessionMessage } from '@/session/services/sendSessionMessage';
import type { SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createDaemonAdmissionDrain } from '../lifecycle/admissionDrain';
import { readProcessIdentityByPid } from '../processIdentity';
import { hashProcessCommand } from '../sessionRegistry';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null,
  onProcessRead: null as ((pid: number) => void) | null }));
// The listener is an OS boundary. Home is HTTP; admission, Resume and Pending activation stay real.
vi.mock('@/daemon/controlServer', async original => ({
  ...await original<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));
// The process table is an OS boundary: the replacement begins while the old daemon looks for the Session's host.
vi.mock('@/daemon/processIdentity', async original => {
  const actual = await original<typeof import('@/daemon/processIdentity')>();
  return { ...actual, readProcessIdentityByPid: async (...args: Parameters<typeof actual.readProcessIdentityByPid>) => {
    const identity = await actual.readProcessIdentityByPid(...args);
    boundary.onProcessRead?.(args[0]);
    return identity;
  } };
});
afterEach(() => { vi.restoreAllMocks(); boundary.control = null; boundary.onProcessRead = null; });

const localId = 'message-during-replacement';

/** The old daemon with its Home. `replacement` is the plugin handoff that every self-restart begins with. */
async function createReplacedDaemon() {
  const origin = { serverIdentityId: 'srv_daemon_replacement', machineId: 'machine' };
  const replacement = { begun: false };
  const drain = createDaemonAdmissionDrain({ isPluginHandoffQuiescing: () => replacement.begun });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'claude', true, undefined, undefined, {
    ordinaryAccountSession: true, externalActionAccountId: 'requester', homeServerIdentityId: origin.serverIdentityId,
    resolveCurrentMachineExecutionOriginContext: async () => origin,
    admissionDrain: drain, isShuttingDown: drain.isQuiescing,
  });
  const credentials = await readStoredCredentialsForServerId('session-home');
  if (!credentials) throw new Error('Missing fixture credentials');
  const raw = createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain', active: false, machineId: 'machine', path: h.cwd,
    metadata: JSON.stringify({ machineId: 'machine', path: h.cwd, flavor: 'claude', claudeSessionId: 'conversation' }) });
  const home = { accepted: [] as string[], settled: [] as string[] };
  const accept = () => {
    home.accepted.push(localId);
    Object.assign(raw, { pendingCount: 1, pendingVersion: 1,
      pendingActivationAuthorization: { requestId: localId, requestedAt: 30, status: 'waiting' } });
  };
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, ...args) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v2/sessions/${h.sessionId}`) return { status: 200, data: { session: raw } };
    if (path === `/v2/sessions/${h.sessionId}/pending`) return { status: 200, data: { pending: home.accepted.map(id => (
      { localId: id, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' }, deliveryStatus: { status: 'queued' } })) } };
    return get(url, ...args);
  });
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (url, ...args) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v2/sessions/${h.sessionId}/pending`) {
      accept();
      return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
    }
    if (path.endsWith('/pending/activation/fail') || path.endsWith('/discard')) {
      home.settled.push(path);
      return { status: 200, data: path.endsWith('/fail') ? { ok: true, didFail: true } : { ok: true, pendingCount: 0 } };
    }
    return post(url, ...args);
  });
  const activation = { credentials, machineId: 'machine', sessionId: h.sessionId, requestId: localId, pendingVersion: 1 };
  /** The new daemon finds the waiting message when it connects; the process launch is its boundary. */
  const connectNewDaemon = async () => {
    const launch = vi.fn(async (): Promise<SpawnSessionResult> => ({ type: 'success', sessionId: h.sessionId }));
    await expect(activatePendingInactiveSession({ ...activation, spawnSessionForInternalResume: launch }))
      .resolves.toEqual({ status: 'activated' });
    expect(launch).toHaveBeenCalledOnce();
    expect(home, 'one message, never blocked or taken back').toEqual({ accepted: [localId], settled: [] });
  };
  return { h, drain, replacement, credentials, home, accept, activation, connectNewDaemon };
}

it('delivers a message sent while the daemon is being replaced once, through the new daemon', async () => {
  const { h, drain, replacement, credentials, home, connectNewDaemon } = await createReplacedDaemon();
  h.trackedSessionsByKey.clear();
  replacement.begun = true;
  let answered = false;
  const sent = sendSessionMessage({ credentials, idOrPrefix: h.sessionId, message: 'continue', localId, wait: false, timeoutMs: 60_000,
    spawnSession: options => h.daemon.spawnSession(options) }).finally(() => { answered = true; });
  await vi.waitFor(() => expect(home.accepted).toEqual([localId]));
  await new Promise<void>(resolve => setTimeout(resolve, 50));
  expect(answered, 'a replacement that fails still starts this Session here').toBe(false);
  // The new daemon is confirmed: the old one starts nothing any more, and still answers its caller.
  drain.beginRetainedDrain();
  await expect(sent).resolves.toMatchObject({ ok: true, admissionResult: { status: 'accepted', localId } });
  await connectNewDaemon();
});

it('leaves a waiting message to the new daemon when the old one may no longer ask the running Session', async () => {
  const { h, replacement, activation, accept, connectNewDaemon } = await createReplacedDaemon();
  const child = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const exited = once(child, 'exit');
  onTestFinished(async () => { child.kill('SIGKILL'); await exited; });
  await once(child, 'message');
  const identity = await readProcessIdentityByPid(child.pid!);
  if (!identity) throw new Error('Missing owned runner identity');
  h.trackedSessionsByKey.clear();
  const tracked = { ...h.tracked, pid: child.pid!, sessionRunnerPid: child.pid!, childProcess: child,
    processStartTimeMs: identity.processStartTimeMs, processCommandHash: hashProcessCommand(identity.command) };
  h.trackedSessionsByKey.set(tracked.trackingKey, tracked);
  accept();
  boundary.onProcessRead = pid => { if (pid === child.pid) replacement.begun = true; };
  await expect(activatePendingInactiveSession({ ...activation, spawnSessionForInternalResume: h.daemon.spawnSessionForInternalResume }))
    .resolves.toEqual({ status: 'not-needed', reason: 'spawn-retryable' });
  await connectNewDaemon();
});
