import { expectTeamAsk, startWithTeamAsk } from '@/session/creation/teamAsk.testkit';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { decodeExternalActionHttpBodyV1 } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { AiLaunchProfileV1Schema } from '@happier-dev/protocol/profiles/read';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { readSessionWorkspaceWritesPolicyV1, resolveRolesSnapshotV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { projectRequesterRolesV1, readRequesterRoleSourcesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, readSessionMessageCollectV1, SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { PendingRequestedActionV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { readSessionWorkCapacityV1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import { resolveSessionBirthSettingsV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { MACHINE_ACCESS_LOSS_SERVER_ORIGIN } from '@happier-dev/protocol/socketRpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { keepSessionStartLimits } from '@/api/session/keepSessionStartLimits';
import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions, type SessionRunnerRespawnDescriptorV1 } from '@/daemon/processSupervision/sessionRunnerRespawnDescriptor';
import { omitLaunchScopedSpawnOptions } from '@/daemon/spawn/omitLaunchScopedSpawnOptions';
import { readScopedSessionRequester, type ScopedSessionRequester } from '@/daemon/spawn/scopedSessionLaunch';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { projectSpawnValidationFailure, SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { createReplayMessagesPage } from '@/session/replay/replayMessagesFixture.testkit';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

describe('reopening a stopped Session of another person', () => {
  const sessionId = 'guest-session';
  const typedPresetValue = 'typed-into-the-preset';
  const previousHome = process.env.HAPPIER_HOME_DIR;
  let home: Server;
  let homeDir: string;
  let answer: () => Readonly<{ status: number; body: unknown }>;
  /** The newest message of the Agent, which only the Session's own signed read gets. */
  let agentAnsweredAt: number | undefined;
  let refuseAgentTranscript: boolean;
  /** What waits in the Session, which only its own signed read gets as well. */
  let pending: readonly unknown[];
  let reportAnswer: Readonly<{ status: number; body: unknown }>;
  let asked: string[];
  let started: SpawnSessionOptions[];
  /** What this Machine told the Home about a start that failed. */
  let reported: unknown[];
  let reportedDetails: unknown[];
  /** The Sessions whose waiting start this Machine gave back to the Home as its own answer. */
  let refusedStarts: string[];
  let refusedRequests: unknown[];

  beforeEach(async () => {
    asked = [];
    reportAnswer = { status: 200, body: { ok: true, didFail: true } };
    started = [];
    reported = [];
    reportedDetails = [];
    refusedStarts = [];
    refusedRequests = [];
    agentAnsweredAt = undefined;
    refuseAgentTranscript = false;
    pending = [];
    homeDir = await mkdtemp(join(tmpdir(), 'happier-scoped-reopen-'));
    process.env.HAPPIER_HOME_DIR = homeDir;
    home = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', chunk => chunks.push(chunk));
      request.on('end', () => {
        const { pathname, searchParams } = new URL(request.url ?? '', 'http://home.test');
        asked.push(pathname);
        if (pathname === `/v2/sessions/${sessionId}/pending/activation/fail`) {
          reported.push(decodeExternalActionHttpBodyV1(JSON.parse(Buffer.concat(chunks).toString('utf8')))?.body);
          const failureDetails = searchParams.get('failureDetails');
          if (failureDetails) reportedDetails.push(JSON.parse(failureDetails));
          response.writeHead(reportAnswer.status, { 'content-type': 'application/json' });
          response.end(JSON.stringify(reportAnswer.body));
          return;
        }
        // The Home shows this Session only beside the start it signed.
        const signed = chunks.length > 0 && decodeExternalActionHttpBodyV1(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        if (signed && refuseAgentTranscript && pathname === `/v1/sessions/${sessionId}/messages`) {
          response.writeHead(403, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ v: 1, error: 'credential_scope_denied', authorizationRefusal: 'principal' }));
          return;
        }
        const messages = signed && agentAnsweredAt !== undefined && pathname === `/v1/sessions/${sessionId}/messages`;
        const { status, body } = signed && pathname === `/v2/sessions/${sessionId}/pending` ? { status: 200, body: { pending } } : messages ? { status: 200, body: createReplayMessagesPage({ hasMore: true, messages: [{ seq: agentAnsweredAt, localId: null,
          sidechainId: null, messageRole: 'agent', createdAt: 1, updatedAt: 1, content: { t: 'encrypted', c: 'sealed' } }] }) } : signed ? answer() : { status: 404, body: { error: 'Session not found' } };
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      });
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    vi.resetModules();
  });

  afterEach(async () => {
    await new Promise(resolve => home.close(resolve));
    if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR; else process.env.HAPPIER_HOME_DIR = previousHome;
    await rm(homeDir, { recursive: true, force: true });
  });

  type BirthWorkSettings = Pick<SpawnSessionOptions, 'sessionMessageCollect' | 'tellLeadWhenQuietAfterMs'>;

  /** Two runners of the Session ended: one is settled, the other left its marker behind. A third may still be there. */
  async function stopGuestSession({ exiting = false, place = {}, movedAtSeq, copies = false, role, startValues, sealsSignIn = false, admittedMachineRole, birthSettings }: { admittedMachineRole?: 'use' | 'manage'; exiting?: boolean; movedAtSeq?: number; copies?: boolean;
    birthSettings?: BirthWorkSettings | Pick<SpawnSessionOptions, 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived'>; role?: ScopedSessionRequester['role']; startValues?: ScopedSessionRequester['startValues']; sealsSignIn?: boolean; place?: Partial<SessionRunnerRespawnDescriptorV1> } = {}) {
    const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
    const { removeSessionMarker, writeSessionMarker } = await import('@/daemon/sessionRegistry');
    const { installationId } = await readOrCreateInstallationIdentity();
    const attribution = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId };
    const { readCurrentProcessIdentity } = await import('@/daemon/processIdentity');
    const start: NonNullable<ScopedSessionRequester['start']> = { v: 1, token: 'signed-start', binding: {
        actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        accountId: 'guest', custodianAccountId: 'owner', serverIdentityId: 'home', machineId: 'machine', installationId,
        ...(admittedMachineRole ? { admittedMachineRole } : {}),
        requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true, target: { kind: 'machine', machineId: 'machine' },
        ...(sealsSignIn ? { accountEncryptionMode: 'e2ee' as const, restrictedSessionSpawnCodec: true as const, restrictedSpawnBeforeActionSelection: [], sealsRequesterSignIn: true as const } : {}),
        ...(movedAtSeq === undefined ? {} : { accountEncryptionMode: 'e2ee' as const, restrictedSessionSpawnCodec: true as const, restrictedSpawnBeforeActionSelection: [], movesSession: { sessionId, fromMachineId: 'before', fromInstallationId: 'instance-before', atSeq: movedAtSeq } }) } };
    const birthOptions: SpawnSessionOptions = { directory: '/stored/folder', resume: 'stored-conversation',
      permissionMode: 'read-only', ...birthSettings, spawnActionContext: { externalActionExecutionAuthorization: start } };
    const requesterLimits = birthSettings ? readScopedSessionRequester({ token: 'machine-bearer', options: birthOptions })?.limits : undefined;
    if (birthSettings && !requesterLimits) throw new Error('The guest birth did not retain its requester limits');
    const respawn = birthSettings ? buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(omitLaunchScopedSpawnOptions(birthOptions))
      : { version: 1 as const, directory: '/stored/folder', permissionMode: 'read-only' as const, vendorResumeId: 'stored-conversation', ...place };
    if (!respawn) throw new Error('The guest birth did not produce a respawn descriptor');
    const present = exiting ? [(await readCurrentProcessIdentity())!] : [];
    for (const { pid, processStartTimeMs } of [...[12_351, 12_352].map(pid => ({ pid, processStartTimeMs: 1 })), ...present]) {
      await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(pid), pid, processStartTimeMs, happySessionId: sessionId,
        respawn,
        scopedSessionRequester: { homeServerIdentityId: 'home', attribution,
          limits: requesterLimits,
          sessionKeyDigest: 'c'.repeat(64),
          startValues: { ...(copies ? { recap: { copies: { sessionId: 'source', upToSeqInclusive: 40, sessionKeyDigest: 'd'.repeat(64) } } } : {}), launchProfile: AiLaunchProfileV1Schema.parse({ id: 'preset', name: 'Preset',
            environmentVariables: [{ name: 'NOTE', value: typedPresetValue }] }), ...startValues },
          ...(role ? { role } : {}),
          picks: { secretReferenceOverlay: { v: 1, bindings: { PROJECT_KEY: { ref: 'happier:shared-secret:v1:project-key', revision: 2 } } } },
          start } });
    }
    await removeSessionMarker(legacyPidSessionTrackingKey(12_351));
    expect(await readKeptText()).toContain(typedPresetValue);
    return attribution;
  }

  async function readKeptText(): Promise<string> {
    const files = (await readdir(homeDir, { recursive: true })).filter(name => /(?:daemon-sessions|daemon-scoped-sessions)[^/\\]*[/\\].+\.json$/u.test(name));
    return (await Promise.all(files.map(name => readFile(join(homeDir, name), 'utf8')))).join('\n');
  }

  async function machine(result: SpawnSessionResult = { type: 'success', sessionId },
    activity?: { settleMessageSends: (id: string) => Promise<boolean>; onSpawn: () => void },
    deviceLocalSecretStorage?: DeviceLocalSecretStorage) {
    const reopening = await import('./reopenScopedSession');
    const host = { token: 'machine-bearer', serverId: 'local-home', machineId: 'machine',
      serverHttpBaseUrl: `http://127.0.0.1:${(home.address() as AddressInfo).port}`,
      ...(activity ? { settleMessageSends: activity.settleMessageSends } : {}), deviceLocalSecretStorage,
      spawnSession: async (options: SpawnSessionOptions) => { started.push(options); activity?.onSpawn(); return result; },
      refuseStart: async (id: string, request?: { requestId: string; requestedAt: number }) => {
        refusedStarts.push(id);
        refusedRequests.push(request && { requestId: request.requestId, requestedAt: request.requestedAt });
      } };
    return { reconnect: () => reopening.reopenWaitingScopedSessions(host),
      ended: (startedFor?: Parameters<typeof reopening.reopenEndedScopedSession>[2]) => reopening.reopenEndedScopedSession(host, sessionId, startedFor),
      hint: (target: Parameters<typeof reopening.reopenScopedSessionAtHomeRequest>[1]['target']) =>
        reopening.reopenScopedSessionAtHomeRequest(host, { target, request: { requestId: 'waiting-message', requestedAt: 5 } }) };
  }

  const waitingRow = (localId: string, createdAt: number, { status = 'queued', requestedAction = { v: 1, kind: 'enqueue' } }: { status?: string; requestedAction?: unknown } = {}) =>
    ({ localId, createdAt, status, deliveryStatus: { status }, requestedAction });

  const detail = (session: Partial<Parameters<typeof createSessionRecordFixture>[0]>) => ({ status: 200, body: {
    session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadataLayoutVersion: 1, share: null,
      ownerMetadata: { t: 'plain', v: { v: 1 } }, ...session }),
    accessKey: { machineEnvelope: null }, restrictedRuntimeAdmission: { v: 1 } } });

  it('resumes a waiting message after the latest runner cannot write its stopped record', async () => {
    let diskFull = false;
    vi.doMock('node:fs/promises', async importOriginal => {
      const fs = await importOriginal<typeof import('node:fs/promises')>();
      return { ...fs, rename: async (from: string, to: string) => {
        if (diskFull && to.includes('daemon-scoped-sessions')) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        await fs.rename(from, to);
      } };
    });
    try {
      const { installationId } = await stopGuestSession();
      const { listSessionMarkers, removeSessionMarkerIfOwned, writeSessionMarker } = await import('../sessionRegistry');
      const [marker] = await listSessionMarkers();
      const { trackingKey, happySessionId, processStartTimeMs } = marker;
      await writeSessionMarker({ ...marker, respawn: { version: 1, directory: '/latest/folder', vendorResumeId: 'latest-conversation' } });
      answer = () => detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
        admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });

      diskFull = true;
      await removeSessionMarkerIfOwned({ trackingKey, happySessionId, processStartTimeMs });
      await (await machine()).ended();

      expect(started).toEqual([expect.objectContaining({ directory: '/latest/folder', resume: 'latest-conversation' })]);
    } finally {
      vi.doUnmock('node:fs/promises');
    }
  });

  it.each([true, false])('waits for the exact direct Plain send before using the kept start (direct delivered: %s)', async delivered => {
    const attribution = await stopGuestSession();
    const target = { homeId: attribution.serverId, accountId: attribution.accountId, sessionId,
      machineId: attribution.machineId, installationId: attribution.installationId };
    const { createSpawnRequestCoalescer } = await import('../spawn/spawnRequestCoalescer');
    const launches = createSpawnRequestCoalescer();
    const releaseDirect = Promise.withResolvers<void>();
    const observed = Promise.withResolvers<'waiting' | 'scoped start'>();
    const waiting = { status: 'waiting' as const, requestId: 'waiting-message', requestedAt: 5, admittedTarget: target };
    let consumed = false;
    answer = () => detail(consumed ? { active: true } : { pendingActivationAuthorization: waiting });
    const f = await machine(undefined, {
      settleMessageSends: id => {
        observed.resolve('waiting');
        return launches.settleMessageSends(id);
      },
      onSpawn: () => observed.resolve('scoped start'),
    });
    const direct = launches.runMessageSend(sessionId, async () => {
      await releaseDirect.promise;
      consumed = delivered;
    });
    const hint = f.hint(target);
    try {
      expect(await observed.promise).toBe('waiting');
    } finally {
      releaseDirect.resolve();
      await Promise.all([hint, direct]);
    }
    expect(started).toHaveLength(delivered ? 0 : 1);
    expect(reported).toEqual([]);
  });

  it("starts again without the home folder of the stopped Agent, where this Machine's programs aren't installed", async () => {
    const { readOrCreateDeviceLocalSecretStorage } = await import('../deviceLocalSecretStorage');
    const { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } = await import('../processSupervision/sessionRunnerRespawnDescriptor');
    const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(homeDir, 'device-local-secret-key.json') });
    const { installationId } = await stopGuestSession({ place: buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/stored/folder', environmentVariables: { HOME: '/guest/home', USERPROFILE: '/guest/home', XDG_DATA_HOME: '/guest/home' },
    }, { deviceLocalSecretStorage })! });
    answer = () => detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
      admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
    await (await machine(undefined, undefined, deviceLocalSecretStorage)).reconnect();
    expect(started.map(start => start.environmentVariables)).toEqual([{ XDG_DATA_HOME: '/guest/home' }]);
  });

  it('asks the Home for the role the person has now, whatever their first start was admitted with', async () => {
    const { installationId } = await stopGuestSession({ admittedMachineRole: 'manage' });
    const waiting = detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
      admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
    answer = () => waiting;
    await (await machine()).reconnect();
    const readRole = started[0]?.scopedSessionReopen?.readMachineRole;
    expect(await readRole?.()).toBeUndefined();
    for (const machineRole of ['manage', 'use'] as const) {
      answer = () => ({ ...waiting, body: { ...waiting.body, restrictedRuntimeAdmission: { v: 1, machineRole } } });
      expect(await readRole?.()).toBe(machineRole);
    }
  });

  // Somebody else's message may start it, and the person may have chosen a lower mode meanwhile. Their own message names theirs.
  it.each([['yolo', 'default'], ['safe-yolo', 'default'], ['default', 'default'], [undefined, 'default'], ['read-only', 'read-only'], ['plan', 'plan']] as const)(
    'kept %s, starts again in %s', async (permissionMode, startsIn) => {
      const { installationId } = await stopGuestSession({ place: { permissionMode } });
      answer = () => detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
        admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
      await (await machine()).reconnect();
      expect(started.map(options => options.permissionMode)).toEqual([startsIn]);
      // Whatever their own message or App then says is newer.
      expect(started[0]?.permissionModeUpdatedAt).toBe(0);
    });

  it("starts again in the mode of the person's Preset when the start named none, whoever's message starts it", async () => {
    const { projectSessionSpawnStartV1 } = await import('@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1');
    const { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } = await import('@/daemon/processSupervision/sessionRunnerRespawnDescriptor');
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const key = buildBackendTargetKeyV2(agentTarget);
    const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'preset', name: 'Only reads', createdAt: 1, updatedAt: 1,
      preferredAgentTargetKey: key, defaultPermissionModeByTargetKey: { [key]: 'read-only' } });
    const prepared = projectSessionSpawnStartV1({ creationKey: SessionCreationKeyV1Schema.parse('start'), executionTarget: { serverId: 'home', machineId: 'machine' },
      directory: { kind: 'path', path: '/stored/folder' }, agentTarget, profileId: 'preset' },
    { documents: { preset }, managed: {}, routingFor: candidate => candidate === key ? { target: agentTarget, key } : undefined });
    if (!prepared.ok) throw new Error('start refused');
    const kept = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({ directory: '/stored/folder', agentTarget,
      profileId: 'preset', permissionMode: prepared.input.permissionMode });
    const { installationId } = await stopGuestSession({ place: { permissionMode: undefined, ...kept } });
    answer = () => detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
      admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
    await (await machine()).reconnect();
    expect(started.map(options => options.permissionMode)).toEqual(['read-only']);
  });

  it('starts again no higher than the mode its person chose while it ran', async () => {
    const { installationId } = await stopGuestSession({ place: { permissionMode: 'yolo' }, exiting: true });
    const { keepScopedSessionPermissionMode, removeSessionMarker, listSessionMarkers } = await import('@/daemon/sessionRegistry');
    await keepScopedSessionPermissionMode(sessionId, 'read-only');
    for (const { trackingKey } of await listSessionMarkers()) await removeSessionMarker(trackingKey);
    answer = () => detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
      admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
    await (await machine()).reconnect();
    expect(started.map(options => options.permissionMode)).toEqual(['read-only']);
  });

  // With their sign-in the start already keeps the text of all their Roles, so it isn't stored a second time.
  it.each(['without their sign-in', 'with their sign-in'] as const)('starts it with the Role and notes its person started it with, %s', async sent => {
    const brought = projectRequesterRolesV1({ overrides: { status: 'ready', overrides: { 'own-guide': { roleId: 'own-guide', secondOpinion: 'encouraged' } } },
      inventory: { status: 'ready', diagnostics: [], entries: [{ roleId: 'own-guide', shared: false, viewOnly: false, migratedFromV0_2: false,
        role: RoleArtifactV1Schema.parse({ ...BUILT_IN_ROLES_V1.scout, name: 'Own Guide',
          instructions: [{ kind: 'inline', id: 'intro', scope: 'session', text: 'own-role-text' }] }) }] } });
    const sessionRoles = resolveRolesSnapshotV1({ roleSourceInventory: readRequesterRoleSourcesV1(brought),
      settingsOverrides: { 'own-guide': { roleId: 'own-guide', secondOpinion: 'encouraged' } } });
    const role = { roleId: 'own-guide', overrides: {}, notes: 'own notes' };
    const withSignIn = sent === 'with their sign-in';
    const { installationId } = await stopGuestSession({ role: { ...role, sessionRoles: withSignIn ? {} : sessionRoles },
      ...(withSignIn ? { startValues: { roles: brought } } : {}) });
    answer = () => detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
      admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
    await (await machine()).reconnect();
    expect(started).toHaveLength(1);
    expect(started[0]?.initialSessionRolesV1).toEqual({ ...role, sessionRoles });
    expect(JSON.stringify(started[0]?.initialSessionRolesV1)).toContain('own-role-text');
  });

  it.each([false, true])('reopens without a Role created after the start (carried sign-in: %s)', async withSignIn => {
    const roles = projectRequesterRolesV1({ overrides: { status: 'ready', overrides: {} },
      inventory: { status: 'ready', diagnostics: [], entries: [] } });
    const { installationId } = await stopGuestSession({ place: { permissionMode: 'default' },
      role: { roleId: 'made-later', overrides: {}, notes: '', sessionRoles: {} },
      ...(withSignIn ? { startValues: { roles } } : {}) });
    answer = () => detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
      admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
    await (await machine()).reconnect();
    expect(started).toHaveLength(1);
    const [launch] = started;
    expect(launch?.initialSessionRolesV1?.roleId).toBeUndefined();
    expect(readSessionWorkspaceWritesPolicyV1(buildCommittedLaunchMetadata({ options: launch! }))).toBeUndefined();
  });

  it.each([false, true])('keeps the admitted Approval Profile when a stopped guest Session wakes without a new client start (carried sign-in: %s)', async sealsSignIn => {
    const approvalProfile = { id: 'guest-approvals', name: 'Guest approvals',
      actions: { 'notifications.notify_me': { enabled: false } } };
    const { installationId } = await stopGuestSession({ startValues: { approvalProfile }, sealsSignIn });
    answer = () => detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
      admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
    await (await machine()).reconnect();
    expect(started).toHaveLength(1);
    expect(started[0]?.scopedSessionReopen?.requester.startValues?.approvalProfile).toEqual(approvalProfile);
  });

  it('starts it from what this Machine stored, whatever else the Home answers', async () => {
    // The start owner decides about a sandbox, so a Session that names one is never handed over as one of the Machine itself.
    const place = { managedTargetPlacement: { managedId: 'stored-sandbox', workspaceRoot: '/workspace' } };
    const { installationId } = await stopGuestSession({ place });
    answer = () => detail({ metadata: JSON.stringify({ v: 1, path: '/home/says', claudeSessionId: 'home-conversation', permissionMode: 'yolo' }),
      pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
        admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
    await (await machine()).reconnect();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ directory: '/stored/folder', ...place, permissionMode: 'read-only', resume: 'stored-conversation',
      secretReferenceOverlay: { bindings: { PROJECT_KEY: { revision: 2 } } },
      scopedSessionReopen: { sessionId, waitingMessageId: 'waiting-message', requester: { sessionKeyDigest: 'c'.repeat(64) } } });
    expect(JSON.stringify(started[0])).not.toMatch(/home\/says|home-conversation|yolo/u);
    // One request to the Home for each stopped Session.
    expect(asked).toEqual([`/v2/sessions/${sessionId}`]);
  });

  it.each([
    { label: 'an unresolved pool beside an unrelated shared model', appliedProfileId: undefined, shared: true },
    { label: 'the old member after the pool moved to another account', appliedProfileId: 'old-account', shared: false },
  ])('refuses to reopen an ordinary guest Session with $label', async ({ appliedProfileId, shared }) => {
    const { readKeptScopedSession, readKeptScopedSessionConnectedServices } = await import('../sessionRegistry');
    const { resolveScopedSessionCredentialRefusal } = await import('../spawn/scopedSessionLaunch');
    const serviceId = 'happier.voice.openai/openai';
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const connectedServices = { v: 2, bindingsByServiceId: {
      [serviceId]: { source: 'connected', selection: 'group', groupId: 'pool',
        ...(appliedProfileId ? { appliedProfileId } : {}) },
    } };
    const { installationId } = await stopGuestSession({ place: {
      connectedServices, agentTarget,
      ...(shared ? { modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', teamId: 'team',
        resourceId: 'unrelated-anthropic-model', expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey: buildBackendTargetKeyV2(agentTarget),
        modelId: 'unrelated-model' } } } : {}),
    } });
    const kept = await readKeptScopedSession(sessionId);
    expect(kept).not.toBeNull();
    if (!kept) throw new Error('The ordinary guest Session was not kept');
    const launchBindings = readKeptScopedSessionConnectedServices(kept);
    expect(launchBindings).toEqual(connectedServices);
    expect(await resolveScopedSessionCredentialRefusal({
      connectedServices: launchBindings, agentId: null,
      registry: { get contributes(): never { throw new Error('The Agent must not be resolved'); } },
      environmentVariables: {}, suppliedProvider: shared, startsSession: false,
      mayUsePreviouslyLentAccounts: true, grantedSecrets: undefined, teamCredentialBindings: undefined,
    })).toMatchObject({ type: 'error',
      errorDetail: { code: 'connected_account_session_binding_unavailable' } });
    answer = () => detail({
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(SessionOwnerMetadataV1Schema.parse({
        v: 1, connectedServices: { connectedServices: { v: 2, bindingsByServiceId: {
          [serviceId]: { source: 'connected', selection: 'group', groupId: 'pool', appliedProfileId: 'present-account' },
        } } },
      })),
      pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
      admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
    await (await machine()).reconnect();
    expect(started).toEqual([expect.objectContaining({ connectedServices })]);
  });

  it.each([
    ['moved here', 'with the conversation its Agent has here', 'answered', { movedAtSeq: 8 }, 9, 'stored-conversation'],
    ['moved here', 'from the messages again', 'not answered', { movedAtSeq: 8 }, 8, undefined],
    ['is a copy', 'with the conversation its Agent has here', 'answered', { copies: true }, 2, 'stored-conversation'],
    ['is a copy', 'from the messages again', 'not answered', { copies: true }, 0, undefined],
  ] as const)('starts a Session that %s %s once stopped after its Agent had %s', async (_began, _from, _answered, began, lastAnswer, resume) => {
    const { installationId } = await stopGuestSession(began);
    agentAnsweredAt = lastAnswer;
    answer = () => detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
      admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
    await (await machine()).reconnect();
    expect(started).toHaveLength(1);
    expect(started[0]?.resume).toBe(resume);
  });

  it('refuses the exact hinted start when Home rejects the kept signature during the recap read', async () => {
    const { installationId } = await stopGuestSession({ movedAtSeq: 8 });
    refuseAgentTranscript = true;
    const target = { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId };
    expect(await (await machine()).hint(target)).toBe(true);
    expect(asked).toContain(`/v1/sessions/${sessionId}/messages`);
    expect(started).toEqual([]);
    expect(reported).toEqual([]);
    expect(refusedStarts).toEqual([sessionId]);
    expect(refusedRequests).toEqual([{ requestId: 'waiting-message', requestedAt: 5 }]);
  });

  it.each([
    { label: "the Preset of its Crew row", profileId: undefined, row: true },
    { label: "the Preset of its Crew row beside its lead's", profileId: 'lead-preset', row: true },
    { label: 'the Preset the person chose', profileId: 'preset', row: false },
  ])('starts it on $label', async ({ profileId, row }) => {
    const { installationId } = await stopGuestSession({ place: { ...(profileId ? { profileId } : {}) } });
    answer = () => detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5,
      admittedTarget: { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId } } });
    await (await machine()).reconnect();
    expect(started).toHaveLength(1);
    expect(started[0]?.profileId).toBe(profileId);
    expect(started[0]?.spawnActionContext?.admittedPresetSecretBindingsV1)
      .toEqual(row ? { presetId: 'preset', requirements: [], bindings: {} } : undefined);
  });

  it.each([
    ['the person has no access', { status: 403, body: { error: 'credential_scope_denied' } }, true],
    ['the Session is gone', { status: 404, body: { error: 'Session not found' } }, false],
    ['the Session is archived', { status: 409, body: { error: 'session_archived' } }, true],
    ['the Home is not answering', { status: 503, body: { error: 'unavailable' } }, true],
    ['something in between refuses', { status: 403, body: '<html>Forbidden</html>' }, true],
  ] as const)('after a reconnect while %s', async (_name, refusal, kept) => {
    const dataKey = Buffer.alloc(32, 9).toString('base64');
    await stopGuestSession({ startValues: { discussion: { discussionId: 'their-discussion', dataKey } } });
    answer = () => refusal;
    await (await machine()).reconnect();
    expect(started).toEqual([]);
    const text = await readKeptText();
    expect(text.includes(typedPresetValue)).toBe(kept);
    expect(text.includes('signed-start')).toBe(kept);
    // The key of the Discussion it answered in goes with the rest.
    expect(text.includes(dataKey)).toBe(kept);
  });

  it.each([
    ['starts it for a message that waited when its process ended', undefined, 'waited'],
    ['starts it for the next message, not for the one its process was already started for', { requestId: 'waited', requestedAt: 20 }, 'next'],
    ['starts nothing when only that message is left', { requestId: 'next', requestedAt: 30 }, undefined],
  ] as const)('%s', async (_name, startedFor, expected) => {
    await stopGuestSession();
    // The person's App saw a running Session, so none of these messages asked for a start.
    pending = [waitingRow('held', 10, { status: 'delivering' }), waitingRow('waited', 20), waitingRow('next', 30)];
    answer = () => detail({});
    const { ended, reconnect } = await machine();
    // Coming back alone starts nothing: only a process that ended here by itself does.
    await reconnect();
    expect(started).toEqual([]);
    await ended(startedFor);
    expect(started.map(options => options.scopedSessionReopen?.waitingMessageId)).toEqual(expected ? [expected] : []);
  });

  it.each([
    { label: 'fixed seven minutes', sessionMessageCollect: { afterMinutes: 7, fixedAtBirth: true }, tellLeadWhenQuietAfterMs: 180_000, limit: 4 },
    { label: 'Off and Quiet Never', sessionMessageCollect: { afterMinutes: null }, tellLeadWhenQuietAfterMs: null, limit: null },
  ] satisfies readonly (Required<BirthWorkSettings> & { label: string; limit: number | null })[])('keeps guest birth work settings for the next message after stop ($label)', async ({ label: _label, limit, ...birthSettings }) => {
    const admitted = resolveSessionBirthSettingsV1({
      nearer: [{ source: 'request', settings: { coordinationWorkAtOnce: { limit } } }],
    }, {}, { record: {} });
    if (!admitted.startSettingsApplied) throw new Error('Expected the admitted start settings');
    await stopGuestSession({ birthSettings, startValues: { sessionStartSettings: {
      quietReport: admitted.quietReport, sessionMessageCollect: admitted.sessionMessageCollect,
      startSettingsApplied: admitted.startSettingsApplied,
    } } });
    answer = () => detail({});
    pending = [waitingRow('next-message', 30)];

    await (await machine()).ended();

    expect(started).toHaveLength(1);
    const [reopened] = started;
    expect(reopened.scopedSessionReopen?.waitingMessageId).toBe('next-message');
    expect(reopened.startSettingsApplied?.coordinationWorkAtOnce).toEqual({ value: { limit }, source: 'request' });
    const birthMetadata = buildCommittedLaunchMetadata({ options: reopened });
    expect(readSessionWorkCapacityV1(birthMetadata)?.limit ?? null).toBe(limit);
    const metadata = keepSessionStartLimits(birthMetadata, {});
    expect.soft(readSessionMessageCollectV1(metadata)).toBe(birthSettings.sessionMessageCollect.afterMinutes);
    expect.soft(metadata).toHaveProperty('sessionMessageCollect', birthSettings.sessionMessageCollect);
    expect(metadata).toHaveProperty('tellLeadWhenQuietAfterMs', birthSettings.tellLeadWhenQuietAfterMs);
  });

  it('asks for an unlisted write after a guest refresh and reopen', async () => {
    const birthSettings = await startWithTeamAsk();
    expectTeamAsk(birthSettings);
    const birth = createSessionOwnerMetadataV1({ metadata: birthSettings });
    if (!birth.ok || !birth.ownerMetadata.runtime) throw new Error('Expected owner runtime metadata from the guest birth');
    await stopGuestSession({ birthSettings: birth.ownerMetadata.runtime });
    answer = () => detail({});
    pending = [waitingRow('next-message', 30)];
    await (await machine()).ended();
    expect(started).toHaveLength(1);
    expectTeamAsk(keepSessionStartLimits(buildCommittedLaunchMetadata({ options: started[0] }), {}));
  });

  it('keeps a stricter refreshed workspace limit when reopening a guest Session', () => {
    const reopened = keepSessionStartLimits({ workspaceWrites: 'ask' }, { workspaceWrites: 'deny', work: {} });
    expect(reopened.workspaceWrites).toBe('deny');
  });

  it('reopens for input returned before dispatch when its runner ended', async () => {
    await stopGuestSession();
    answer = () => detail({});
    pending = [
      { ...waitingRow('possibly-dispatched', 10, { status: 'blocked' }),
        deliveryStatus: { status: 'blocked', reason: 'delivery_outcome_uncertain' } },
      { ...waitingRow('returned-before-dispatch', 20, { status: 'blocked' }),
        deliveryStatus: { status: 'blocked', reason: 'host_retired_before_dispatch' } },
    ];
    await (await machine()).ended();
    expect(started.map(options => options.scopedSessionReopen?.waitingMessageId)).toEqual(['returned-before-dispatch']);
  });

  it.each([
    ['held until the usage limit resets', { v: 1, kind: 'reset_start', reset: { recordId: 'paug_v1_guest-usage', meterId: 'window',
      source: { ref: { service: { pluginId: 'example.usage', localId: 'quota' }, accountId: 'account' }, bindingKind: 'account' },
      witness: { id: 'history', observedAtMs: 1 }, resetAtMs: 999 } }],
    ['that only resumes a Run', { v: 2, kind: 'recover_execution_run' }],
  ])('starts nothing for a message %s, and starts for the ordinary one behind it', async (_name, requestedAction) => {
    // The list drops an action it can't read, so the row must be a real one.
    expect(PendingRequestedActionV1Schema.safeParse(requestedAction).success).toBe(true);
    await stopGuestSession();
    answer = () => detail({});
    const { ended } = await machine();
    pending = [waitingRow('not-now', 20, { requestedAction })];
    await ended();
    expect(started).toEqual([]);
    pending = [...pending, waitingRow('ordinary', 30)];
    await ended();
    expect(started.map(options => options.scopedSessionReopen?.waitingMessageId)).toEqual(['ordinary']);
  });

  it('hands a message that arrives while its runner is still there to the start owner, which knows that process', async () => {
    const { installationId } = await stopGuestSession({ exiting: true });
    const target = { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId };
    expect(await (await machine()).hint(target)).toBe(true);
    expect(started).toEqual([expect.objectContaining({ resume: 'stored-conversation',
      scopedSessionReopen: expect.objectContaining({ sessionId, waitingMessageId: 'waiting-message' }) })]);
    expect(await readKeptText()).toContain(typedPresetValue);
  });

  it.each([
    ['keeps it', 'lost access', { status: 403, body: { error: 'credential_scope_denied' } }, true],
    ['forgets it', 'deleted the Session', { status: 404, body: { error: 'Session not found' } }, false],
  ] as const)('%s when a reopening finds that the person %s', async (_name, _cause, refusal, kept) => {
    const attribution = await stopGuestSession();
    answer = () => refusal;
    const refused = await machine({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: 'credential_scope_denied' });
    expect(await refused.hint({ homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId: attribution.installationId })).toBe(true);
    expect(started).toHaveLength(1);
    expect((await readKeptText()).includes(typedPresetValue)).toBe(kept);
  });

  it.each([
    ['still answers', () => detail({})],
    ['fails to answer the look at the Session', () => ({ status: 503, body: { error: 'unavailable' } })],
  ] as const)('tells the person that their Session was refused a start when the Home %s', async (_name, reply) => {
    const { installationId } = await stopGuestSession();
    answer = reply;
    const refused = await machine({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: 'refused' });
    await refused.hint({ homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId });
    // Named exactly, so that the Home leaves a newer request alone.
    expect(reported).toEqual([{ requestId: 'waiting-message', requestedAt: 5, failureCode: 'runtime_start_failed' }]);
    expect(await readKeptText()).toContain(typedPresetValue);
  });

  it.each(['rejected spawn', 'thrown refusal', 'refused read', 'held', '503', '408', '429'] as const)(
    'reports a definitive scoped start refusal for the exact request after %s',
    async variant => {
      const { installationId } = await stopGuestSession();
      const target = { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId };
      const request = { requestId: 'waiting-message', requestedAt: 5 };
      const { HttpStatusError } = await import('@/api/client/httpStatusError');
      const denied = { status: 403, body: { error: 'credential_scope_denied' } };
      answer = () => denied;
      reportAnswer = variant === '503' || variant === '408' || variant === '429'
        ? { status: Number(variant), body: { error: 'unavailable' } }
        : denied;
      const result = variant === 'held' ? projectSpawnValidationFailure('held_by_person')
        : { type: 'error' as const, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: 'refused' };
      await (await machine(result, {
        settleMessageSends: async () => variant === 'refused read',
        onSpawn: () => {
          if (variant === 'thrown refusal') throw new HttpStatusError(403, 'refused', 'credential_scope_denied');
        },
      })).hint(target);
      expect(started).toHaveLength(variant === 'refused read' ? 0 : 1);
      expect(reported).toEqual([{ ...request, failureCode: 'runtime_start_failed' }]);
      expect(refusedRequests).toEqual(variant === 'rejected spawn' || variant === 'thrown refusal' || variant === 'refused read'
        ? [request] : []);
    },
  );

  it.each([
    ['credential_scope_denied', false, true],
    ['credential_scope_denied', true, false],
    ['workspace_access_denied', false, false],
  ] as const)('handles a %s start refusal when the signed report writes %s', async (code, didFail, shouldRefuse) => {
    const { installationId } = await stopGuestSession();
    const target = { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId };
    const request = { requestId: 'waiting-message', requestedAt: 5 };
    reportAnswer = { status: 200, body: { ok: true, didFail } };
    await (await machine(projectSpawnValidationFailure(code))).hint(target);
    expect(started).toHaveLength(1);
    expect(reported).toEqual([{ ...request, failureCode: 'runtime_start_failed' }]);
    expect(refusedRequests).toEqual(shouldRefuse ? [request] : []);
  });

  it('settles the exact Home request when reopening is refused because the person stopped the Session', async () => {
    const { installationId } = await stopGuestSession();
    const target = { homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId };
    answer = () => detail({ pendingActivationAuthorization: { status: 'waiting', requestId: 'waiting-message', requestedAt: 5, admittedTarget: target } });
    await (await machine(projectSpawnValidationFailure('held_by_person'))).hint(target);
    expect(reported).toEqual([{ requestId: 'waiting-message', requestedAt: 5, failureCode: 'runtime_start_failed' }]);
    expect(reportedDetails).toEqual([{ reason: 'ineligible', spawnErrorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      runtimeReason: 'held_by_person' }]);
  });

  it.each([
    ['ends the wait when its signed start is no longer valid', false, 403, 'credential_scope_denied', 'principal', true],
    ['ends the wait when the Home no longer accepts the signature of its start', false, 403, 'credential_scope_denied', 'authorization_token', true],
    ['ends the wait when the Home refuses a signed start that seals the requester sign-in', true, 403, 'credential_scope_denied', 'principal', true],
    ['ends the wait when the Home no longer accepts the kept signed start', true, 401, 'invalid_token', undefined, true],
    ['keeps waiting when the Home refuses for another reason', false, 403, 'credential_scope_denied', 'machine_admission', false],
  ] as const)('%s', async (_name, sealsSignIn, status, error, authorizationRefusal, refuses) => {
    const { installationId } = await stopGuestSession({ sealsSignIn });
    answer = () => ({ status, body: { v: 1, error, ...(authorizationRefusal ? { authorizationRefusal } : {}) } });
    const { reconnect, hint } = await machine({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: 'credential_scope_denied' });
    await reconnect();
    expect(started).toEqual([]);
    expect(refusedStarts).toEqual(refuses ? [sessionId] : []);
    reportAnswer = answer();
    await hint({ homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId });
    expect(refusedStarts).toEqual(refuses ? [sessionId, sessionId] : []);
    expect(await readKeptText()).toContain('signed-start');
  });

  it('goes on with it when the owner removes the person and lets them in again', async () => {
    const { installationId } = await stopGuestSession();
    const { registerMachineAccessLossReceiver } = await import('../externalActions/registerMachineAccessLossReceiver');
    const handlers = new Map<string, RpcHandler>();
    registerMachineAccessLossReceiver({ registerHandler: (method: string, handler: RpcHandler) => { handlers.set(method, handler); } },
      { serverId: 'local-home', machineId: 'machine', resolveInstallationId: () => installationId });
    const remove = (subjectAccountId: string) => handlers.get(RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS)!({ v: 1, subjectAccountId }, {
      authorization: MACHINE_ACCESS_LOSS_SERVER_ORIGIN, signal: new AbortController().signal,
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine', installationId,
        role: 'manage', encryptionMode: 'plain' } } satisfies RpcHandlerContext);
    expect(await remove('guest')).toEqual({ kind: 'settled' });
    // While they have no access, the Home refuses the start and nothing runs.
    answer = () => ({ status: 403, body: { error: 'credential_scope_denied' } });
    const { reconnect, hint } = await machine();
    await reconnect();
    expect(started).toEqual([]);
    expect(await hint({ homeId: 'home', accountId: 'guest', sessionId, machineId: 'machine', installationId })).toBe(true);
    expect(started).toEqual([expect.objectContaining({ directory: '/stored/folder', resume: 'stored-conversation' })]);
  });
});
