import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildConnectedServiceCredentialRecord,
  ConnectedServiceCredentialRecordV1Schema,
  openConnectedServiceCredentialCiphertext,
  sealAccountScopedBlobCiphertext,
} from '@happier-dev/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiClient } from '@/api/api';
import type { Credentials } from '@/persistence';

import {
  DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
  type ConnectedServiceAuthGroupMemberRuntimeState,
} from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '../connectedServiceChildEnvironment';
import { ConnectedServiceRefreshCoordinator } from './ConnectedServiceRefreshCoordinator';
import { startConnectedServiceRefreshLoop } from './startConnectedServiceRefreshLoop';

const secret = new Uint8Array(32).fill(9);
const material = { type: 'legacy', secret } as const;
const credentials = { token: 'happy-token', encryption: material } satisfies Credentials;
const binding = { serviceId: 'claude-subscription', profileId: 'work' } as const;
const START = 1_000_000;

type SaveMode = 'store' | 'lose_request' | 'lose_response';

/** A relay with one credential that fences writes by revision and can lose a request or its response. */
function createRelay() {
  const record = (accessToken: string, refreshToken: string, expiresAt: number, updatedAt = START) => buildConnectedServiceCredentialRecord({
    now: updatedAt, ...binding, kind: 'oauth', expiresAt,
    oauth: { accessToken, refreshToken, idToken: null, scope: null, tokenType: null, providerAccountId: 'acct', providerEmail: null },
  });
  const seal = (payload: ReturnType<typeof record>) => sealAccountScopedBlobCiphertext({
    kind: 'connected_service_credential', material, payload, randomBytes: (length) => randomBytes(length),
  });
  const state = {
    ciphertext: seal(record('a0', 'r0', START + 10_000)),
    revision: 1,
    mode: 'store' as SaveMode,
    expiresAt: START + 10_000,
    health: 'connected',
  };
  const outage = { missing: false, leaseTaken: false };
  const onRead: { run: (() => void) | null } = { run: null };
  const onLease: { run: (() => void) | null } = { run: null };
  const onSave: { run: (() => void) | null } = { run: null };
  const saves: Array<{ ciphertext: string; expiresAt: number }> = [];
  const revisionId = () => `csr_${String(state.revision).padStart(22, '0')}`;
  const metadata = () => ({ kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: state.expiresAt });
  const api = {
    getAccountEncryptionMode: vi.fn(async () => 'e2ee'),
    getConnectedServiceCredentialSealed: vi.fn(async () => {
      onRead.run?.();
      onRead.run = null;
      return outage.missing ? null : {
        sealed: { format: 'account_scoped_v1', ciphertext: state.ciphertext }, metadata: metadata(),
        revisionSemantics: 'revisioned', credentialRevision: revisionId(),
      };
    }),
    acquireConnectedServiceRefreshLease: vi.fn(async (input: { ownerId?: string }) => {
      onLease.run?.();
      onLease.run = null;
      if (outage.leaseTaken) return { acquired: false, leaseUntil: Date.now() + 1_000 };
      return { acquired: true, leaseUntil: START + 60_000, ownerId: input.ownerId ?? 'machine-1', credentialRevision: revisionId() };
    }),
    registerConnectedServiceCredentialSealed: vi.fn(async (input: {
      sealed: { ciphertext: string }; metadata: { expiresAt: number }; expectedCredentialRevision: string;
    }) => {
      onSave.run?.();
      onSave.run = null;
      saves.push({ ciphertext: input.sealed.ciphertext, expiresAt: input.metadata.expiresAt });
      if (state.mode === 'lose_request') throw new Error('timeout of 30000ms exceeded');
      if (input.expectedCredentialRevision !== revisionId()) {
        return { error: 'connect_credential_mutation_superseded', reason: 'revision_mismatch', credentialRevision: revisionId() };
      }
      state.ciphertext = input.sealed.ciphertext;
      state.expiresAt = input.metadata.expiresAt;
      state.revision += 1;
      if (state.mode === 'lose_response') throw new Error('timeout of 30000ms exceeded');
      return { success: true, credentialRevision: revisionId() };
    }),
    updateConnectedServiceCredentialHealth: vi.fn(async ({ health }: { health: { status: string } }) => {
      state.health = health.status;
    }),
    listConnectedServiceProfiles: vi.fn(async () => ({
      serviceId: binding.serviceId, profiles: [{ profileId: binding.profileId, status: state.health }],
    })),
  };
  return {
    api, state, outage, onRead, onLease, onSave,
    /** Another daemon adds provider context: new revision and time, same (already revoked) refresh token. */
    touchContext() { state.ciphertext = seal(record('a0', 'r0', state.expiresAt, START + state.revision)); state.revision += 1; },
    /** The first save, given up by the client, reaches the server after all. */
    commitFirstSave() { Object.assign(state, saves[0]); state.revision += 1; },
    signInAgain() { state.ciphertext = seal(record('a9', 'r9', START + 9_000_000)); state.expiresAt = START + 9_000_000; state.revision += 1; },
    storedRefreshToken() {
      const opened = openConnectedServiceCredentialCiphertext({ material, ciphertext: state.ciphertext });
      const parsed = ConnectedServiceCredentialRecordV1Schema.parse(opened?.value);
      return parsed.kind === 'oauth' ? parsed.oauth.refreshToken : null;
    },
  };
}

