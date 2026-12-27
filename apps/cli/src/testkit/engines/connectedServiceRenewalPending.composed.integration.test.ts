import { expect, it, vi } from 'vitest';

import { createConnectedServiceSessionAuthSwitchCore } from '@/daemon/connectedServices/runtimeAuth/connectedServiceSessionAuthSwitchCore';
import { createConnectedServiceSwitchDeferralQueue } from '@/daemon/connectedServices/sessionAuthSwitch/connectedServiceSwitchDeferralQueue';
import { applyConnectedServiceCredentialUpdate } from '@/daemon/connectedServices/sessionAuthSwitch/credentialApplicationState';
import { requestPlannedRunnerRestart } from '@/daemon/plannedRunnerRestart/requestPlannedRunnerRestart';
import { adoptSessionsFromMarkers } from '@/daemon/reattach';
import { hashProcessCommand, readSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { createDeferred } from '@/testkit/async/deferred';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { withDroidEngine, withGrokEngine } from './acp';
import { openSession } from './host';

it.each([
  { name: 'Grok', serviceId: 'happier.agent.grok/xai', withEngine: withGrokEngine, serviceRestarted: false },
  { name: 'Droid', serviceId: 'happier.agent.droid/factory-cloud', withEngine: withDroidEngine, serviceRestarted: true },
])('silently renews $name for the first time (service restarted: $serviceRestarted) and preserves Pending order', ({ serviceId, withEngine, serviceRestarted }) => withEngine(async engine => {
  const followUpClaimed = createDeferred();
  const releaseClaim = createDeferred();
  const applyingRenewal = createDeferred();
  const home = await createProtectedFirstInputHomeHarness();
  try {
    let followUpId: string | undefined;
    const profileId = 'same-profile';
    const connectedServices = {
      v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId } },
    } as const;
    const fixture = await home.createSession('First message', {
      enqueueViaAccountHttp: true,
      metadata: { path: engine.cwd, connectedServices },
      async deliverSocketReply({ event, response }) {
        if (event === 'pending-materialize-next' && followUpId
          && (response as { message?: { localId?: string } } | undefined)?.message?.localId === followUpId) {
          followUpClaimed.resolve();
          await releaseClaim.promise;
        }
        return response;
      },
    });
    try {
      const { sessionId } = fixture;
      const pid = 4242;
      const trackingKey = legacyPidSessionTrackingKey(pid);
      const command = 'happier session fixture';
      const identity = { pid, command, processStartTimeMs: 1 };
      const tracked = serviceRestarted
        ? await withConfiguredDaemonTestHome({ prefix: 'connected-renewal-reattach-' }, async () => {
          await writeSessionMarker({ trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon',
            processStartTimeMs: identity.processStartTimeMs, processCommandHash: hashProcessCommand(command),
            metadata: fixture.metadata });
          const marker = await readSessionMarker(trackingKey);
          if (!marker) throw new Error('Expected the original runner marker');
          const restored = new Map<typeof trackingKey, TrackedSession>();
          await adoptSessionsFromMarkers({ markers: [marker], trackedSessionsByKey: restored,
            happyProcesses: [{ pid, command, type: 'daemon-spawned-session' }],
            processIdentityByPid: new Map([[pid, identity]]) });
          const session = restored.get(trackingKey);
          if (!session) throw new Error('Expected the original runner to reattach');
          return session;
        })
        : { trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon',
          processCommandHash: hashProcessCommand(command), processStartTimeMs: identity.processStartTimeMs,
          spawnOptions: { directory: engine.cwd, connectedServices } } satisfies TrackedSession;
      const first = await openSession(engine, null, undefined, undefined, fixture);
      const retired = vi.spyOn(fixture.client, 'retireUndispatchedProviderInput');
      let closing: Promise<void> | undefined;
      try {
        const { vendor } = engine;
        const prompts = () => vendor.prompts.map(prompt => prompt.text);
        await vi.waitFor(() => expect(prompts()).toEqual(['First message']), { timeout: 5_000 });
        await vi.waitFor(async () => {
          expect((await fixture.client.readSessionTurnsProjection())?.turns).toEqual([
            expect.objectContaining({ status: 'in_progress' }),
          ]);
        }, { timeout: 5_000 });
        const events: unknown[] = [];
        const deferral = createConnectedServiceSwitchDeferralQueue({
          disableDeferral: false,
          emitSessionEvent: (_, event) => { events.push(event); },
        });
        deferral.recordTurnLifecycleEvent({ sessionId, event: 'prompt_or_steer' });
        const renewal = applyConnectedServiceCredentialUpdate({
          sessionId, serviceId, profileId, core: createConnectedServiceSessionAuthSwitchCore(),
          getTrackedSession: () => tracked,
          applyGeneration: async request => {
            expect(request.groupId).toBeNull();
            expect(request.activeProfileId).toBe(profileId);
            const restart = requestPlannedRunnerRestart({
              sessionId, tracked, reason: request.reason,
              deferral: { kind: 'connected_service_switch', source: 'automatic', policy: 'defer_until_turn_boundary',
                target: { serviceId, profileId, groupId: '', generation: 0 }, turnDeferralQueue: deferral },
              restartRequestedSessions: new Set(), trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
              isProcessSafeToSignal: async () => true,
              requestSignal: async request => {
                if (!await request.shouldSignal()) return { status: 'skipped_stale_owner' };
                closing = first.dispose();
                return { status: 'requested' };
              },
            });
            applyingRenewal.resolve();
            const result = await restart;
            return result.signaled ? { ok: true, action: 'restart_requested' } : { ok: false, errorCode: 'restart_not_signaled' };
          },
        });
        void renewal.catch(() => undefined);
        await Promise.race([applyingRenewal.promise, renewal.then(result => {
          throw new Error(`Renewal did not reach restart deferral: ${JSON.stringify(result)}`);
        })]);
        followUpId = await fixture.enqueueOwnerInput('Follow-up message');
        const laterId = await fixture.enqueueOwnerInput('Later message');
        expect((await fixture.readPending()).filter(row => row.status === 'queued').map(row => row.localId))
          .toEqual(expect.arrayContaining([followUpId, laterId]));
        expect(closing).toBeUndefined();

        await vendor.say('Answer to the first message');
        await vendor.finishTurn();
        await vi.waitFor(async () => {
          expect((await fixture.readPending()).find(row => row.localId === followUpId)).toMatchObject({ deliveryState: 'delivering' });
        }, { timeout: 5_000 });
        await followUpClaimed.promise;
        deferral.recordTurnLifecycleEvent({ sessionId, event: 'assistant_message_end' });
        await expect(renewal).resolves.toEqual({ status: 'restart_requested' });
        await vi.waitFor(() => expect(retired).toHaveBeenCalled(), { timeout: 5_000 });
        releaseClaim.resolve();
        await closing;
        expect(prompts()).toEqual(['First message']);
        expect((await fixture.readPending()).find(row => row.localId === followUpId))
          .toMatchObject({ deliveryBlockedReason: 'host_retired_before_dispatch' });

        const stored = first.readMetadata();
        expect(stored).not.toBeNull();
        await fixture.restartPublisher({ retireBeforeDispatch: true });
        const successor = await openSession(engine, null, stored ?? undefined, undefined, fixture);
        try {
          await vi.waitFor(() => expect(prompts()).toEqual(['First message', 'Follow-up message']), { timeout: 5_000 });
          expect((await fixture.readPending()).find(row => row.localId === laterId))
            .toMatchObject({ status: 'queued', deliveryState: null });
          expect(events).toEqual([]);
          await vendor.say('Answer to the follow-up');
          await vendor.finishTurn();
        } finally {
          fixture.client.prepareForClose();
          await successor.dispose();
        }
      } finally {
        releaseClaim.resolve();
        await (closing ?? first.dispose());
        retired.mockRestore();
      }
    } finally {
      await fixture.close();
    }
  } finally {
    await home.close();
  }
}), 30_000);
