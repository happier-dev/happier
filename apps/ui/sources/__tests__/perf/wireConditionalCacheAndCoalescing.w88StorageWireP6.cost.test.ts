import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { resetHttpConditionalCacheForTests } from '@/sync/api/httpConditionalCache';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

const serverFetchMock = vi.hoisted(() => vi.fn());
const releaseCarrierMock = vi.hoisted(() => vi.fn());
const activeServerState = vi.hoisted(() => ({
  snapshot: {
    serverId: 'server-w88',
    serverUrl: 'https://home-w88.example.test',
    runtimeOrigin: 'https://home-w88.example.test',
    generation: 1,
  },
}));

vi.mock('@/sync/http/client', () => ({
  serverFetch: serverFetchMock,
  createServerFetchForActiveServer: () => serverFetchMock,
  createServerFetchForPublicDiscovery: () => serverFetchMock,
}));

vi.mock('@/sync/domains/server/serverRuntime', () => ({
  getActiveServerSnapshot: () => activeServerState.snapshot,
  getActiveServerHomeCarrier: () => null,
}));

vi.mock('@/sync/domains/server/serverProfiles', () => ({
  areServerProfileIdentifiersEquivalent: (a: string, b: string) => a === b,
  getServerProfileById: () => null,
  resolveServerProfileScopeIdForIdentifier: (id: string) => id,
  resolveServerProfileForPortableIdentity: (id: string) => ({
    kind: 'resolved',
    profile: { id: 'server-w88', serverUrl: 'https://home-w88.example.test', serverIdentityId: id },
  }),
  resolvePortableServerIdentityForRoutingId: () => 'home-id-w88',
  getServerProfileLegacyServerIds: () => [],
}));

vi.mock('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch', () => ({
  runtimeFetchWithServerReachability: vi.fn(),
}));

vi.mock('@/sync/api/capabilities/serverFeaturesClient', () => ({
  getServerFeaturesSnapshot: vi.fn(async () => ({ status: 'unsupported', reason: 'endpoint_missing' })),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', () => ({
  runWithServerRequestAuthorityForServerAccountScope: async (
    params: { activeRequest: (path: string, init?: RequestInit) => Promise<Response> },
    run: (authority: {
      request: (path: string, init?: RequestInit) => Promise<Response>;
      transferCarrierCustody: () => () => Promise<void>;
    }) => Promise<unknown>,
  ) => {
    let transferred = false;
    const release = async () => { releaseCarrierMock(); };
    try {
      return await run({
        request: params.activeRequest,
        transferCarrierCustody: () => {
          transferred = true;
          return release;
        },
      });
    } finally {
      if (!transferred) await release();
    }
  },
}));

const credentials: AuthCredentials = { token: 'w88-bearer-token-1', secret: 'secret-1' };
const service = { pluginId: 'acme.connected-accounts-w88', localId: 'vault' } as const;
const groupRef = { service, groupId: 'primary' } as const;

function readHeader(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null;
  if (headers instanceof Headers) return headers.get(name);
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
    return found ? found[1] : null;
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return String(v);
  }
  return null;
}

function makeGroup(idx: number) {
  return {
    v: 1,
    ref: { service, groupId: `group-${idx}` },
    displayName: `Primary Group ${idx}`,
    policy: {
      v: 1,
      strategy: 'least_limited',
      autoSwitch: false,
      switchOn: {
        usageLimit: true,
        authExpired: true,
        accountChanged: true,
        refreshFailure: false,
      },
      cooldownMs: 30_000,
      honorProviderResetsAt: true,
      autoRestorePrimaryWhenReset: false,
      softSwitchRemainingPercent: 15,
      probeIfSnapshotOlderThanMs: 300_000,
      preTurnProbeMode: 'when_stale',
      preTurnProbeOrder: 'current_first_then_candidates',
      recoveryMode: 'switch_or_wait',
      resumePromptMode: 'standard',
    },
    activeConnectedAccountId: `acct-${idx}`,
    incarnation: `inc-${idx}`,
    generation: 3,
    runtimeStateRevision: 7,
    state: {},
    createdAt: 1,
    updatedAt: 2,
    members: [
      {
        v: 1,
        connectedAccountId: `acct-${idx}`,
        priority: 100,
        enabled: true,
        state: {},
        createdAt: 1,
        updatedAt: 2,
      },
    ],
  };
}

function makeHomePlansPayload() {
  return {
    baseLimits: { ...HAPPIER_CLOUD_PLANS_CATALOG_V1.free.limits },
    graceDays: HAPPIER_CLOUD_PLANS_CATALOG_V1.config.graceDays,
    plans: [...HAPPIER_CLOUD_PLANS_CATALOG_V1.config.plans],
  };
}

function makeRetentionPolicyPayload() {
  return {
    version: 2,
    enabled: true,
    complete: true,
    domains: [
      { id: 'sessions', policy: { mode: 'delete_inactive', inactivityDays: 30 } },
      { id: 'sessionSidechainMessages', policy: { mode: 'delete_older_than', days: 7 } },
      { id: 'artifacts', policy: { mode: 'keep_forever' } },
    ],
  };
}

