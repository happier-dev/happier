import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { AccountSettingsSchema, createActionExecutor, type ApprovalRequest } from '@happier-dev/protocol';
import { getActionSpec } from '@happier-dev/protocol/actions';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import type { PrivateSecretChoiceV1 } from '@happier-dev/protocol/approvals/privateSecretContinuationV1';
import { formatSavedSecretCatalogFingerprintV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { configuration } from '@/configuration';
import { getRandomBytes } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot,
  type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1,
  type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

import { deriveAgentIsolationMemberIdentity } from '../agentIsolation/provisioning';
import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { persistAcceptedSpawnMarker } from '../spawn/persistAcceptedSpawnMarker';
import { readProcessIdentityByPid } from '../processIdentity';
import { createConfidentialActionInputsExecutor } from '../surfaces/confidentialSecretFill';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import type { TrackedSession } from '../types';
import { cleanupSessionResources, retireUpstreamAuthorityBeforeProcessStop, type SpawnResourceCleanupByKey } from './cleanupSessionResources';
import { reattachTrackedSessionsFromMarkers } from './reattachFromMarkers';
import { publishOrphanedStartupSessionEnds } from './publishOrphanedStartupSessionEnds';
import { createRequesterSessionAccessLossEnd } from './requesterSessionAccessLossEnd';
import { createSessionProcessActionLifecycle } from './sessionProcessActionLifecycle';
import { adoptSessionSecretFiles, createSessionSecretRequestTargetResolver, projectSessionCommandSecretCustody } from './sessionSecretRequests';
import { mintSessionTrackingKey, type SessionTrackingKey } from './sessionTrackingKey';
import { createStopSession } from './stopSession';

const sessionId = 'live-session';
const machineId = 'machine';

/** A Session's own process that outlives the daemon that started it, tracked and recorded by that daemon. */
type SessionFacts = Pick<TrackedSession, 'commandSecretCustody' | 'requesterWorkAttributionV1'>;
async function withLiveSession(inputFacts: SessionFacts | ((homeDir: string) => SessionFacts),
  run: (daemon: Readonly<{ sessions: Map<SessionTrackingKey, TrackedSession>;
    restart(): Promise<Map<SessionTrackingKey, TrackedSession>>;
    /** The Session's own process ends without a daemon to see it. */
    exit(): Promise<void>; exited: Promise<unknown> }>) => Promise<void>): Promise<void> {
  await withConfiguredDaemonTestHome({ prefix: 'session-secret-restart-' }, async ({ homeDir }) => {
    const facts = typeof inputFacts === 'function' ? inputFacts(homeDir) : inputFacts;
    const entrypoint = join(homeDir, 'versions', '0.0.1', 'package-dist', 'index.mjs');
    await mkdir(join(entrypoint, '..'), { recursive: true });
    await writeFile(entrypoint, "process.send('ready'); setInterval(() => {}, 1000);\n");
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', entrypoint);
    const child = spawn(process.execPath, [entrypoint, '--happy-starting-mode', 'remote', '--started-by', 'daemon'],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(child, 'exit');
    try {
      await once(child, 'message');
      const tracked: TrackedSession = { trackingKey: mintSessionTrackingKey(), pid: child.pid!, startedBy: 'daemon',
        happySessionId: sessionId, ...facts,
        spawnOptions: { directory: homeDir, backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
          ...(facts.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: facts.requesterWorkAttributionV1 } : {}) } };
      await persistAcceptedSpawnMarker({ trackedSession: tracked,
        deviceLocalSecretStorage: await readOrCreateDeviceLocalSecretStorage({ path: join(homeDir, 'device-key.json') }) });
      await run({ sessions: new Map([[tracked.trackingKey, tracked]]), async restart() {
        const sessions = new Map<SessionTrackingKey, TrackedSession>();
        await reattachTrackedSessionsFromMarkers({ trackedSessionsByKey: sessions, credentials: null });
        expect([...sessions.values()].map(session => session.happySessionId)).toEqual([sessionId]);
        return sessions;
      }, async exit() { child.kill('SIGKILL'); await exited; }, exited });
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
      vi.unstubAllEnvs();
    }
  });
}

/** One daemon's secret owner and the Actions its Agents call. The Home's stored asks outlive the daemon. */
function createDaemon(sessions: Map<SessionTrackingKey, TrackedSession>, asks: Map<string, ApprovalRequest>, accountMode: 'plain' | 'e2ee',
  requesterId = 'person') {
  const cleanup: SpawnResourceCleanupByKey = new Map();
  const context = { serverId: 'home', serverIdentityId: 'srv_home', defaultSessionMachineId: machineId, runtimeAccountId: requesterId };
  const readPersonInputs = createConfidentialActionInputsExecutor({ expectedScopeKey: 'scope', expectedAccountId: 'person',
    serverId: 'home', machineId, readAccountMode: async () => accountMode });
  let answeringAs: SavedSecretOperationContextV1 | undefined;
  const executor = createActionExecutor({
    approvalsCreate: async ({ request }) => {
      const artifactId = `ask-${asks.size + 1}`;
      asks.set(artifactId, structuredClone(request));
      return { artifactId };
    },
    approvalsGet: async ({ artifactId }) => structuredClone(asks.get(artifactId) ?? null),
    approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(asks.get(artifactId)!, request, { expectedStatus });
      if (!transition.ok) return transition;
      asks.set(artifactId, ApprovalRequestV2Schema.parse(request));
      return { ok: true };
    },
    sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId: localId ?? 'outcome' }),
    isApprovalExecutionOriginCurrent: async () => true,
    resolveSessionSecretRequestTarget: createSessionSecretRequestTargetResolver({ trackedSessions: sessions, cleanup,
      machineId: () => machineId, daemonAccountId: 'person', isQuiescing: () => false, registerTranscriptSecrets: async () => {} }),
    confidentialActionInputs: args => readPersonInputs(args, answeringAs),
  });
  const input = { purpose: 'Deploy', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } };
  const send = async (artifactId: string, requestId: string, choice: PrivateSecretChoiceV1,
    by: Readonly<{ accountId: string; mode: 'plain' | 'e2ee'; signIn?: SavedSecretOperationContextV1 }>) => {
    answeringAs = by.signIn;
    return await executor.continueConfidentialApprovalRequest({ v: 1, kind: 'action_inputs',
      actionId: SECRET_REQUEST_ACTION_ID_V1, artifactId, requestId, request: input, serverId: 'home', machineId,
      accountEncryptionMode: by.mode, choices: [{ path: 'value', choice }],
    }, { ...context, runtimeAccountId: by.accountId, surface: 'rpc', authority: 'present_user' });
  };
  return {
    send,
    /** The Agent uses Happier's tool. */
    async ask(requestId: string): Promise<string> {
      const asked = await executor.execute(SECRET_REQUEST_ACTION_ID_V1, input, { ...context, surface: 'agent',
        authority: 'account_automation', actionRequestId: requestId,
        actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } });
      expect(asked).toMatchObject({ ok: true });
      return ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null).artifactId;
    },
    /** The person types the secret. */
    async answer(artifactId: string, requestId: string, value: string): Promise<string> {
      const answered = await send(artifactId, requestId, { kind: 'once', value }, { accountId: 'person', mode: accountMode });
      const receipt = answered.ok ? answered.result : null;
      expect(getActionSpec(SECRET_REQUEST_ACTION_ID_V1).outputSchema?.safeParse(receipt).success).toBe(true);
      expect(receipt).toMatchObject({ kind: 'delivered', variable: 'API_TOKEN' });
      const { locator } = receipt as { locator: string };
      return await readFile(locator, 'utf8');
    },
  };
}

