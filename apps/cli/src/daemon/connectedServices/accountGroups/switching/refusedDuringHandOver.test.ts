import { describe, expect, it } from 'vitest';

import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '../selection/selectConnectedServiceAuthGroupCandidate';
import {
  ConnectedServiceAuthGroupSwitchCoordinator,
  InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry,
  type ConnectedServiceAuthGroupSwitchState,
} from './ConnectedServiceAuthGroupSwitchCoordinator';

describe('a pool whose new account is still being handed to a Session', () => {
  it('moves on once when another Session reports that new account as refused', async () => {
    let current: ConnectedServiceAuthGroupSwitchState = {
      serviceId: 'claude-subscription',
      groupId: 'main',
      activeProfileId: 'primary',
      generation: 1,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
      members: ['primary', 'backup', 'tertiary'].map((profileId, index) => ({
        profileId, priority: index + 1, createdAtMs: index + 1, enabled: true,
      })),
      // The account refused first stays refused, as the daemon records it.
      memberStatesByProfileId: new Map([['primary', { authInvalidUntilMs: 60_000 }]]),
    };
    let releaseHandOver: () => void = () => {};
    let handOverStarted: () => void = () => {};
    const handOverHeld = new Promise<void>((resolve) => { releaseHandOver = resolve; });
    const handOverEntered = new Promise<void>((resolve) => { handOverStarted = resolve; });
    const chosen: string[] = [];
    let clockReads = 0;
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
      // An endless decision loop never yields to a timeout, so a limit of rounds ends it.
      nowMs: () => {
        clockReads += 1;
        if (clockReads > 1_000) throw new Error('the pool decision never ends');
        return 1_000;
      },
      loadState: async () => current,
      commitSwitch: async ({ toProfileId }) => {
        chosen.push(toProfileId);
        current = { ...current, activeProfileId: toProfileId, generation: current.generation + 1 };
        return current;
      },
      applyGeneration: async ({ sessionId }) => {
        if (sessionId === 'session-1') {
          handOverStarted();
          await handOverHeld;
        }
        return { ok: true };
      },
    });
    const refused = (sessionId: string, observedProfileId: string) => coordinator.switchAfterClassifiedFailure({
      sessionId, serviceId: 'claude-subscription', groupId: 'main', reason: 'auth_expired', observedProfileId,
    });

    const first = refused('session-1', 'primary');
    await handOverEntered;
    const second = refused('session-2', 'backup');
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseHandOver();
    await first;
    await expect(second).resolves.toMatchObject({ status: 'switched', activeProfileId: 'tertiary', generation: 3 });
    expect(chosen).toEqual(['backup', 'tertiary']);
  });
});