describe('rotated credential whose storage is not confirmed', () => {
  let provider: ReturnType<typeof vi.fn>;
  let loop: ReturnType<typeof startConnectedServiceRefreshLoop>;

  beforeEach(() => {
    vi.useFakeTimers({ now: START });
    // The provider accepts each refresh token once, like Anthropic does.
    const used = new Set<string>();
    const answer = vi.fn(async (init: { body?: unknown }) => {
      const token = /r\d+/.exec(decodeURIComponent(String(init.body)))?.[0] ?? '';
      if (used.has(token)) {
        return { ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }), text: async () => '{"error":"invalid_grant"}' };
      }
      used.add(token);
      const next = Number(token.slice(1)) + 1;
      return { ok: true, status: 200, json: async () => ({ access_token: `a${next}`, refresh_token: `r${next}`, expires_in: 3600 }) };
    });
    provider = answer;
    // Only token requests carry a refresh token; the profile lookup afterwards is not a rotation.
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: { body?: unknown } = {}) => (
      String(init.body ?? '').includes('refresh_token')
        ? await answer(init)
        : { ok: false, status: 503, json: async () => ({}), text: async () => '' }
    )));
  });
  afterEach(() => {
    loop?.stop();
    loop = null;
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function createCoordinator(
    api: unknown,
    overrides: Partial<ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]> = {},
  ) {
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api: api as ApiClient, credentials, machineIdProvider: () => 'machine-1', ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir: await mkdtemp(join(tmpdir(), 'happier-undelivered-')), baseDir: await mkdtemp(join(tmpdir(), 'happier-undelivered-')),
      refreshWindowMs: 60_000, refreshLeaseMs: 120_000, now: () => Date.now(), logRefreshDiagnostic: vi.fn(),
      ...overrides,
    });
    loop = startConnectedServiceRefreshLoop({ enabled: true, tickMs: 30_000, coordinator, onTickError: vi.fn() });
    return coordinator;
  }

  it('stores the same rotation once the server answers again, without asking the provider twice', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(40_000);
    expect(relay.storedRefreshToken()).toBe('r0');

    relay.state.mode = 'store';
    await vi.advanceTimersByTimeAsync(120_000);
    expect(relay.storedRefreshToken()).toBe('r1');
    expect(provider).toHaveBeenCalledTimes(1);

    const saves = relay.api.registerConnectedServiceCredentialSealed.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(relay.api.registerConnectedServiceCredentialSealed).toHaveBeenCalledTimes(saves);
  });

  it('delivers the retained rotation when a session asks before the background retry', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    relay.state.mode = 'store';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding))
      .resolves.toMatchObject({ status: 'refreshed', credential: { oauth: { accessToken: 'a1' } } });
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('recognizes a write that was committed although the response was lost', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_response';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(relay.storedRefreshToken()).toBe('r1');
    expect(relay.api.registerConnectedServiceCredentialSealed).toHaveBeenCalledTimes(1);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('never overwrites a new sign-in with the retained rotation', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    relay.signInAgain();
    relay.state.mode = 'store';
    await vi.advanceTimersByTimeAsync(600_000);
    expect(relay.storedRefreshToken()).toBe('r9');
    expect(relay.api.registerConnectedServiceCredentialSealed).toHaveBeenCalledTimes(1);
  });

  it('still delivers after another daemon rewrote the revoked credential under a new revision', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    relay.touchContext();
    relay.state.mode = 'store';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.storedRefreshToken()).toBe('r1');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('does not hand a refused session the revoked credential that is still stored', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    const refusedRevision = `csr_${'1'.padStart(22, '0')}`;
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    relay.touchContext();
    relay.state.mode = 'store';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      ...binding, refusedCredential: { credentialRevision: refusedRevision, accessTokenFingerprint: null },
    })).resolves.toMatchObject({ status: 'refreshed', credential: { oauth: { accessToken: 'a1' } } });
    expect(relay.storedRefreshToken()).toBe('r1');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('renews the retained login before storing it when an outage outlasted its access token', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000);
    relay.state.mode = 'store';
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // Each expired token is renewed with its own refresh token, so the stored one is the provider's latest.
    expect(provider.mock.calls.length).toBeGreaterThan(1);
    expect(relay.storedRefreshToken()).toBe(`r${provider.mock.calls.length}`);
    expect(relay.state.expiresAt).toBeGreaterThan(Date.now());
  });

  it('hands a committed credential to the caller when only the response was lost', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_response';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding))
      .resolves.toMatchObject({ status: 'refreshed', credential: { oauth: { accessToken: 'a1' } } });
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('hands out the rotation when a delayed write commits just before the retry writes', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');

    relay.state.mode = 'store';
    relay.onSave.run = relay.commitFirstSave;
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding))
      .resolves.toMatchObject({ status: 'refreshed', credential: { oauth: { accessToken: 'a1' } } });
    expect(relay.storedRefreshToken()).toBe('r1');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('renews a committed credential that expires while the relay read is in flight', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_response';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');

    relay.state.mode = 'store';
    vi.setSystemTime(relay.state.expiresAt - 1);
    relay.onRead.run = () => vi.setSystemTime(relay.state.expiresAt + 1);

    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding))
      .resolves.toMatchObject({ status: 'refreshed', credential: { oauth: { accessToken: 'a2' } } });
    expect(relay.storedRefreshToken()).toBe('r2');
  });

  it('retries an untracked credential only while the daemon refresh loop is active', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');

    loop?.pause();
    relay.state.mode = 'store';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.storedRefreshToken()).toBe('r0');

    loop?.resume();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.storedRefreshToken()).toBe('r1');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('preserves the stored reconnect requirement when renewing a pending credential fails transiently', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');

    relay.state.health = 'needs_reauth';
    vi.setSystemTime(START + 3_600_001);
    provider.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}), text: async () => '' });
    await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding);

    expect(relay.state.health).toBe('needs_reauth');
    expect(relay.storedRefreshToken()).toBe('r0');
    relay.state.mode = 'store';
    await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding);
    expect(relay.storedRefreshToken()).toBe('r2');
  });

  it('keeps the reconnect latch on a scheduled delivery retry with stale projected health', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api, {
      resolveProjectedCredentialHealth: () => ({ kind: 'usable', status: 'connected' }),
    });
    provider.mockResolvedValueOnce({
      ok: false, status: 400, text: async () => '{"error":"invalid_grant"}',
    });
    await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding);
    expect(relay.state.health).toBe('needs_reauth');

    vi.setSystemTime(START + 60_000);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');

    vi.setSystemTime(START + 60_000 + 3_600_001);
    relay.state.mode = 'store';
    provider.mockResolvedValueOnce({ ok: false, status: 503, text: async () => '' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(relay.state.health).toBe('needs_reauth');
    expect(relay.storedRefreshToken()).toBe('r0');

    // This outage has passed an hour, so the existing delivery cadence is ten minutes.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(relay.storedRefreshToken()).toBe('r2');
  });

  it.each(['older', 'newer'] as const)('uses the rotation time to reconcile pool failures after a lost response (%s failure)', async (age) => {
    const relay = createRelay();
    let memberState: ConnectedServiceAuthGroupMemberRuntimeState = {
      authInvalidUntilMs: START + 60_000,
      lastFailureKind: 'auth_failed',
      lastObservedAtMs: age === 'older' ? START - 1 : START + 1,
    };
    const group = {
      groupId: 'pool', activeProfileId: binding.profileId, generation: 1, runtimeStateRevision: 1,
      policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
    };
    const coordinator = await createCoordinator({
      ...relay.api,
      getConnectedServiceAuthGroup: async () => ({ ...group, members: [{ profileId: binding.profileId, state: memberState }] }),
      updateConnectedServiceAuthGroupRuntimeState: async ({ memberStates }: { memberStates: Array<{ state: typeof memberState }> }) => {
        memberState = memberStates[0]!.state;
      },
    });
    coordinator.registerSpawnTarget({
      pid: 123, agentId: 'claude', materializationKey: 'pool-evidence',
      connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: {
        [binding.serviceId]: { source: 'connected', selection: 'group', groupId: group.groupId, profileId: binding.profileId },
      } },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group', serviceId: binding.serviceId, groupId: group.groupId,
          activeProfileId: binding.profileId, fallbackProfileId: 'backup', generation: group.generation,
        }]),
      },
    });
    relay.state.mode = 'lose_response';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    vi.setSystemTime(START + 5_000);
    await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding);

    expect(relay.storedRefreshToken()).toBe('r1');
    expect(memberState.lastFailureKind).toBe(age === 'older' ? undefined : 'auth_failed');
  });

  it('keeps the retained login while the server reports no credential', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    relay.outage.missing = true;
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000);
    relay.outage.missing = false;
    relay.state.mode = 'store';
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(relay.storedRefreshToken()).toBe(`r${provider.mock.calls.length}`);
    expect(relay.state.expiresAt).toBeGreaterThan(Date.now());
  });

  it('stays at the slow retry pace when the retained login is renewed during an outage', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(90 * 60_000);
    const saves = relay.api.registerConnectedServiceCredentialSealed.mock.calls.length;
    const renewals = provider.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(provider.mock.calls.length).toBeGreaterThan(renewals);
    expect(relay.api.registerConnectedServiceCredentialSealed.mock.calls.length - saves).toBeLessThanOrEqual(12);
  });

  it('still delivers the latest login when a delayed earlier save stored a spent one', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(3_720_000);
    expect(provider).toHaveBeenCalledTimes(2);
    relay.commitFirstSave();
    expect(relay.storedRefreshToken()).toBe('r1');
    relay.state.mode = 'store';
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(relay.storedRefreshToken()).toBe('r2');
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('renews a committed credential that the session already reported as refused', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_response';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    relay.state.mode = 'store';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      ...binding, refusedCredential: { credentialRevision: `csr_${'2'.padStart(22, '0')}`, accessTokenFingerprint: null },
    })).resolves.toMatchObject({ status: 'refreshed', credential: { oauth: { accessToken: 'a2' } } });
    expect(relay.storedRefreshToken()).toBe('r2');
  });

  it('does not adopt the revoked credential when its context changes while waiting for the lease', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    relay.state.mode = 'store';
    relay.onLease.run = () => relay.touchContext();
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding))
      .resolves.toMatchObject({ status: 'refreshed', credential: { oauth: { accessToken: 'a1' } } });
    expect(relay.storedRefreshToken()).toBe('r1');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('does not hand out the revoked credential when its context changes while another daemon holds the lease', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api, {
      leaseContentionWaitMaxMs: 1_000, sleepMs: async () => { relay.touchContext(); },
    });
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    relay.outage.leaseTaken = true;
    const contended = await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding);
    expect(contended?.credential ?? null).toBeNull();

    relay.outage.leaseTaken = false;
    relay.state.mode = 'store';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.storedRefreshToken()).toBe('r1');
  });

  it('keeps delivering when the credential is briefly unreadable after a conflicting save', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    relay.onSave.run = () => { relay.touchContext(); relay.outage.missing = true; };
    await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding);
    expect(relay.storedRefreshToken()).toBe('r0');
    relay.outage.missing = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.storedRefreshToken()).toBe('r1');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('keeps the slow retry pace while the refresh loop also checks a session of the account', async () => {
    const relay = createRelay();
    const coordinator = await createCoordinator(relay.api);
    coordinator.registerSpawnTarget({
      pid: 123, agentId: 'claude', materializationKey: 'delivery-pace',
      connectedServicesBindingsRaw: {
        v: 1, bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
    });
    relay.state.mode = 'lose_request';
    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure(binding)).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(90 * 60_000);
    const saves = relay.api.registerConnectedServiceCredentialSealed.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(relay.api.registerConnectedServiceCredentialSealed.mock.calls.length - saves).toBe(3);
  });
});
