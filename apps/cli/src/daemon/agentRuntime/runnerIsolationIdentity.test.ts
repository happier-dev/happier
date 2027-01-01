import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { releaseUnretainedRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionRuntimeContextLifetime';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';

import { createRunnerIsolationIdentity } from './runnerIsolationIdentity';

const sessionId = 'session-a';
const origin = { serverIdentityId: 'home-a', machineId: 'machine-a' };
const attribution = { serverId: 'profile-a', accountId: 'member', machineId: origin.machineId, installationId: 'installation-a' };
const isolated = { kind: 'isolated', requester: attribution, separationRequired: true };
const unavailable = { kind: 'unknown', reason: 'session_requester_unavailable' };

function createRequesterRuntime() {
  let disposed = false;
  const isCurrent = vi.fn(async () => !disposed);
  const dispose = vi.fn(async () => { disposed = true; });
  const getBoundSessionId = vi.fn(() => sessionId);
  // The runtime port stands in for the requester's Home and its owned resources.
  const runtime = {
    bootstrap: { attribution, homeServerIdentityId: origin.serverIdentityId, getBoundSessionId },
    isCurrent,
    dispose,
  } as unknown as RequesterSessionRuntimeContext;
  return { runtime, isCurrent, dispose, getBoundSessionId };
}

function setup(source: 'borrowed' | 'recovered' | 'temporary') {
  const original = createRequesterRuntime();
  const { runtime } = original;
  const tracked: TrackedSession = {
    trackingKey: legacyPidSessionTrackingKey(1), pid: 1, startedBy: 'daemon', happySessionId: sessionId,
    requesterWorkAttributionV1: attribution,
    ...(source === 'borrowed' ? { requesterSessionRuntimeContext: runtime } : {}),
  };
  const resolveRuntime = vi.fn(async () => {
    // The production resolver publishes a recovered runtime on a live tracked Session.
    if (source === 'recovered') tracked.requesterSessionRuntimeContext = runtime;
    return runtime;
  });
  const releaseRuntime = vi.fn(async (context: RequesterSessionRuntimeContext | null) => {
    if (context) await releaseUnretainedRequesterSessionRuntimeContext(context, [tracked.requesterSessionRuntimeContext]);
  });
  const identity = createRunnerIsolationIdentity({
    signal: new AbortController().signal, serverId: attribution.serverId, serverBaseUrl: 'http://home.test',
    machineId: origin.machineId, sessionId, credentials: { token: 'fixture', encryption: null },
    custodianAccountId: 'custodian', tracked, origin, readOrigin: async () => origin, isCurrent: () => true,
    resolveRuntime, releaseRuntime,
  });
  return { ...original, identity, tracked, resolveRuntime, releaseRuntime };
}

describe('runner isolation identity of a scoped Session', () => {
  it.each([
    { label: 'runs as the person its start was signed for', installed: true },
    { label: 'refuses once that installation is gone', installed: false },
  ])('$label', async ({ installed }) => {
    const home = await mkdtemp(join(tmpdir(), 'scoped-session-identity-'));
    const previous = configuration.installationIdentityFile;
    Object.assign(configuration, { installationIdentityFile: join(home, 'installation-identity.json') });
    onTestFinished(async () => {
      Object.assign(configuration, { installationIdentityFile: previous });
      await rm(home, { recursive: true, force: true });
    });
    const { installationId } = await readOrCreateInstallationIdentity();
    const requester = { ...attribution, installationId: installed ? installationId : 'earlier-installation' };
    // This Machine holds no sign-in for that person: there is no requester runtime to find.
    const identity = createRunnerIsolationIdentity({
      signal: new AbortController().signal, serverId: attribution.serverId, serverBaseUrl: 'http://home.test',
      machineId: origin.machineId, sessionId, credentials: { token: 'fixture', encryption: null },
      custodianAccountId: 'custodian', origin, readOrigin: async () => origin, isCurrent: () => true,
      resolveRuntime: async () => null, releaseRuntime: async () => {},
      tracked: { trackingKey: legacyPidSessionTrackingKey(1), pid: 1, startedBy: 'daemon', happySessionId: sessionId,
        scopedSessionRequester: { attribution: requester, homeServerIdentityId: origin.serverIdentityId } },
    });
    expect(await identity.resolve()).toEqual(installed ? { kind: 'isolated', requester, separationRequired: true } : unavailable);
  });
});

describe('runner isolation identity before a foreground Session birth', () => {
  it.each(['same Session', 'another Session', 'previous installation', 'retired claim', 'receipt during launch', 'refusal during launch'] as const)(
    'qualifies the native launch only for the current admitted birth and installation (%s)', async (scenario) => {
      let homeAway = false;
      const fixture = await createProjectSessionRuntimeFixture({
        homeServerIdentityId: 'srv_local_native_home', storeTerminalSignIn: true,
        readAdditionalHttpResponse: async url => {
          if (homeAway && new URL(url).pathname.startsWith('/v2/sessions/')) {
            throw Object.assign(new Error('Home is away'), { code: 'ECONNREFUSED' });
          }
          return undefined;
        },
      });
      const credentials = fixture.storedTerminalSignIn!;
      const { attribution: requester, homeServerIdentityId } = fixture.bootstrap;
      const origin = { serverIdentityId: homeServerIdentityId!, machineId: requester.machineId };
      let pending = true;
      let refused = false;
      const transitionsDuringLaunch = scenario === 'receipt during launch' || scenario === 'refusal during launch';
      const originRead = Promise.withResolvers<void>();
      const settlement = Promise.withResolvers<void>();
      const source = {
        accountSource: { kind: 'freshAccount' as const, origin,
          hostAccountAgent: { ...requester, custodianAccountId: requester.accountId,
            installationId: scenario === 'previous installation' ? 'installation-before-update' : requester.installationId } },
        directory: fixture.directory,
        isCurrent: () => !refused,
      };
      const tracked = {
        trackingKey: legacyPidSessionTrackingKey(1), pid: 1, startedBy: 'terminal' as const, happySessionId: sessionId,
        readPendingForegroundLaunch: (id: string) => pending
          && id === (scenario === 'another Session' ? 'session-b' : sessionId) ? source : undefined,
      };
      const identity = createRunnerIsolationIdentity({
        signal: fixture.signal, serverId: requester.serverId, serverBaseUrl: fixture.bootstrap.serverHttpBaseUrl,
        machineId: requester.machineId, sessionId, credentials, custodianAccountId: requester.accountId,
        tracked, origin, readOrigin: async () => {
          originRead.resolve();
          if (transitionsDuringLaunch) await settlement.promise;
          return origin;
        }, isCurrent: () => true,
        releaseRuntime: async () => {},
      });
      homeAway = true;
      if (scenario === 'retired claim') pending = false;
      identity.prefetch();
      const launching = identity.resolve();
      if (transitionsDuringLaunch) {
        await originRead.promise;
        pending = false;
        refused = scenario === 'refusal during launch';
        settlement.resolve();
      }
      if (scenario === 'same Session' || scenario === 'receipt during launch') {
        expect(await launching).toEqual({
          kind: 'isolated', separationRequired: false, requester: { ...requester, serverId: origin.serverIdentityId },
        });
      } else if (scenario === 'previous installation' || scenario === 'refusal during launch') {
        expect(await launching).toEqual(unavailable);
      } else {
        await expect(launching).rejects.toMatchObject({ code: 'project_requester_home_unavailable' });
      }
      pending = false;
      await expect(identity.resolve()).rejects.toMatchObject({ code: 'project_requester_home_unavailable' });
    });
});

describe('runner isolation identity requester custody', () => {
  it('keeps borrowed custody across prefetch and repeated native launches', async () => {
    const { identity, resolveRuntime, releaseRuntime, dispose, getBoundSessionId } = setup('borrowed');
    identity.prefetch();
    expect(await identity.resolve()).toEqual(isolated);
    expect(getBoundSessionId).toHaveBeenCalledTimes(1);
    expect(await identity.resolve()).toEqual(isolated);
    expect(resolveRuntime).not.toHaveBeenCalled();
    expect(releaseRuntime).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
  });

  it('releases the acquisition after recovery and allows the published tracked context', async () => {
    const { identity, runtime, resolveRuntime, releaseRuntime, dispose, getBoundSessionId } = setup('recovered');
    identity.prefetch();
    expect(await identity.resolve()).toEqual(isolated);
    expect(getBoundSessionId).toHaveBeenCalledTimes(1);
    expect(await identity.resolve()).toEqual(isolated);
    expect(resolveRuntime).toHaveBeenCalledTimes(1);
    expect(releaseRuntime).toHaveBeenCalledExactlyOnceWith(runtime);
    expect(dispose).not.toHaveBeenCalled();
  });

  it('qualifies live custody arriving after prefetch released a temporary acquisition', async () => {
    const { identity, tracked, runtime, releaseRuntime, dispose, resolveRuntime } = setup('temporary');
    identity.prefetch();
    expect(await identity.resolve()).toEqual(unavailable);
    expect(releaseRuntime).toHaveBeenCalledExactlyOnceWith(runtime);
    expect(dispose).toHaveBeenCalledTimes(1);

    const recovered = createRequesterRuntime();
    tracked.requesterSessionRuntimeContext = recovered.runtime;
    expect(await identity.resolve()).toEqual(isolated);
    expect(await identity.resolve()).toEqual(isolated);
    expect(recovered.getBoundSessionId).toHaveBeenCalledTimes(1);
    expect(resolveRuntime).toHaveBeenCalledTimes(1);
    expect(releaseRuntime).toHaveBeenCalledExactlyOnceWith(runtime);
    expect(recovered.dispose).not.toHaveBeenCalled();
  });

  it('qualifies recovered custody once across concurrent and subsequent launches', async () => {
    const { identity, tracked, runtime, getBoundSessionId, resolveRuntime, releaseRuntime } = setup('borrowed');
    identity.prefetch();
    expect(await identity.resolve()).toEqual(isolated);
    expect(getBoundSessionId).toHaveBeenCalledTimes(1);

    const recovered = createRequesterRuntime();
    tracked.requesterSessionRuntimeContext = recovered.runtime;
    await releaseUnretainedRequesterSessionRuntimeContext(runtime, [recovered.runtime]);

    expect(await Promise.all([identity.resolve(), identity.resolve()])).toEqual([isolated, isolated]);
    expect(await identity.resolve()).toEqual(isolated);
    expect(recovered.getBoundSessionId).toHaveBeenCalledTimes(1);
    expect(getBoundSessionId).toHaveBeenCalledTimes(1);
    expect(resolveRuntime).not.toHaveBeenCalled();
    expect(releaseRuntime).not.toHaveBeenCalled();
    expect(recovered.dispose).not.toHaveBeenCalled();

    recovered.isCurrent.mockResolvedValue(false);
    expect(await identity.resolve()).toEqual(unavailable);
  });

  describe.each(['borrowed', 'recovered'] as const)('%s custody', (source) => {
    it('refuses the next launch after requester revocation', async () => {
      const { identity, isCurrent } = setup(source);
      expect(await identity.resolve()).toEqual(isolated);
      isCurrent.mockResolvedValue(false);
      expect(await identity.resolve()).toEqual(unavailable);
    });

    it.each([undefined, null])('refuses the next launch after tracked custody is cleared to %s', async (cleared) => {
      const { identity, tracked, isCurrent, resolveRuntime } = setup(source);
      expect(await identity.resolve()).toEqual(isolated);
      Reflect.set(tracked, 'requesterSessionRuntimeContext', cleared);
      isCurrent.mockClear();
      resolveRuntime.mockClear();
      identity.prefetch();
      expect(await identity.resolve()).toEqual(unavailable);
      expect(isCurrent).not.toHaveBeenCalled();
      expect(resolveRuntime).not.toHaveBeenCalled();
    });
  });

  it.each(['replaced', 'undefined', 'null'] as const)('refuses when tracked custody becomes %s during the launch currentness read', async (change) => {
    const { identity, tracked, runtime, isCurrent } = setup('borrowed');
    expect(await identity.resolve()).toEqual(isolated);
    const started = Promise.withResolvers<void>();
    const observation = Promise.withResolvers<boolean>();
    isCurrent.mockImplementationOnce(() => {
      started.resolve();
      return observation.promise;
    });
    const launch = identity.resolve();
    await started.promise;
    Reflect.set(tracked, 'requesterSessionRuntimeContext', change === 'replaced' ? { ...runtime } : change === 'null' ? null : undefined);
    observation.resolve(true);
    expect(await launch).toEqual(unavailable);
  });
});
