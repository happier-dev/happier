import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostedSessionFixture } from '@/daemon/testkit/hostedSession.testkit';
import { PluginError } from '@happier-dev/plugin-sdk';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveConnectedServiceHomeDir } from '../connectedServices/homes/resolveConnectedServiceHomeDir';
import { createRequesterSessionCredentialCustody, createWorkspaceSyncRelationshipCredentialCustody } from '../sessionEncryption/requesterSessionCredentials';
import { requesterSessionCredentialPath } from '../sessionEncryption/requesterSessionCustody';
import { resolveRequesterSessionRuntimeDirectories } from '../sessionEncryption/requesterSessionRuntimeDirectories';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { MACHINE_ACCESS_LOSS_SERVER_ORIGIN } from '@happier-dev/protocol/socketRpc';
import type { SessionInputLiveWork } from '@/agent/runtime/session/input/_types';
import { registerMachineAccessLossReceiver } from '../externalActions/registerMachineAccessLossReceiver';
import { createSessionLiveWorkProducer } from '../lifecycle/sessionLiveWorkProducer';
import type { TrackedSession } from '../types';
import { createRequesterSessionAccessLossEnd } from './requesterSessionAccessLossEnd';
import {
  legacyPidSessionTrackingKey,
  type TrackedSessionMap,
} from './sessionTrackingKey';
import { createStopSession } from './stopSession';

const admission = (actorAccountId: string) => ({
  actorAccountId,
  custodianAccountId: 'owner',
  role: 'manage' as const,
  machineId: 'machine',
  installationId: 'installation',
  encryptionMode: 'plain' as const,
});
const idle: SessionInputLiveWork = {
  session: 'settled',
  input: 'settled',
  agents: 'settled',
  attention: 'settled',
  settledAt: 1,
};
const working: SessionInputLiveWork = {
  ...idle,
  session: 'active',
  input: 'active',
};

/**
 * Two people on the owner's Machine. The session host process and each runner's
 * live-work reply are the process boundaries; the Home's admission answers are
 * the network boundary. The receiver, the live-work producer, the boundary owner
 * and the ordinary Stop owner run as in the daemon.
 */