describe('W88 Pass 6 UI Semantic Wire ETag/304 & In-Flight Coalescing Cost Contracts', () => {
  beforeEach(() => {
    serverFetchMock.mockReset();
    releaseCarrierMock.mockClear();
    resetHttpConditionalCacheForTests();
    activeServerState.snapshot = {
      serverId: 'server-w88',
      serverUrl: 'https://home-w88.example.test',
      runtimeOrigin: 'https://home-w88.example.test',
      generation: 1,
    };
  });

  afterEach(() => {
    resetHttpConditionalCacheForTests();
  });

  it('starts a new qualified-group request when the last borrower cancels during body consumption', async () => {
    const enteredBody = createDeferred<void>();
    const releaseBody = createDeferred<void>();
    let firstSignal: AbortSignal | null | undefined;
    serverFetchMock.mockImplementationOnce(async (_path: string, init?: RequestInit) => {
      firstSignal = init?.signal;
      const response = Response.json({ groups: [makeGroup(0)] });
      const readBody = response.json.bind(response);
      vi.spyOn(response, 'json').mockImplementation(async () => {
        enteredBody.resolve();
        await releaseBody.promise;
        firstSignal?.throwIfAborted();
        return readBody();
      });
      return response;
    }).mockImplementationOnce(async () => Response.json({ groups: [makeGroup(1)] }));
    const { listQualifiedConnectedAccountGroupsV4 } = await import('@/sync/api/account/apiQualifiedConnectedAccountsV4');
    const controller = new AbortController();
    const reason = new DOMException('Retry requested', 'AbortError');
    const options = { service, retry: 'none' } as const;
    const first = listQualifiedConnectedAccountGroupsV4(credentials, { ...options, signal: controller.signal });
    const stopped = expect(first).rejects.toBe(reason);
    await enteredBody.promise;
    controller.abort(reason);
    const retry = listQualifiedConnectedAccountGroupsV4(credentials, options);
    try {
      expect(firstSignal?.aborted).toBe(true);
      expect(serverFetchMock).toHaveBeenCalledTimes(2);
      await expect(retry).resolves.toMatchObject({ groups: [{ ref: { groupId: 'group-1' } }] });
      await stopped;
    } finally {
      releaseBody.resolve();
      await Promise.allSettled([first, retry, stopped]);
    }
  });

  it('keeps a shared Home Plans body read alive for the borrower that did not cancel', async () => {
    const enteredBody = createDeferred<void>();
    const releaseBody = createDeferred<void>();
    let sharedSignal: AbortSignal | null | undefined;
    serverFetchMock.mockImplementation(async (_path: string, init?: RequestInit) => {
      sharedSignal = init?.signal;
      const response = Response.json(makeHomePlansPayload());
      const readBody = response.json.bind(response);
      vi.spyOn(response, 'json').mockImplementation(async () => {
        enteredBody.resolve();
        await releaseBody.promise;
        return readBody();
      });
      return response;
    });
    const { fetchHomePlans } = await import('@/sync/api/home/apiHomePlans');
    const scope = { serverId: 'server-w88', accountId: 'acct-1' };
    const controller = new AbortController();
    const first = fetchHomePlans({ scope, signal: controller.signal });
    await enteredBody.promise;
    const second = fetchHomePlans({ scope });
    try {
      controller.abort();
      await expect(first).resolves.toEqual({ kind: 'unreachable' });
      expect(sharedSignal?.aborted).toBe(false);
      expect(releaseCarrierMock).not.toHaveBeenCalled();
    } finally {
      releaseBody.resolve();
      await Promise.allSettled([first, second]);
    }
    await expect(second).resolves.toMatchObject({ kind: 'ready' });
    expect(releaseCarrierMock).toHaveBeenCalledTimes(2);
    expect(serverFetchMock).toHaveBeenCalledTimes(1);
  });

  it('W88-WIRE-01: apiQualifiedConnectedAccountsV4 sends If-None-Match (0-byte 304), coalesces 8 concurrent GETs to 1, and invalidates on mutation', async () => {
    const payload = { groups: Array.from({ length: 15 }, (_, idx) => makeGroup(idx)) };
    const bodyText = JSON.stringify(payload);
    const etag = '"w88-qca-etag-v1"';
    let networkCalls = 0;
    let totalResponseBodyBytes = 0;
    let ifNoneMatchHits = 0;

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });

    serverFetchMock.mockImplementation(async (_path: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return new Response(JSON.stringify({ group: makeGroup(0) }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      networkCalls += 1;
      if (networkCalls === 1) {
        await firstGate;
      }
      const inm = readHeader(init?.headers, 'If-None-Match');
      if (inm === etag) {
        ifNoneMatchHits += 1;
        return new Response(null, { status: 304, headers: { etag } });
      }
      totalResponseBodyBytes += bodyText.length;
      return new Response(bodyText, {
        status: 200,
        headers: { 'content-type': 'application/json', etag },
      });
    });

    const { listQualifiedConnectedAccountGroupsV4, patchQualifiedConnectedAccountGroupV4 } = await import(
      '@/sync/api/account/apiQualifiedConnectedAccountsV4'
    );

    const concurrentPromise = Promise.all(
      Array.from({ length: 8 }, () =>
        listQualifiedConnectedAccountGroupsV4(credentials, { service, retry: 'none' }),
      ),
    );
    releaseFirst();
    const concurrentResults = await concurrentPromise;
    expect(networkCalls).toBe(1);
    expect(serverFetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(concurrentResults[0]!.groups).toHaveLength(15);

    const bytesAfterCold = totalResponseBodyBytes;
    for (let i = 0; i < 5; i++) {
      const res = await listQualifiedConnectedAccountGroupsV4(credentials, { service, retry: 'none' });
      expect(res.groups).toHaveLength(15);
    }
    expect(ifNoneMatchHits).toBe(5);
    expect(totalResponseBodyBytes).toBe(bytesAfterCold);

    await patchQualifiedConnectedAccountGroupV4(credentials, {
      service,
      groupId: 'group-0',
      policy: { autoSwitch: true },
      expectedGeneration: 3,
      expectedIncarnation: 'inc-0',
      expectedRuntimeStateRevision: 7,
    });
    const hitsBeforePostMutationRead = ifNoneMatchHits;
    await listQualifiedConnectedAccountGroupsV4(credentials, { service, retry: 'none' });
    expect(ifNoneMatchHits).toBe(hitsBeforePostMutationRead);
  });

  it('W88-WIRE-03A: apiHomePlans sends If-None-Match (0-byte 304) and coalesces 8 concurrent GETs to 1', async () => {
    const payload = makeHomePlansPayload();
    const bodyText = JSON.stringify(payload);
    const etag = '"w88-plans-etag-v1"';
    let networkCalls = 0;
    let totalBodyBytes = 0;
    let notModifiedCount = 0;

    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });

    serverFetchMock.mockImplementation(async (_path: string, init?: RequestInit) => {
      networkCalls += 1;
      if (networkCalls === 1) await gate;
      if (readHeader(init?.headers, 'If-None-Match') === etag) {
        notModifiedCount += 1;
        return new Response(null, { status: 304, headers: { etag } });
      }
      totalBodyBytes += bodyText.length;
      return new Response(bodyText, {
        status: 200,
        headers: { 'content-type': 'application/json', etag },
      });
    });

    const { fetchHomePlans } = await import('@/sync/api/home/apiHomePlans');
    const scope = { serverId: 'server-w88', accountId: 'acct-1', serverUrl: 'https://home-w88.example.test' } as any;

    const concurrent = Promise.all(Array.from({ length: 8 }, () => fetchHomePlans({ scope })));
    releaseFirst();
    const results = await concurrent;
    expect(networkCalls).toBe(1);
    expect(results[0]).toMatchObject({ kind: 'ready' });

    const coldBytes = totalBodyBytes;
    for (let i = 0; i < 5; i++) {
      const res = await fetchHomePlans({ scope });
      expect(res).toMatchObject({ kind: 'ready' });
    }
    expect(notModifiedCount).toBe(5);
    expect(totalBodyBytes).toBe(coldBytes);
  });

  it('W88-WIRE-03B: serverRetentionPolicyClient sends If-None-Match on forced revalidation and reuses 0-byte 304', async () => {
    const payload = makeRetentionPolicyPayload();
    const bodyText = JSON.stringify(payload);
    const etag = '"w88-retention-etag-v1"';
    let totalBodyBytes = 0;
    let notModifiedCount = 0;

    serverFetchMock.mockImplementation(async (_path: string, init?: RequestInit) => {
      if (readHeader(init?.headers, 'If-None-Match') === etag) {
        notModifiedCount += 1;
        return new Response(null, { status: 304, headers: { etag } });
      }
      totalBodyBytes += bodyText.length;
      return new Response(bodyText, {
        status: 200,
        headers: { 'content-type': 'application/json', etag },
      });
    });

    const { getServerRetentionPolicy, resetServerRetentionPolicyClientForTests } = await import(
      '@/sync/api/capabilities/serverRetentionPolicyClient'
    );
    resetServerRetentionPolicyClientForTests();

    const first = await getServerRetentionPolicy({ serverId: 'server-w88' });
    expect(first.status).toBe('ready');
    const coldBytes = totalBodyBytes;

    for (let i = 0; i < 5; i++) {
      const forced = await getServerRetentionPolicy({ serverId: 'server-w88', force: true });
      expect(forced.status).toBe('ready');
    }
    expect(notModifiedCount).toBe(5);
    expect(totalBodyBytes).toBe(coldBytes);
  });
});
