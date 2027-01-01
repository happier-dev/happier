import { once } from 'node:events';
import { createServer } from 'node:http';
import { access, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { configuration } from '@/configuration';
import { ApiClient } from '@/api/api';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { parseServerFeatures } from '@/features/serverFeaturesParse';
import { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';
import { createDaemonControlApp, type startDaemonControlServer } from '@/daemon/controlServer';
import { admitDaemonForegroundAgentRuntime, claimDaemonForegroundAgentRuntime, commitDaemonForegroundBirth, joinDaemonForegroundAgentRuntime } from '@/daemon/controlClient';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } from '@/daemon/processSupervision/sessionRunnerRespawnDescriptor';
import { AIBackendProfileSchema } from '@happier-dev/protocol';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { requesterSessionCredentialPath } from '../sessionEncryption/requesterSessionCredentials';
import { createOnChildExited } from '../sessions/onChildExited';
import { writeSessionMarker } from '../sessionRegistry';
import { readStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { createRunnerIsolationIdentity } from '../agentRuntime/runnerIsolationIdentity';
import { createDaemonAdmissionDrain } from '../lifecycle/admissionDrain';
import { createManagedActivityInventory } from '../lifecycle/managedActivity';
import { createDeferred } from '@/testkit/async/deferred';
import * as accountSockets from '@/api/session/sockets';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { acquireRequesterAccountEncryptionCurrentness, readLastAcceptedAccountEncryptionMode } from '@/api/client/accountEncryptionCurrentnessObservation';
import { registerManagedActivityRpcHandlers } from '@/api/machine/rpcHandlers.managedActivity';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { MANAGED_ACTIVITY_READ_RPC_METHOD, MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD } from '@happier-dev/protocol/machines/managed/managedIntentV1';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The listener is an OS boundary. Retained custody, Account admission, runtime
// construction, directory selection and ordinary Resume all remain real.
vi.mock('@/daemon/controlServer', async original => ({
  ...await original<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));
afterEach(() => { vi.restoreAllMocks(); boundary.control = null; });

it.each(['unchanged', 'renewed', 'other-account'] as const)('native runner admits the exact ordinary Account with %s sign-in', async signIn => {
  const origin = { serverIdentityId: 'srv_ordinary_runner', machineId: 'machine' };
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    ordinaryAccountSession: true, externalActionAccountId: 'requester', homeServerIdentityId: origin.serverIdentityId,
    resolveCurrentMachineExecutionOriginContext: async () => origin,
  });
  const credentials = await readStoredCredentialsForServerId('session-home');
  if (!credentials) throw new Error('Missing fixture credentials');
  if (signIn !== 'unchanged') {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: signIn === 'renewed' ? 'requester' : 'another-account',
      jti: 'runner-renewal', provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    await writeStoredCredentialsForServerId('session-home', { token, encryption: null });
  }
  const identity = createRunnerIsolationIdentity({ signal: h.signal, serverId: 'session-home',
    serverBaseUrl: 'https://session-home.test', machineId: 'machine', sessionId: h.sessionId,
    credentials, custodianAccountId: 'requester', tracked: h.tracked, origin,
    readOrigin: async () => origin, isCurrent: () => true, releaseRuntime: async () => {},
  });
  await expect(identity.resolve()).resolves.toMatchObject(signIn === 'other-account'
    ? { kind: 'unknown', reason: 'session_requester_unavailable' }
    : { kind: 'isolated', separationRequired: false, requester: { accountId: 'requester' } });
});

it('prefetch starts the requester qualification before the first native launch, which reuses it', async () => {
  const origin = { serverIdentityId: 'srv_ordinary_prefetch', machineId: 'machine' };
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    ordinaryAccountSession: true, externalActionAccountId: 'requester', homeServerIdentityId: origin.serverIdentityId,
    resolveCurrentMachineExecutionOriginContext: async () => origin,
  });
  const credentials = await readStoredCredentialsForServerId('session-home');
  if (!credentials) throw new Error('Missing fixture credentials');
  const homeSessionReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).includes('/v2/sessions/')).length;
  const readOrigin = vi.fn(async () => origin);
  const identity = createRunnerIsolationIdentity({ signal: h.signal, serverId: 'session-home',
    serverBaseUrl: 'https://session-home.test', machineId: 'machine', sessionId: h.sessionId,
    credentials, custodianAccountId: 'requester', tracked: h.tracked, origin,
    readOrigin, isCurrent: () => true, releaseRuntime: async () => {},
  });
  const beforePrefetch = homeSessionReads();
  identity.prefetch();
  // The Home qualification read starts at invocation creation, not at the first launch.
  await vi.waitFor(() => expect(homeSessionReads()).toBe(beforePrefetch + 1));
  await expect(identity.resolve()).resolves.toMatchObject({ kind: 'isolated', requester: { accountId: 'requester' } });
  readOrigin.mockClear();
  await expect(identity.resolve()).resolves.toMatchObject({ kind: 'isolated' });
  const readsForNextLaunch = readOrigin.mock.calls.length;
  await expect(identity.resolve()).resolves.toMatchObject({ kind: 'isolated' });
  expect([readsForNextLaunch, readOrigin.mock.calls.length - readsForNextLaunch]).toEqual([1, 1]);
  expect(homeSessionReads()).toBe(beforePrefetch + 1);
  readOrigin.mockResolvedValue({ ...origin, serverIdentityId: 'other-home' });
  await expect(identity.resolve()).resolves.toMatchObject({ kind: 'unknown', reason: 'session_requester_unavailable' });
  readOrigin.mockResolvedValue(origin);
  await unlink(configuration.installationIdentityFile);
  await expect(identity.resolve()).resolves.toMatchObject({ kind: 'unknown', reason: 'session_requester_unavailable' });
});