function fixture() {
  let terminalUnavailable = false;
  const home = mkdtempSync(join(tmpdir(), 'happier-access-loss-sessions-'));
  const attribution = (accountId: string) => ({ serverId: 'home', accountId, machineId: 'machine', installationId: 'installation' });
  const lifetime = new AbortController();
  const tracked: TrackedSessionMap = new Map();
  const activity = new Map<string, SessionInputLiveWork>();
  const events: string[] = [];
  // The reason each Session's own exit write carried (the session host process boundary).
  const recorded = new Map<string, unknown>();
  const stopHandoffs = new Map<string, unknown>();
  const accessRestored = new Set<string>();
  let lost = false;
  // A person's own Sync link is stored under the Home's identity, everything else under the local profile name.
  let homeIdentity: string | null = 'home-identity';
  let watched = false;
  // A message waits, so the Session starts again as soon as its process has ended.
  const messageWaits = new Set<string>();
  // Withdrawal retires the requester authority a daemon read of that runner needs.
  const authorityWithdrawn = new Set<string>();
  // A runner's reply that reaches the daemon only later (the RPC returns, the daemon resumes after other work).
  let holdNextReply = false;
  const heldReplies: Array<() => void> = [];
  const producer = createSessionLiveWorkProducer({
    readSessions: () => [...tracked.values()],
    readActivity: async (session) => {
      if (authorityWithdrawn.has(session.requesterWorkAttributionV1?.accountId ?? '')) {
        throw new Error('requester_session_not_current');
      }
      // The runner answers with its live work at the moment it receives the read.
      const reply = activity.get(session.happySessionId!) ?? {
        session: 'unknown' as const,
        input: 'unknown' as const,
      };
      if (!holdNextReply) return reply;
      holdNextReply = false;
      return await new Promise<SessionInputLiveWork>((resolve) => {
        heldReplies.push(() => resolve(reply));
      });
    },
  });
  let pushRevision = 0;
  let nextPid = 900;
  const host = (sessionId: string, accountId: string | null) => {
    const pid = nextPid++;
    let observe!: () => void;
    let commandEnded = false;
    const session: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(pid),
      pid,
      startedBy: 'daemon',
      happySessionId: sessionId,
      ...(accountId
        ? {
            requesterWorkAttributionV1: {
              serverId: 'home',
              accountId,
              machineId: 'machine',
              installationId: 'installation',
            },
          }
        : {}),
      hostedSession: hostedSessionFixture({
        // The session host process ends this Session; its runner's single exit write
        // carries the reason the host's Stop named, and it reports its exit.
        end: async (stop) => {
          stopHandoffs.set(sessionId, stop);
          const lifecycleStateReason = stop?.lifecycleStateReason;
          events.push(`end:${sessionId}`);
          if (lifecycleStateReason) recorded.set(sessionId, lifecycleStateReason);
          tracked.delete(session.trackingKey);
          commandEnded = true;
          if (messageWaits.delete(sessionId)) hostScoped(sessionId, 'guest');
          producer.notifyChanged();
          observe();
          return { status: 'termination_requested' } as const;
        },
        hasReportedCommandEnd: () => commandEnded,
        observed: new Promise<void>((resolve) => {
          observe = resolve;
        }),
      }),
    };
    tracked.set(session.trackingKey, session);
    activity.set(sessionId, idle);
    return session;
  };
  /** Without their Account key: the only kind Restricted has, and an encrypted Account's also with Full access. */
  const hostScoped = (sessionId: string, accountId: string) => {
    const session = host(sessionId, null);
    session.scopedSessionRequester = { attribution: attribution(accountId), homeServerIdentityId: 'home' };
    return session;
  };
  const stopSession = createStopSession({
    trackedSessionsByKey: tracked,
    readHostAttachmentState: async () => ({ status: 'absent' }),
    readTerminalAttachmentInfo: async () => null,
    waitForTrackedRunnersExit: async () => true,
    // As in the daemon: the withdrawn requester's metadata authority no longer resolves.
    retireAbsentTerminalControlServiceability: async () => {
      throw new PluginError({ code: 'requester_session_not_current' });
    },
  });
  const endSessions = createRequesterSessionAccessLossEnd({
    serverId: 'home',
    happyHomeDir: home,
    readHomeServerIdentityId: async () => homeIdentity,
    activeServerDir: home,
    readSessions: () => tracked.values(),
    readLiveWorkItems: async () => (await producer.read('changed')).items,
    subscribeLiveWork: (sessionId, listener) => {
      watched = true;
      return producer.subscribe(listener, sessionId);
    },
    isRequesterAccessCurrent: async (session) =>
      accessRestored.has(session.requesterWorkAttributionV1!.accountId),
    stopSession: (session, stop) =>
      stopSession(session.happySessionId!, {
        ...stop,
        expectedTrackedRunner: { tracked: session },
      }),
    lifetimeSignal: lifetime.signal,
  });
  const rpc = new RpcHandlerManager({
    scopePrefix: 'machine',
    encryptionMode: 'plain',
    logger: () => {},
    authorizeRequest: (request) =>
      authorizeMachineRpcRequest(request, {
        machineId: 'machine',
        resolveCustodianAccountId: async () => 'owner',
        resolveInstallationId: () => 'installation',
        verifyMachineAdmission: async () => true,
      }),
  });
  registerMachineAccessLossReceiver(rpc, {
    machineId: 'machine',
    serverId: 'home',
    resolveInstallationId: () => 'installation',
    happyHomeDir: home,
    readHomeServerIdentityId: async () => homeIdentity,
    readLiveWorkInventory: async () => producer.read(),
    cleanupRequesterMachineTerminals: async () => ({ kind: terminalUnavailable ? 'incomplete' : 'settled' }),
    cleanupRequesterMachineResources: async () => ({ kind: 'settled' }),
    endRequesterSessions: endSessions,
  });
  const call = (params: Record<string, unknown>) =>
    rpc.handleRequest({
      method: `machine:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`,
      authorization: MACHINE_ACCESS_LOSS_SERVER_ORIGIN,
      params: { v: 1, ...params },
      machineAdmission: admission('owner'),
    });
  const withdraw = (subjectAccountId: string, remainingRole?: 'use') => {
    lost = true;
    return call({ subjectAccountId, ...(remainingRole ? { remainingRole } : {}) });
  };
  const restrict = (subjectAccountId: string) => call({ subjectAccountId, remainingClass: 'restricted' });
  /** The sign-in this computer stores for a Full guest's Session, or for their Sync link. */
  const storeSignIn = async (sessionId: string, accountId: string, mode: 'plain' | 'e2ee' = 'plain',
    kind: Readonly<{ scope?: 'workspace_sync_relationship'; endpointRole?: 'source' }> = {}) => {
    const binding = { happyHomeDir: home, sessionId, attribution: attribution(accountId), ...kind };
    await createRequesterSessionCredentialCustody({ ...binding, credentials: { token: `token-${accountId}`,
      encryption: mode === 'plain' ? null : { type: 'dataKey', publicKey: new Uint8Array(32).fill(1), machineKey: new Uint8Array(32).fill(2) } } });
    return async () => await stat(requesterSessionCredentialPath(binding)).then(() => true, () => false);
  };
  /** The sign-in this computer stores for the Sync link of a person with their own Linux user. */
  const storeOwnLinkSignIn = async (relationshipId: string, accountId: string) => {
    const requester = { ...attribution(accountId), serverId: 'home-identity' };
    const { path } = await createWorkspaceSyncRelationshipCredentialCustody({ happyHomeDir: home, relationshipId, attribution: requester,
      credentials: { token: `token-${accountId}`, encryption: null }, homeServerIdentityId: 'home-identity',
      executionIdentity: { kind: 'isolated', requester, separationRequired: true } });
    return async () => await stat(path).then(() => true, () => false);
  };
  /** The sign-in of the guest's own AI account in their Agent home here. */
  const storeAgentSignIn = async (accountId: string) => {
    const { activeServerDir } = resolveRequesterSessionRuntimeDirectories({ activeServerDir: home,
      connectedServicesMaterializationBaseDir: home, attribution: { accountId } });
    const agentHome = join(resolveConnectedServiceHomeDir({ activeServerDir, serviceId: 'happier.agent.codex/openai-codex',
      profileId: 'work', agentId: 'codex' }), 'codex-home');
    await mkdir(agentHome, { recursive: true });
    await writeFile(join(agentHome, 'auth.json'), 'made-up sign-in');
    await writeFile(join(agentHome, 'history'), 'conversation');
    return { kept: async () => await stat(join(agentHome, 'auth.json')).then(() => true, () => false),
      conversation: async () => await readFile(join(agentHome, 'history'), 'utf8') };
  };
  /** The runner finishes its turn, delivers the result, then pushes its settled live work. */
  const finishTurn = (sessionId: string) => {
    events.push(`result:${sessionId}`);
    activity.set(sessionId, idle);
    producer.notifySessionChanged(sessionId);
  };
  const startTurn = (sessionId: string) => {
    activity.set(sessionId, working);
  };
  /** The runner's own live-work push (`/session-activity-changed`). */
  const pushLiveWork = (session: TrackedSession, work: SessionInputLiveWork) => {
    activity.set(session.happySessionId!, work);
    producer.notifySessionChanged(session.happySessionId!, { runnerPid: session.sessionRunnerPid ?? session.pid, revision: ++pushRevision, activity: work });
  };
  const running = () =>
    [...tracked.values()].map((session) => session.happySessionId);
  // After a loss, stored sign-ins are deleted before the daemon looks at the running work.
  const flush = async () => {
    if (lost) await expect.poll(() => watched).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return {
    setTerminalUnavailable: (value: boolean) => { terminalUnavailable = value; },
    host,
    hostScoped,
    messageWaits,
    restrict,
    storeSignIn,
    storeOwnLinkSignIn,
    setHomeIdentity: (value: string | null) => { homeIdentity = value; },
    storeAgentSignIn,
    recorded,
    stopHandoffs,
    withdraw,
    census: () => call({ kind: 'requesters' }),
    finishTurn,
    startTurn,
    pushLiveWork,
    /** A restarted daemon's one read of a re-adopted Session's live work from its host (as the runtime applies it). */
    adoptionReport: (session: TrackedSession, work: SessionInputLiveWork) =>
      producer.notifySessionChanged(session.happySessionId!, { runnerPid: session.pid, revision: 0, activity: work }),
    /** An ordinary Stop of that exact runner (no reason). */
    stop: (session: TrackedSession) => stopSession(session.happySessionId!, { expectedTrackedRunner: { tracked: session } }),
    /** An explicit confirmation (the owner's activity view or a natural-boundary read). */
    confirmLiveWork: () => producer.read(),
    /** An unattributed process-set change, such as a Browser engine's renderer starting or exiting. */
    processSetChanged: () => producer.notifyChanged(),
    /** A content-free `/session-activity-changed` (a follow occurrence) and the passive reread it causes. */
    contentFreeChangeReread: async (sessionId: string, opts?: Readonly<{ replyLater: true }>) => {
      producer.notifySessionChanged(sessionId);
      if (opts?.replyLater) holdNextReply = true;
      return await producer.read('changed');
    },
    releaseHeldReplies: () => { for (const release of heldReplies.splice(0)) release(); },
    activity,
    authorityWithdrawn,
    running,
    events,
    accessRestored,
    flush,
    dispose: () => { lifetime.abort(); rmSync(home, { recursive: true, force: true }); },
  };
}