it.each(['plain', 'e2ee'] as const)('lets a running Session of an own %s Account ask for a secret and receive it after its daemon restarted', async accountMode => {
  await withLiveSession({ commandSecretCustody: projectSessionCommandSecretCustody({ accountId: 'person', daemonAccountId: 'person' }) },
    async ({ sessions, restart }) => {
      const asks = new Map<string, ApprovalRequest>();
      const before = createDaemon(sessions, asks, accountMode);
      expect(await before.answer(await before.ask('first'), 'first', 'first-value')).toBe('first-value');
      const waiting = await before.ask('asked-before');

      const after = createDaemon(await restart(), asks, accountMode);
      const selected = ['loc', 'ator'].join('');
      expect((await after.answer(waiting, 'asked-before', selected)) === selected).toBe(true);
      expect(await after.answer(await after.ask('asked-after'), 'asked-after', 'second-value')).toBe('second-value');
    });
}, 30_000);

it("keeps a guest's secret with their own user on this computer after its daemon restarted, and nobody else's", async () => {
  const requesterIdentity = { kind: 'isolated' as const, separationRequired: true, homeServerIdentityId: 'srv_home',
    requester: { serverId: 'home', accountId: 'guest', machineId, installationId: 'installation' } };
  const identity = { ...deriveAgentIsolationMemberIdentity(requesterIdentity), agentUid: 2_001, agentGid: 2_001 };
  const native = { kind: 'member' as const, requesterIdentity, identity, snapshot: undefined };
  const custody = projectSessionCommandSecretCustody({ accountId: 'guest', daemonAccountId: 'person', native,
    nativeStateRoot: join(identity.home, 'state') });
  expect(custody).toMatchObject({ kind: 'member' });
  await withLiveSession({ commandSecretCustody: custody }, async ({ restart }) => {
    // Running as the guest's own user is the OS boundary; what reaches it is what this test reads.
    const prepareNativeOperation = vi.fn(async () => { throw new Error('No other user in this test'); });
    const resolve = createSessionSecretRequestTargetResolver({ trackedSessions: await restart(), cleanup: new Map(),
      machineId: () => machineId, daemonAccountId: 'person', isQuiescing: () => false, prepareNativeOperation, registerTranscriptSecrets: async () => {} });
    expect(resolve({ sessionId, accountId: 'person' })).toBeNull();
    const target = resolve({ sessionId, accountId: 'guest' });
    expect(target).not.toBeNull();
    expect(await target!.deliver({ variable: 'API_TOKEN', value: 'guest-value' })).toMatchObject({ ok: false });
    expect(prepareNativeOperation).toHaveBeenCalledWith(expect.objectContaining({ requesterIdentity, allowMemberPreparation: false }));
  });
}, 30_000);

