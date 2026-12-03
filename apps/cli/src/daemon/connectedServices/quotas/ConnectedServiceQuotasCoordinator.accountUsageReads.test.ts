import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectedServiceAccountUsageReadSettings } from '@happier-dev/agents';
import {
  buildConnectedServiceCredentialRecord,
  type ConnectedServiceAuthGroupV1,
  type ConnectedServiceQuotaSnapshotV1,
} from '@happier-dev/protocol';
import { invalidateConnectedServiceAccountMode } from '@/cloud/connectedServices/resolveConnectedServiceAccountMode';
import { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from '../accountGroups/quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import { buildProviderAccountUsageSnapshotFromConnectedServiceQuotaObservation } from '../accountUsage/fromConnectedServiceQuotaObservation';
import { createProviderAccountUsageStore } from '../accountUsage/store';
import { ConnectedServiceQuotasCoordinator } from './ConnectedServiceQuotasCoordinator';
import type { ConnectedServiceQuotaFetcher } from './types';

type QuotaApi = ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0]['api'];

const SERVICE_ID = 'openai-codex' as const;

function snapshotAt(fetchedAt: number): ConnectedServiceQuotaSnapshotV1 {
  return { v: 1, serviceId: SERVICE_ID, profileId: 'work', fetchedAt, staleAfterMs: 300_000,
    planLabel: null, accountLabel: null, meters: [] };
}

/** What a live session's runtime quota events deliver (for example Codex rate limits, Claude `rate_limit_event`). */
function runtimeSnapshotAt(fetchedAt: number): ConnectedServiceQuotaSnapshotV1 {
  return { ...snapshotAt(fetchedAt), source: 'in_band_provider_snapshot' };
}

function setup(options: Readonly<{ settings?: ConnectedServiceAccountUsageReadSettings | null; poolMember?: boolean }> = {}) {
  let now = 1_000_000;
  const record = buildConnectedServiceCredentialRecord({ now, serviceId: SERVICE_ID, profileId: 'work',
    kind: 'oauth', expiresAt: now + 3_600_000, oauth: { accessToken: 'test-token', refreshToken: 'test-refresh',
      idToken: null, tokenType: null, scope: null, providerAccountId: 'account', providerEmail: null } });
  const groups = options.poolMember
    ? [{ groupId: 'pool', members: [{ profileId: 'work', enabled: true }] } as unknown as ConnectedServiceAuthGroupV1]
    : [];
  const api = {
    getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
    getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
    getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
    getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
    getConnectedServiceCredentialSealed: vi.fn(async () => null),
    registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
    registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    listConnectedServiceProfiles: vi.fn(async () => ({ serviceId: SERVICE_ID,
      profiles: [{ profileId: 'work', status: 'connected' as const }] })),
    listConnectedServiceAuthGroups: vi.fn(async () => groups),
  };
  // The provider usage endpoint is the system boundary.
  const fetch = vi.fn<ConnectedServiceQuotaFetcher['fetch']>(async ({ now: fetchedAt }) => snapshotAt(fetchedAt));
  const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
  const accountUsageStore = createProviderAccountUsageStore();
  const coordinator = new ConnectedServiceQuotasCoordinator({
    api: api as unknown as QuotaApi,
    credentials: { token: 'test', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
    quotaFetchers: [{ serviceId: SERVICE_ID, fetch }],
    accountUsageStore, runtimeQuotaSnapshots, now: () => now, randomBytes: (length) => new Uint8Array(length),
    failureBackoffJitterPct: 0, discoveryEnabled: true, discoveryIntervalMs: 60_000,
    readAccountUsageReadSettings: () => options.settings ?? null,
  });
  return {
    coordinator, api, fetch, runtimeQuotaSnapshots, accountUsageStore,
    now: () => now,
    advance: (amount: number) => { now += amount; },
  };
}

type Fixture = ReturnType<typeof setup>;

// The two intakes a live session's runtime quota events reach in the daemon: a pool-bound session
// records the group member (and its profile), a profile-bound session records account usage.
const runtimeIntakes: ReadonlyArray<readonly [string, (fixture: Fixture, snapshot: ConnectedServiceQuotaSnapshotV1) => void]> = [
  ['pool member', (fixture, snapshot) => fixture.runtimeQuotaSnapshots.recordSnapshot({
    serviceId: SERVICE_ID, groupId: 'pool', profileId: 'work', snapshot,
  })],
  ['profile binding', (fixture, snapshot) => {
    fixture.accountUsageStore.recordSnapshot(
      buildProviderAccountUsageSnapshotFromConnectedServiceQuotaObservation({ snapshot }),
      { sources: [{ serviceId: SERVICE_ID, profileId: 'work', bindingKind: 'profile' }] },
    );
  }],
];

describe('Read account usage switch in the quota coordinator', () => {
  afterEach(() => { invalidateConnectedServiceAccountMode(); });

  it('polls a default-on service with no setting stored, without reading pool membership', async () => {
    const fixture = setup();
    await fixture.coordinator.tickOnce();
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.api.listConnectedServiceAuthGroups).not.toHaveBeenCalled();
  });

  it('stops polls and probes when the switch is off, pool members included, and keeps runtime-event snapshots', async () => {
    const fixture = setup({ settings: { byServiceId: { [SERVICE_ID]: false } }, poolMember: true });
    const runtimeSnapshot = runtimeSnapshotAt(fixture.now());
    fixture.runtimeQuotaSnapshots.recordSnapshot({ serviceId: SERVICE_ID, groupId: 'pool', profileId: 'work', snapshot: runtimeSnapshot });
    fixture.coordinator.registerSpawnTarget({ pid: 123, connectedServicesBindingsRaw: {
      v: 1, bindingsByServiceId: { [SERVICE_ID]: { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'work' } },
    } });
    fixture.advance(3_600_000);
    await fixture.coordinator.tickOnce();
    const probe = await fixture.coordinator.probeGroupQuotaSnapshots({ serviceId: SERVICE_ID, groupId: 'pool', profileIds: ['work'] });

    expect(fixture.fetch).not.toHaveBeenCalled();
    expect(fixture.api.getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    // Nothing to probe is not a missing proof: selection proceeds on runtime evidence and failures.
    expect(probe).toMatchObject({ status: 'complete', completedProfileCount: 0 });
    expect(probe.deferredProfiles).toBeUndefined();
    expect(fixture.runtimeQuotaSnapshots.getSnapshot({ serviceId: SERVICE_ID, groupId: 'pool', profileId: 'work' })).toEqual(runtimeSnapshot);
  });

  it.each(runtimeIntakes)('skips the poll while a %s runtime snapshot is fresh and polls once it is stale', async (_label, recordRuntime) => {
    const fixture = setup();
    recordRuntime(fixture, runtimeSnapshotAt(fixture.now()));

    await fixture.coordinator.tickOnce();
    expect(fixture.fetch).not.toHaveBeenCalled();

    fixture.advance(300_001);
    await fixture.coordinator.tickOnce();
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps polling on its own cadence when the fresh in-memory observation is its own earlier read', async () => {
    const fixture = setup();
    fixture.runtimeQuotaSnapshots.recordSnapshot({ serviceId: SERVICE_ID, groupId: 'pool', profileId: 'work', snapshot: snapshotAt(fixture.now()) });
    await fixture.coordinator.tickOnce();
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });
});