let agents: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  agents = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
});
afterAll(async () => { await agents?.dispose(); });

let current: ReturnType<typeof fixture> | null = null;
afterEach(() => {
  vi.restoreAllMocks();
  current?.dispose();
  current = null;
});

describe('a guest whose share is withdrawn during a terminal cleanup failure', () => {
  it.each(['plain', 'e2ee'] as const)('ends the guest Sessions and clears sign-ins before a later cleanup retry (%s)', async (mode) => {
    const f = (current = fixture());
    f.host('resting', 'guest');
    const busy = f.host('busy', 'guest');
    f.hostScoped('restricted', 'guest');
    f.host('other', 'other');
    const restingSignIn = await f.storeSignIn('resting', 'guest', mode);
    const busySignIn = await f.storeSignIn('busy', 'guest', mode);
    const otherSignIn = await f.storeSignIn('other', 'other', mode);
    const agent = await f.storeAgentSignIn('guest');
    f.startTurn('busy');
    f.setTerminalUnavailable(true);

    const withdrawn = f.withdraw('guest');
    await expect.poll(() => f.running().sort()).toEqual(['busy', 'other']);
    expect(await busySignIn()).toBe(true);
    f.pushLiveWork(busy, idle);

    await expect(withdrawn).resolves.toEqual({ kind: 'incomplete' });
    expect(f.running()).toEqual(['other']);
    expect(await restingSignIn()).toBe(false);
    expect(await busySignIn()).toBe(false);
    expect(await agent.kept()).toBe(false);
    expect(await otherSignIn()).toBe(true);
    expect([...f.recorded]).toEqual(expect.arrayContaining([
      ['resting', 'machine_access_withdrawn'],
      ['busy', 'machine_access_withdrawn'],
      ['restricted', 'machine_access_withdrawn'],
    ]));

    f.setTerminalUnavailable(false);
    await expect(f.withdraw('guest')).resolves.toEqual({ kind: 'settled' });
    expect(f.events.filter((event) => event.startsWith('end:')).sort()).toEqual(['end:busy', 'end:resting', 'end:restricted']);
  });
});

