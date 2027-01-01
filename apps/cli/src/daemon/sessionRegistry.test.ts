import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createSessionLiveWorkProducer } from '@/daemon/lifecycle/sessionLiveWorkProducer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeviceLocalSecretStorage } from './deviceLocalSecretStorage';
import { legacyPidSessionTrackingKey } from './sessions/sessionTrackingKey';

const sessionChanges = createSessionLiveWorkProducer({
  readSessions: () => [],
  readActivity: async () => ({ session: 'unknown', input: 'unknown' }),
});

const testDeviceLocalSecretStorage: DeviceLocalSecretStorage = {
  sealJson: ({ value }) => `test.${Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')}`,
  openJson: ({ ciphertext }) => JSON.parse(Buffer.from(ciphertext.slice('test.'.length), 'base64url').toString('utf8')) as unknown,
  deriveOpaqueIdentity: ({ value }) =>
    Buffer.from(value, 'utf8').toString('hex').padEnd(64, '0').slice(0, 64),
  deriveSecretKey: () => new Uint8Array(32).fill(7),
};

function createDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('sessionRegistry', () => {
  it('preserves a hosted Session launch mode through reports and daemon reattachment', async () => {
    const { writeSessionMarker, listSessionMarkers } = await import('./sessionRegistry');
    const { buildTrackedSessionFromMarker } = await import('./sessions/trackedSessionFromMarker');
    const { resolveSessionRunnerRuntimeState } = await import('./sessionRunnerRuntime/resolveRuntimeState');
    const marker = { trackingKey: legacyPidSessionTrackingKey(123451), pid: 123451,
      happySessionId: 'hosted-remote', startedBy: 'daemon' as const, processStartTimeMs: 123,
      processCommand: '/runtime/bin/happier session-host', processCommandHash: 'a'.repeat(64) };
    await writeSessionMarker({ ...marker, sessionRunnerStartingMode: 'remote' });
    // A normal marker refresh has no new launch decision.
    await writeSessionMarker(marker);
    const [stored] = await listSessionMarkers();
    const tracked = buildTrackedSessionFromMarker({ marker: stored, startedByFallback: 'reattached',
      spawnOptions: { directory: '/work', resume: 'vendor-resume' }, reattachedFromDiskMarker: true });
    const state = resolveSessionRunnerRuntimeState({ sessionId: 'hosted-remote', tracked,
      currentIdentity: { status: 'known', source: 'launch_spec', comparableId: 'path:/runtime/bin' } });
    expect(state.runner.startingMode).toBe('remote');
    expect(state.plannedRestart).toMatchObject({ eligible: true, disabledReason: null });
    await writeSessionMarker({ ...marker, processStartTimeMs: 124 });
    expect((await listSessionMarkers())[0]).not.toHaveProperty('sessionRunnerStartingMode');
  });
  const originalHappyHomeDir = process.env.HAPPIER_HOME_DIR;
  const originalPublicReleaseChannel = process.env.HAPPIER_PUBLIC_RELEASE_CHANNEL;
  const originalReleaseRing = process.env.HAPPIER_RELEASE_RING;
  const originalReleaseChannel = process.env.HAPPIER_RELEASE_CHANNEL;
  let happyHomeDir: string;

  // The held Agent record is what a restarted daemon adopts from; the accepted-spawn marker
  // refresh that follows the runner's report must not erase it (observed on windows2).
  it('keeps the held Agent record through same-process marker rewrites until the runner replaces it', async () => {
    const { writeSessionMarker, listSessionMarkers, updateSessionMarkerHeldAgents } = await import('./sessionRegistry');
    const marker = { trackingKey: legacyPidSessionTrackingKey(123461), pid: 123461,
      happySessionId: 'held-session', startedBy: 'daemon' as const, processStartTimeMs: 123 };
    const held = { role: 'primary' as const, socketPath: '/tmp/holder.sock', holderPid: 51001, agentPid: 51002 };
    await writeSessionMarker(marker);
    await expect(updateSessionMarkerHeldAgents({ trackingKey: marker.trackingKey, sessionId: 'held-session', heldAgentsV1: [held] }))
      .resolves.toBe(true);
    await writeSessionMarker(marker);
    expect((await listSessionMarkers())[0]?.heldAgentsV1).toEqual([held]);
    await updateSessionMarkerHeldAgents({ trackingKey: marker.trackingKey, sessionId: 'held-session', heldAgentsV1: [] });
    expect((await listSessionMarkers())[0]).not.toHaveProperty('heldAgentsV1');
    await updateSessionMarkerHeldAgents({ trackingKey: marker.trackingKey, sessionId: 'held-session', heldAgentsV1: [held] });
    await writeSessionMarker({ ...marker, processStartTimeMs: 124 });
    expect((await listSessionMarkers())[0]).not.toHaveProperty('heldAgentsV1');
  });

  it('keeps daemon retirement evidence when a terminal-only caller cleans stopped markers', async () => {
    const { writeSessionMarker, removeSessionMarkerIfOwned, listSessionMarkers } = await import('./sessionRegistry');
    await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(123451), pid: 123451, happySessionId: 'stopped-session', startedBy: 'daemon', processStartTimeMs: 123 });
    await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(123452), pid: 123452, happySessionId: 'stopped-session', startedBy: 'terminal', processStartTimeMs: 456 });
    for (const marker of await listSessionMarkers()) {
      const ownership = { trackingKey: marker.trackingKey, happySessionId: marker.happySessionId,
        processStartTimeMs: marker.processStartTimeMs, startedBy: 'terminal' as const };
      await removeSessionMarkerIfOwned(ownership);
    }
    expect(await listSessionMarkers()).toMatchObject([{ pid: 123451, startedBy: 'daemon', happySessionId: 'stopped-session' }]);
  });

  beforeEach(() => {
    happyHomeDir = join(tmpdir(), `happier-cli-session-registry-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    delete process.env.HAPPIER_PUBLIC_RELEASE_CHANNEL;
    delete process.env.HAPPIER_RELEASE_RING;
    delete process.env.HAPPIER_RELEASE_CHANNEL;
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock('node:fs/promises');
    vi.doUnmock('node:fs');
    if (existsSync(happyHomeDir)) {
      rmSync(happyHomeDir, { recursive: true, force: true });
    }
    if (originalHappyHomeDir === undefined) {
      delete process.env.HAPPIER_HOME_DIR;
    } else {
      process.env.HAPPIER_HOME_DIR = originalHappyHomeDir;
    }
    if (originalPublicReleaseChannel === undefined) {
      delete process.env.HAPPIER_PUBLIC_RELEASE_CHANNEL;
    } else {
      process.env.HAPPIER_PUBLIC_RELEASE_CHANNEL = originalPublicReleaseChannel;
    }
    if (originalReleaseRing === undefined) {
      delete process.env.HAPPIER_RELEASE_RING;
    } else {
      process.env.HAPPIER_RELEASE_RING = originalReleaseRing;
    }
    if (originalReleaseChannel === undefined) {
      delete process.env.HAPPIER_RELEASE_CHANNEL;
    } else {
      process.env.HAPPIER_RELEASE_CHANNEL = originalReleaseChannel;
    }
  });

  it('should write a marker and preserve createdAt across updates', async () => {
    const { configuration } = await import('@/configuration');
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12345), pid: 12345,
      happySessionId: 'sess-1',
      startedBy: 'terminal',
      cwd: '/tmp',
    });

    const markers1 = await listSessionMarkers();
    expect(markers1).toHaveLength(1);
    expect(markers1[0].pid).toBe(12345);
    expect(markers1[0].happySessionId).toBe('sess-1');
    expect(markers1[0].happyHomeDir).toBe(configuration.happyHomeDir);
    expect(typeof markers1[0].createdAt).toBe('number');
    expect(typeof markers1[0].updatedAt).toBe('number');

    const createdAt1 = markers1[0].createdAt;
    const updatedAt1 = markers1[0].updatedAt;

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12345), pid: 12345,
      happySessionId: 'sess-2',
      startedBy: 'terminal',
      cwd: '/tmp',
    });

    const markers2 = await listSessionMarkers();
    expect(markers2).toHaveLength(1);
    expect(markers2[0].createdAt).toBe(createdAt1);
    expect(markers2[0].updatedAt).toBeGreaterThanOrEqual(updatedAt1);
    expect(markers2[0].happySessionId).toBe('sess-2');
  }, 60_000);

  it('retains only admitted requester attribution through same-process marker rewrites and stored extras', async () => {
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');
    const attribution = { serverId: 'home', accountId: 'alice', machineId: 'machine', installationId: 'installation' };
    const ownership = { trackingKey: legacyPidSessionTrackingKey(12349), pid: 12349, happySessionId: 'requester-session', processStartTimeMs: 1234 };
    await writeSessionMarker({ ...ownership, requesterWorkAttributionV1: attribution });
    expect((await listSessionMarkers())[0]).toMatchObject({ requesterWorkAttributionV1: attribution });
    const markerPath = join(happyHomeDir, 'tmp', 'daemon-sessions', 'pid-12349.json');
    const raw = JSON.parse(readFileSync(markerPath, 'utf8'));
    raw.requesterWorkAttributionV1.futurePresentation = { note: 'safe future field' };
    writeFileSync(markerPath, JSON.stringify(raw));
    expect((await listSessionMarkers())[0]).toMatchObject({ requesterWorkAttributionV1: attribution });
    await writeSessionMarker(ownership);
    expect((await listSessionMarkers())[0]).toMatchObject({ requesterWorkAttributionV1: attribution });
    await writeSessionMarker({ ...ownership, processStartTimeMs: 1235 });
    expect((await listSessionMarkers())[0]).not.toHaveProperty('requesterWorkAttributionV1');
  });

  it('keeps the person a scoped Session runs for through same-process marker rewrites only', async () => {
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');
    const scopedSessionRequester = { homeServerIdentityId: 'home',
      attribution: { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' } };
    const ownership = { trackingKey: legacyPidSessionTrackingKey(12350), pid: 12350, happySessionId: 'scoped-session', processStartTimeMs: 1234 };
    await writeSessionMarker({ ...ownership, scopedSessionRequester });
    await writeSessionMarker(ownership);
    expect((await listSessionMarkers())[0]).toMatchObject({ scopedSessionRequester });
    await expect(writeSessionMarker({ ...ownership, scopedSessionRequester: { ...scopedSessionRequester,
      attribution: { ...scopedSessionRequester.attribution, accountId: 'another-guest' } } })).rejects.toThrow('session_marker_requester_attribution_conflict');
    // Another process under the same key is another Session start.
    await writeSessionMarker({ ...ownership, processStartTimeMs: 1235 });
    expect((await listSessionMarkers())[0]).not.toHaveProperty('scopedSessionRequester');
  });

  it('keeps an encrypted guest Session held when a different Session of the guest stops it', async () => {
    const { default: axios } = await import('axios');
    const { createSessionRecordFixture } = await import('@/testkit/backends/sessionFixtures');
    const { buildSessionMetadataEnvelopeFields } = await import('@/session/metadata/buildSessionMetadataEnvelopeCreateFields');
    const { requestSessionStop } = await import('@/session/services/requestSessionStop');
    const { readKeptScopedSession, writeSessionMarker, removeSessionMarker } = await import('./sessionRegistry');
    const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
    const { projectSessionAccessCapabilitiesV1 } = await import('@happier-dev/protocol');
    const target = { kind: 'session' as const, sessionId: 'cmwlgfetg00vo5jmcd04fj6zb' };
    const placement = { accountId: 'guest', machineId: 'host-machine', installationId: 'host-installation' };
    const home = 'home-server';
    const ownerCredentials = { token: 'guest-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      credentials: ownerCredentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee',
      encryptionKey: new Uint8Array(32).fill(8), encryptionVariant: 'dataKey',
      metadata: { path: '/repo', machineId: placement.machineId }, agentState: null,
    });
    let rawSession = createSessionRecordFixture({ id: target.sessionId, active: true,
      encryptionMode: 'e2ee', metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, share: null,
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
    const authorization = { v: 1 as const, token: 'admitted-stop', binding: {
      ...placement, serverIdentityId: home, custodianAccountId: 'host-owner', actionId: 'session.stop' as const,
      requestId: 'stop-request', accountEncryptionMode: 'e2ee' as const, target, requestEnvelopeDigest: 'a'.repeat(43),
      authentication: { kind: 'account' as const, tokenEpoch: 1 },
      sessionStopAdmission: { ...placement, homeId: home, sessionId: target.sessionId },
    } };
    const trackingKey = legacyPidSessionTrackingKey(12351);
    await writeSessionMarker({ trackingKey, pid: 12351, happySessionId: target.sessionId,
      processStartTimeMs: 1234, respawn: { version: 1, directory: '/repo', vendorResumeId: 'target-conversation' },
      scopedSessionRequester: { homeServerIdentityId: home, attribution: { ...placement, serverId: 'profile' },
        start: { ...authorization, binding: { ...authorization.binding, actionId: 'session.spawn_new',
          restrictedTarget: true, target: { kind: 'machine', machineId: placement.machineId } } } } });
    const read = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === `/v2/sessions/${target.sessionId}`) return { status: 200, data: { session: rawSession } };
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: { mode: 'e2ee', version: 1, updatedAt: 1, contentKeyFingerprint: null, signingKeyFingerprint: null } };
      }
      throw new Error(`Unexpected Home read: ${path}`);
    });
    const caller = { kind: 'session' as const, sessionId: 'manager-session', starterDepth: 0, turnDepth: 0 };
    try {
      const result = await runWithServerHttpBaseUrl('https://home.test', () => requestSessionStop({
        credentials: { token: ownerCredentials.token, encryption: null },
        idOrPrefix: target.sessionId, stopIntent: 'explicit_stop',
        externalAction: { effectActionId: 'session.stop', installationId: placement.installationId, privateKey: 'fixture-key',
          context: { surface: 'agent', authority: 'account_automation', actionCaller: caller, actionRequestId: authorization.binding.requestId,
            externalActionTarget: target, externalActionExecutionAuthorization: authorization,
            agentStartContext: { caller, baseline: { machineId: placement.machineId, directory: '/repo' },
              ledSubtreeSessionIds: [target.sessionId], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'default' } } },
        // Home RPC is the boundary. Publish the exact target's process exit.
        invokeMachineRpc: async ({ request }) => {
          expect(request).toEqual({ sessionId: target.sessionId });
          rawSession = { ...rawSession, active: false };
          await removeSessionMarker(trackingKey);
          return { status: 'stopped' };
        },
      }));
      expect(result).toMatchObject({ stopped: true });
      expect(result.holdFailure).toBeUndefined();
      expect(result.ok).toBe(true);
      expect(await readKeptScopedSession(target.sessionId)).toMatchObject({ personStoppedAt: expect.any(Number) });
    } finally {
      read.mockRestore();
    }
  });

  it.each(['plain', 'e2ee'] as const)('in %s mode keeps what a stopped scoped Session needs to run again until it runs again, and nothing for other Sessions', async accountEncryptionMode => {
    vi.doMock('node:fs', async () => {
      const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
      const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
      return createBundledPluginPublicationFsFixture(actual);
    });
    const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const nativeStat = vi.fn(actualFs.stat);
    vi.doMock('node:fs/promises', () => ({ ...actualFs, stat: nativeStat }));

    const { listStoppedScopedSessions, readKeptScopedSession, readStoppedScopedSessionTranscript, removeSessionMarker, writeSessionMarker } = await import('./sessionRegistry');
    const { recordTrackedRunnerAgentSessionOpenAttestation } = await import('./agentRuntime/runnerAgentSessionOpenAttestation');
    const { createAgentSessionRunnerFactoryBinding } = await import('@/plugins/runtime/runner/agentSessionRunnerFactoryBinding');
    const { readCurrentProcessIdentity } = await import('./processIdentity');
    const { hashProcessCommand } = await import('@happier-dev/cli-common/processInstance');
    const { digestScopedSessionKey } = await import('@happier-dev/protocol/crypto/scopedSessionKeyDigestV1');
    const attribution = { serverId: 'profile', accountId: 'guest', machineId: 'machine', installationId: 'installation' };
    const home = 'srv_home';
    const sessionKey = new Uint8Array(randomBytes(32));
    const scopedSessionRequester = { homeServerIdentityId: home, attribution,
      ...(accountEncryptionMode === 'e2ee' ? { sessionKeyDigest: digestScopedSessionKey('scoped-stopped', sessionKey) } : {}),
      start: { v: 1 as const, token: 'signed-start', binding: { actionId: 'session.spawn_new' as const,
        authentication: { kind: 'account' as const, tokenEpoch: 1 }, accountEncryptionMode, accountId: 'guest',
        custodianAccountId: 'owner', serverIdentityId: home, machineId: 'machine', installationId: 'installation', requestId: 'start',
        requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true as const, target: { kind: 'machine' as const, machineId: 'machine' } } },
      picks: { secretReferenceOverlay: { v: 1 as const, bindings: { PROJECT_KEY: { ref: 'happier:shared-secret:v1:project-key', revision: 2 } } } } };
    const respawn = { version: 1 as const, directory: '/tmp/project', vendorResumeId: randomUUID() };
    const retainedAgent = createAgentSessionRunnerFactoryBinding({ v: 1, pluginId: 'claude', pluginVersion: '1.0.0',
      agentId: 'claude', localAgentId: 'claude', sourceCustody: {
        kind: 'managed', immutableGenerationId: 'registry:claude', installSource: 'localPath' },
      locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
      normalizedModulePath: '/immutable/claude/runtime.mjs', loadMode: 'immutable-js' });
    const runner = (await readCurrentProcessIdentity())!;
    if (runner.processStartTimeMs === undefined) throw new Error('Missing fixture process start');
    const witness = { pid: runner.pid, processStartTimeMs: runner.processStartTimeMs,
      processCommandHash: hashProcessCommand(runner.command)! };
    const live = { ...witness, trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon' as const, happySessionId: 'scoped-stopped',
      scopedSessionRequester, respawn, runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
      agentRuntimeDaemonServiceAuthorityFilePath: join(happyHomeDir, 'scoped-authority.json') };
    // An older runner of the same Session, proven gone by its start time; its exit is not settled yet.
    const exited = { ...live, trackingKey: legacyPidSessionTrackingKey(12351), pid: 12351, processStartTimeMs: 1234 };
    const own = { trackingKey: legacyPidSessionTrackingKey(12352), pid: 12352, happySessionId: 'owner-stopped', processStartTimeMs: 1234, respawn };
    await writeSessionMarker(exited);
    await writeSessionMarker(own);
    const stopped = { scopedSessionRequester, respawn: { directory: '/tmp/project' }, conversationId: respawn.vendorResumeId };
    expect(await listStoppedScopedSessions()).toMatchObject([{ sessionId: 'scoped-stopped', ...stopped }]);

    await writeSessionMarker(live);
    expect(await listStoppedScopedSessions()).toEqual([]);
    // Settling the older exit must not make the running Session look stopped.
    await removeSessionMarker(exited.trackingKey);
    expect(await listStoppedScopedSessions()).toEqual([]);
    // Its start is still kept: only the start owner decides about a runner that is there.
    expect(await readKeptScopedSession('scoped-stopped')).toMatchObject(stopped);

    const transcript = { agentId: 'claude', source: { kind: 'claudeConfig', configDir: join(happyHomeDir, 'isolated-claude'), projectId: '-workspace' } } as const;
    await expect(recordTrackedRunnerAgentSessionOpenAttestation({ tracked: live,
      runner: { ...witness, snapshotIdentity: 'fixture-runner' }, retainedAgent,
      request: { kind: 'create', sessionId: live.happySessionId, cwd: respawn.directory },
      providerSessionId: respawn.vendorResumeId, nativeExternalTranscriptSource: transcript.source,
    })).resolves.toMatchObject({ providerSessionId: respawn.vendorResumeId });
    await removeSessionMarker(live.trackingKey);
    await removeSessionMarker(own.trackingKey);
    expect(await listStoppedScopedSessions()).toEqual([await readKeptScopedSession('scoped-stopped')]);
    expect(await readKeptScopedSession('scoped-stopped')).toMatchObject({ ...stopped, retainedConversationTranscript: transcript });
    expect(await readKeptScopedSession('owner-stopped')).toBeNull();
    const target = { ...attribution, serverId: home, sessionId: 'scoped-stopped' };
    expect(await readStoppedScopedSessionTranscript(target, accountEncryptionMode === 'e2ee'))
      .toEqual({ ...transcript, remoteSessionId: respawn.vendorResumeId });
    expect(await readStoppedScopedSessionTranscript({ ...target, accountId: 'owner' }, true)).toBeNull();
    expect(await readStoppedScopedSessionTranscript({ ...target, installationId: 'replacement' }, true)).toBeNull();
    expect(await readStoppedScopedSessionTranscript({ ...target, serverId: 'other-home' }, true)).toBeNull();
    expect(await readStoppedScopedSessionTranscript({ ...target, sessionId: 'owner-stopped' }, true)).toBeNull();

    const { EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID: page, EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID: readAfter } =
      await import('@happier-dev/protocol/actions/actionIds');
    const { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionExecutionAuthorizationV1Schema,
      ExternalActionRequestEnvelopeSchema, parseExternalActionDaemonDispatchResult } =
      await import('@happier-dev/protocol/actions/externalActionApi');
    const { ACTION_API_SERVER_ORIGIN } = await import('@happier-dev/protocol/rpc');
    const { computeExternalActionRequestEnvelopeDigestV1 } = await import('@happier-dev/protocol/actions/externalActionExecutionAuthorization');
    const { openExternalActionResponseV2, sealExternalActionRequestV2 } = await import('@happier-dev/protocol/actions/externalActionEncryption');
    const { projectExternalActionMachineRuntimeDemandV1 } = await import('@happier-dev/protocol/actions/actionSpecs');
    const { sealExternalActionOwnInstallationInvocationV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
    const { installationRecipientFixture } = await import('../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit');
    const { readMachineSecretGrantTestSeedForIdentity } = await import('@/deployments/secrets/machineSecretGrant.testkit');
    const { default: nacl } = await import('tweetnacl');
    const seedRead = vi.spyOn(await import('./identity/store'), 'readOrCreateInstallationXWingSeed');
    seedRead.mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    const { testAccountActionCustody } = await import('@/rpc/handlers/externalAction.testkit');
    const { registerExternalActionRpcHandler } = await import('@/rpc/handlers/externalAction');
    const { RpcHandlerManager } = await import('@/api/rpc/RpcHandlerManager');
    const { registerMachineExternalSessionsRpcHandlers } = await import('@/api/machine/rpcHandlers.externalSessions');
    const { createAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
    const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
    const { createResolvedContributionRegistry } = await import('@/plugins/projection/registry/createResolvedContributionRegistry');
    const { resolveBuiltInContributions } = await import('@/plugins/projection/registry/resolveBuiltInContributions');
    const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: target.machineId, encryptionMode: 'plain' });
    const registration = registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager, machineId: target.machineId,
      executeExternalSessionHistoricalImportCommand: async () => { throw new Error('Unexpected transcript import'); },
      spawnSession: async () => { throw new Error('A stopped transcript does not start a Session'); },
    });
    const installation = installationKeyPairFixture();
    const authentication = scopedSessionRequester.start.binding.authentication;
    const sessionTarget = { kind: 'session' as const, sessionId: target.sessionId };
    const projectDir = join(transcript.source.configDir, 'projects', transcript.source.projectId);
    const transcriptFile = join(projectDir, `${respawn.vendorResumeId}.jsonl`);
    mkdirSync(projectDir, { recursive: true });
    const record = (text: string) => `${JSON.stringify({ type: 'assistant', uuid: randomUUID(), sessionId: respawn.vendorResumeId,
      cwd: respawn.directory, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } })}\n`;
    appendFileSync(transcriptFile, record('older message') + record('latest message'));
    const read = async (actionId: typeof page | typeof readAfter, operands: { direction?: 'older'; cursor?: string },
      { current = true, codec = 'session', keyAvailable = true, mode = accountEncryptionMode }:
        { current?: boolean; codec?: 'session' | 'different' | 'installation'; keyAvailable?: boolean; mode?: typeof accountEncryptionMode } = {}) => {
      const requestId = randomUUID();
      const binding = { serverIdentityId: target.serverId, accountId: target.accountId, actionId, authentication, requestId, target: sessionTarget };
      const input = { machineId: target.machineId, agentId: 'claude', source: { kind: 'runningSession' },
        remoteSessionId: target.sessionId, maxItems: 1, ...operands };
      const material = { type: 'dataKey' as const, machineKey: codec === 'session' ? sessionKey : nacl.randomBytes(32) };
      const envelope = ExternalActionRequestEnvelopeSchema.parse(mode === 'e2ee'
        ? sealExternalActionRequestV2({ writePolicy: 'invocation',
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, material, input, randomBytes: nacl.randomBytes })
        : { v: 1, requestId, target: sessionTarget, input });
      let authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-transcript-root', binding: {
        ...binding, installationId: target.installationId, machineId: target.machineId, accountEncryptionMode: mode, custodianAccountId: 'owner',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } });
      if (codec === 'installation') authorization = sealExternalActionOwnInstallationInvocationV1({ authorization,
        invocationSecret: material.machineKey, ...installationRecipientFixture(installation), randomBytes: nacl.randomBytes });
      const handlers = new Map<string, import('@/api/rpc/types').RpcHandler>();
      registerExternalActionRpcHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
        machineId: target.machineId, currentServerId: 'profile', resolveAccountId: async () => 'owner',
        resolveInstallationId: () => target.installationId, resolveRestrictedMachineScope: () => undefined,
        receivingCustody: testAccountActionCustody, externalActionMachineRequestPrivateKey: installation.secretKey,
        verifyExecutionAuthorization: async () => current,
        openRetainedSession: async (_binding, sessionId) => keyAvailable && sessionId === target.sessionId ? {
          material: { mode: 'e2ee' as const, dataEncryptionKey: sessionKey.slice() }, stoppedByPerson: false,
          directory: '/', readProjectWorkspace: async () => { throw new Error('Not a Project read'); },
        } : undefined,
        resolveTarget: async () => null, executor: { execute: async (_actionId, decoded, context) =>
          await registration.hostExternalSessionActionExecutor.execute(actionId, decoded, context) },
      });
      const dispatch = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1);
      if (!dispatch) throw new Error('Expected the daemon Action RPC handler');
      const raw = await dispatch({ actionId, envelope, executionAuthorization: authorization,
        principal: { accountId: target.accountId, authentication, authority: 'present_user' },
        placement: { machineId: target.machineId, target: { kind: 'machine', machineId: target.machineId } },
      }, { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal });
      const result = parseExternalActionDaemonDispatchResult(raw);
      if (result?.kind !== 'response') return result;
      const response = result.prepared.response;
      if (envelope.v === 1) return response.v === 1 ? response.execution : null;
      return openExternalActionResponseV2({ binding, material, request: envelope, envelope: response });
    };
    const accessedTranscript = () => nativeStat.mock.calls.some(([path]) => path === transcriptFile);
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    try {
      runtime = await createAdmittedPluginRuntimeFixture({ happyHomeDir, controller: pluginReloadController,
        runtimeOptions: { contributes: createResolvedContributionRegistry(resolveBuiltInContributions()), pluginIds: ['happier.agent.claude'] } });
      const latest = await read(page, { direction: 'older' });
      expect(JSON.stringify(latest)).toContain('latest message');
      expect(JSON.stringify(latest)).not.toContain(transcript.source.configDir);
      const pageResponse = latest && 'ok' in latest && latest.ok ? latest.result : null;
      const { ExternalSessionTranscriptPageResponseSchema } = await import('@happier-dev/protocol/sessions/external/daemonRpcV1');
      const first = ExternalSessionTranscriptPageResponseSchema.parse(pageResponse);
      if (!first.ok || !first.nextCursor || !first.tailCursor) throw new Error('Expected both transcript cursors');
      expect(JSON.stringify(await read(page, { direction: 'older', cursor: first.nextCursor }))).toContain('older message');
      appendFileSync(transcriptFile, record('catch-up message'));
      expect(JSON.stringify(await read(readAfter, { cursor: first.tailCursor }))).toContain('catch-up message');
      if (accountEncryptionMode === 'e2ee') {
        const unavailable = {
          kind: 'invalid_request', errorCode: 'invalid_encrypted_envelope',
          failureCause: { nativeErrorReason: 'reviewed_input_unavailable' },
        };
        expect(await read(page, { direction: 'older' }, { codec: 'installation' })).toMatchObject(unavailable);
        expect(await read(page, { direction: 'older' }, { codec: 'different' })).toMatchObject(unavailable);
        expect(await read(page, { direction: 'older' }, { keyAvailable: false })).toMatchObject(unavailable);
      }
      if (accountEncryptionMode === 'e2ee') {
        expect(accessedTranscript()).toBe(true);
        nativeStat.mockClear();
        const unavailable = { ok: true, result: { ok: false, errorCode: 'agent_unavailable', error: 'session_asleep' } };
        expect(await read(page, { direction: 'older' }, { mode: 'plain' })).toEqual(unavailable);
        expect(await read(readAfter, { cursor: first.tailCursor }, { mode: 'plain' })).toEqual(unavailable);
        expect(accessedTranscript()).toBe(false);
      }
      expect(await read(page, { direction: 'older' }, { current: false })).toMatchObject({ kind: 'invalid_request' });
    } finally {
      await registration.dispose();
      await runtime?.dispose();
      seedRead.mockRestore();
    }
  });

  it('reads a start limit its record lost as the stricter one, and a record from before limits as it is', async () => {
    const { readKeptScopedSession, removeSessionMarker, writeSessionMarker } = await import('./sessionRegistry');
    const requester = { homeServerIdentityId: 'home', attribution: { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' },
      start: { v: 1 as const, token: 'signed-start', binding: { actionId: 'session.spawn_new' as const,
        authentication: { kind: 'account' as const, tokenEpoch: 1 }, accountEncryptionMode: 'plain' as const, accountId: 'guest',
        custodianAccountId: 'owner', serverIdentityId: 'home', machineId: 'machine', installationId: 'installation', requestId: 'start',
        requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true as const, target: { kind: 'machine' as const, machineId: 'machine' } } } };
    const unlimited = { allowedTools: null, unlistedTools: null, nativeSandbox: null, workspaceWrites: null, approvalProfileId: null, approvalProfileTeamOrGroupDerived: null };
    const kept = async (sessionId: string, pid: number, limits?: object) => {
      const trackingKey = legacyPidSessionTrackingKey(pid);
      await writeSessionMarker({ trackingKey, pid, happySessionId: sessionId, processStartTimeMs: 1234, respawn: { version: 1, directory: '/tmp/project' },
        scopedSessionRequester: { ...requester, ...(limits ? { limits: limits as typeof unlimited } : {}) } });
      await removeSessionMarker(trackingKey);
      return (await readKeptScopedSession(sessionId))?.scopedSessionRequester.limits;
    };
    expect(await kept('unlimited', 12361, unlimited)).toEqual(unlimited);
    expect(await kept('lost', 12362, {})).toEqual({ allowedTools: [], unlistedTools: 'deny', nativeSandbox: 'on', workspaceWrites: 'deny',
      approvalProfileId: 'builtin:read_only', approvalProfileTeamOrGroupDerived: true });
    expect(await kept('before-limits', 12363)).toBeUndefined();
  });

  it('drops retired nested admission fields while preserving the Session marker across an update', async () => {
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');
    const ownership = { trackingKey: legacyPidSessionTrackingKey(12348), pid: 12348, happySessionId: 'session', processStartTimeMs: 1234 };
    await writeSessionMarker(ownership);
    const markerPath = join(happyHomeDir, 'tmp', 'daemon-sessions', 'pid-12348.json');
    const raw = JSON.parse(readFileSync(markerPath, 'utf8'));
    const admission = { turnId: 'turn', inputId: 'input', userMessageSeq: null, userMessageSeqs: [] };
    writeFileSync(markerPath, JSON.stringify({ ...raw, retired: true, activeTurnId: 'turn',
      agentRuntimeDaemonServiceActiveAdmission: { ...admission, retired: true },
    }));
    const markers = await listSessionMarkers();
    expect(markers).toHaveLength(1);
    expect(markers[0].agentRuntimeDaemonServiceActiveAdmission).toEqual(admission);
    expect(markers[0]).not.toHaveProperty('retired');
    await writeSessionMarker(ownership);
    expect((await listSessionMarkers())[0].createdAt).toBe(raw.createdAt);
  });

  it.each(['commit', 'refused'] as const)('rehydrates a recorded native-open %s through tolerant stored reads while keeping writes strict', async phase => {
    const { listSessionMarkers, readSessionMarker, writeSessionMarker,
      updateSessionMarkerAgentRuntimeSessionOpenAttestation } = await import('./sessionRegistry');
    const { recordTrackedRunnerAgentSessionOpenAttestation, awaitTrackedRunnerAgentSessionOpen } =
      await import('./agentRuntime/runnerAgentSessionOpenAttestation');
    const { createAgentSessionRunnerFactoryBinding } = await import('@/plugins/runtime/runner/agentSessionRunnerFactoryBinding');
    const { AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema } =
      await import('@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol');
    const { buildTrackedSessionFromMarker } = await import('./sessions/trackedSessionFromMarker');
    const runner = { trackingKey: legacyPidSessionTrackingKey(12346), pid: 12346, processStartTimeMs: 1234, processCommandHash: 'a'.repeat(64) };
    // The private service authority identity also names the runner snapshot; the marker keeps process identity only.
    const attestedRunner = { ...runner, snapshotIdentity: 'fixture-runner' };
    const binding = createAgentSessionRunnerFactoryBinding({ v: 1, pluginId: 'acme.plugin', pluginVersion: '1.0.0',
      agentId: 'acme-agent', localAgentId: 'acme-agent', sourceCustody: {
        kind: 'managed', immutableGenerationId: 'registry:agent', installSource: 'localPath' },
      locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
      normalizedModulePath: '/immutable/acme/runtime.mjs', loadMode: 'immutable-js' });
    const canonicalAuthority = join(happyHomeDir, 'authority.json');
    const tracked: import('./types').TrackedSession = { ...runner, startedBy: 'daemon', happySessionId: 'native-open-child',
      runnerAgentSourceCustodyV1: binding.sourceCustody,
      agentRuntimeDaemonServiceAuthorityFilePath: canonicalAuthority };
    await writeSessionMarker({ ...runner, startedBy: 'daemon', happySessionId: 'native-open-child',
      runnerAgentSourceCustodyV1: binding.sourceCustody, agentRuntimeDaemonServiceAuthorityFilePath: canonicalAuthority });
    const request = { kind: 'create' as const, sessionId: 'native-open-child', cwd: '/workspace' };
    // A mis-bound marker cannot publish readiness or refusal even for the right process.
    tracked.agentRuntimeDaemonServiceAuthorityFilePath = join(happyHomeDir, 'foreign-authority.json');
    await expect(recordTrackedRunnerAgentSessionOpenAttestation({ tracked, runner: attestedRunner, retainedAgent: binding,
      phase, request, providerSessionId: null })).resolves.toBeNull();
    await expect(awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), getTrackedSessions: () => [tracked],
      sessionId: request.sessionId, timeoutMs: 0 })).resolves.toEqual({ status: 'timeout' });
    tracked.agentRuntimeDaemonServiceAuthorityFilePath = canonicalAuthority;
    const recorded = await recordTrackedRunnerAgentSessionOpenAttestation({ tracked, runner: attestedRunner, retainedAgent: binding,
      phase, request: { ...request, launchEnvironment: { values: { PROVIDER_KEY: 'fixture-open-key' }, unset: [] },
        mcpServers: { docs: { command: '/tools/docs', env: { DOCS_KEY: 'fixture-open-key' } } } }, providerSessionId: null });
    if (!recorded) throw new Error('Native-open attestation was not recorded');
    expect(readFileSync(join(happyHomeDir, 'tmp', 'daemon-sessions', `pid-${runner.pid}.json`), 'utf8')).not.toContain('fixture-open-key');
    expect(JSON.stringify(tracked)).not.toContain('fixture-open-key');
    const extraAttestation = { ...recorded, future: true, request: { ...request, future: true, launchEnvironment: { values: { PROVIDER_KEY: 'fixture-open-key' }, unset: [] } },
      ...(phase === 'refused' ? { refusal: { code: 'native_agent_session_mode_unavailable' as const, future: true } } : {}) };
    expect(AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema.safeParse(extraAttestation).success).toBe(false);
    await expect(updateSessionMarkerAgentRuntimeSessionOpenAttestation({ trackingKey: legacyPidSessionTrackingKey(runner.pid),
      sessionId: request.sessionId, authorityFilePath: canonicalAuthority,
      attestation: extraAttestation })).rejects.toThrow();
    const markerPath = join(happyHomeDir, 'tmp', 'daemon-sessions', `pid-${runner.pid}.json`);
    const previousMarker = await readSessionMarker(legacyPidSessionTrackingKey(runner.pid));
    writeFileSync(markerPath, JSON.stringify({ ...previousMarker, future: true,
      agentRuntimeDaemonServiceSessionOpenAttestation: extraAttestation }));
    const restored = await readSessionMarker(legacyPidSessionTrackingKey(runner.pid));
    expect(restored?.agentRuntimeDaemonServiceSessionOpenAttestation).toEqual(recorded);
    expect((await listSessionMarkers())[0]?.agentRuntimeDaemonServiceSessionOpenAttestation).toEqual(recorded);
    if (!restored) throw new Error('Recorded native-open marker was lost');
    const reattached = buildTrackedSessionFromMarker({ marker: restored, startedByFallback: 'daemon', reattachedFromDiskMarker: true });
    await expect(awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), getTrackedSessions: () => [reattached],
      sessionId: request.sessionId, timeoutMs: 0 })).resolves.toEqual(phase === 'refused'
      ? { status: 'refused', code: 'native_agent_session_mode_unavailable', expectedTrackedRunner: {
          tracked: reattached, sessionRunnerPid: reattached.sessionRunnerPid,
          processStartTimeMs: reattached.processStartTimeMs, processCommandHash: reattached.processCommandHash,
        } } : { status: 'opened', request });
  });

  it('persists only the stable runner daemon-service authority path', async () => {
    const {
      listSessionMarkers,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const authorityPath =
      join(happyHomeDir, 'tmp', 'agent-authorities', 'session.json');

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12347), pid: 12347,
      happySessionId: 'session-authority-path',
      startedBy: 'daemon',
      cwd: '/tmp/project',
      agentRuntimeDaemonServiceAuthorityFilePath: authorityPath,
    });

    const [marker] = await listSessionMarkers();
    expect(marker).toMatchObject({
      happySessionId: 'session-authority-path',
      agentRuntimeDaemonServiceAuthorityFilePath: authorityPath,
    });
    expect(JSON.stringify(marker)).not.toContain('capability');
    expect(JSON.stringify(marker)).not.toContain('controlToken');
  });

  it('clears only the exact stale daemon-service promotion marker and custody facts', async () => {
    const {
      clearSessionMarkerAgentRuntimeDaemonServicePromotionIfOwned,
      listSessionMarkers,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const processCommandHash = 'f'.repeat(64);
    const processStartTimeMs = 1_717_171_717_700;
    const authorityFilePath = join(
      happyHomeDir,
      'tmp',
      'agent-authorities',
      'stale-promotion.json',
    );
    const retention = {
      v: 1 as const,
      sourceCustodies: [{
        kind: 'managed' as const,
        immutableGenerationId: 'registry:dependency',
        installSource: 'localPath' as const,
      }],
      qualifiedDependencyIds: ['acme.plugin/dependency'],
    };
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12348), pid: 12348,
      happySessionId: 'session-stale-promotion',
      startedBy: 'daemon',
      cwd: '/tmp/project',
      processCommandHash,
      processStartTimeMs,
      agentRuntimeDaemonServiceAuthorityFilePath: authorityFilePath,
      commandSecretCustody: { kind: 'local', accountId: 'person', stateRoot: '/tmp/secrets' },
      agentRuntimeDaemonServiceSessionOpenAttestation: {
        request: {
          kind: 'create',
          sessionId: 'session-stale-promotion',
          cwd: '/tmp/project',
        },
        providerSessionId: 'provider-session-1',
      },
      runnerAgentSourceCustodyV1: {
        kind: 'managed', immutableGenerationId: 'registry:agent', installSource: 'localPath',
      },
      runnerManagedDependencyRetentionV1: retention,
    });

    await expect(
      clearSessionMarkerAgentRuntimeDaemonServicePromotionIfOwned({
        trackingKey: legacyPidSessionTrackingKey(12348), pid: 12348,
        sessionId: 'session-stale-promotion',
        processCommandHash,
        processStartTimeMs,
        authorityFilePath,
        sourceCustody: {
          kind: 'managed', immutableGenerationId: 'registry:agent', installSource: 'localPath',
        },
        retention,
      }),
    ).resolves.toBe(true);
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        pid: 12348,
        happySessionId: 'session-stale-promotion',
        cwd: '/tmp/project',
      }),
    ]);
    const [cleared] = await listSessionMarkers();
    expect(cleared).not.toHaveProperty(
      'agentRuntimeDaemonServiceAuthorityFilePath',
    );
    expect(cleared).not.toHaveProperty(
      'agentRuntimeDaemonServiceSessionOpenAttestation',
    );
    expect(cleared).not.toHaveProperty(
      'runnerAgentSourceCustodyV1',
    );
    expect(cleared).not.toHaveProperty(
      'runnerManagedDependencyRetentionV1',
    );
    expect(cleared).not.toHaveProperty('commandSecretCustody');

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12348), pid: 12348,
      happySessionId: 'session-stale-promotion',
      startedBy: 'daemon',
      cwd: '/tmp/project',
      processCommandHash,
      processStartTimeMs,
      agentRuntimeDaemonServiceAuthorityFilePath: authorityFilePath,
      commandSecretCustody: { kind: 'local', accountId: 'person', stateRoot: '/tmp/secrets' },
      runnerAgentSourceCustodyV1: {
        kind: 'managed', immutableGenerationId: 'registry:agent', installSource: 'localPath',
      },
      runnerManagedDependencyRetentionV1: retention,
    });
    await expect(
      clearSessionMarkerAgentRuntimeDaemonServicePromotionIfOwned({
        trackingKey: legacyPidSessionTrackingKey(12348), pid: 12348,
        sessionId: 'session-stale-promotion',
        processCommandHash,
        processStartTimeMs,
        authorityFilePath,
      }),
    ).resolves.toBe(true);
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        runnerAgentSourceCustodyV1: {
          kind: 'managed', immutableGenerationId: 'registry:agent', installSource: 'localPath',
        },
        runnerManagedDependencyRetentionV1: retention,
      }),
    ]);
    expect((await listSessionMarkers())[0]).not.toHaveProperty('commandSecretCustody');
    expect((await listSessionMarkers())[0]).not.toHaveProperty(
      'agentRuntimeDaemonServiceAuthorityFilePath',
    );

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12348), pid: 12348,
      happySessionId: 'session-stale-promotion',
      startedBy: 'daemon',
      cwd: '/tmp/project',
      processCommandHash,
      processStartTimeMs,
      agentRuntimeDaemonServiceAuthorityFilePath: authorityFilePath,
      runnerAgentSourceCustodyV1: {
        kind: 'managed', immutableGenerationId: 'registry:agent', installSource: 'localPath',
      },
      runnerManagedDependencyRetentionV1: retention,
    });
    await expect(
      clearSessionMarkerAgentRuntimeDaemonServicePromotionIfOwned({
        trackingKey: legacyPidSessionTrackingKey(12348), pid: 12348,
        sessionId: 'session-stale-promotion',
        processCommandHash,
        processStartTimeMs,
        authorityFilePath,
        sourceCustody: {
          kind: 'managed', immutableGenerationId: 'registry:agent', installSource: 'localPath',
        },
        retention: {
          ...retention,
          sourceCustodies: [{
            kind: 'managed', immutableGenerationId: 'registry:other-dependency', installSource: 'localPath',
          }],
        },
      }),
    ).resolves.toBe(false);
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        agentRuntimeDaemonServiceAuthorityFilePath: authorityFilePath,
        runnerAgentSourceCustodyV1: {
          kind: 'managed', immutableGenerationId: 'registry:agent', installSource: 'localPath',
        },
        runnerManagedDependencyRetentionV1: retention,
      }),
    ]);
  });

  it('pins Agent custody and merges non-secret dependency retention under exact live runner marker ownership', async () => {
    const {
      listSessionMarkers,
      updateSessionMarkerRunnerAgentCustody,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const processCommandHash = 'c'.repeat(64);
    const processStartTimeMs = 1_717_171_717_321;
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12349), pid: 12349,
      happySessionId: 'session-managed-dependency-retention',
      startedBy: 'daemon',
      processCommandHash,
      processStartTimeMs,
      runnerManagedDependencyRetentionV1: {
        v: 1,
        sourceCustodies: [{ kind: 'managed', immutableGenerationId: 'registry:g', installSource: 'localPath' }],
        qualifiedDependencyIds: ['acme.plugin/tool-g'],
      },
    });

    const sourceCustody = { kind: 'managed', immutableGenerationId: 'registry:agent', installSource: 'localPath' } as const;
    const acceptedCustody = {
      trackingKey: legacyPidSessionTrackingKey(12349), pid: 12349,
      sessionId: 'session-managed-dependency-retention',
      processCommandHash: 'd'.repeat(64),
      processStartTimeMs,
      commandSecretCustody: { kind: 'local' as const, accountId: 'person', stateRoot: '/tmp/secrets' },
      sourceCustody,
      retention: {
        v: 1 as const,
        sourceCustodies: [{ kind: 'managed', immutableGenerationId: 'registry:h', installSource: 'localPath' } as const],
        qualifiedDependencyIds: ['acme.plugin/tool-h'],
        adoptedManagedProviderAuthority: {
          pluginId: 'acme.plugin',
          sourceCustody: { kind: 'managed', immutableGenerationId: 'provider-generation-stale', installSource: 'localPath' } as const,
          manifestAuthority: 'external' as const,
          hardRevocationRevisionAtAdmission: 0,
        },
      },
    };
    await expect(updateSessionMarkerRunnerAgentCustody(acceptedCustody)).resolves.toBe(true);
    const rejectedCustody = {
      trackingKey: legacyPidSessionTrackingKey(12349), pid: 12349,
      sessionId: 'session-managed-dependency-retention',
      processCommandHash,
      processStartTimeMs: processStartTimeMs + 1,
      sourceCustody,
      retention: {
        v: 1 as const,
        sourceCustodies: [{ kind: 'managed', immutableGenerationId: 'registry:must-not-write', installSource: 'localPath' } as const],
        qualifiedDependencyIds: ['acme.plugin/must-not-write'],
      },
    };
    await expect(updateSessionMarkerRunnerAgentCustody(rejectedCustody)).resolves.toBe(false);

    const [marker] = await listSessionMarkers();
    expect(marker).toMatchObject({
      commandSecretCustody: acceptedCustody.commandSecretCustody,
      runnerAgentSourceCustodyV1: sourceCustody,
      runnerManagedDependencyRetentionV1: {
        v: 1,
        sourceCustodies: [
          { kind: 'managed', immutableGenerationId: 'registry:g', installSource: 'localPath' },
          { kind: 'managed', immutableGenerationId: 'registry:h', installSource: 'localPath' },
        ],
        qualifiedDependencyIds: [
          'acme.plugin/tool-g',
          'acme.plugin/tool-h',
        ],
      },
    });
    expect(JSON.stringify(marker)).not.toContain('capability');
    expect(JSON.stringify(marker)).not.toContain('token');
    expect(marker?.runnerManagedDependencyRetentionV1
      ?.adoptedManagedProviderAuthority).toBeUndefined();
  });

  it('pins and exactly releases the adopted Provider authority under the exact runner process identity', async () => {
    const {
      listSessionMarkers,
      updateSessionMarkerRunnerManagedProviderAuthority,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const processCommandHash = 'e'.repeat(64);
    const processStartTimeMs = 1_717_171_717_500;
    const identity = {
      trackingKey: legacyPidSessionTrackingKey(12351),
      pid: 12351,
      sessionId: 'session-managed-provider-retention',
      processCommandHash,
      processStartTimeMs,
    } as const;
    const providerP = {
      pluginId: 'acme.provider.p',
      sourceCustody: { kind: 'managed', immutableGenerationId: 'registry:provider-p', installSource: 'localPath' },
      manifestAuthority: 'bundled_first_party',
      hardRevocationRevisionAtAdmission: 7,
    } as const;
    const providerQ = {
      pluginId: 'acme.provider.q',
      sourceCustody: { kind: 'managed', immutableGenerationId: 'registry:provider-q', installSource: 'localPath' },
      manifestAuthority: 'external',
      hardRevocationRevisionAtAdmission: 11,
    } as const;
    const providerPWrongSourceClass = {
      ...providerP,
      manifestAuthority: 'external',
    } as const;
    await writeSessionMarker({
      trackingKey: identity.trackingKey, pid: identity.pid,
      happySessionId: identity.sessionId,
      startedBy: 'daemon',
      processCommandHash,
      processStartTimeMs,
      runnerManagedDependencyRetentionV1: {
        v: 1,
        sourceCustodies: [{ kind: 'managed', immutableGenerationId: 'registry:dependency', installSource: 'localPath' }],
        qualifiedDependencyIds: ['acme.plugin/dependency'],
      },
    });

    await expect(
      updateSessionMarkerRunnerManagedProviderAuthority({
        ...identity,
        authority: providerP,
      }),
    ).resolves.toBe(true);
    await expect(
      updateSessionMarkerRunnerManagedProviderAuthority({
        ...identity,
        authority: providerQ,
      }),
    ).resolves.toBe(false);
    await expect(
      updateSessionMarkerRunnerManagedProviderAuthority({
        ...identity,
        authority: null,
        expectedAuthority: providerPWrongSourceClass,
      }),
    ).resolves.toBe(false);
    await expect(
      updateSessionMarkerRunnerManagedProviderAuthority({
        ...identity,
        authority: null,
        expectedAuthority: providerQ,
      }),
    ).resolves.toBe(false);
    await expect(
      updateSessionMarkerRunnerManagedProviderAuthority({
        ...identity,
        processStartTimeMs: processStartTimeMs + 1,
        authority: null,
        expectedAuthority: providerP,
      }),
    ).resolves.toBe(false);
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        runnerManagedDependencyRetentionV1: {
          v: 1,
          adoptedManagedProviderAuthority: providerP,
          sourceCustodies: [{ kind: 'managed', immutableGenerationId: 'registry:dependency', installSource: 'localPath' }],
          qualifiedDependencyIds: ['acme.plugin/dependency'],
        },
      }),
    ]);

    await expect(
      updateSessionMarkerRunnerManagedProviderAuthority({
        ...identity,
        authority: null,
        expectedAuthority: providerP,
      }),
    ).resolves.toBe(true);
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        runnerManagedDependencyRetentionV1: {
          v: 1,
          sourceCustodies: [{ kind: 'managed', immutableGenerationId: 'registry:dependency', installSource: 'localPath' }],
          qualifiedDependencyIds: ['acme.plugin/dependency'],
        },
      }),
    ]);
    expect(
      (await listSessionMarkers())[0]
        ?.runnerManagedDependencyRetentionV1,
    ).not.toHaveProperty(
      'adoptedManagedProviderAuthority',
    );
  });

  it('pins one exact non-authorizing Runner Agent generation for each process identity', async () => {
    const {
      listSessionMarkers,
      updateSessionMarkerRunnerAgentCustody,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const processCommandHash = 'd'.repeat(64);
    const processStartTimeMs = 1_717_171_717_654;
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12350), pid: 12350,
      happySessionId: 'session-runner-agent-generation',
      startedBy: 'daemon',
      processCommandHash,
      processStartTimeMs,
    });

    await expect(
      updateSessionMarkerRunnerAgentCustody({
        trackingKey: legacyPidSessionTrackingKey(12350), pid: 12350,
        sessionId: 'session-runner-agent-generation',
        processCommandHash,
        processStartTimeMs,
        retention: { v: 1, sourceCustodies: [], qualifiedDependencyIds: [] },
        sourceCustody: { kind: 'managed', immutableGenerationId: 'registry:g', installSource: 'localPath' },
      }),
    ).resolves.toBe(true);
    await expect(
      updateSessionMarkerRunnerAgentCustody({
        trackingKey: legacyPidSessionTrackingKey(12350), pid: 12350,
        sessionId: 'session-runner-agent-generation',
        processCommandHash,
        processStartTimeMs,
        retention: { v: 1, sourceCustodies: [], qualifiedDependencyIds: [] },
        sourceCustody: { kind: 'managed', immutableGenerationId: 'registry:g', installSource: 'localPath' },
      }),
    ).resolves.toBe(true);
    await expect(
      updateSessionMarkerRunnerAgentCustody({
        trackingKey: legacyPidSessionTrackingKey(12350), pid: 12350,
        sessionId: 'session-runner-agent-generation',
        processCommandHash,
        processStartTimeMs,
        retention: { v: 1, sourceCustodies: [], qualifiedDependencyIds: [] },
        sourceCustody: { kind: 'managed', immutableGenerationId: 'registry:h', installSource: 'localPath' },
      }),
    ).resolves.toBe(false);

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12350), pid: 12350,
      happySessionId: 'session-runner-agent-generation',
      startedBy: 'daemon',
      processCommandHash,
      processStartTimeMs,
    });
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12351), pid: 12351,
      happySessionId: 'session-runner-agent-generation-h',
      startedBy: 'daemon',
      processCommandHash: 'e'.repeat(64),
      processStartTimeMs: processStartTimeMs + 1,
      runnerAgentSourceCustodyV1: { kind: 'managed', immutableGenerationId: 'registry:h', installSource: 'localPath' },
    });

    expect(await listSessionMarkers()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        pid: 12350,
        runnerAgentSourceCustodyV1: { kind: 'managed', immutableGenerationId: 'registry:g', installSource: 'localPath' },
      }),
      expect.objectContaining({
        pid: 12351,
        runnerAgentSourceCustodyV1: { kind: 'managed', immutableGenerationId: 'registry:h', installSource: 'localPath' },
      }),
    ]));
  });

  it('adopts accepted birth-only custody without deriving identity from systemd spawn arguments', async () => {
    const { ChildProcess } = await import('node:child_process');
    const { persistAcceptedSpawnMarker } = await import('./spawn/persistAcceptedSpawnMarker');
    const { readSessionMarker, writeSessionMarker, hashProcessCommand } = await import('./sessionRegistry');
    const child = new ChildProcess();
    // OS subprocess boundary: Node publishes spawnargs as a readonly property.
    Object.defineProperty(child, 'spawnargs', {
      value: ['systemd-run', '--user', '--scope', '--', '/usr/bin/node', 'runner'],
    });
    const trackedSession: import('./types').TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(12346), pid: 12346, startedBy: 'daemon', childProcess: child,
      processCommand: child.spawnargs.join(' '),
      processCommandHash: hashProcessCommand(child.spawnargs.join(' ')),
      spawnOptions: { directory: '/tmp/project', spawnNonce: 'birth-only-nonce',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
    };
    await persistAcceptedSpawnMarker({ trackedSession, deviceLocalSecretStorage: testDeviceLocalSecretStorage,
      readProcessIdentityByPidFn: async () => ({ pid: 12346, processStartTimeMs: 123450, command: '' }) });
    const accepted = await readSessionMarker(legacyPidSessionTrackingKey(12346));
    expect(accepted?.processStartTimeMs).toBe(123450);
    expect(accepted?.processCommandHash).toBeUndefined();
    expect(accepted?.processCommand).toBeUndefined();
    expect(trackedSession.processCommandHash).toBeUndefined();
    const canonical = { trackingKey: legacyPidSessionTrackingKey(12346), pid: 12346, happySessionId: 'canonical-birth-only', startedBy: 'daemon' as const,
      processStartTimeMs: 123450, processCommand: '/usr/bin/node runner',
      processCommandHash: hashProcessCommand('/usr/bin/node runner'), respawn: accepted!.respawn };
    await writeSessionMarker(canonical, { adoptCanonicalSessionIdFromPidPlaceholder: true });
    expect((await readSessionMarker(legacyPidSessionTrackingKey(12346)))?.happySessionId).toBe(canonical.happySessionId);
    const { logger } = await import('@/ui/logger');
    const diagnostic = vi.spyOn(logger, 'debug');
    try {
      await expect(writeSessionMarker({ ...canonical, processStartTimeMs: 123460 },
        { adoptCanonicalSessionIdFromPidPlaceholder: true })).rejects.toThrow('session_marker_canonical_adoption_ownership_mismatch');
      expect(diagnostic).toHaveBeenCalledWith('[sessionRegistry] Canonical adoption ownership mismatch', {
        pid: 12346, canonicalIdValid: true, existingMarkerPresent: true,
        placeholderOrSameSession: true, noncePresent: true, nonceEqual: true,
        existingStartWitnessPresent: true, incomingStartWitnessPresent: true,
        startWitnessEqual: false, commandHashEqual: true,
      });
    } finally {
      diagnostic.mockRestore();
    }
  });

  it.skipIf(process.platform !== 'linux')('adopts a real systemd-scoped child after an empty initial cmdline observation', async (context) => {
    const { spawn, spawnSync } = await import('node:child_process');
    const { isSystemdUserResourceGovernorReady } = await import('./platform/linux/systemdUserResourceGovernor');
    // A working user bus alone does not admit the jobs-slice policy required
    // by the launch owner. Keep this test specific to its systemd path.
    if (!await isSystemdUserResourceGovernorReady()
      || spawnSync('systemd-run', ['--user', '--scope', '--quiet', '--', 'true']).status !== 0) {
      context.skip('Systemd user Session resource-governor policy is unavailable');
      return;
    }
    const { readFile, readdir, readlink } = await import('node:fs/promises');
    const { buildSystemdScopedHappyCliLaunchSpec } = await import('./platform/linux/linuxProcessLaunchScope');
    const { readProcessIdentityByPid } = await import('./processIdentity');
    const { persistAcceptedSpawnMarker } = await import('./spawn/persistAcceptedSpawnMarker');
    const { createOnHappySessionWebhook } = await import('./sessions/onHappySessionWebhook');
    const { readSessionMarker } = await import('./sessionRegistry');
    const { configuration } = await import('@/configuration');
    const launchSpec = { runtime: 'node' as const, filePath: process.execPath,
      args: ['-e', 'console.log(process.pid);setInterval(()=>{},1000)'] };
    const probeSpec = await buildSystemdScopedHappyCliLaunchSpec({ launchSpec });
    expect(probeSpec?.filePath).toMatch(/\/systemd-run$/);
    const launchProbe = spawnSync(probeSpec!.filePath, [...probeSpec!.args.slice(0, probeSpec!.args.indexOf('--') + 1), 'true']);
    if (launchProbe.status !== 0) {
      context.skip(`Owner systemd launch unavailable: ${String(launchProbe.stderr).trim()}`);
      return;
    }
    // A launch spec owns one physical scope identity. The completed probe may
    // still be loaded, so the real child needs its own canonical launch spec.
    const spec = await buildSystemdScopedHappyCliLaunchSpec({ launchSpec });
    expect(spec?.filePath).toMatch(/\/systemd-run$/);
    const child = spawn(spec!.filePath, spec!.args, { env: { ...process.env, ...spec!.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    try {
      await vi.waitFor(() => {
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Scoped test child exited: ${stderr}`);
        expect(stdout.trim()).toMatch(/^\d+$/);
      });
      const pid = Number(stdout.trim());
      const tracked: import('./types').TrackedSession = { trackingKey: legacyPidSessionTrackingKey(pid), pid, childProcess: child, startedBy: 'daemon',
        agentRuntimeDaemonServiceAuthorityFilePath: join(happyHomeDir, 'authority.json'),
        spawnOptions: { directory: happyHomeDir, spawnNonce: 'real-child-nonce',
          backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } } };
      await persistAcceptedSpawnMarker({ trackedSession: tracked, deviceLocalSecretStorage: testDeviceLocalSecretStorage,
        readProcessIdentityByPidFn: (targetPid) => readProcessIdentityByPid(targetPid, { platform: 'linux',
          linuxBoundary: { readFile: async (path, encoding) => String(path).endsWith('/cmdline') ? '' : readFile(path, encoding), readdir, readlink } }) });
      const accepted = await readSessionMarker(legacyPidSessionTrackingKey(pid));
      expect(accepted?.processStartTimeMs).toBeDefined();
      expect(accepted?.processCommandHash).toBeUndefined();
      const onWebhook = createOnHappySessionWebhook({ trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]), spawnAwaiterByKey: new Map(),
        getParentPidFn: () => null, findHappyProcessByPidFn: async () => null,
        readCredentialsFn: async () => null, deviceLocalSecretStorage: testDeviceLocalSecretStorage });
      await onWebhook('real-child-canonical', { path: happyHomeDir, host: 'test-host', homeDir: '/tmp',
        happyHomeDir: configuration.happyHomeDir, happyLibDir: '/tmp/lib', happyToolsDir: '/tmp/tools',
        hostPid: pid, startedBy: 'daemon', machineId: 'machine-test' });
      await tracked.reportMarkerCustody?.pending;
      const adopted = await readSessionMarker(legacyPidSessionTrackingKey(pid));
      expect(adopted?.happySessionId).toBe('real-child-canonical');
      expect(adopted?.processStartTimeMs).toBe(accepted?.processStartTimeMs);
      expect(adopted?.processCommandHash).toBeDefined();
      expect(() => process.kill(pid, 0)).not.toThrow();
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGTERM');
        await exited;
      }
    }
  }, 60_000);

  it('rejects accepted custody without an OS start witness instead of hashing spawn arguments', async () => {
    const { persistAcceptedSpawnMarker } = await import('./spawn/persistAcceptedSpawnMarker');
    const { readSessionMarker } = await import('./sessionRegistry');
    await expect(persistAcceptedSpawnMarker({
      trackedSession: { trackingKey: legacyPidSessionTrackingKey(12346), pid: 12346, startedBy: 'daemon', processCommand: 'systemd-run -- node runner',
        spawnOptions: { directory: '/tmp/project', spawnNonce: 'missing-birth-nonce',
          backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } } },
      deviceLocalSecretStorage: testDeviceLocalSecretStorage,
      readProcessIdentityByPidFn: async () => null,
    })).rejects.toThrow('Accepted spawn process start witness is unavailable');
    expect(await readSessionMarker(legacyPidSessionTrackingKey(12346))).toBeNull();
  });

  it('persists accepted pre-webhook child custody with secret-free startup identity before session attach', async () => {
    const { configuration } = await import('@/configuration');
    const { persistAcceptedSpawnMarker } = await import('./spawn/persistAcceptedSpawnMarker');
    const { listSessionMarkers } = await import('./sessionRegistry');
    const startupInstructionsSentinel =
      'Startup instructions must never enter the durable daemon marker';
    const startupInstructions = {
      v: 1 as const,
      id: 'happier.global_voice_agent',
      revision: 7,
      instructions: startupInstructionsSentinel,
    };
    const startupInstructionsMarker = {
      v: startupInstructions.v,
      id: startupInstructions.id,
      revision: startupInstructions.revision,
    };
    const trackedSession: import('./types').TrackedSession = {
      startedBy: 'daemon',
      trackingKey: legacyPidSessionTrackingKey(12346),
      pid: 12346,
      agentRuntimeDaemonServiceAuthorityFilePath:
        '/tmp/private/runner-daemon-authority.json',
      spawnOptions: {
        directory: '/tmp/project',
        backendTarget: {
          kind: 'backend',
          backendId: 'codex',
          sourceKind: 'built_in',
        },
        spawnNonce: 'nonce-before-session-attach',
        environmentVariables: {
          OPENAI_API_KEY: 'sk-device-local-marker',
        },
        agentSessionStartupInstructionsV1: startupInstructions,
      },
    };

    await persistAcceptedSpawnMarker({
      deviceLocalSecretStorage: testDeviceLocalSecretStorage,
      readProcessIdentityByPidFn: async () => ({
        pid: 12346,
        processStartTimeMs: 1_717_171_717_000,
        command: 'happier codex --started-by daemon',
      }),
      trackedSession,
      expectedProcessIdentity: {
        processStartTimeMs: 1_717_171_717_000,
        processCommandHash: 'a'.repeat(64),
      },
    });

    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        pid: 12346,
        happySessionId: 'PID-12346',
        startedBy: 'daemon',
        cwd: '/tmp/project',
        processCommandHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        processStartTimeMs: 1_717_171_717_000,
        respawn: expect.objectContaining({
          spawnNonce: 'nonce-before-session-attach',
          sealedEnvironmentVariables: expect.objectContaining({
            format: 'device_local_v1',
          }),
        }),
        agentSessionStartupInstructionsMarkerV1: startupInstructionsMarker,
        agentRuntimeDaemonServiceAuthorityFilePath:
          '/tmp/private/runner-daemon-authority.json',
      }),
    ]);
    expect(trackedSession.agentSessionStartupInstructionsMarkerV1)
      .toEqual(startupInstructionsMarker);
    const serializedMarker = readFileSync(
      join(
        configuration.happyHomeDir,
        'tmp',
        'daemon-sessions',
        'pid-12346.json',
      ),
      'utf8',
    );
    expect(serializedMarker).not.toContain(startupInstructionsSentinel);
    expect(serializedMarker).not.toContain('"instructions"');
  });

  it('adopts a nonce-correlated PID placeholder when only the early process-start witness is unavailable', async () => {
    const {
      hashProcessCommand,
      listSessionMarkers,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const pid = 123460;
    const spawnNonce = 'nonce-accepted-before-process-identity';
    const processCommand = 'happier codex --started-by daemon';
    const processCommandHash = hashProcessCommand(processCommand);
    const respawn = {
      version: 1 as const,
      directory: '/tmp/project',
      spawnNonce,
      backendTarget: {
        kind: 'builtInAgent' as const,
        agentId: 'codex' as const,
      },
    };

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: `PID-${pid}`,
      startedBy: 'daemon',
      processCommand,
      processCommandHash,
      respawn,
    });

    await expect(writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: 'session-canonical-after-webhook',
      startedBy: 'daemon',
      processCommand,
      processCommandHash,
      processStartTimeMs: 1_717_171_717_000,
      respawn,
    }, {
      adoptCanonicalSessionIdFromPidPlaceholder: true,
    })).resolves.toBeUndefined();

    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        pid,
        happySessionId: 'session-canonical-after-webhook',
        processCommandHash,
        processStartTimeMs: 1_717_171_717_000,
      }),
    ]);

    const mismatchedPid = pid + 1;
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(mismatchedPid), pid: mismatchedPid,
      happySessionId: `PID-${mismatchedPid}`,
      startedBy: 'daemon',
      processCommand,
      processCommandHash,
      respawn: { ...respawn, spawnNonce: 'nonce-command-mismatch' },
    });
    await expect(writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(mismatchedPid), pid: mismatchedPid,
      happySessionId: 'session-command-mismatch',
      startedBy: 'daemon',
      processCommand: 'different runner command',
      processCommandHash: hashProcessCommand('different runner command'),
      processStartTimeMs: 1_717_171_717_001,
      respawn: { ...respawn, spawnNonce: 'nonce-command-mismatch' },
    }, {
      adoptCanonicalSessionIdFromPidPlaceholder: true,
    })).rejects.toThrow(
      'session_marker_canonical_adoption_ownership_mismatch',
    );
  });

  it('adopts the same process generation after its launch command becomes the runner command', async () => {
    const { hashProcessCommand, listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');
    const pid = 2142560;
    const processStartTimeMs = 22_214_900;
    const launchCommand = 'systemd-run --user --scope -- /usr/bin/node runner.mjs codex';
    const runnerCommand = '/usr/bin/node runner.mjs codex';
    const respawn = { version: 1 as const, directory: '/tmp/project', spawnNonce: 'nonce-exec-same-generation' };

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: `PID-${pid}`,
      startedBy: 'daemon',
      processCommand: launchCommand,
      processCommandHash: hashProcessCommand(launchCommand),
      processStartTimeMs,
      respawn,
    });

    await expect(writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: 'session-after-exec',
      startedBy: 'daemon',
      processCommand: runnerCommand,
      processCommandHash: hashProcessCommand(runnerCommand),
      processStartTimeMs,
      respawn,
    }, { adoptCanonicalSessionIdFromPidPlaceholder: true })).resolves.toBeUndefined();
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        pid,
        happySessionId: 'session-after-exec',
        processCommandHash: hashProcessCommand(runnerCommand),
        processStartTimeMs,
      }),
    ]);

    await expect(writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: 'session-after-exec',
      startedBy: 'daemon',
      processCommand: runnerCommand,
      processCommandHash: hashProcessCommand(runnerCommand),
      processStartTimeMs: processStartTimeMs + 10,
      respawn,
    }, { adoptCanonicalSessionIdFromPidPlaceholder: true })).rejects.toThrow(
      'session_marker_canonical_adoption_ownership_mismatch',
    );
    await expect(writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: 'session-after-exec',
      startedBy: 'daemon',
      processCommand: runnerCommand,
      processCommandHash: hashProcessCommand(runnerCommand),
      processStartTimeMs,
      respawn: { ...respawn, spawnNonce: 'foreign-spawn' },
    }, { adoptCanonicalSessionIdFromPidPlaceholder: true })).rejects.toThrow(
      'session_marker_canonical_adoption_ownership_mismatch',
    );

    const refreshedCommand = `${runnerCommand} --runtime-ready`;
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: 'session-after-exec',
      startedBy: 'daemon',
      processCommand: refreshedCommand,
      processCommandHash: hashProcessCommand(refreshedCommand),
      processStartTimeMs,
    });
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        pid,
        happySessionId: 'session-after-exec',
        processCommandHash: hashProcessCommand(refreshedCommand),
        processStartTimeMs,
        respawn,
      }),
    ]);
  });

  it('refuses recovered terminal settlement when the marker already holds a newer active turn', async () => {
    const { writeSessionMarker, readSessionMarker, updateSessionMarkerActiveTurn } = await import('./sessionRegistry');
    await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(4321), pid: 4321, happySessionId: 'session-recovered', startedBy: 'daemon',
      activeTurnId: 'new-turn' });
    await expect(updateSessionMarkerActiveTurn({ trackingKey: legacyPidSessionTrackingKey(4321), sessionId: 'session-recovered',
      activeTurnId: null, expectedActiveTurnId: 'old-turn' })).resolves.toBe(false);
    expect((await readSessionMarker(legacyPidSessionTrackingKey(4321)))?.activeTurnId).toBe('new-turn');
    await expect(updateSessionMarkerActiveTurn({ trackingKey: legacyPidSessionTrackingKey(4321), sessionId: 'session-recovered',
      activeTurnId: null, expectedActiveTurnId: 'new-turn' })).resolves.toBe(true);
    expect((await readSessionMarker(legacyPidSessionTrackingKey(4321)))?.activeTurnId).toBeUndefined();
    // The start of a turn may not have reached the marker; its end is settled all the same.
    await expect(updateSessionMarkerActiveTurn({ trackingKey: legacyPidSessionTrackingKey(4321), sessionId: 'session-recovered',
      activeTurnId: null, expectedActiveTurnId: 'unstored-turn' })).resolves.toBe(true);
  });

  it('reads the primary marker once while persisting exact turn admission', async () => {
    let markerPath: string | undefined;
    let markerReads = 0;
    vi.doMock('node:fs/promises', async () => {
      const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      return { ...fs, readFile: (...args: Parameters<typeof fs.readFile>) => {
        if (args[0] === markerPath) markerReads++;
        return fs.readFile(...args);
      } };
    });
    const { readSessionMarker, updateSessionMarkerActiveTurn, writeSessionMarker } =
      await import('./sessionRegistry');
    const trackingKey = legacyPidSessionTrackingKey(12347);
    await writeSessionMarker({
      trackingKey, pid: 12347, happySessionId: 'sess-active-turn', startedBy: 'daemon', createdAt: 100,
    });
    markerPath = join(happyHomeDir, 'tmp', 'daemon-sessions', 'pid-12347.json');
    const admission = { turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 7, userMessageSeqs: [7] };
    await expect(updateSessionMarkerActiveTurn({
      trackingKey, sessionId: 'sess-active-turn', activeTurnId: admission.turnId,
      agentRuntimeDaemonServiceActiveAdmission: admission,
    })).resolves.toBe(true);
    expect(markerReads).toBe(1);
    await expect(readSessionMarker(trackingKey)).resolves.toMatchObject({
      activeTurnId: admission.turnId, agentRuntimeDaemonServiceActiveAdmission: admission, createdAt: 100,
    });
  });

  it.skipIf(process.platform !== 'linux')('observes this process generation once across durable turn writes', async () => {
    const ownStatReads = { markerOwner: 0, reclaimGuard: 0 };
    vi.doMock('node:fs', async () => {
      const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
      return { ...fs, readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
        // "Is this process still there?" reads the same path and is not a generation read.
        if (args[0] === `/proc/${process.pid}/stat` && !/\bobserveProcessLivenessSync\b/u.test(new Error().stack ?? '')) {
          // Releasing the lock publishes a separate reclaim guard. Both owners
          // read the same procfs path, so attribute the read to its caller.
          if (/\bpublishReclaimGuard\b/u.test(new Error().stack ?? '')) {
            ownStatReads.reclaimGuard++;
          } else {
            ownStatReads.markerOwner++;
          }
        }
        return fs.readFileSync(...args);
      } };
    });
    const { readSessionMarker, updateSessionMarkerActiveTurn, writeSessionMarker } = await import('./sessionRegistry');
    const trackingKey = legacyPidSessionTrackingKey(12348);
    const sessionId = 'sess-lock-owner-generation';
    await writeSessionMarker({ trackingKey, pid: 12348, happySessionId: sessionId, startedBy: 'daemon' });
    expect(ownStatReads).toEqual({ markerOwner: 1, reclaimGuard: 1 });
    const guardReadsAfterMarkerCreation = ownStatReads.reclaimGuard;

    const admission = { turnId: 'turn-a', inputId: 'input-a', userMessageSeq: 8, userMessageSeqs: [8] };
    await expect(updateSessionMarkerActiveTurn({ trackingKey, sessionId, activeTurnId: admission.turnId,
      agentRuntimeDaemonServiceActiveAdmission: admission })).resolves.toBe(true);
    await expect(readSessionMarker(trackingKey)).resolves.toMatchObject({
      activeTurnId: admission.turnId, agentRuntimeDaemonServiceActiveAdmission: admission,
    });
    expect(ownStatReads).toEqual({ markerOwner: 1, reclaimGuard: guardReadsAfterMarkerCreation + 1 });
  });

  it('persists and clears only the exact active turn and causal input custody for the matching session marker', async () => {
    const {
      listSessionMarkers,
      updateSessionMarkerActiveTurn,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12347), pid: 12347,
      happySessionId: 'sess-active-turn',
      startedBy: 'daemon',
      cwd: '/tmp',
    });
    const admission = {
      turnId: 'session-turn:exact-1',
      inputId: 'input:exact-1',
      userMessageSeq: 7,
      userMessageSeqs: [7],
    } as const;

    await expect(updateSessionMarkerActiveTurn({
      trackingKey: legacyPidSessionTrackingKey(12347),
      sessionId: 'sess-active-turn',
      activeTurnId: 'session-turn:exact-1',
      agentRuntimeDaemonServiceActiveAdmission: admission,
    })).resolves.toBe(true);
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        activeTurnId: 'session-turn:exact-1',
        agentRuntimeDaemonServiceActiveAdmission: {
          turnId: 'session-turn:exact-1',
          inputId: 'input:exact-1',
          userMessageSeq: 7,
          userMessageSeqs: [7],
        },
      }),
    ]);

    await expect(updateSessionMarkerActiveTurn({
      trackingKey: legacyPidSessionTrackingKey(12347),
      sessionId: 'other-session',
      activeTurnId: null,
    })).resolves.toBe(false);
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({ activeTurnId: 'session-turn:exact-1' }),
    ]);

    await expect(updateSessionMarkerActiveTurn({
      trackingKey: legacyPidSessionTrackingKey(12347),
      sessionId: 'sess-active-turn',
      activeTurnId: null,
      expectedAgentRuntimeDaemonServiceActiveAdmission: {
        ...admission,
        inputId: 'input:newer',
      },
    })).resolves.toBe(false);
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        activeTurnId: 'session-turn:exact-1',
        agentRuntimeDaemonServiceActiveAdmission: admission,
      }),
    ]);

    await expect(updateSessionMarkerActiveTurn({
      trackingKey: legacyPidSessionTrackingKey(12347),
      sessionId: 'sess-active-turn',
      activeTurnId: null,
      expectedAgentRuntimeDaemonServiceActiveAdmission:
        admission,
    })).resolves.toBe(true);
    const [cleared] = await listSessionMarkers();
    expect(cleared).not.toHaveProperty('activeTurnId');
    expect(cleared).not.toHaveProperty(
      'agentRuntimeDaemonServiceActiveAdmission',
    );
  });

  it('preserves active-turn custody across routine writes for the same session only', async () => {
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12348), pid: 12348,
      happySessionId: 'sess-active-turn-preserve',
      startedBy: 'daemon',
      cwd: '/tmp',
      activeTurnId: 'session-turn:exact-2',
      agentRuntimeDaemonServiceActiveAdmission: {
        turnId: 'session-turn:exact-2',
        inputId: 'input:exact-2',
        userMessageSeq: null,
        userMessageSeqs: [],
      },
    });

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12348), pid: 12348,
      happySessionId: 'sess-active-turn-preserve',
      startedBy: 'daemon',
      cwd: '/tmp/refreshed',
    });
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        cwd: '/tmp/refreshed',
        activeTurnId: 'session-turn:exact-2',
        agentRuntimeDaemonServiceActiveAdmission:
          expect.objectContaining({
            inputId: 'input:exact-2',
            userMessageSeq: null,
            userMessageSeqs: [],
          }),
      }),
    ]);

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12348), pid: 12348,
      happySessionId: 'sess-replacement',
      startedBy: 'daemon',
      cwd: '/tmp/replacement',
    });
    const [replacement] = await listSessionMarkers();
    expect(replacement).not.toHaveProperty('activeTurnId');
    expect(replacement).not.toHaveProperty(
      'agentRuntimeDaemonServiceActiveAdmission',
    );
  });

  it('preserves daemon respawn recovery across routine writes for the same process identity only', async () => {
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');
    const respawn = {
      version: 1 as const,
      directory: '/tmp/session-respawn-preserve',
      backendTarget: {
        kind: 'builtInAgent' as const,
        agentId: 'codex' as const,
      },
      spawnNonce: 'nonce-session-respawn-preserve',
      connectedServices: {
        version: 1 as const,
        bindingsByServiceId: {},
      },
      connectedServiceMaterializationIdentityV1: {
        v: 1 as const,
        id: 'csm_session_respawn_preserve',
        createdAt: 1_000,
      },
    };
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12350), pid: 12350,
      happySessionId: 'sess-respawn-preserve',
      startedBy: 'daemon',
      cwd: '/tmp/session-respawn-preserve',
      processCommandHash: 'e'.repeat(64),
      processStartTimeMs: 2_000,
      respawn,
    });

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12350), pid: 12350,
      happySessionId: 'sess-respawn-preserve',
      startedBy: 'daemon',
      cwd: '/tmp/session-respawn-preserve/refreshed',
      processCommandHash: 'e'.repeat(64),
      processStartTimeMs: 2_000,
    });
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        cwd: '/tmp/session-respawn-preserve/refreshed',
        respawn: expect.objectContaining({
          version: 1,
          directory: '/tmp/session-respawn-preserve',
          backendTarget: {
            kind: 'builtInAgent',
            agentId: 'codex',
          },
          spawnNonce: 'nonce-session-respawn-preserve',
          connectedServices: {
            version: 1,
            bindingsByServiceId: {},
          },
          connectedServiceMaterializationIdentityV1: {
            v: 1,
            id: 'csm_session_respawn_preserve',
            createdAt: 1_000,
          },
        }),
      }),
    ]);

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12350), pid: 12350,
      happySessionId: 'sess-respawn-preserve',
      startedBy: 'terminal',
      cwd: '/tmp/session-respawn-preserve/terminal-owned',
      processCommandHash: 'e'.repeat(64),
      processStartTimeMs: 2_000,
    });
    const [terminalOwned] = await listSessionMarkers();
    expect(terminalOwned).toMatchObject({
      happySessionId: 'sess-respawn-preserve',
      startedBy: 'terminal',
      cwd: '/tmp/session-respawn-preserve/terminal-owned',
    });
    expect(terminalOwned).not.toHaveProperty('respawn');

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12350), pid: 12350,
      happySessionId: 'sess-replacement',
      startedBy: 'daemon',
      cwd: '/tmp/session-replacement',
      processCommandHash: 'f'.repeat(64),
      processStartTimeMs: 3_000,
    });
    const [replacement] = await listSessionMarkers();
    expect(replacement).not.toHaveProperty('respawn');
  });

  it('preserves required startup identity across same-session rewrites and rejects conflicts', async () => {
    const {
      listSessionMarkers,
      updateSessionMarkerAgentSessionStartupInstructionsMarker,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const marker = {
      v: 1 as const,
      id: 'happier.global_voice_agent',
      revision: 7,
    };
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12349), pid: 12349,
      happySessionId: 'sess-startup-instructions',
      startedBy: 'daemon',
      cwd: '/tmp',
    });

    await expect(
      updateSessionMarkerAgentSessionStartupInstructionsMarker({
        trackingKey: legacyPidSessionTrackingKey(12349),
        sessionId: 'sess-startup-instructions',
        marker,
      }),
    ).resolves.toBe(true);
    await expect(
      updateSessionMarkerAgentSessionStartupInstructionsMarker({
        trackingKey: legacyPidSessionTrackingKey(12349),
        sessionId: 'other-session',
        marker: { ...marker, revision: 8 },
      }),
    ).resolves.toBe(false);
    await expect(writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12349), pid: 12349,
      happySessionId: 'sess-startup-instructions',
      startedBy: 'daemon',
      cwd: '/tmp/conflicting',
      agentSessionStartupInstructionsMarkerV1: {
        ...marker,
        revision: 8,
      },
    })).rejects.toThrow(
      'session_marker_startup_instructions_marker_conflict',
    );

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12349), pid: 12349,
      happySessionId: 'sess-startup-instructions',
      startedBy: 'daemon',
      cwd: '/tmp/refreshed',
    });
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        cwd: '/tmp/refreshed',
        agentSessionStartupInstructionsMarkerV1: marker,
      }),
    ]);

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12349), pid: 12349,
      happySessionId: 'sess-replacement',
      startedBy: 'daemon',
      cwd: '/tmp/replacement',
    });
    const [replacement] = await listSessionMarkers();
    expect(replacement).not.toHaveProperty(
      'agentSessionStartupInstructionsMarkerV1',
    );
  });

  it('adopts startup-instruction custody from the exact nonce-correlated PID placeholder', async () => {
    const {
      listSessionMarkers,
      updateSessionMarkerAgentSessionStartupInstructionsMarker,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const pid = 12350;
    const spawnNonce = 'startup-instructions-placeholder';
    const marker = {
      v: 1 as const,
      id: 'happier.global_voice_agent',
      revision: 7,
    };
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: `PID-${pid}`,
      startedBy: 'daemon',
      cwd: '/tmp',
      respawn: {
        version: 1,
        directory: '/tmp',
        spawnNonce,
        backendTarget: {
          kind: 'builtInAgent',
          agentId: 'codex',
        },
      },
    });

    await expect(
      updateSessionMarkerAgentSessionStartupInstructionsMarker({
        trackingKey: legacyPidSessionTrackingKey(pid),
        sessionId: 'sess-startup-instructions-placeholder',
        marker,
        expectedSpawnNonce: 'wrong-nonce',
      }),
    ).resolves.toBe(false);
    await expect(
      updateSessionMarkerAgentSessionStartupInstructionsMarker({
        trackingKey: legacyPidSessionTrackingKey(pid),
        sessionId: 'sess-startup-instructions-placeholder',
        marker,
        expectedSpawnNonce: spawnNonce,
      }),
    ).resolves.toBe(true);

    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        pid,
        happySessionId: 'sess-startup-instructions-placeholder',
        agentSessionStartupInstructionsMarkerV1: marker,
      }),
    ]);
  });

  it('should ignore markers with wrong happyHomeDir and tolerate invalid JSON', async () => {
    const { configuration } = await import('@/configuration');
    const { listSessionMarkers } = await import('./sessionRegistry');

    const dir = join(configuration.happyHomeDir, 'tmp', 'daemon-sessions');
    mkdirSync(dir, { recursive: true });
    // Write a marker with different happyHomeDir
    writeFileSync(
      join(dir, 'pid-111.json'),
      JSON.stringify({ pid: 111, happySessionId: 'x', happyHomeDir: '/other', createdAt: 1, updatedAt: 1 }, null, 2),
      'utf-8'
    );
    // Write invalid JSON
    writeFileSync(join(dir, 'pid-222.json'), '{', 'utf-8');

    const markers = await listSessionMarkers();
    expect(markers).toEqual([]);
  });

  it('removeSessionMarker should not throw if the marker does not exist', async () => {
    const { removeSessionMarker } = await import('./sessionRegistry');
    await expect(removeSessionMarker(legacyPidSessionTrackingKey(99999))).resolves.toBeUndefined();
  });

  it('conditionally removes only the marker owned by the observed session identity', async () => {
    const {
      hashProcessCommand,
      listSessionMarkers,
      removeSessionMarkerIfOwned,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const pid = 34567;
    const oldProcessCommandHash = hashProcessCommand('old runner');
    const replacementProcessCommandHash = hashProcessCommand('replacement runner');
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: 'session-old',
      processCommandHash: oldProcessCommandHash,
    });
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: 'session-replacement',
      processCommandHash: replacementProcessCommandHash,
    });

    await expect(removeSessionMarkerIfOwned({
      trackingKey: legacyPidSessionTrackingKey(pid),
      happySessionId: 'session-old',
      processCommandHash: oldProcessCommandHash,
    })).resolves.toBe(false);

    expect(await listSessionMarkers()).toEqual([
      expect.objectContaining({
        pid,
        happySessionId: 'session-replacement',
        processCommandHash: replacementProcessCommandHash,
      }),
    ]);
  });

  it('does not remove a reused PID marker when the captured process start identity changed', async () => {
    const {
      listSessionMarkers,
      removeSessionMarkerIfOwned,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const pid = 34570;
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: 'session-same',
      processCommandHash: 'a'.repeat(64),
      processStartTimeMs: 2_000,
    });

    await expect(removeSessionMarkerIfOwned({
      trackingKey: legacyPidSessionTrackingKey(pid),
      happySessionId: 'session-same',
      processCommandHash: 'a'.repeat(64),
      processStartTimeMs: 1_000,
    })).resolves.toBe(false);
    expect(await listSessionMarkers()).toEqual([
      expect.objectContaining({ pid, processStartTimeMs: 2_000 }),
    ]);
  });

  it('serializes conditional removal before a replacement marker write for the same PID', async () => {
    const {
      hashProcessCommand,
      listSessionMarkers,
      removeSessionMarkerIfOwned,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const pid = 34568;
    const oldProcessCommandHash = hashProcessCommand('old runner');
    const replacementProcessCommandHash = hashProcessCommand('replacement runner');
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: 'session-old',
      processCommandHash: oldProcessCommandHash,
    });

    const removal = removeSessionMarkerIfOwned({
      trackingKey: legacyPidSessionTrackingKey(pid),
      happySessionId: 'session-old',
      processCommandHash: oldProcessCommandHash,
    });
    const replacement = writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: 'session-replacement',
      processCommandHash: replacementProcessCommandHash,
    });
    await Promise.all([removal, replacement]);

    expect(await listSessionMarkers()).toEqual([
      expect.objectContaining({
        pid,
        happySessionId: 'session-replacement',
        processCommandHash: replacementProcessCommandHash,
      }),
    ]);
  });

  it('vetoes conditional removal when live custody changed before the mutation commits', async () => {
    const {
      hashProcessCommand,
      listSessionMarkers,
      removeSessionMarkerIfOwned,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const pid = 34569;
    const processCommandHash = hashProcessCommand('same resumed runner');
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(pid), pid,
      happySessionId: 'session-same',
      processCommandHash,
    });

    await expect(removeSessionMarkerIfOwned({
      trackingKey: legacyPidSessionTrackingKey(pid),
      happySessionId: 'session-same',
      processCommandHash,
      isStillOwned: () => false,
    })).resolves.toBe(false);

    expect(await listSessionMarkers()).toEqual([
      expect.objectContaining({
        pid,
        happySessionId: 'session-same',
        processCommandHash,
      }),
    ]);
  });

  it('writes valid JSON payload shape to disk', async () => {
    const { configuration } = await import('@/configuration');
    const { writeSessionMarker } = await import('./sessionRegistry');

    // 64 hex chars (sha256)
    const processCommandHash = 'a'.repeat(64);

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(54321), pid: 54321,
      happySessionId: 'sess-xyz',
      startedBy: 'daemon',
      cwd: '/tmp',
      processCommandHash,
      processStartTimeMs: 1_717_171_717_123,
      processCommand: 'node dist/index.mjs --started-by daemon',
    });

    const filePath = join(configuration.happyHomeDir, 'tmp', 'daemon-sessions', 'pid-54321.json');
    const raw = readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    expect(parsed.pid).toBe(54321);
    expect(parsed.happySessionId).toBe('sess-xyz');
    expect(parsed.happyHomeDir).toBe(configuration.happyHomeDir);
    expect(parsed.startedBy).toBe('daemon');
    expect(parsed.processCommandHash).toBe(processCommandHash);
    expect(parsed.processStartTimeMs).toBe(1_717_171_717_123);
    expect(parsed.processCommand).toBe('node dist/index.mjs --started-by daemon');
    expect(typeof parsed.createdAt).toBe('number');
    expect(typeof parsed.updatedAt).toBe('number');
  });

  it('persists native V1 respawn targets in the predecessor-readable marker shape', async () => {
    const { configuration } = await import('@/configuration');
    const {
      buildSessionRunnerRespawnDescriptorV1FromSpawnOptions,
    } = await import('./processSupervision/sessionRunnerRespawnDescriptor');
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');
    const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    });

    expect(respawn).not.toBeNull();
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(54323), pid: 54323,
      happySessionId: 'sess-native-v1-marker',
      startedBy: 'daemon',
      cwd: '/tmp/repo',
      respawn: respawn!,
    });

    const filePath = join(configuration.happyHomeDir, 'tmp', 'daemon-sessions', 'pid-54323.json');
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as {
      respawn?: { version?: number; backendTarget?: unknown };
    };
    expect(raw.respawn).toMatchObject({
      version: 1,
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    });
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        respawn: expect.objectContaining({
          version: 1,
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        }),
      }),
    ]);
  });

  it('persists Oh My Pi restart identity structurally and imports it for respawn', async () => {
    const { configuration } = await import('@/configuration');
    const {
      buildSessionRunnerRespawnDescriptorV1FromSpawnOptions,
    } = await import('./processSupervision/sessionRunnerRespawnDescriptor');
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');
    const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'ohMyPi', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'ohMyPi',
        agent: {
          backendMode: 'acp',
        },
      },
    });

    expect(respawn).not.toBeNull();
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(54325), pid: 54325,
      happySessionId: 'sess-ohmypi-v1-marker',
      startedBy: 'daemon',
      cwd: '/tmp/repo',
      respawn: respawn!,
    });

    const filePath = join(configuration.happyHomeDir, 'tmp', 'daemon-sessions', 'pid-54325.json');
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as { respawn?: unknown };
    expect(raw.respawn).toMatchObject({
      version: 1,
      agentIdentity: {
        pluginId: 'happier.agent.ohmypi',
        localId: 'ohmypi',
      },
      runtimeDescriptorV1: {
        v: 1,
        agentIdentity: {
          pluginId: 'happier.agent.ohmypi',
          localId: 'ohmypi',
        },
        agent: {
          backendMode: 'acp',
        },
      },
    });
    expect(raw.respawn).not.toHaveProperty('backendTarget');
    expect(raw.respawn).not.toHaveProperty('backendTargetV2');
    expect(JSON.stringify(raw.respawn)).not.toContain('ohMyPi');
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        respawn: expect.objectContaining({
          version: 1,
          agentTarget: {
            kind: 'agent',
            identity: { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' },
          },
          runtimeDescriptorV1: expect.objectContaining({
            agentId: 'ohMyPi',
          }),
        }),
      }),
    ]);
  });

  it('persists and reads the exact configured Agent definition in its marker', async () => {
    const { configuration } = await import('@/configuration');
    const {
      buildSessionRunnerRespawnDescriptorV1FromSpawnOptions,
      SessionRunnerRespawnDescriptorV1Schema,
    } = await import('./processSupervision/sessionRunnerRespawnDescriptor');
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');
    const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: {
        kind: 'backend',
        backendId: 'customAcpRuntimeCarrier',
        configuredBackendId: 'kiro',
        sourceKind: 'configured',
      },
    });

    expect(respawn).not.toBeNull();
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(54324), pid: 54324,
      happySessionId: 'sess-configured-v1-marker',
      startedBy: 'daemon',
      cwd: '/tmp/repo',
      respawn: respawn!,
    });

    const expectedRespawn = {
      version: 1,
      agentTarget: {
        kind: 'agent',
        identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
        definitionId: 'kiro',
      },
    };
    const filePath = join(configuration.happyHomeDir, 'tmp', 'daemon-sessions', 'pid-54324.json');
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as { respawn?: unknown };
    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse(raw.respawn).success).toBe(true);
    expect(raw.respawn).toMatchObject(expectedRespawn);
    expect(raw.respawn).not.toHaveProperty('agentIdentity');
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        respawn: expect.objectContaining(expectedRespawn),
      }),
    ]);
  });

   it('allows concurrent marker refreshes for the same pid', async () => {
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');

    await expect(
      Promise.all([
        writeSessionMarker({
          trackingKey: legacyPidSessionTrackingKey(12346), pid: 12346,
          happySessionId: 'sess-concurrent-a',
          startedBy: 'daemon',
          cwd: '/tmp',
        }),
        writeSessionMarker({
          trackingKey: legacyPidSessionTrackingKey(12346), pid: 12346,
          happySessionId: 'sess-concurrent-b',
          startedBy: 'daemon',
          cwd: '/tmp',
        }),
      ]),
    ).resolves.toHaveLength(2);

    const markers = await listSessionMarkers();
    expect(markers).toHaveLength(1);
    expect(markers[0]).toEqual(
      expect.objectContaining({
        pid: 12346,
        startedBy: 'daemon',
      }),
    );
  });

  it('supports opencode flavor markers', async () => {
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(777), pid: 777,
      happySessionId: 'sess-opencode',
      startedBy: 'terminal',
      flavor: 'opencode',
      cwd: '/tmp',
    });

    const markers = await listSessionMarkers();
    expect(markers).toHaveLength(1);
    expect(markers[0].pid).toBe(777);
    expect(markers[0].flavor).toBe('opencode');
  });

  it('marks and clears connected-service restart intent on an existing marker', async () => {
    const {
      clearSessionMarkerConnectedServiceRestartIntent,
      listSessionMarkers,
      markSessionMarkerConnectedServiceRestartIntent,
      writeSessionMarker,
    } = await import('./sessionRegistry');

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(778), pid: 778,
      happySessionId: 'sess-restart-intent',
      startedBy: 'daemon',
      cwd: '/tmp',
    });

    await expect(markSessionMarkerConnectedServiceRestartIntent({
      trackingKey: legacyPidSessionTrackingKey(778),
      requestedAtMs: 1234.9,
    })).resolves.toBe(true);

    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        pid: 778,
        connectedServiceRestartIntent: {
          v: 1,
          requestedAtMs: 1234,
        },
      }),
    ]);

    await clearSessionMarkerConnectedServiceRestartIntent(legacyPidSessionTrackingKey(778));
    await expect(listSessionMarkers()).resolves.toEqual([
      expect.not.objectContaining({
        connectedServiceRestartIntent: expect.anything(),
      }),
    ]);
  });

   it('can preserve a connected-service restart intent across routine marker refreshes', async () => {
    const {
      listSessionMarkers,
      markSessionMarkerConnectedServiceRestartIntent,
      writeSessionMarker,
    } = await import('./sessionRegistry');

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(780), pid: 780,
      happySessionId: 'sess-preserve-restart-intent',
      startedBy: 'daemon',
      cwd: '/tmp',
    });
    await expect(markSessionMarkerConnectedServiceRestartIntent({
      trackingKey: legacyPidSessionTrackingKey(780),
      requestedAtMs: 55_000,
    })).resolves.toBe(true);

    await writeSessionMarker(
      {
        trackingKey: legacyPidSessionTrackingKey(780), pid: 780,
        happySessionId: 'sess-preserve-restart-intent',
        startedBy: 'daemon',
        cwd: '/tmp',
        metadata: { codexSessionId: 'codex-thread' },
      },
      { preserveConnectedServiceRestartIntent: true },
    );

    await expect(listSessionMarkers()).resolves.toEqual([
      expect.objectContaining({
        pid: 780,
        metadata: { codexSessionId: 'codex-thread' },
        connectedServiceRestartIntent: {
          v: 1,
          requestedAtMs: 55_000,
        },
      }),
    ]);
  });

  it('preserves a connected-service restart intent when mark races with a routine marker refresh', async () => {
    const refreshWriteBlock = createDeferred<void>();
    let refreshWriteBlocked = false;
    vi.doMock('node:fs/promises', async () => {
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      return {
        ...actual,
        writeFile: vi.fn(async (...args: Parameters<typeof actual.writeFile>) => {
          const data = args[1];
          if (
            !refreshWriteBlocked
            && typeof data === 'string'
            && data.includes('"refreshMarkerRace": true')
          ) {
            refreshWriteBlocked = true;
            await refreshWriteBlock.promise;
          }
          return await actual.writeFile(...args);
        }),
      };
    });

    try {
      const {
        listSessionMarkers,
        markSessionMarkerConnectedServiceRestartIntent,
        writeSessionMarker,
      } = await import('./sessionRegistry');

      await writeSessionMarker({
        trackingKey: legacyPidSessionTrackingKey(782), pid: 782,
        happySessionId: 'sess-mark-refresh-race',
        startedBy: 'daemon',
        cwd: '/tmp',
      });

      const refreshPromise = writeSessionMarker(
        {
          trackingKey: legacyPidSessionTrackingKey(782), pid: 782,
          happySessionId: 'sess-mark-refresh-race',
          startedBy: 'daemon',
          cwd: '/tmp',
          metadata: { refreshMarkerRace: true },
        },
        { preserveConnectedServiceRestartIntent: true },
      );
      await waitUntil(() => refreshWriteBlocked);

      const markPromise = markSessionMarkerConnectedServiceRestartIntent({
        trackingKey: legacyPidSessionTrackingKey(782),
        requestedAtMs: 78_200,
      });
      await Promise.race([
        markPromise,
        new Promise((resolve) => setTimeout(resolve, 100)),
      ]);

      refreshWriteBlock.resolve();
      await Promise.all([refreshPromise, markPromise]);

      await expect(listSessionMarkers()).resolves.toEqual([
        expect.objectContaining({
          pid: 782,
          metadata: { refreshMarkerRace: true },
          connectedServiceRestartIntent: {
            v: 1,
            requestedAtMs: 78_200,
          },
        }),
      ]);
    } finally {
      refreshWriteBlock.resolve();
      vi.resetModules();
    }
  });

  it('does not resurrect a connected-service restart intent when clear races with a routine marker refresh', async () => {
    const refreshWriteBlock = createDeferred<void>();
    let refreshWriteBlocked = false;
    vi.doMock('node:fs/promises', async () => {
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      return {
        ...actual,
        writeFile: vi.fn(async (...args: Parameters<typeof actual.writeFile>) => {
          const data = args[1];
          if (
            !refreshWriteBlocked
            && typeof data === 'string'
            && data.includes('"refreshMarkerRace": true')
          ) {
            refreshWriteBlocked = true;
            await refreshWriteBlock.promise;
          }
          return await actual.writeFile(...args);
        }),
      };
    });

    try {
      const {
        clearSessionMarkerConnectedServiceRestartIntent,
        listSessionMarkers,
        writeSessionMarker,
      } = await import('./sessionRegistry');

      await writeSessionMarker({
        trackingKey: legacyPidSessionTrackingKey(783), pid: 783,
        happySessionId: 'sess-clear-refresh-race',
        startedBy: 'daemon',
        cwd: '/tmp',
        connectedServiceRestartIntent: {
          v: 1,
          requestedAtMs: 78_300,
        },
      });

      const refreshPromise = writeSessionMarker(
        {
          trackingKey: legacyPidSessionTrackingKey(783), pid: 783,
          happySessionId: 'sess-clear-refresh-race',
          startedBy: 'daemon',
          cwd: '/tmp',
          metadata: { refreshMarkerRace: true },
        },
        { preserveConnectedServiceRestartIntent: true },
      );
      await waitUntil(() => refreshWriteBlocked);

      const clearPromise = clearSessionMarkerConnectedServiceRestartIntent(legacyPidSessionTrackingKey(783));
      await Promise.race([
        clearPromise,
        new Promise((resolve) => setTimeout(resolve, 100)),
      ]);

      refreshWriteBlock.resolve();
      await Promise.all([refreshPromise, clearPromise]);

      const markers = await listSessionMarkers();
      expect(markers).toEqual([
        expect.objectContaining({
          pid: 783,
          metadata: { refreshMarkerRace: true },
        }),
      ]);
      expect(markers[0]).not.toHaveProperty('connectedServiceRestartIntent');
    } finally {
      refreshWriteBlock.resolve();
      vi.resetModules();
    }
  });

  it('does not create a connected-service restart intent marker when no session marker exists', async () => {
    const { listSessionMarkers, markSessionMarkerConnectedServiceRestartIntent } = await import('./sessionRegistry');

    await expect(markSessionMarkerConnectedServiceRestartIntent({
      trackingKey: legacyPidSessionTrackingKey(779),
      requestedAtMs: 1234,
    })).resolves.toBe(false);
    await expect(listSessionMarkers()).resolves.toEqual([]);
  });

  it('promotes the Session marker in place onto its runner pid, keeping Session facts and dropping wrapper restart intent', async () => {
    const {
      hashProcessCommand,
      listSessionMarkers,
      markSessionMarkerConnectedServiceRestartIntent,
      promoteSessionMarkerPid,
      writeSessionMarker,
    } = await import('./sessionRegistry');
    const respawn = {
      version: 1 as const,
      directory: '/wrapper',
      spawnNonce: 'nonce-promote-existing-target',
    };

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(780), pid: 780,
      happySessionId: 'PID-780',
      startedBy: 'daemon',
      cwd: '/wrapper',
      processCommandHash: 'a'.repeat(64),
      processStartTimeMs: 1_000,
      processCommand: 'wrapper command',
      metadata: { owner: 'wrapper' },
      respawn,
      activeTurnId: 'turn-from-wrapper',
      agentSessionStartupInstructionsMarkerV1: {
        v: 1,
        id: 'happier.global_voice_agent',
        revision: 7,
      },
    });
    await markSessionMarkerConnectedServiceRestartIntent({
      trackingKey: legacyPidSessionTrackingKey(780),
      requestedAtMs: 5678,
    });

    await expect(promoteSessionMarkerPid({ trackingKey: legacyPidSessionTrackingKey(780), fromPid: 780, toPid: 781 }, {
      readProcessIdentityByPidFn: async () => ({ pid: 781, processStartTimeMs: 2_000, command: 'runner command' }),
    })).resolves.toEqual({
      sourceMarkerOwnership: {
        happySessionId: 'PID-780',
        processCommandHash: 'a'.repeat(64),
        processStartTimeMs: 1_000,
      },
      targetMarkerOwnership: {
        happySessionId: 'PID-780',
        processCommandHash: hashProcessCommand('runner command'),
        processStartTimeMs: 2_000,
      },
      targetProcessCommand: 'runner command',
    });

    // One marker per Session: the promotion rewrites its hosting process fields under the same key.
    const markers = await listSessionMarkers();
    expect(markers).toHaveLength(1);
    const runnerMarker = markers[0];
    expect(runnerMarker).toEqual(expect.objectContaining({
      trackingKey: legacyPidSessionTrackingKey(780),
      pid: 781,
      happySessionId: 'PID-780',
      cwd: '/wrapper',
      processCommandHash: hashProcessCommand('runner command'),
      processCommand: 'runner command',
      processStartTimeMs: 2_000,
      metadata: { owner: 'wrapper' },
      activeTurnId: 'turn-from-wrapper',
      agentSessionStartupInstructionsMarkerV1: {
        v: 1,
        id: 'happier.global_voice_agent',
        revision: 7,
      },
    }));
    expect(runnerMarker).not.toHaveProperty('connectedServiceRestartIntent');
  });

  it('promotes a canonical resume wrapper marker in place onto its runner pid', async () => {
    const {
      hashProcessCommand,
      listSessionMarkers,
      promoteSessionMarkerPid,
      writeSessionMarker,
    } = await import('./sessionRegistry');

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(792), pid: 792,
      happySessionId: 'sess-resume-promotion',
      startedBy: 'daemon',
      cwd: '/wrapper',
      processCommandHash: 'a'.repeat(64),
      processCommand: 'wrapper command',
      metadata: { owner: 'wrapper' },
      respawn: {
        version: 1,
        directory: '/wrapper',
        spawnNonce: 'nonce-resume-promotion',
      },
      activeTurnId: 'turn-from-resume-wrapper',
      connectedServiceRestartIntent: {
        v: 1,
        requestedAtMs: 7890,
      },
    });

    await expect(promoteSessionMarkerPid({ trackingKey: legacyPidSessionTrackingKey(792), fromPid: 792, toPid: 793 }, {
      readProcessIdentityByPidFn: async () => ({ pid: 793, processStartTimeMs: 3_000, command: 'runner command' }),
    })).resolves.toEqual({
      sourceMarkerOwnership: {
        happySessionId: 'sess-resume-promotion',
        processCommandHash: 'a'.repeat(64),
      },
      targetMarkerOwnership: {
        happySessionId: 'sess-resume-promotion',
        processCommandHash: hashProcessCommand('runner command'),
        processStartTimeMs: 3_000,
      },
      targetProcessCommand: 'runner command',
    });

    const markers = await listSessionMarkers();
    expect(markers).toHaveLength(1);
    const runnerMarker = markers[0];
    expect(runnerMarker).toEqual(expect.objectContaining({
      trackingKey: legacyPidSessionTrackingKey(792),
      pid: 793,
      happySessionId: 'sess-resume-promotion',
      cwd: '/wrapper',
      processCommandHash: hashProcessCommand('runner command'),
      processCommand: 'runner command',
      metadata: { owner: 'wrapper' },
      activeTurnId: 'turn-from-resume-wrapper',
      respawn: expect.objectContaining({
        spawnNonce: 'nonce-resume-promotion',
      }),
    }));
    expect(runnerMarker).not.toHaveProperty('connectedServiceRestartIntent');
  });

  it.each([
    {
      sourceIdentity: 'placeholder',
      wrapperPid: 794,
      runnerPid: 795,
      sourceSessionId: 'PID-794',
    },
    {
      sourceIdentity: 'canonical',
      wrapperPid: 796,
      runnerPid: 797,
      sourceSessionId: 'sess-composed-promotion',
    },
  ])(
    'keeps the one $sourceIdentity Session marker and moves it to the canonical runner when live custody transfers',
    async ({ wrapperPid, runnerPid, sourceSessionId }) => {
      const {
        listSessionMarkers,
        removeSessionMarkerIfOwned,
        writeSessionMarker,
      } = await import('./sessionRegistry');
      const { createOnChildExited } = await import('./sessions/onChildExited');
      const canonicalSessionId = 'sess-composed-promotion';
      const wrapperProcessCommandHash = 'a'.repeat(64);
      const runnerProcessCommandHash = 'b'.repeat(64);
      const spawnNonce = `nonce-composed-promotion-${wrapperPid}`;

      await writeSessionMarker({
        trackingKey: legacyPidSessionTrackingKey(wrapperPid), pid: wrapperPid,
        happySessionId: sourceSessionId,
        startedBy: 'daemon',
        cwd: '/wrapper',
        processCommandHash: wrapperProcessCommandHash,
        processCommand: 'wrapper command',
        metadata: { owner: 'wrapper' },
        respawn: {
          version: 1,
          directory: '/wrapper',
          spawnNonce,
        },
      });

      const tracked = {
        trackingKey: legacyPidSessionTrackingKey(wrapperPid),
        pid: wrapperPid,
        startedBy: 'daemon',
        happySessionId: canonicalSessionId,
        processCommandHash: runnerProcessCommandHash,
        sessionRunnerPid: runnerPid,
      };
      const trackedSessionsByKey = new Map([[tracked.trackingKey, tracked]]);
      const removeSessionMarkerIfOwnedFn = vi.fn(removeSessionMarkerIfOwned);
      const originalKill = process.kill.bind(process);
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: NodeJS.Signals | number) => {
        if (pid === runnerPid && signal === 0) return true;
        return originalKill(pid, signal);
      }) as typeof process.kill);

      try {
        const onChildExited = createOnChildExited({
          trackedSessionsByKey,
          spawnResourceCleanupByKey: new Map(),
          sessionAttachCleanupByKey: new Map(),
          getApiMachineForSessions: () => null,
          removeSessionMarkerIfOwnedFn,
        });

        await onChildExited(wrapperPid, {
          reason: 'process-exited',
          code: 0,
          signal: null,
        });

        // Custody moved under the Session's own key; its marker is promoted, never removed.
        expect(trackedSessionsByKey.get(tracked.trackingKey)).toEqual(expect.objectContaining({
          pid: runnerPid,
          happySessionId: canonicalSessionId,
        }));
        expect(removeSessionMarkerIfOwnedFn).not.toHaveBeenCalled();
        expect(await listSessionMarkers()).toEqual([
          expect.objectContaining({
            trackingKey: tracked.trackingKey,
            pid: runnerPid,
            happySessionId: sourceSessionId,
            metadata: { owner: 'wrapper' },
            respawn: expect.objectContaining({ spawnNonce }),
          }),
        ]);
      } finally {
        killSpy.mockRestore();
      }
    },
    // First use cold-imports the daemon exit owner (~25s on a loaded test host).
    60_000,
  );

  it('refuses to promote a Session marker that another process hosts, leaving it unchanged', async () => {
    const {
      listSessionMarkers,
      promoteSessionMarkerPid,
      writeSessionMarker,
    } = await import('./sessionRegistry');

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(784), pid: 784,
      happySessionId: 'PID-784',
      startedBy: 'daemon',
      cwd: '/wrapper',
      processCommandHash: 'a'.repeat(64),
      processCommand: 'wrapper command',
      metadata: { owner: 'wrapper' },
      respawn: {
        version: 1,
        directory: '/wrapper',
        spawnNonce: 'nonce-wrapper',
      },
      activeTurnId: 'turn-wrapper',
    });
    const before = await listSessionMarkers();

    await expect(promoteSessionMarkerPid({ trackingKey: legacyPidSessionTrackingKey(784), fromPid: 783, toPid: 785 })).resolves.toBeNull();
    await expect(listSessionMarkers()).resolves.toEqual(before);
  });

  it('preserves an observed start witness when promoting to a runner with no command', async () => {
    const { writeSessionMarker, promoteSessionMarkerPid, readSessionMarker } = await import('./sessionRegistry');
    await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(784), pid: 784, happySessionId: 'PID-784', startedBy: 'daemon' });
    await promoteSessionMarkerPid({ trackingKey: legacyPidSessionTrackingKey(784), fromPid: 784, toPid: 785 }, {
      readProcessIdentityByPidFn: async () => ({ pid: 785, processStartTimeMs: 123450, command: '' }),
    });
    const promoted = await readSessionMarker(legacyPidSessionTrackingKey(784));
    expect(promoted?.pid).toBe(785);
    expect(promoted?.processStartTimeMs).toBe(123450);
    expect(promoted?.processCommandHash).toBeUndefined();
  });

  it('retains the existing no-target marker promotion behavior', async () => {
    const {
      hashProcessCommand,
      listSessionMarkers,
      promoteSessionMarkerPid,
      writeSessionMarker,
    } = await import('./sessionRegistry');

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(786), pid: 786,
      happySessionId: 'PID-786',
      startedBy: 'daemon',
      cwd: '/wrapper',
      processCommandHash: 'a'.repeat(64),
      processCommand: 'wrapper command',
      metadata: { owner: 'wrapper' },
      respawn: {
        version: 1,
        directory: '/wrapper',
        spawnNonce: 'nonce-no-target',
      },
      activeTurnId: 'turn-wrapper',
      connectedServiceRestartIntent: {
        v: 1,
        requestedAtMs: 6789,
      },
    });

    await expect(promoteSessionMarkerPid({ trackingKey: legacyPidSessionTrackingKey(786), fromPid: 786, toPid: 787 }, {
      readProcessIdentityByPidFn: async () => ({
        pid: 787,
        processStartTimeMs: 1_717_171_717_000,
        command: 'runner command',
      }),
    })).resolves.toEqual({
      sourceMarkerOwnership: {
        happySessionId: 'PID-786',
        processCommandHash: 'a'.repeat(64),
      },
      targetMarkerOwnership: {
        happySessionId: 'PID-786',
        processCommandHash: hashProcessCommand('runner command'),
        processStartTimeMs: 1_717_171_717_000,
      },
      targetProcessCommand: 'runner command',
    });
    const promoted = (await listSessionMarkers()).find((marker) => marker.pid === 787);
    expect(promoted).toEqual(expect.objectContaining({
      happySessionId: 'PID-786',
      cwd: '/wrapper',
      processCommand: 'runner command',
      processCommandHash: hashProcessCommand('runner command'),
      processStartTimeMs: 1_717_171_717_000,
      metadata: { owner: 'wrapper' },
      activeTurnId: 'turn-wrapper',
      respawn: expect.objectContaining({
        spawnNonce: 'nonce-no-target',
      }),
    }));
    expect(promoted).not.toHaveProperty('connectedServiceRestartIntent');
  });

  it('writes markers into a channel-scoped tmp dir for the dev public ring', async () => {
    process.env.HAPPIER_RELEASE_RING = 'dev';
    vi.resetModules();

    const { configuration } = await import('@/configuration');
    const { writeSessionMarker } = await import('./sessionRegistry');

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(9001), pid: 9001,
      happySessionId: 'sess-dev',
      startedBy: 'terminal',
      cwd: '/tmp',
    });

    const markerPath = join(configuration.happyHomeDir, 'tmp', 'daemon-sessions.dev', 'pid-9001.json');
    expect(existsSync(markerPath)).toBe(true);
  });

  it('reads and removes legacy preview session markers', async () => {
    process.env.HAPPIER_RELEASE_RING = 'dev';
    vi.resetModules();

    const { configuration } = await import('@/configuration');
    const { listSessionMarkers, removeSessionMarker } = await import('./sessionRegistry');

    const legacyPreviewDir = join(configuration.happyHomeDir, 'tmp', 'daemon-sessions.preview');
    mkdirSync(legacyPreviewDir, { recursive: true });
    writeFileSync(
      join(legacyPreviewDir, 'pid-404.json'),
      JSON.stringify(
        {
          pid: 404,
          happySessionId: 'sess-404',
          happyHomeDir: configuration.happyHomeDir,
          createdAt: 1,
          updatedAt: 2,
          startedBy: 'daemon',
        },
        null,
        2,
      ),
      'utf-8',
    );

    const markers = await listSessionMarkers();
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      pid: 404,
      happySessionId: 'sess-404',
    });

    await removeSessionMarker(legacyPidSessionTrackingKey(404));
    expect(existsSync(join(legacyPreviewDir, 'pid-404.json'))).toBe(false);
  });

  it('tolerates older respawn markers with experimentalCodexResume', async () => {
    const { configuration } = await import('@/configuration');
    const { listSessionMarkers } = await import('./sessionRegistry');

    const dir = join(configuration.happyHomeDir, 'tmp', 'daemon-sessions');
    mkdirSync(dir, { recursive: true });

    writeFileSync(
      join(dir, 'pid-333.json'),
      JSON.stringify(
        {
          pid: 333,
          happySessionId: 'sess-333',
          happyHomeDir: configuration.happyHomeDir,
          createdAt: 1,
          updatedAt: 2,
          respawn: {
            version: 1,
            directory: '/tmp',
            experimentalCodexResume: true,
          },
        },
        null,
        2,
      ),
      'utf-8',
    );

    const markers = await listSessionMarkers();
    expect(markers).toHaveLength(1);
    expect(markers[0].pid).toBe(333);
    expect(markers[0].respawn).toMatchObject({
      version: 1,
      directory: '/tmp',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
    });
    expect(markers[0].respawn).not.toHaveProperty('codexBackendMode');
    expect(markers[0].respawn).not.toHaveProperty('experimentalCodexResume');
  });


  it('never mirrors replay seed text into the on-disk session marker', async () => {
    const { configuration } = await import('@/configuration');
    const { listSessionMarkers, writeSessionMarker } = await import('./sessionRegistry');
    const seedText = `REPLAY-SEED-${'x'.repeat(4096)}`;

    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(12399), pid: 12399,
      happySessionId: 'sess-replay-seeded',
      startedBy: 'daemon',
      cwd: '/tmp/project',
      metadata: {
        hostPid: 12399,
        flavor: 'cursor',
        replaySeedV1: {
          v: 1,
          seedText,
          sourceSessionId: 'source-session',
          sourceCutoffSeqInclusive: 12,
          createdAtMs: 1,
        },
      },
    });

    const markers = await listSessionMarkers();
    expect(markers).toHaveLength(1);
    // The seed is the user's prior conversation in cleartext. The Session row is
    // e2ee, so mirroring it into a temp file would publish what the Session hides.
    expect(markers[0].metadata.replaySeedV1.seedText).toBe('');
    // Blanked exactly the way the Session-metadata owner retires a seed: the
    // identity fields, and every other mirrored field, survive.
    expect(markers[0].metadata.replaySeedV1).toMatchObject({
      v: 1,
      sourceSessionId: 'source-session',
      sourceCutoffSeqInclusive: 12,
    });
    expect(markers[0].metadata.flavor).toBe('cursor');

    const raw = readFileSync(
      join(configuration.happyHomeDir, 'tmp', 'daemon-sessions', 'pid-12399.json'),
      'utf-8',
    );
    expect(raw).not.toContain(seedText);
  });

  it('blanks a replay seed that an older marker already mirrored to disk', async () => {
    const { configuration } = await import('@/configuration');
    const { listSessionMarkers, updateSessionMarkerActiveTurn } = await import('./sessionRegistry');
    const seedText = `REPLAY-SEED-${'y'.repeat(4096)}`;
    const dir = join(configuration.happyHomeDir, 'tmp', 'daemon-sessions');
    const filePath = join(dir, 'pid-12400.json');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      filePath,
      JSON.stringify({
        pid: 12400,
        happySessionId: 'sess-stale-seed',
        happyHomeDir: configuration.happyHomeDir,
        createdAt: 1,
        updatedAt: 1,
        startedBy: 'daemon',
        metadata: {
          hostPid: 12400,
          replaySeedV1: {
            v: 1,
            seedText,
            sourceSessionId: 'source-session',
            sourceCutoffSeqInclusive: 12,
            createdAtMs: 1,
          },
        },
      }),
      'utf-8',
    );

    await updateSessionMarkerActiveTurn({
      trackingKey: legacyPidSessionTrackingKey(12400),
      sessionId: 'sess-stale-seed',
      activeTurnId: 'turn-1',
    });

    const markers = await listSessionMarkers();
    expect(markers).toHaveLength(1);
    expect(markers[0].activeTurnId).toBe('turn-1');
    expect(markers[0].metadata.replaySeedV1.seedText).toBe('');
    expect(readFileSync(filePath, 'utf-8')).not.toContain(seedText);
  });

});
