import { describe, expect, it, vi } from 'vitest';

import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { releaseUnretainedRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionRuntimeContextLifetime';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';

import { createRunnerIsolationIdentity } from './runnerIsolationIdentity';

const sessionId = 'session-a';
const origin = { serverIdentityId: 'home-a', machineId: 'machine-a' };
const attribution = { serverId: 'profile-a', accountId: 'member', machineId: origin.machineId, installationId: 'installation-a' };
const isolated = { kind: 'isolated', requester: attribution, separationRequired: true };
const unavailable = { kind: 'unknown', reason: 'session_requester_unavailable' };

function setup(source: 'borrowed' | 'recovered' | 'temporary') {
  let disposed = false;
  const isCurrent = vi.fn(async () => !disposed);
  const dispose = vi.fn(async () => { disposed = true; });
  // The runtime port stands in for the requester's Home and its owned resources.
  const runtime = {
    bootstrap: { attribution, homeServerIdentityId: origin.serverIdentityId, getBoundSessionId: () => sessionId },
    isCurrent,
    dispose,
  } as unknown as RequesterSessionRuntimeContext;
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
  return { identity, tracked, runtime, isCurrent, dispose, resolveRuntime, releaseRuntime };
}

describe('runner isolation identity requester custody', () => {
  it('keeps borrowed custody across prefetch and repeated native launches', async () => {
    const { identity, resolveRuntime, releaseRuntime, dispose } = setup('borrowed');
    identity.prefetch();
    expect(await identity.resolve()).toEqual(isolated);
    expect(await identity.resolve()).toEqual(isolated);
    expect(resolveRuntime).not.toHaveBeenCalled();
    expect(releaseRuntime).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
  });

  it('releases the acquisition after recovery and allows the published tracked context', async () => {
    const { identity, runtime, resolveRuntime, releaseRuntime, dispose } = setup('recovered');
    identity.prefetch();
    expect(await identity.resolve()).toEqual(isolated);
    expect(await identity.resolve()).toEqual(isolated);
    expect(resolveRuntime).toHaveBeenCalledTimes(1);
    expect(releaseRuntime).toHaveBeenCalledExactlyOnceWith(runtime);
    expect(dispose).not.toHaveBeenCalled();
  });

  it('disposes a temporary acquisition that has no tracked custody and refuses the launch', async () => {
    const { identity, runtime, releaseRuntime, dispose } = setup('temporary');
    identity.prefetch();
    expect(await identity.resolve()).toEqual(unavailable);
    expect(releaseRuntime).toHaveBeenCalledExactlyOnceWith(runtime);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  describe.each(['borrowed', 'recovered'] as const)('%s custody', (source) => {
    it('refuses the next launch after requester revocation', async () => {
      const { identity, isCurrent } = setup(source);
      expect(await identity.resolve()).toEqual(isolated);
      isCurrent.mockResolvedValue(false);
      expect(await identity.resolve()).toEqual(unavailable);
    });

    it.each(['replaced', 'cleared'] as const)('refuses the next launch after the tracked context is %s', async (change) => {
      const { identity, tracked, runtime, isCurrent } = setup(source);
      expect(await identity.resolve()).toEqual(isolated);
      tracked.requesterSessionRuntimeContext = change === 'replaced' ? { ...runtime } : undefined;
      isCurrent.mockClear();
      expect(await identity.resolve()).toEqual(unavailable);
      expect(isCurrent).not.toHaveBeenCalled();
    });
  });

  it('refuses when tracked custody changes during the launch currentness read', async () => {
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
    tracked.requesterSessionRuntimeContext = { ...runtime };
    observation.resolve(true);
    expect(await launch).toEqual(unavailable);
  });
});