describe('a guest whose access becomes Restricted', () => {
  it.each(['plain', 'e2ee'] as const)('leaves no sign-in of theirs here, resting or stopped (%s)', async (mode) => {
    const f = (current = fixture());
    f.host('resting', 'guest');
    f.host('other', 'other');
    f.hostScoped('restricted', 'guest');
    const [resting, stopped, link, other] = [await f.storeSignIn('resting', 'guest', mode), await f.storeSignIn('stopped', 'guest', mode),
      await f.storeSignIn('link', 'guest', mode, { scope: 'workspace_sync_relationship', endpointRole: 'source' }),
      await f.storeSignIn('other', 'other', mode)];
    const agent = await f.storeAgentSignIn('guest');
    const otherAgent = await f.storeAgentSignIn('other');
    expect(await f.restrict('guest')).toEqual({ kind: 'settled' });
    expect(f.running()).toEqual(['other', 'restricted']);
    // They still have access: nothing may tell them that it was withdrawn.
    expect(f.recorded.size).toBe(0);
    expect([await resting(), await stopped(), await link(), await agent.kept()]).toEqual([false, false, false, false]);
    expect(await agent.conversation()).toBe('conversation');
    expect([await other(), await otherAgent.kept()]).toEqual([true, true]);
  });

  it('ends an encrypted Session that brought a sign-in, and leaves it running without one when a message wakes it', async () => {
    const f = (current = fixture());
    f.hostScoped('resting', 'guest');
    f.hostScoped('waiting', 'guest');
    f.messageWaits.add('waiting');
    const [resting, waiting, agent] = [await f.storeSignIn('resting', 'guest', 'e2ee'), await f.storeSignIn('waiting', 'guest', 'e2ee'), await f.storeAgentSignIn('guest')];
    expect(await f.restrict('guest')).toEqual({ kind: 'settled' });
    expect([f.running(), f.recorded.size]).toEqual([['waiting'], 0]);
    expect([await resting(), await waiting(), await agent.kept()]).toEqual([false, false, false]);
  });

  it.each(['host', 'hostScoped'] as const)('lets a running turn finish with its sign-in and deletes the others at once (%s)', async (start) => {
    const f = (current = fixture());
    f[start]('working', 'guest');
    const ordinary = f.host('ordinary', 'owner');
    await f.stop(ordinary);
    expect(f.stopHandoffs.get('ordinary') ?? {}).not.toHaveProperty('endOpenRuns');
    f.startTurn('working');
    const [working, stopped, agent] = [await f.storeSignIn('working', 'guest'), await f.storeSignIn('stopped', 'guest'), await f.storeAgentSignIn('guest')];
    const outcome = f.restrict('guest');
    await expect.poll(stopped).toBe(false);
    expect([f.running(), await working(), await agent.kept()]).toEqual([['working'], true, true]);
    // The Home still admits them, but Restricted: that keeps no sign-in here.
    f.accessRestored.add('guest');
    expect(f.stopHandoffs.has('working')).toBe(false);
    f.finishTurn('working');
    expect(await outcome).toEqual({ kind: 'settled' });
    expect(f.stopHandoffs.get('working')).toEqual({ endOpenRuns: true });
    expect([f.running(), await working(), await agent.kept()]).toEqual([[], false, false]);
  });

  it('is named after a restart by what is stored here, without any running work', async () => {
    const f = (current = fixture());
    await f.storeSignIn('stopped', 'guest');
    await f.storeSignIn('link', 'another', 'plain', { scope: 'workspace_sync_relationship', endpointRole: 'source' });
    expect(await f.census()).toEqual({ kind: 'requesters', accountIds: ['guest', 'another'], coverage: 'complete' });
  });
});