it('refuses the next ordinary native launch when its Account signs out', async () => {
  const origin = { serverIdentityId: 'srv_ordinary_current_launch', machineId: 'machine' };
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    ordinaryAccountSession: true, externalActionAccountId: 'requester', homeServerIdentityId: origin.serverIdentityId,
    resolveCurrentMachineExecutionOriginContext: async () => origin,
  });
  const credentials = await readStoredCredentialsForServerId('session-home');
  if (!credentials) throw new Error('Missing fixture credentials');
  const identity = createRunnerIsolationIdentity({ signal: h.signal, serverId: 'session-home',
    serverBaseUrl: 'https://session-home.test', machineId: 'machine', sessionId: h.sessionId,
    credentials, custodianAccountId: 'requester', tracked: h.tracked, origin,
    readOrigin: async () => origin, isCurrent: () => true, releaseRuntime: async () => {},
  });
  const signIn = async (accountId: string) => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, jti: 'new-sign-in',
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    await writeStoredCredentialsForServerId('session-home', { token, encryption: null });
  };
  await expect(identity.resolve()).resolves.toMatchObject({ kind: 'isolated', requester: { accountId: 'requester' } });
  await signIn('requester');
  await expect(identity.resolve()).resolves.toMatchObject({ kind: 'isolated', requester: { accountId: 'requester' } });
  await signIn('another-account');
  await expect(identity.resolve()).resolves.toMatchObject({ kind: 'unknown', reason: 'session_requester_unavailable' });
});

it.each(['unchanged', 'renewed', 'other-account', 'other-daemon-account'] as const)('ordinary owner Resume preserves Account binding with %s sign-in', async signIn => {
  const home = 'srv_ordinary_resume';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    ordinaryAccountSession: true,
    externalActionAccountId: signIn === 'other-daemon-account' ? 'another-account' : 'requester', homeServerIdentityId: home,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
  });
  h.tracked.pid = 2_147_000_000;
  h.tracked.sessionRunnerPid = h.tracked.pid;
  h.tracked.stopRequestedAtMs = Date.now();
  h.trackedSessionsByKey.clear();
  h.trackedSessionsByKey.set(h.tracked.trackingKey, h.tracked);
  const exited = createOnChildExited({ trackedSessionsByKey: h.trackedSessionsByKey,
    spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => null });
  await exited(h.tracked.pid, { reason: 'process-exited', code: 0, signal: null });
  h.trackedSessionsByKey.clear();
  if (signIn === 'renewed' || signIn === 'other-account') {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: signIn === 'renewed' ? 'requester' : 'another-account',
      jti: 'renewed-terminal', provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    await writeStoredCredentialsForServerId('session-home', {
      token, encryption: null,
    });
    if (signIn === 'renewed') {
      // Home is the authority boundary: only the renewed fixture bearer can
      // qualify this Session. A JWT subject comparison cannot substitute it.
      const read = vi.mocked(axios.get).getMockImplementation()!;
      vi.mocked(axios.get).mockImplementation(async (...args) => {
        if (String(args[0]).includes('/v2/sessions/') && args[1]?.headers?.Authorization !== `Bearer ${token}`) {
          throw new Error('Retired fixture bearer');
        }
        return read(...args);
      });
    }
  }
  await expect(h.daemon.spawnSession({ existingSessionId: h.sessionId, directory: h.cwd,
    environmentVariables: { 'INVALID=KEY': 'fixture' } }))
    .resolves.toMatchObject({ type: 'error', errorCode: signIn === 'other-account' || signIn === 'other-daemon-account'
      ? 'DAEMON_RPC_UNAVAILABLE' : 'INVALID_ENVIRONMENT_VARIABLES' });
});

it('keeps the selected Saved Secret over the Preset default when the daemon joins a foreground Session', async () => {
  const accountId = 'requester';
  const preset = AIBackendProfileSchema.parse({
    id: 'foreground-preset',
    name: 'Foreground Preset',
    envVarRequirements: [{ name: 'TOOL_TOKEN', required: true }],
  });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    ordinaryAccountSession: true,
    externalActionAccountId: accountId,
    accountSettings: {
      profiles: [preset],
      secretBindingsByProfileId: { [preset.id]: { TOOL_TOKEN: 'preset-default' } },
    },
  });
  const secretReferenceOverlay = { v: 1 as const, bindings: { TOOL_TOKEN: { ref: 'person-selected' } } };
  const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
    ...h.tracked.spawnOptions,
    directory: h.cwd,
    profileId: preset.id,
    secretReferenceOverlay,
  });
  if (!respawn) throw new Error('Foreground runner did not produce a respawn descriptor');

  h.tracked.startedBy = 'happy directly - likely by user from terminal';
  await writeSessionMarker({
    trackingKey: h.tracked.trackingKey, pid: h.runner.pid, happySessionId: h.sessionId,
    startedBy: 'terminal', processStartTimeMs: h.runner.processStartTimeMs, processCommandHash: h.runner.processCommandHash,
  });
  const authorityScope = { happyHomeDir: h.f.directory, publicReleaseRing: configuration.publicReleaseRing };
  const path = await createAgentRuntimeDaemonServiceAuthorityPath(authorityScope);
  const { capabilityDigest } = await publishAgentRuntimeDaemonServiceAuthority({
    ...authorityScope, path, sessionId: h.sessionId, runner: h.runner, retainedAgent: h.retainedAgent, httpPort: 43129,
  });

  const agentAccountSettings = { v: 1 as const, agent: { pluginId: 'acme.project-launch', localId: 'agent' },
    decisions: { tone: { value: 'calm', decision: { status: 'available' as const, source: 'team' as const, lock: null, groupConflict: false, value: 'calm' } } } };
  const controlToken = 'foreground-join-test';
  const app = createDaemonControlApp({ ...boundary.control!, controlToken });
  try {
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const target = { pid: process.pid, httpPort: Number(new URL(url).port), controlToken };
    await expect(joinDaemonForegroundAgentRuntime({
      v: 1, accountId, machineId: 'machine', canonicalSessionId: h.sessionId, foregroundPid: h.runner.pid,
      authorityFilePath: path, capabilityDigest, respawn, secretReferenceOverlay, agentAccountSettings,
    }, { target })).resolves.toEqual({ ok: true });

    expect(h.tracked.agentAccountSettings).toEqual(agentAccountSettings);

    expect(h.tracked.runnerAgentInvocationContext).toMatchObject({ profileId: preset.id, secretReferenceOverlay });
    expect(h.tracked.spawnOptions).toMatchObject({ profileId: preset.id, secretReferenceOverlay });
  } finally {
    await app.close();
  }
});