const resourceId = 'deploy-key';
const savedRef = formatSharedSavedSecretRefV1(resourceId);
const tokenOf = (accountId: string) => `test.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;

/** One person's sign-in and the secret they saved, under the same id as the other person's. */
async function savedSecretOf(accountId: string, mode: 'plain' | 'e2ee', value: string) {
  const token = tokenOf(accountId);
  const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(accountId.length) };
  const credentials = { token, encryption: mode === 'e2ee' ? material : null };
  const content = { v: 1 as const, name: 'Deploy key', kind: 'password' as const, value };
  const { dataKey, dataEncryptionKey } = await createResourceDataKey({ credentials, mode, suite: 'legacy', purpose: 'saved-secret' });
  const row = { resourceId, encryptionMode: mode,
    entry: { ref: savedRef, source: 'shared_resource', relationship: 'owner', name: content.name, kind: content.kind, ownerAccountId: accountId,
      revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
    storedContent: dataKey ? sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', content, resourceDataKey: dataKey, randomBytes: getRandomBytes })
      : sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content }),
    recipientEnvelope: dataEncryptionKey ? { encryptedDataKey: dataEncryptionKey, recipientContentPublicKeyFingerprint:
      createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint } : null };
  const snapshot: ActiveAccountSettingsSnapshot = { source: 'network', scopeKey: resolveAccountSettingsScopeKeyForToken(token),
    loadedAtMs: 1, settingsVersion: 1, settingsSecretsReadKeys: [], settings: AccountSettingsSchema.parse({}) };
  return { mode, credentials, snapshot, row };
}
type SavedSecretOwner = Awaited<ReturnType<typeof savedSecretOf>>;

/** The Home answers each sign-in with that Account's own encryption mode and saved secrets. */
async function withHome(people: readonly SavedSecretOwner[], run: (url: string) => Promise<void>): Promise<void> {
  const server = createServer((request, response) => {
    const person = people.find(({ credentials }) => request.headers.authorization === `Bearer ${credentials.token}`);
    const body = person && request.url?.startsWith('/v1/account/encryption/currentness')
      ? { mode: person.mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }
      : person && request.url?.startsWith(SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1) ? { resources: [person.row] } : null;
    response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); }
}

const savedChoice = () => ({ kind: 'saved' as const, ref: savedRef, revision: 1,
  fingerprint: formatSavedSecretCatalogFingerprintV1({ ref: savedRef, source: 'shared_resource', revision: 1 })! });

it.each([['plain', 'e2ee'], ['e2ee', 'plain']] as const)(
  "gives a %s guest whose Session runs as this computer's user their own secret, also after its daemon restarted (owner %s)", async (guestMode, ownerMode) => {
  const custody = projectSessionCommandSecretCustody({ accountId: 'guest', daemonAccountId: 'person' });
  await withLiveSession({ commandSecretCustody: custody }, async ({ sessions, restart }) => {
    const owner = await savedSecretOf('person', ownerMode, 'owner-saved');
    const guest = await savedSecretOf('guest', guestMode, 'guest-saved');
    await withHome([owner, guest], async serverHttpBaseUrl => {
      setActiveAccountSettingsSnapshot(owner.snapshot);
      try {
        const signIn = createInvocationSavedSecretOperationContextV1({ credentials: guest.credentials, snapshot: guest.snapshot, serverHttpBaseUrl,
          machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'person' }, isCurrent: async () => true });
        const asGuest = { accountId: 'guest', mode: guestMode, signIn };
        const asks = new Map<string, ApprovalRequest>();
        const received = async (answer: Awaited<ReturnType<ReturnType<typeof createDaemon>['send']>>) => {
          expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN' } });
          const { locator } = (answer as { result: { locator: string } }).result;
          expect((await stat(locator)).mode & 0o777).toBe(0o600);
          return await readFile(locator, 'utf8');
        };

        const before = createDaemon(sessions, asks, ownerMode, 'guest');
        const first = await before.ask('first');
        // The App tells this guest who else can read the file, before they type.
        expect(asks.get(first)).toMatchObject({ preview: { sharedComputerUser: true } });
        expect(await received(await before.send(first, 'first', { kind: 'once', value: 'typed' }, asGuest))).toBe('typed');
        const waiting = await before.ask('waiting');

        const after = createDaemon(await restart(), asks, ownerMode, 'guest');
        // Nobody else answers it, the computer's owner included.
        for (const other of [{ accountId: 'person', mode: ownerMode }, { accountId: 'second-guest', mode: guestMode }]) {
          expect(await after.send(waiting, 'waiting', savedChoice(), other)).toMatchObject({ ok: false, errorCode: 'approval_stale' });
          expect(asks.get(waiting)?.status).toBe('open');
        }
        expect(await received(await after.send(waiting, 'waiting', savedChoice(), asGuest))).toBe('guest-saved');
        // Without the guest's own sign-in nothing falls back to the owner's saved secret or encryption mode.
        for (const mode of [guestMode, ownerMode]) {
          const asked = await after.ask(`no-sign-in-${mode}`);
          expect(await after.send(asked, `no-sign-in-${mode}`, savedChoice(), { accountId: 'guest', mode }))
            .toMatchObject({ ok: false, errorCode: 'saved_secret_forbidden' });
        }
      } finally { resetActiveAccountSettingsSnapshotForTests(); }
    });
  });
}, 30_000);

it('names no other reader where the person who owns this computer is asked', async () => {
  await withLiveSession({ commandSecretCustody: projectSessionCommandSecretCustody({ accountId: 'person', daemonAccountId: 'person' }) },
    async ({ sessions }) => {
      const asks = new Map<string, ApprovalRequest>();
      const asked = await createDaemon(sessions, asks, 'plain').ask('own');
      expect(asks.get(asked)?.preview).not.toHaveProperty('sharedComputerUser');
    });
}, 30_000);

it('refuses a guest whose Agent runs as another user of this computer, who could not read the file', () => {
  const requesterIdentity = { kind: 'isolated' as const, separationRequired: true, homeServerIdentityId: 'srv_home',
    requester: { serverId: 'home', accountId: 'guest', machineId, installationId: 'installation' } };
  expect(projectSessionCommandSecretCustody({ accountId: 'guest', daemonAccountId: 'person',
    native: { kind: 'sharedAgent', requesterIdentity, snapshot: undefined,
      identity: { agentUid: 2_002, agentGid: 2_002, home: '/home/happier-agent' } } })).toBeUndefined();
});

const exists = (path: string) => stat(path).then(() => true, () => false);
const localSession = (accountId: string, happySessionId: string): TrackedSession => ({ trackingKey: mintSessionTrackingKey(),
  pid: process.pid, startedBy: 'daemon', happySessionId,
  commandSecretCustody: projectSessionCommandSecretCustody({ accountId, daemonAccountId: 'person' }) });
const secretTargetOf = (session: TrackedSession, cleanup: SpawnResourceCleanupByKey) => createSessionSecretRequestTargetResolver({
  trackedSessions: new Map([[session.trackingKey, session]]), cleanup, machineId: () => machineId, daemonAccountId: 'person',
  isQuiescing: () => false, registerTranscriptSecrets: async () => {} })({ sessionId: session.happySessionId!,
  accountId: session.commandSecretCustody!.accountId })!;
/** A secret delivered by the daemon that ran before this one. */
async function deliverTo(session: TrackedSession): Promise<string> {
  const delivered = await secretTargetOf(session, new Map()).deliver({ variable: 'API_TOKEN', value: 'secret-value' });
  expect(delivered).toMatchObject({ ok: true, result: { kind: 'delivered' } });
  return (delivered as { result: { locator: string } }).result.locator;
}

it('keeps command inputs available when the Home declines Stop', async () => {
  const commandSecretCustody = projectSessionCommandSecretCustody({ accountId: 'person', daemonAccountId: 'person' });
  await withLiveSession({ commandSecretCustody }, async ({ restart }) => {
    const trackedSessionsByKey = await restart();
    const [tracked] = trackedSessionsByKey.values();
    expect(tracked?.processStartTimeMs).toEqual(expect.any(Number));
    const cleanup: SpawnResourceCleanupByKey = new Map();
    const delivered = await secretTargetOf(tracked!, cleanup).deliver({ variable: 'API_TOKEN', value: 'command-input' });
    expect(delivered).toMatchObject({ ok: true, result: { kind: 'delivered' } });
    const { locator } = (delivered as { result: { locator: string } }).result;
    const stopSession = createStopSession({
      trackedSessionsByKey,
      readHostAttachmentState: async () => ({ status: 'absent' }),
      retireUpstreamAuthorityBeforeProcessStop: trackingKey =>
        retireUpstreamAuthorityBeforeProcessStop({ trackingKey, spawnResourceCleanupByKey: cleanup }),
    });
    const prepareStopIntent = vi.fn(async () => { throw new Error('Home unavailable'); });
    const lifecycle = createSessionProcessActionLifecycle({
      trackedSessionsByKey,
      stopSession,
      prepareStopIntent,
      markStopRequested: () => {},
      endWaitingStart: async () => {},
      registerPhysicalStopEffect: () => {},
    });
    await expect(lifecycle.stopExactSession({
      sessionId, pid: tracked!.pid, start: { startTimeMs: tracked!.processStartTimeMs! },
    })).resolves.toMatchObject({ status: 'incomplete', reason: 'runner_signal_incomplete' });
    expect(prepareStopIntent).toHaveBeenCalledOnce();
    expect(await readProcessIdentityByPid(tracked!.pid)).toMatchObject({
      processStartTimeMs: tracked!.processStartTimeMs,
    });
    expect(await readFile(locator, 'utf8')).toBe('command-input');
  });
}, 30_000);

it.each(['the Session ends', "the guest's access ends"] as const)(
  'deletes the secrets an earlier daemon wrote when %s, and only those', async ending => {
  const facts = { commandSecretCustody: projectSessionCommandSecretCustody({ accountId: 'guest', daemonAccountId: 'person' }),
    requesterWorkAttributionV1: { serverId: 'home', accountId: 'guest', machineId, installationId: 'installation' } };
  await withLiveSession(facts, async ({ sessions, restart, exited }) => {
    const [before] = sessions.values();
    const theirs = [await deliverTo(before!), await deliverTo(before!)];
    // Another running Session whose id begins with this one's.
    const other = localSession('guest', `${sessionId}-2`);
    const others = await deliverTo(other);

    const adopted = await restart();
    adopted.set(other.trackingKey, other);
    const cleanup: SpawnResourceCleanupByKey = new Map();
    await adoptSessionSecretFiles({ trackedSessions: adopted, cleanup, inventoryReliable: true });
    expect(await Promise.all([...theirs, others].map(exists))).toEqual([true, true, true]);
    const session = [...adopted.values()].find(({ happySessionId }) => happySessionId === sessionId)!;

    if (ending === 'the Session ends') {
      expect(await cleanupSessionResources({ trackingKey: session.trackingKey, spawnResourceCleanupByKey: cleanup,
        sessionAttachCleanupByKey: new Map() })).toBe(true);
    } else {
      const stop = createStopSession({ trackedSessionsByKey: adopted, readHostAttachmentState: async () => ({ status: 'absent' }),
        readTerminalAttachmentInfo: async () => null, waitForTrackedRunnersExit: async () => { await exited; return true; }, retireUpstreamAuthorityBeforeProcessStop: trackingKey =>
          retireUpstreamAuthorityBeforeProcessStop({ trackingKey, spawnResourceCleanupByKey: cleanup }) });
      const end = createRequesterSessionAccessLossEnd({ serverId: 'home', happyHomeDir: configuration.happyHomeDir,
        readHomeServerIdentityId: async () => 'home-identity',
        activeServerDir: configuration.activeServerDir, readSessions: () => adopted.values(), readLiveWorkItems: async () => [{
          category: 'session', state: 'settled', ownerRef: session, attribution: facts.requesterWorkAttributionV1 }],
        subscribeLiveWork: () => () => {}, isRequesterAccessCurrent: async () => false, lifetimeSignal: new AbortController().signal,
        stopSession: (tracked, lifecycleStateReason) => stop(tracked.happySessionId!,
          { ...(lifecycleStateReason ? { lifecycleStateReason } : {}), expectedTrackedRunner: { tracked, sessionRunnerPid: tracked.sessionRunnerPid,
            processStartTimeMs: tracked.processStartTimeMs, processCommandHash: tracked.processCommandHash } }) });
      other.requesterWorkAttributionV1 = { ...facts.requesterWorkAttributionV1, accountId: 'second-guest' };
      const outcome = await end({ requesterAccountId: 'guest', machineId, installationId: 'installation',
        signal: new AbortController().signal, runsEnded: Promise.resolve(true) });
      expect(outcome).toEqual({ kind: 'settled' });
    }
    expect(await Promise.all([...theirs, others].map(exists))).toEqual([false, false, true]);
  });
}, 60_000);

it('deletes at its start the secrets of a Session that ended while no daemon ran', async () => {
  await withLiveSession({ commandSecretCustody: projectSessionCommandSecretCustody({ accountId: 'guest', daemonAccountId: 'person' }) },
    async ({ sessions, exit }) => {
      const live = localSession('guest', 'other-session');
      const ended = await deliverTo({ ...[...sessions.values()][0]!, commandSecretCustody: live.commandSecretCustody });
      const kept = await deliverTo(live);
      await exit();
      const adopted = new Map<SessionTrackingKey, TrackedSession>();
      await reattachTrackedSessionsFromMarkers({ trackedSessionsByKey: adopted, credentials: null });
      expect(adopted.size).toBe(0);
      adopted.set(live.trackingKey, live);
      // Without a certain list of what still runs, nothing goes.
      await adoptSessionSecretFiles({ trackedSessions: adopted, cleanup: new Map(), inventoryReliable: false });
      expect(await exists(ended)).toBe(true);
      await adoptSessionSecretFiles({ trackedSessions: adopted, cleanup: new Map(), inventoryReliable: true });
      expect([await exists(ended), await exists(kept)]).toEqual([false, true]);
      expect(await readdir(join(configuration.activeServerDir, 'session-command-secrets'))).toHaveLength(1);
    });
}, 60_000);

it.each(['already_inactive', 'not_found', 'resumed'] as const)('uses the recorded command file custody after runner exit when the Session is %s', async state => {
  await withLiveSession(homeDir => ({ commandSecretCustody: { kind: 'local', accountId: 'guest',
    stateRoot: join(homeDir, 'recorded-command-file-root') } }), async ({ sessions, exit }) => {
    const tracked = [...sessions.values()][0]!;
    const folder = join(tracked.commandSecretCustody!.stateRoot, 'session-secret-' + encodeURIComponent(sessionId));
    await mkdir(folder, { recursive: true });
    const file = join(folder, 'fixture');
    await writeFile(file, 'fixture');
    await exit();
    const { orphanedDeadDaemonSessions } = await reattachTrackedSessionsFromMarkers({
      trackedSessionsByKey: new Map(), credentials: null,
    });
    expect(orphanedDeadDaemonSessions).toHaveLength(1);
    const remaining = await publishOrphanedStartupSessionEnds({
      serverId: configuration.activeServerId, orphanedDeadDaemonSessions,
      isSessionAlreadyRunning: async () => state === 'resumed',
      apiMachine: {
        enqueueDaemonTerminalExactTurnEnd: async () => {},
        captureMachineSessionTerminal: async sessionId => state === 'not_found'
          ? { v: 1, status: 'rejected', reason: 'not_found' }
          : { v: 1, status: 'already_inactive', sessionId },
        finalizeMachineSessionTerminal: async () => { throw new Error('Unexpected finalize'); },
      },
    });
    expect(remaining).toEqual([]);
    expect(await exists(file)).toBe(state === 'resumed');
  });
}, 60_000);

it.each(['not_found', 'resumed'] as const)('uses the recorded member identity for orphan cleanup when the Session is %s', async state => {
  const requesterIdentity = { kind: 'isolated' as const, separationRequired: true, homeServerIdentityId: 'srv_home',
    requester: { serverId: 'home', accountId: 'guest', machineId, installationId: 'installation' } };
  const identity = { ...deriveAgentIsolationMemberIdentity(requesterIdentity), agentUid: 2_001, agentGid: 2_001 };
  const commandSecretCustody = projectSessionCommandSecretCustody({ accountId: 'guest', daemonAccountId: 'person',
    native: { kind: 'member', requesterIdentity, identity, snapshot: undefined }, nativeStateRoot: join(identity.home, 'state') });
  expect(commandSecretCustody?.kind).toBe('member');
  await withLiveSession({ commandSecretCustody }, async ({ exit }) => {
    await exit();
    const { orphanedDeadDaemonSessions } = await reattachTrackedSessionsFromMarkers({
      trackedSessionsByKey: new Map(), credentials: null,
    });
    expect(orphanedDeadDaemonSessions).toHaveLength(1);
    // The test host has no provisioned member OS account. Observe the native preparation boundary.
    const prepareNativeOperation = vi.fn(async () => { throw new Error('Fixture OS member unavailable'); });
    expect(await publishOrphanedStartupSessionEnds({
      serverId: configuration.activeServerId, orphanedDeadDaemonSessions,
      isSessionAlreadyRunning: async () => state === 'resumed',
      apiMachine: { prepareNativeOperation, enqueueDaemonTerminalExactTurnEnd: async () => {},
        captureMachineSessionTerminal: async () => ({ v: 1, status: 'rejected', reason: 'not_found' }),
        finalizeMachineSessionTerminal: async () => { throw new Error('Unexpected finalize'); } },
    })).toEqual([]);
    if (state === 'resumed') expect(prepareNativeOperation).not.toHaveBeenCalled();
    else {
      expect(prepareNativeOperation).toHaveBeenCalledTimes(1);
      expect(prepareNativeOperation).toHaveBeenCalledWith(expect.objectContaining({ requesterIdentity, allowMemberPreparation: false }));
    }
  });
}, 60_000);