describe('withdrawn guest Sessions end at their natural boundary', () => {
  it('leaves no sign-in of theirs here', async () => {
    const f = (current = fixture());
    f.host('resting', 'guest');
    const [resting, stopped, agent] = [await f.storeSignIn('resting', 'guest'), await f.storeSignIn('stopped', 'guest'), await f.storeAgentSignIn('guest')];
    expect(await f.withdraw('guest')).toEqual({ kind: 'settled' });
    expect([await resting(), await stopped(), await agent.kept()]).toEqual([false, false, false]);
  });

  it.each(['withdraw', 'restrict'] as const)('leaves no sign-in of a guest with their own Linux user for their Sync link, and names them before (%s)', async (loss) => {
    const f = (current = fixture());
    const [guest, second, owner] = [await f.storeOwnLinkSignIn('guest-link', 'guest'), await f.storeOwnLinkSignIn('second-link', 'second'),
      await f.storeOwnLinkSignIn('owner-link', 'owner')];
    expect(await f.census()).toEqual({ kind: 'requesters', accountIds: expect.arrayContaining(['guest', 'second', 'owner']), coverage: 'complete' });
    expect(await f[loss]('guest')).toEqual({ kind: 'settled' });
    expect([await guest(), await second(), await owner()]).toEqual([false, true, true]);
    expect(await f.census()).toEqual({ kind: 'requesters', accountIds: expect.not.arrayContaining(['guest']), coverage: 'complete' });
  });

  it('does not say it is done while it cannot tell where the sign-in for their Sync link is', async () => {
    const f = (current = fixture());
    f.host('resting', 'guest');
    const [link, resting] = [await f.storeOwnLinkSignIn('guest-link', 'guest'), await f.storeSignIn('resting', 'guest')];
    f.setHomeIdentity(null);
    expect(await f.census()).toEqual({ kind: 'requesters', accountIds: ['guest'], coverage: 'unknown' });
    expect(await f.withdraw('guest')).toEqual({ kind: 'incomplete' });
    // Everything else ends all the same.
    expect([f.running(), await resting(), await link()]).toEqual([[], false, true]);
    f.setHomeIdentity('home-identity');
    expect(await f.withdraw('guest')).toEqual({ kind: 'settled' });
    expect(await link()).toBe(false);
  });

  it('names the withdrawal only through the Session\'s own exit write; an ordinary Stop names none', async () => {
    const f = (current = fixture());
    const ordinary = f.host('ordinary-session', 'owner');
    f.host('guest-session', 'guest');
    await f.stop(ordinary);
    expect(await f.withdraw('guest')).toEqual({ kind: 'settled' });
    expect(f.events).toEqual(['end:ordinary-session', 'end:guest-session']);
    expect([...f.recorded]).toEqual([['guest-session', 'machine_access_withdrawn']]);
  });

  it('ends an idle guest Session at once and leaves the owner and other people running', async () => {
    const f = (current = fixture());
    f.host('owner-session', 'owner');
    f.host('owner-plain-session', null);
    f.host('guest-session', 'guest');
    f.host('other-session', 'other');
    expect(await f.withdraw('guest')).toEqual({ kind: 'settled' });
    expect(f.running()).toEqual([
      'owner-session',
      'owner-plain-session',
      'other-session',
    ]);
    expect(f.events).toEqual(['end:guest-session']);
    expect(f.recorded.get('guest-session')).toBe('machine_access_withdrawn');
  });

  it('lets a running turn finish and deliver its result before the Session ends', async () => {
    const f = (current = fixture());
    f.host('guest-session', 'guest');
    f.startTurn('guest-session');
    const outcome = f.withdraw('guest');
    await f.flush();
    expect(f.running()).toEqual(['guest-session']);
    f.finishTurn('guest-session');
    expect(await outcome).toEqual({ kind: 'settled' });
    expect(f.events).toEqual(['result:guest-session', 'end:guest-session']);
    expect(f.recorded.get('guest-session')).toBe('machine_access_withdrawn');
    expect(f.running()).toEqual([]);
  });

  it('keeps the Session when Manage narrows to Use', async () => {
    const f = (current = fixture());
    f.host('guest-session', 'guest');
    expect(await f.withdraw('guest', 'use')).toEqual({ kind: 'settled' });
    expect(f.running()).toEqual(['guest-session']);
  });

  it('keeps the Session when access is restored before the running turn finishes', async () => {
    const f = (current = fixture());
    f.host('guest-session', 'guest');
    f.startTurn('guest-session');
    const outcome = f.withdraw('guest');
    await f.flush();
    f.accessRestored.add('guest');
    f.finishTurn('guest-session');
    expect(await outcome).toEqual({ kind: 'settled' });
    expect(f.running()).toEqual(['guest-session']);
    expect(f.events).toEqual(['result:guest-session']);
    expect(f.recorded.size).toBe(0);
  });

  it('reaches a withdrawal missed while the daemon was offline through the reconnect census', async () => {
    const f = (current = fixture());
    f.host('owner-session', 'owner');
    f.host('guest-session', 'guest');
    const census = await f.census();
    expect(census).toMatchObject({ kind: 'requesters', coverage: 'complete' });
    expect((census as { accountIds: string[] }).accountIds).toContain('guest');
    // The Home re-decides each census subject from its current role; the guest has none.
    expect(await f.withdraw('guest')).toEqual({ kind: 'settled' });
    expect(f.running()).toEqual(['owner-session']);
  });

  it('ends an idle Session whose live work was last confirmed by a read when its Browser engine changes the process set after withdrawal', async () => {
    const f = (current = fixture());
    const guest = f.host('guest-session', 'guest');
    f.pushLiveWork(guest, idle);
    await f.confirmLiveWork();
    f.authorityWithdrawn.add('guest');
    f.processSetChanged();
    const outcome = f.withdraw('guest');
    for (let i = 0; i < 5; i += 1) await f.flush();
    expect(f.events).toEqual(['end:guest-session']);
    expect(await outcome).toEqual({ kind: 'settled' });
  });

  it('still waits for a turn that was running at the last confirmation, then ends on the runner push', async () => {
    const f = (current = fixture());
    const guest = f.host('guest-session', 'guest');
    f.pushLiveWork(guest, working);
    await f.confirmLiveWork();
    f.authorityWithdrawn.add('guest');
    f.processSetChanged();
    const outcome = f.withdraw('guest');
    for (let i = 0; i < 5; i += 1) await f.flush();
    expect(f.running()).toEqual(['guest-session']);
    f.pushLiveWork(guest, idle);
    expect(await outcome).toEqual({ kind: 'settled' });
    expect(f.events).toEqual(['end:guest-session']);
  });

  it('ends an idle Session whose mid-turn read reply reached the daemon after the runner pushed its settled turn end (#139 idle arms)', async () => {
    const f = (current = fixture());
    const guest = f.host('guest-session', 'guest');
    // Turn start: input accepted; the Agent publishes no runtime activity, so `session` stays settled.
    const turnInProgress: SessionInputLiveWork = { ...idle, input: 'active' };
    f.pushLiveWork(guest, turnInProgress);
    // First follow occurrence: the reread reaches the runner mid-turn; its reply resumes in the daemon later.
    const midTurnRead = f.contentFreeChangeReread('guest-session', { replyLater: true });
    await f.flush();
    // Turn end: the runner pushes settled, then a second follow occurrence rereads the idle runner.
    f.pushLiveWork(guest, idle);
    await f.contentFreeChangeReread('guest-session');
    f.releaseHeldReplies();
    await midTurnRead;
    const outcome = f.withdraw('guest');
    for (let i = 0; i < 5; i += 1) await f.flush();
    expect(f.events).toEqual(['end:guest-session']);
    expect(await outcome).toEqual({ kind: 'settled' });
  });

  it('ends a Session whose turn was over when the withdrawal arrived although its Agent cannot tell whether it is idle', async () => {
    const f = (current = fixture());
    const guest = f.host('guest-session', 'guest');
    // Claude's first turn in a new Session: its background work stays unobserved until the second prompt.
    const turnOver: SessionInputLiveWork = { ...idle, session: 'unknown' };
    f.pushLiveWork(guest, { ...turnOver, input: 'active' });
    f.pushLiveWork(guest, turnOver);
    const outcome = f.withdraw('guest');
    for (let i = 0; i < 5; i += 1) await f.flush();
    expect(f.events).toEqual(['end:guest-session']);
    expect(await outcome).toEqual({ kind: 'settled' });
  });

  it('still waits for that Session while its turn runs, and while nothing is known about it', async () => {
    const f = (current = fixture());
    const guest = f.host('guest-session', 'guest');
    f.pushLiveWork(guest, { session: 'unknown', input: 'unknown' });
    const outcome = f.withdraw('guest');
    for (let i = 0; i < 5; i += 1) await f.flush();
    expect(f.running()).toEqual(['guest-session']);
    f.pushLiveWork(guest, { ...idle, session: 'unknown', input: 'active' });
    for (let i = 0; i < 5; i += 1) await f.flush();
    expect(f.running()).toEqual(['guest-session']);
    f.pushLiveWork(guest, { ...idle, session: 'unknown' });
    expect(await outcome).toEqual({ kind: 'settled' });
    expect(f.events).toEqual(['end:guest-session']);
  });

  it('hears the turn end of a runner that a launcher process started', async () => {
    const f = (current = fixture());
    const guest = f.host('guest-session', 'guest');
    // The daemon tracks the launcher; the runner reports under its own process id.
    guest.sessionRunnerPid = guest.pid + 1000;
    f.pushLiveWork(guest, working);
    f.authorityWithdrawn.add('guest');
    const outcome = f.withdraw('guest');
    for (let i = 0; i < 5; i += 1) await f.flush();
    expect(f.running()).toEqual(['guest-session']);
    f.pushLiveWork(guest, idle);
    // The wait is over. No process has these ids, so the Stop owner finds nothing left to end.
    expect(await outcome).toEqual({ kind: 'settled' });
  });

  it('still waits when a turn starts after the settled push and the runner reports it', async () => {
    const f = (current = fixture());
    const guest = f.host('guest-session', 'guest');
    f.pushLiveWork(guest, idle);
    // The same late-resuming read, but the runner is really mid-turn again when it answers.
    f.activity.set('guest-session', working);
    const read = f.contentFreeChangeReread('guest-session', { replyLater: true });
    await f.flush();
    f.releaseHeldReplies();
    await read;
    const outcome = f.withdraw('guest');
    for (let i = 0; i < 5; i += 1) await f.flush();
    expect(f.running()).toEqual(['guest-session']);
    f.pushLiveWork(guest, idle);
    expect(await outcome).toEqual({ kind: 'settled' });
    expect(f.events).toEqual(['end:guest-session']);
  });

  it('ends an idle Session withdrawn while the daemon was offline once its host reports the live work on re-adoption', async () => {
    const f = (current = fixture());
    // A restarted daemon: no report retained, and the guest's authority is already gone.
    const guest = f.host('guest-session', 'guest');
    f.authorityWithdrawn.add('guest');
    const outcome = f.withdraw('guest');
    for (let i = 0; i < 5; i += 1) await f.flush();
    expect(f.running()).toEqual(['guest-session']);
    f.adoptionReport(guest, idle);
    expect(await outcome).toEqual({ kind: 'settled' });
    expect(f.events).toEqual(['end:guest-session']);
  });

  it('reuses the pending end when the same loss is dispatched again mid-turn', async () => {
    const f = (current = fixture());
    f.host('guest-session', 'guest');
    f.startTurn('guest-session');
    const first = f.withdraw('guest');
    const second = f.withdraw('guest');
    await f.flush();
    f.finishTurn('guest-session');
    expect(await Promise.all([first, second])).toEqual([
      { kind: 'settled' },
      { kind: 'settled' },
    ]);
    expect(f.events).toEqual(['result:guest-session', 'end:guest-session']);
  });
});