it('aborts a disconnected foreground Resume Home read and admits the next attempt', async () => {
  const home = 'srv_foreground_resume_abort';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    ordinaryAccountSession: true, externalActionAccountId: 'requester', homeServerIdentityId: home,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
  });
  h.trackedSessionsByKey.clear();
  const control = boundary.control!;
  const app = createDaemonControlApp({ ...control, controlToken: 'foreground-test-control' });
  const disconnect = new AbortController();
  const entered = createDeferred();
  const released = createDeferred();
  let firstRead = true;
  let homeReadAborted = false;
  const read = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    if (firstRead && String(args[0]).endsWith('/v1/account/profile') && args[1]?.params?.projection === 'self') {
      firstRead = false;
      const signal = args[1]?.signal;
      const abort = () => { homeReadAborted = true; released.resolve(); };
      signal?.addEventListener?.('abort', abort);
      entered.resolve();
      await released.promise;
      signal?.removeEventListener?.('abort', abort);
      if (homeReadAborted) throw new DOMException('Aborted', 'AbortError');
    }
    return read(...args);
  });
  try {
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const target = { pid: process.pid, httpPort: Number(new URL(url).port), controlToken: 'foreground-test-control' };
    const request = {
      v: 1 as const, attemptId: 'foreground-first', sessionId: h.sessionId, existingSessionId: h.sessionId,
      foregroundPid: process.pid, directory: h.cwd, agentId: 'acme.project-launch/agent',
      backendTarget: { kind: 'backend' as const, backendId: 'acme.project-launch/agent' },
    };
    const first = admitDaemonForegroundAgentRuntime(request, { target, signal: disconnect.signal });
    expect(await Promise.race([entered.promise.then(() => 'reading Home'), first])).toBe('reading Home');
    disconnect.abort();
    await first;
    await vi.waitFor(() => expect(homeReadAborted).toBe(true));
    await expect(admitDaemonForegroundAgentRuntime({ ...request, attemptId: 'foreground-second' }, { target }))
      .resolves.toMatchObject({ ok: true });
    await control.foregroundAgentRuntimeAdmission?.release('foreground-second', h.sessionId);
  } finally {
    disconnect.abort();
    released.resolve();
    await app.close();
  }
});

