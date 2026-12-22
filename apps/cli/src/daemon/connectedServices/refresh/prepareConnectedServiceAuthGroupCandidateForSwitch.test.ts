import { describe, expect, it, vi } from 'vitest';

import { createConnectedServiceSessionAuthSwitchCore } from '../runtimeAuth/connectedServiceSessionAuthSwitchCore';
import { prepareConnectedServiceAuthGroupCandidateForSwitch } from './prepareConnectedServiceAuthGroupCandidateForSwitch';

function result(input: Readonly<{
  status: 'refreshed' | 'not_needed' | 'not_oauth' | 'lease_not_acquired' | 'credential_missing' | 'blocked_by_credential_health' | 'refresh_failed';
  category?: 'invalid_grant' | 'network_error';
}>) {
  return {
    status: input.status,
    credential: null,
    diagnostic: {
      serviceId: 'claude-subscription' as const,
      profileId: 'backup',
      reason: 'spawn_preflight' as const,
      status: input.status,
      ...(input.category ? { category: input.category } : {}),
      expiresAt: null,
      expiryAgeMs: null,
      refreshWindowMs: 60_000,
    },
  };
}

describe('prepareConnectedServiceAuthGroupCandidateForSwitch', () => {
  it('lets two sessions switch to each other\'s profile at the same time', async () => {
    const core = createConnectedServiceSessionAuthSwitchCore();
    const sessionByProfileId: Readonly<Record<string, string>> = { primary: 'session-1', backup: 'session-2' };
    let holders = 0;
    let observeBothHeld!: () => void;
    const bothHeld = new Promise<void>((resolve) => {
      observeBothHeld = resolve;
    });
    // Like the coordinator, settle only after the credential reached the session that uses the profile.
    const refreshService = {
      refreshConnectedServiceCredentialForSpawnPreflight: async ({ profileId }: Readonly<{ profileId: string }>) => {
        await core.run({
          sessionId: sessionByProfileId[profileId]!,
          reason: 'automatic_runtime_failure',
          acceptLoan: true,
          execute: async () => {},
        });
        return result({ status: 'refreshed' });
      },
    };
    const outcomes: string[] = [];
    const switchTo = (sessionId: string, profileId: string) => core.run({
      sessionId,
      reason: 'automatic_runtime_failure',
      execute: async () => {
        holders += 1;
        if (holders === 2) observeBothHeld();
        await bothHeld;
        const { status } = await prepareConnectedServiceAuthGroupCandidateForSwitch({
          serviceId: 'claude-subscription',
          profileId,
          reason: 'auth_expired',
          refreshService,
        });
        outcomes.push(`${sessionId}:${status}`);
      },
    });

    void switchTo('session-1', 'backup');
    void switchTo('session-2', 'primary');

    await expect.poll(() => [...outcomes].sort(), { timeout: 2_000 }).toEqual(['session-1:ready', 'session-2:ready']);
  });

  it('force-validates auth-recovery candidates and excludes permanent refresh failures', async () => {
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => result({
      status: 'refresh_failed',
      category: 'invalid_grant',
    }));

    await expect(prepareConnectedServiceAuthGroupCandidateForSwitch({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      reason: 'auth_expired',
      refreshService: { refreshConnectedServiceCredentialForSpawnPreflight },
    })).resolves.toEqual({
      status: 'ineligible',
      memberState: { credentialHealthStatus: 'needs_reauth' },
    });
    expect(refreshConnectedServiceCredentialForSpawnPreflight).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      force: true,
    });
  });

  it('keeps transient candidate failures operation-local and lets the selector try another member', async () => {
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => result({
      status: 'refresh_failed',
      category: 'network_error',
    }));

    await expect(prepareConnectedServiceAuthGroupCandidateForSwitch({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      reason: 'refresh_failed',
      refreshService: { refreshConnectedServiceCredentialForSpawnPreflight },
    })).resolves.toEqual({
      status: 'ineligible',
      memberState: { credentialHealthStatus: 'refresh_failed_retryable' },
    });
  });

  it('uses ordinary preflight to reject an unusable quota candidate without adding a second selector', async () => {
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => result({
      status: 'refresh_failed',
      category: 'invalid_grant',
    }));

    await expect(prepareConnectedServiceAuthGroupCandidateForSwitch({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      reason: 'usage_limit',
      refreshService: { refreshConnectedServiceCredentialForSpawnPreflight },
    })).resolves.toEqual({
      status: 'ineligible',
      memberState: { credentialHealthStatus: 'needs_reauth' },
    });
    expect(refreshConnectedServiceCredentialForSpawnPreflight).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      force: false,
    });
  });
});