it.each([
  'ready', 'canonical Agent open', 'late Machine', 'changed while waiting', 'accepted then away', 'signed out after acceptance', 'withdrawn Account mode',
  'synchronous Home feature failure',
  'first observation delayed', 'first observation withdrawn', 'first observation unreachable',
  'first observation sign-in refused', 'first observation sign-in changed', 'first observation cancelled', 'unsupported observer',
] as const)(
  'counts the ordinary foreground Account check at Home HTTP with Machine policy %s',
  async state => {
    const home = 'srv_foreground_account_reads';
    const networkFetch = globalThis.fetch;
    const profileReads: string[] = [];
    let profileAccount = 'requester';
    const cold = state.startsWith('first observation') || state === 'unsupported observer';
    const installedAccountId = 'foreground-installed';
    const installedToken = `e30.${Buffer.from(JSON.stringify({ sub: installedAccountId,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    const initialRead = createDeferred();
    const answerCurrentness = createDeferred();
    let observeColdStart = false;
    let observationReads = 0;
    let profileAvailable = true;
    const profileHome = createServer((request, response) => {
      profileReads.push(request.url ?? '');
      if (!profileAvailable) { request.socket.destroy(); return; }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ id: profileAccount }));
    });
    profileHome.listen(0, '127.0.0.1');
    await once(profileHome, 'listening');
    const address = profileHome.address();
    if (!address || typeof address === 'string') throw new Error('Missing Home HTTP address');
    const profileHomeUrl = 'http://127.0.0.1:' + address.port;
    onTestFinished(() => new Promise<void>((resolve, reject) => {
      profileHome.close(error => error ? reject(error) : resolve());
    }));

    const waitForMachine = state === 'late Machine' || state === 'changed while waiting';
    let readable = !waitForMachine;
    const waitingForMachine = createDeferred();
    const publishMachine = createDeferred();
    let births = 0;
    let assignedSessionId = 'foreground-account-read-test';
    const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
      ordinaryAccountSession: true, externalActionAccountId: cold ? installedAccountId : 'requester', homeServerIdentityId: home,
      ...(state === 'synchronous Home feature failure' ? {
        resolveServerFeaturesSnapshot: () => ({ status: 'error', reason: 'network' }),
      } : {}),
      ...(cold ? {
        additionalAccountCredentials: [{ token: installedToken, encryption: null }],
        installedSignIn: async () => {
          await writeStoredCredentialsForServerId('session-home', { token: installedToken, encryption: null });
          const stored = await readStoredCredentialsForServerId('session-home');
          expect(stored?.credentialProvenance).toBe('stored_session');
          if (!stored) throw new Error('Missing installed terminal sign-in');
          return stored;
        },
      } : {}),
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
      readAdditionalHttpResponse: async (url, options) => {
        if (observeColdStart && url.endsWith(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1)
          && options?.headers?.Authorization === `Bearer ${installedToken}`) {
          observationReads++;
          initialRead.resolve();
          await answerCurrentness.promise;
          if (state === 'first observation unreachable') {
            throw Object.assign(new Error('Home connection reset'), { code: 'ECONNRESET' });
          }
          if (state === 'first observation sign-in refused') return { status: 401, data: {} };
          // Unhandled here means the Home fixture answers with its canonical plain witness.
          return undefined;
        }
        if (!url.endsWith('/v1/account/profile') || options?.params?.projection !== 'self') return undefined;
        const response = await networkFetch(profileHomeUrl + '/v1/account/profile?projection=self');
        return { status: response.status, data: await response.json() };
      },
      agentIsolation: {
        read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
        awaitReadable: async () => { waitingForMachine.resolve(); await publishMachine.promise; },
      },
      getOrCreateSession: async request => {
        births++;
        const session = { id: assignedSessionId, encryptionMode: 'plain' as const,
          agentState: null, agentStateVersion: 0, metadataVersion: 0, seq: 0 };
        return { ...session, metadata: request.metadata,
          sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } },
          launchWitness: { accountEncryptionMode: 'plain', rawSession: { ...session, metadata: JSON.stringify(request.metadata) } },
        };
      },
    });
    vi.spyOn(h.machine, 'getMachineMetadataSnapshot').mockImplementation(() => readable
      ? { status: 'ready', metadataVersion: 1, metadata: {
        host: 'fixture', platform: process.platform, happyCliVersion: '1.0.0', homeDir: h.cwd, happyHomeDir: h.f.directory,
      } }
      : { status: 'unavailable' });
    const postHome = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
      if (new URL(url).pathname === '/v2/sessions/foreground-account-read-test/archive') {
        return { status: 200, data: { success: true, archivedAt: 1 } };
      }
      return postHome(url, body, options);
    });
    if (state === 'canonical Agent open') assignedSessionId = h.sessionId;
    h.trackedSessionsByKey.clear();
    const control = boundary.control!;
    const controlToken = 'foreground-account-read-test';
    const app = createDaemonControlApp({ ...control, controlToken });
    try {
      const daemonUrl = await app.listen({ port: 0, host: '127.0.0.1' });
      const target = { pid: process.pid, httpPort: Number(new URL(daemonUrl).port), controlToken };
      const offlineBirth = !cold && state !== 'ready' && !waitForMachine;
      if (cold) {
        observeColdStart = true;
        if (state === 'unsupported observer') {
          vi.mocked(accountSockets.createUserScopedSocketConnection).mockImplementationOnce(() => {
            throw new Error('Socket transport unavailable on this installation');
          });
        }
        const scope = {
          accountId: installedAccountId, serverBaseUrl: 'https://session-home.test', token: installedToken,
        };
        const held = acquireRequesterAccountEncryptionCurrentness(scope);
        onTestFinished(() => held.dispose());
        expect(readLastAcceptedAccountEncryptionMode(scope)).toBeNull();
      }
      if (offlineBirth) {
        const credentials = await readStoredCredentialsForServerId('session-home');
        if (!credentials) throw new Error('Missing fixture credentials');
        const scope = { accountId: 'requester', serverBaseUrl: 'https://session-home.test', token: credentials.token };
        const held = acquireRequesterAccountEncryptionCurrentness(scope);
        onTestFinished(() => held.dispose());
        await expect(held.read(h.signal, { requireLiveObservation: true })).resolves.toMatchObject({ mode: 'plain' });
        if (state === 'withdrawn Account mode') await h.f.channel.push(scope.accountId, null);
        await h.f.channel.disconnect();
        if (state === 'signed out after acceptance') {
          await writeStoredCredentialsForServerId('session-home', { token: 'other-account-token', encryption: null });
        }
      }
      if (offlineBirth) profileAvailable = false;
      const request = {
        v: 1 as const, attemptId: 'foreground-account-read-test', sessionId: 'foreground-provisional',
        sessionBirth: !waitForMachine ? { sessionCreationTag: `create:v1:${'a'.repeat(43)}` } : {},
        foregroundPid: process.pid, directory: h.cwd, agentId: 'acme.project-launch/agent',
        backendTarget: { kind: 'backend' as const, backendId: 'acme.project-launch/agent' },
      };
      profileReads.length = 0;
      const cancellation = new AbortController();
      const admission = admitDaemonForegroundAgentRuntime(request, { target, signal: cancellation.signal });

      if (cold) {
        expect(await Promise.race([initialRead.promise.then(() => 'reading mode'), admission])).toBe('reading mode');
        expect(births).toBe(0);
        if (state === 'first observation withdrawn') await h.f.channel.push(installedAccountId, null);
        if (state === 'first observation sign-in changed') {
          await writeStoredCredentialsForServerId('session-home', { token: 'other-account-token', encryption: null });
        }
        if (state === 'first observation cancelled') {
          cancellation.abort();
          await admission;
          expect(births).toBe(0);
          expect(observationReads).toBe(1);
          return;
        }
        answerCurrentness.resolve();
        const result = await admission;
        if (state !== 'unsupported observer') expect(observationReads).toBe(1);
        if (state === 'first observation unreachable') {
          expect(result).toMatchObject({ ok: false, error: {
            code: 'account_encryption_mode_unavailable',
            message: 'Connect to your Home once before starting a Session offline.',
          } });
          expect(births).toBe(0);
        } else if (state === 'first observation withdrawn' || state === 'first observation sign-in refused'
          || state === 'first observation sign-in changed') {
          expect(result).toMatchObject({ ok: false, error: { code: 'provider_authorization_changed' } });
          expect(births).toBe(0);
        } else {
          expect(result).toMatchObject({ ok: true, sessionCreation: { sessionId: 'foreground-account-read-test' } });
          expect(births).toBe(1);
          await control.foregroundAgentRuntimeAdmission?.release(request.attemptId, request.sessionId);
        }
        return;
      }

      if (waitForMachine) {
        expect(await Promise.race([waitingForMachine.promise.then(() => 'waiting for policy'), admission]))
          .toBe('waiting for policy');
        expect(profileReads).toEqual(['/v1/account/profile?projection=self']);
        if (state === 'changed while waiting') profileAccount = 'another-account';
        readable = true;
        publishMachine.resolve();
        if (state === 'changed while waiting') {
          await expect(admission).resolves.toMatchObject({ ok: false, error: { code: 'provider_authorization_changed' } });
          expect(births).toBe(0);
        } else {
          await expect(admission).resolves.toMatchObject({ ok: true, sessionCreation: { sessionId: 'foreground-account-read-test' } });
          expect(births).toBe(1);
          await control.foregroundAgentRuntimeAdmission?.release(request.attemptId, request.sessionId);
        }
        expect(profileReads).toHaveLength(2);
        return;
      }

      const admitted = await admission;
      if (state === 'canonical Agent open') {
        expect(admitted).toMatchObject({ ok: true, sessionCreation: { sessionId: h.sessionId } });
        expect(h.sessionId).not.toBe(request.sessionId);
        const activity = h.daemon.sessionLaunchActivity;
        expect(activity.hasInFlightRequests()).toBe(true);
        try {
          // The Agent process takes up the Home-issued Session after its foreground claim.
          const { tracked, runner, retainedAgent } = h;
          const authorityPath = join(h.f.directory, 'foreground-open-authority.json');
          tracked.agentRuntimeDaemonServiceAuthorityFilePath = authorityPath;
          h.trackedSessionsByKey.set(tracked.trackingKey, tracked);
          await writeSessionMarker({
            trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: h.sessionId,
            startedBy: 'daemon', processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
            runnerAgentSourceCustodyV1: retainedAgent.sourceCustody, agentRuntimeDaemonServiceAuthorityFilePath: authorityPath,
          });
          expect(await h.dispatch({
            kind: 'session.open.attest', phase: 'commit', requestId: 'foreground-agent-open',
            request: { kind: 'create', sessionId: h.sessionId, cwd: h.cwd }, providerSessionId: null,
          })).toMatchObject({ ok: true, result: { status: 'recorded' } });
          // Give the open notification and nested requester-settlement continuations a turn.
          await new Promise<void>(resolve => setImmediate(resolve));
          expect(activity.hasInFlightRequests(), 'a recorded open settles the terminal launch').toBe(false);
        } finally {
          await control.foregroundAgentRuntimeAdmission?.release(request.attemptId, request.sessionId);
        }
        return;
      }
      if (state === 'synchronous Home feature failure') {
        expect(admitted).toMatchObject({ ok: false, error: { code: 'account_encryption_mode_unavailable' } });
        expect(births).toBe(0);
        return;
      }
      if (offlineBirth) {
        expect(profileReads).toEqual([]);
        if (state === 'withdrawn Account mode') {
          expect(admitted).toMatchObject({ ok: false, error: { code: 'provider_authorization_changed' } });
          expect(births).toBe(0);
          return;
        }
        if (state === 'signed out after acceptance') {
          expect(admitted).toMatchObject({ ok: false, error: { code: 'provider_authorization_changed' } });
          expect(births).toBe(0);
          return;
        }
        if (!admitted.ok) throw new Error(JSON.stringify(admitted.error));
        expect(admitted.sessionCreation?.sessionId).toBe('foreground-account-read-test');
        expect(births).toBe(1);
        return;
      }
      if (!admitted.ok) throw new Error(JSON.stringify(admitted.error));
      expect(births).toBe(1);
      expect(admitted.sessionCreation?.sessionId).toBe('foreground-account-read-test');
      await writeStoredCredentialsForServerId('session-home', { token: 'other-account-token', encryption: null });
      const { descriptor, admissionFilePath } = admitted.capability;
      const { capability } = JSON.parse(await readFile(admissionFilePath, 'utf8')) as { capability: string };
      const claimed = await claimDaemonForegroundAgentRuntime({
        v: 1, attemptId: request.attemptId, provisionalSessionId: request.sessionId, canonicalSessionId: 'foreground-account-read-test',
        foregroundPid: request.foregroundPid, pluginId: descriptor.pluginId, agentId: descriptor.agentId,
        occurrenceId: descriptor.occurrenceId, sourceCustody: descriptor.sourceCustody, capability,
        foregroundSatisfiedProfileSecretRequirementNames: [],
      }, { target });
      expect(claimed).toMatchObject({ ok: false, error: { code: 'provider_authorization_changed' } });
      expect(profileReads).toEqual([]);
    } finally {
      answerCurrentness.resolve();
      publishMachine.resolve();
      await app.close();
    }
  },
);

it.each(['committed', 'refused'] as const)('settles an own pending Session after its Home returns (%s)', async outcome => {
  const accountId = 'requester';
  const serverId = 'session-home';
  const serverBaseUrl = 'https://session-home.test';
  const host = { serverIdentityId: 'srv_own_pending', machineId: 'machine' };
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    ordinaryAccountSession: true, externalActionAccountId: accountId, homeServerIdentityId: host.serverIdentityId,
  });
  const credentials = await readStoredCredentialsForServerId(serverId);
  if (!credentials) throw new Error('Missing fixture credentials');
  const currentness = acquireRequesterAccountEncryptionCurrentness({ accountId, serverBaseUrl, token: credentials.token });
  onTestFinished(() => currentness.dispose());
  await expect(currentness.read(h.signal, { requireLiveObservation: true })).resolves.toMatchObject({ mode: 'plain' });
  await h.f.channel.disconnect();

  const features = parseServerFeatures({ features: {}, capabilities: { encryption: {
    storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain',
  } } });
  if (!features) throw new Error('Missing Home features');
  const api = await ApiClient.create(credentials);
  const machine = h.createMachine();
  let homeOnline = false;
  vi.spyOn(machine, 'onConnectionStateChange').mockImplementation(listener => {
    listener({
      phase: homeOnline ? 'online' : 'offline', reason: homeOnline ? null : 'transport_disconnect',
      attempt: 0, nextRetryAt: null, lastConnectedAt: homeOnline ? 2 : 1,
      lastDisconnectedAt: 1, lastErrorMessage: null,
    });
    return () => {};
  });
  vi.spyOn(machine, 'getMachineMetadataSnapshot').mockReturnValue({ status: 'ready', metadataVersion: 1, metadata: {
    host: 'fixture', platform: process.platform, happyCliVersion: '1.0.0', homeDir: h.cwd, happyHomeDir: h.f.directory,
  } });
  const postHome = vi.mocked(axios.post).getMockImplementation()!;
  const births: { id: string; tag: string; token: unknown }[] = [];
  vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
    if (new URL(url).pathname !== '/v1/sessions') return postHome(url, body, options);
    const request = body as {
      tag: string; preparedFinalSessionId: string; sharedMetadata: { ciphertext: string }; ownerMetadata: unknown;
    };
    births.push({ id: request.preparedFinalSessionId, tag: request.tag, token: options?.headers?.Authorization });
    if (outcome === 'refused') {
      throw Object.assign(new Error('Home refused the Session'), { isAxiosError: true, response: {
        status: 400, data: { error: 'invalid-params', code: 'storage_policy_requires_e2ee' },
      } });
    }
    return { status: 200, data: { created: true, session: {
      id: request.preparedFinalSessionId, seq: 1, encryptionMode: 'plain', metadata: request.sharedMetadata.ciphertext,
      ownerMetadata: request.ownerMetadata, metadataLayoutVersion: 1, metadataVersion: 0,
      agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
    } } };
  });
  const runtime = await startDaemonSessionControlRuntime({
    machineId: host.machineId, serverId, serverBaseUrl, credentials, api, externalActionAccountId: accountId,
    pluginRuntimeController: h.plugin.controller,
    resolveCurrentMachineExecutionOriginContext: async () => host,
    resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features }),
    daemonSessionMutationCustody: {
      stageTranscriptMessage: async () => { throw new Error('Unexpected transcript write'); },
      stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
    },
    connectedServicesMaterializationBaseDir: join(h.f.directory, 'pending-connected-services'),
    getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
    trackedSessionsByKey: new Map(), spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(),
    spawnWebhookTimeoutByKey: new Map(), getApiMachineForSessions: () => machine,
    spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
    connectedServicesRestartRequestedSessions: new Set(), beforeShutdown: async () => {},
    onHappySessionWebhook: async () => {}, requestShutdown() {}, processEnv: { NODE_ENV: 'test' },
  });
  onTestFinished(() => runtime.stopControlServer());
  const control = boundary.control!;
  const controlToken = 'foreground-pending-home-test';
  const app = createDaemonControlApp({ ...control, controlToken });
  try {
    const address = await runWithServerHttpBaseUrl(serverBaseUrl, () => app.listen({ port: 0, host: '127.0.0.1' }));
    const target = { pid: process.pid, httpPort: Number(new URL(address).port), controlToken };
    const tag = `create:v1:${'p'.repeat(43)}`;
    const request = {
      v: 1 as const, attemptId: 'own-pending-foreground', sessionId: 'own-pending-provisional',
      sessionBirth: { sessionCreationTag: tag }, foregroundPid: process.pid, directory: h.cwd,
      agentId: 'acme.project-launch/agent', backendTarget: { kind: 'backend' as const, backendId: 'acme.project-launch/agent' },
    };
    const admission = await admitDaemonForegroundAgentRuntime(request, { target });
    if (!admission.ok) throw new Error(JSON.stringify(admission.error));
    expect(admission.birth).toEqual({ kind: 'pending', projectPlacement: { projectKey: null }, sessionCreationTag: tag });
    const sessionId = admission.sessionCreation?.sessionId;
    expect(sessionId).toBeTruthy();
    expect(sessionId).not.toBe(request.sessionId);

    const { capability } = JSON.parse(await readFile(admission.capability.admissionFilePath, 'utf8')) as { capability: string };
    const commit = () => commitDaemonForegroundBirth({ attemptId: request.attemptId, capability }, { target });
    await expect(commit()).resolves.toEqual({ kind: 'waiting_for_home' });
    expect(births).toEqual([]);
    homeOnline = true;
    if (outcome === 'committed') {
      await expect(commit()).resolves.toEqual({ kind: 'committed', sessionCreation: admission.sessionCreation });
    } else {
      await expect(commit()).resolves.toMatchObject({ kind: 'refused', error: { code: 'storage_policy_requires_e2ee' } });
    }
    expect(births).toEqual([{ id: sessionId, tag, token: `Bearer ${credentials.token}` }]);
  } finally {
    await app.close();
  }
});

it('qualifies pool birth under its Account before any Session exists', async () => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control);
  const candidate: Parameters<typeof h.daemon.multiProviderPoolLaunch.admitRoute>[0] = {
    requesterAccountId: 'requester',
    agentId: 'claude',
    modelId: 'claude-test',
    bindings: { v: 2, bindingsByServiceId: {} },
    creationTag: 'pool-birth',
  };

  await expect(h.daemon.multiProviderPoolLaunch.admitRoute(candidate))
    .rejects.toThrow('requester_session_custody_runtime_unavailable');
  await expect(h.daemon.multiProviderPoolLaunch.admitRoute({ ...candidate, requesterAccountId: 'custodian' }, h.f.bootstrap))
    .rejects.toThrow('requester_session_custody_runtime_unavailable');

  // Correct custody reaches the credential admission, where the absence of
  // a connected-service binding means the candidate cannot be launched.
  await expect(h.daemon.multiProviderPoolLaunch.admitRoute({ ...candidate, requesterAccountId: 'custodian' }))
    .rejects.toThrow('multi_provider_pool_launch_admission_unavailable');
});

it('starts pool work of this Machine\'s own person as their own work', async () => {
  const home = 'srv_pool_own_person';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    ordinaryAccountSession: true, externalActionAccountId: 'requester', homeServerIdentityId: home,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
  });
  const prepared = await h.daemon.multiProviderPoolLaunch.prepareRequester('requester');
  if (!prepared) throw new Error('Missing pool launch requester');
  try {
    // The private Session file keeps the Account keys only for work with this admission.
    expect(prepared.admitted.savedSecretOperationContext.machineAdmission)
      .toMatchObject({ actorAccountId: 'requester', custodianAccountId: 'requester' });
  } finally { await prepared.cleanupOnFailure(); }
});

it('cancels the pool-recovery internal Resume before spawning under the requester', async () => {
  const home = 'srv_requester_recovery_resume';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    ordinaryAccountSession: true, externalActionAccountId: 'requester', homeServerIdentityId: home,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
  });
  const recovery = new AbortController();
  recovery.abort();
  // Call the daemon's port with the same arguments as its pool-recovery transition callback.
  const resume = h.daemon.spawnSessionForInternalResume;
  const result = await Reflect.apply(resume, undefined, [{
    existingSessionId: h.sessionId, directory: h.cwd,
    environmentVariables: { 'INVALID=KEY': 'fixture' },
  }, undefined, recovery.signal]);
  expect(result).toMatchObject({ type: 'error', errorCode: 'cancelled' });
});

it.each(['activity read', 'idle Stop confirmation', 'shutdown during read', 'cancellation during read'] as const)(
  'settles cold Resume during %s from the daemon admission outcome', async cause => {
    const home = 'srv_ordinary_resume';
    const drain = createDaemonAdmissionDrain();
    const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
      ordinaryAccountSession: true, externalActionAccountId: 'requester', homeServerIdentityId: home,
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
      admissionDrain: drain, isShuttingDown: drain.isQuiescing,
    });
    h.trackedSessionsByKey.clear();
    const readEntered = createDeferred();
    const releaseRead = createDeferred();
    const activity = createManagedActivityInventory({ producers: [{
      read: async () => { readEntered.resolve(); await releaseRead.promise; return { items: [], coverage: 'complete' }; },
      subscribe: () => () => {},
    }] });
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {} });
    registerManagedActivityRpcHandlers({ rpcHandlerManager: rpc, activity, admissionDrain: drain });
    const machineAdmission = { actorAccountId: 'requester', custodianAccountId: 'requester', machineId: 'machine',
      installationId: 'guest-installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const target = { homeId: home, managedId: 'guest', expectedRevision: 1 };
    const rpcContext = { machineAdmission, verifyMachineAdmissionCurrent: async () => true };
    const activityResult = cause !== 'activity read'
      ? rpc.invokeLocal(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'begin' }, { rpcContext })
      : rpc.invokeLocal(MANAGED_ACTIVITY_READ_RPC_METHOD, target, { rpcContext });
    try {
      await readEntered.promise;
      expect(drain.isQuiescing()).toBe(cause !== 'activity read');
      let settled = false;
      const requester = new AbortController();
      const resume = h.daemon.spawnSession({ existingSessionId: h.sessionId, directory: h.cwd,
        environmentVariables: { 'INVALID=KEY': 'fixture' } }, requester.signal);
      void resume.then(() => { settled = true; }, () => { settled = true; });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
      if (cause === 'shutdown during read') drain.beginShutdown();
      if (cause === 'cancellation during read') {
        requester.abort();
        await expect(resume).resolves.toMatchObject({ errorCode: 'cancelled' });
        expect(drain.isQuiescing()).toBe(true);
      }
      releaseRead.resolve();
      if (cause === 'activity read') {
        await expect(activityResult).resolves.toMatchObject({ kind: 'idle' });
        await expect(resume).resolves.toMatchObject({ errorCode: 'INVALID_ENVIRONMENT_VARIABLES' });
      } else if (cause !== 'cancellation during read') {
        await expect(resume).resolves.toMatchObject({ errorCode: 'DAEMON_RPC_UNAVAILABLE',
          errorDetail: { code: cause === 'shutdown during read' ? 'daemon_shutting_down' : 'daemon_draining' } });
        if (cause === 'idle Stop confirmation') {
          await expect(activityResult).resolves.toMatchObject({ kind: 'idle' });
          await rpc.invokeLocal(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'resume' }, { rpcContext });
          await expect(h.daemon.spawnSession({ existingSessionId: h.sessionId, directory: h.cwd,
            environmentVariables: { 'INVALID=KEY': 'fixture' } }))
            .resolves.toMatchObject({ errorCode: 'INVALID_ENVIRONMENT_VARIABLES' });
        }
      }
    } finally {
      releaseRead.resolve();
      await activityResult;
      activity.dispose();
    }
  });

it('keeps persisted requester birth through Stop, physical exit and cold Resume', async () => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control);
  const birth = h.requester;
  const path = requesterSessionCredentialPath({ happyHomeDir: h.f.directory,
    sessionId: h.sessionId, attribution: birth.bootstrap.attribution });
  h.tracked.pid = 2_147_000_000;
  h.tracked.sessionRunnerPid = h.tracked.pid;
  h.tracked.stopRequestedAtMs = Date.now();
  h.trackedSessionsByKey.clear();
  h.trackedSessionsByKey.set(h.tracked.trackingKey, h.tracked);
  const exited = createOnChildExited({ trackedSessionsByKey: h.trackedSessionsByKey,
    spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => null });
  await exited(h.tracked.pid, { reason: 'process-exited', code: 0, signal: null });
  await expect(access(path)).resolves.toBeUndefined();
  expect(h.tracked.requesterSessionRuntimeContext).toBeUndefined();
  // A cold daemon has no retained PID/attribution hints. Home terminal
  // publication is outside this fixture; discard that in-memory census.
  h.trackedSessionsByKey.clear();
  await expect(h.daemon.spawnSession({ existingSessionId: h.sessionId, directory: h.cwd,
    environmentVariables: { 'INVALID=KEY': 'fixture' } }))
    .resolves.toMatchObject({ type: 'error', errorCode: 'INVALID_ENVIRONMENT_VARIABLES' });
  expect(h.readRequesterRecoveryStage()).toBe('ready');
  const recovered = await h.resolveRequesterRuntime(h.sessionId);
  expect(recovered?.activeServerDir).toBe(birth.activeServerDir);
  expect(recovered?.connectedServicesMaterializationBaseDir).toBe(birth.connectedServicesMaterializationBaseDir);
  await recovered?.dispose();
});

it.each([
  { state: 'retained', sameAccount: false }, { state: 'cold', sameAccount: false }, { state: 'unavailable', sameAccount: false },
  { state: 'cold-unattributed', sameAccount: false },
  { state: 'retained', sameAccount: true }, { state: 'cold', sameAccount: true }, { state: 'unavailable', sameAccount: true },
  { state: 'cold-unattributed', sameAccount: true },
] as const)(
  'ordinary Resume keeps the birth Account home with $state custody (same Account: $sameAccount)', async ({ state, sameAccount }) => {
    const ownerCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester',
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
    const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, false, undefined, undefined,
      sameAccount ? { credentials: ownerCredentials, accountActionCredentials: ownerCredentials,
        externalActionAccountId: 'requester', machineAccess: { custodianAccountId: 'requester', role: 'manage' },
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: 'srv_installed_project_fixture' }) } : undefined);
    const birth = h.requester;
    const attribution = birth.bootstrap.attribution;
    expect(birth.activeServerDir).toBe(join(h.f.directory, 'requester-accounts', `account-${attribution.accountId}`));
    expect(birth.connectedServicesMaterializationBaseDir)
      .toBe(join(h.f.directory, 'requester-connected-services', 'requester-accounts', `account-${attribution.accountId}`));
    // Keep the retained Session stamp but no living process. Resume must recover
    // the same private birth even when its original runtime has been retired.
    h.tracked.pid = 2_147_000_000;
    h.tracked.sessionRunnerPid = h.tracked.pid;
    if (state !== 'retained') {
      delete h.tracked.requesterSessionRuntimeContext;
      await birth.dispose();
    }
    if (state === 'cold-unattributed') delete h.tracked.requesterWorkAttributionV1;
    if (state === 'unavailable') {
      // Corrupt only this test's synthetic private file: a present, unreadable
      // birth must never become ordinary custodian Account credentials.
      await writeFile(requesterSessionCredentialPath({ happyHomeDir: h.f.directory, sessionId: h.sessionId, attribution }), '{}');
    }
    const resume = h.daemon.spawnSession({ existingSessionId: h.sessionId, directory: h.cwd,
      // Stop at input validation after Account selection, before any native effect.
      environmentVariables: { 'INVALID=KEY': 'fixture' } });
    if (state === 'unavailable') {
      // The whole answer: a refusal's name and fixed words, nothing read from the other Account's record.
      await expect(resume).resolves.toEqual({ type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE',
        errorMessage: 'Requester Account runtime unavailable',
        errorDetail: { kind: 'launch_error', code: 'requester_session_custody_unavailable', message: 'Requester Session access could not be restored',
          failureCause: { phase: 'client_start', failureReason: 'unknown', code: 'requester_session_custody_record_read_failed' } } });
      expect(h.tracked.requesterSessionRuntimeContext).toBeUndefined();
      return;
    }
    await expect(resume).resolves.toMatchObject({ type: 'error', errorCode: 'INVALID_ENVIRONMENT_VARIABLES' });
    const recovered = h.tracked.requesterSessionRuntimeContext;
    expect(recovered).toBeDefined();
    expect(recovered?.bootstrap.attribution).toEqual(attribution);
    expect(recovered?.activeServerDir).toBe(birth.activeServerDir);
    expect(recovered?.connectedServicesMaterializationBaseDir).toBe(birth.connectedServicesMaterializationBaseDir);
    if (state === 'cold' || state === 'cold-unattributed') expect(recovered).not.toBe(birth);
  },
);
