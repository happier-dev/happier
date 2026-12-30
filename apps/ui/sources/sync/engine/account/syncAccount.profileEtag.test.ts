import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { resetHttpConditionalCacheForTests } from '@/sync/api/httpConditionalCache';
import { profileDefaults, type Profile } from '@/sync/domains/profiles/profile';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

const serverFetchMock = vi.hoisted(() => vi.fn());
const releaseCarrierMock = vi.hoisted(() => vi.fn());
const activeServerState = vi.hoisted(() => ({
  snapshot: {
    serverId: 'server-p6',
    serverUrl: 'https://home-p6.example.test',
    runtimeOrigin: 'https://home-p6.example.test',
    generation: 1,
  },
}));
const departureState = vi.hoisted(() => ({
  departuresByServer: new Map<string, number>(),
  listeners: new Set<(event: any, meta: { accountLeft: boolean }) => void>(),
}));
const storageState = vi.hoisted(() => ({
  profile: {
    id: 'acct-a',
    timestamp: 1000,
    name: 'Ada Lovelace',
    firstName: 'Ada',
    lastName: 'Lovelace',
    username: 'ada',
    avatar: null,
    linkedProviders: [],
    connectedServices: [],
    connectedServicesV2: [],
    connectedServiceCredentialRevisionsV1: [],
    connectedAccountsV4: [],
    connectedAccountGroupsV4: [],
  } as Profile,
  applyProfile: vi.fn((next: Profile) => {
    storageState.profile = next;
  }),
}));

vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('expo-notifications', () => ({
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  getExpoPushTokenAsync: vi.fn(),
}));
vi.mock('@/sync/http/client', () => ({
  serverFetch: serverFetchMock,
  createServerFetchForActiveServer: () => serverFetchMock,
}));
vi.mock('@/sync/domains/server/serverRuntime', () => ({
  getActiveServerSnapshot: () => activeServerState.snapshot,
  getActiveServerHomeCarrier: () => null,
}));
vi.mock('@/sync/domains/state/storageStore', () => ({
  storage: { getState: () => storageState },
  getStorage: () => ({ getState: () => storageState }),
}));
vi.mock('@/sync/domains/scope/activeServerAccountScope', () => ({
  captureActiveServerAccountScopeLifetime: () => ({
    scope: { serverId: activeServerState.snapshot.serverId, accountId: storageState.profile.id },
    isCurrent: () => true,
  }),
}));
vi.mock('@/sync/runtime/orchestration/homeAccountChange', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/runtime/orchestration/homeAccountChange')>()),
  readHomeAccountDepartures: (serverId: string | null | undefined) =>
    departureState.departuresByServer.get(serverId ?? '') ?? 0,
  subscribeHomeCredentialChange: (observer: (event: any, meta: { accountLeft: boolean }) => void) => {
    departureState.listeners.add(observer);
    return () => {
      departureState.listeners.delete(observer);
    };
  },
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', () => ({
  createServerRequestForExplicitServerScope: vi.fn(),
  runWithServerRequestAuthorityForServerAccountScope: async (
    params: {
      scope: { serverId: string; accountId: string };
      activeRequest: (path: string, init?: RequestInit) => Promise<Response>;
    },
    run: (authority: {
      context: { token: string; credentials?: AuthCredentials; timeoutMs?: number };
      request: (path: string, init?: RequestInit) => Promise<Response>;
      transferCarrierCustody: () => () => Promise<void>;
    }) => Promise<unknown>,
  ) => {
    let transferred = false;
    const release = async () => {
      releaseCarrierMock();
    };
    try {
      return await run({
        context: {
          token: makeToken(params.scope.accountId),
          credentials: { token: makeToken(params.scope.accountId), secret: 'sec' },
          timeoutMs: 10_000,
        },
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

function makeToken(sub: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub })).toString('base64url');
  return `${header}.${payload}.sig-${sub}`;
}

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

function makeProfileJson(overrides: Partial<Profile> = {}) {
  return {
    ...profileDefaults,
    id: 'acct-a',
    name: 'Ada Lovelace',
    firstName: 'Ada',
    lastName: 'Lovelace',
    username: 'ada',
    timestamp: 1_700_000_001_000,
    ...overrides,
  };
}

describe('fetchAndApplyProfile conditional ETag/304, invalidation, and bbfdba14571 cancellation', () => {
  const credsA: AuthCredentials = { token: makeToken('acct-a'), secret: 'secret-a' };
  const credsB: AuthCredentials = { token: makeToken('acct-b'), secret: 'secret-b' };

  beforeEach(() => {
    serverFetchMock.mockReset();
    releaseCarrierMock.mockClear();
    resetHttpConditionalCacheForTests();
    departureState.departuresByServer.clear();
    activeServerState.snapshot = {
      serverId: 'server-p6',
      serverUrl: 'https://home-p6.example.test',
      runtimeOrigin: 'https://home-p6.example.test',
      generation: 1,
    };
    storageState.profile = makeProfileJson();
    storageState.applyProfile.mockClear();
  });

  afterEach(() => {
    resetHttpConditionalCacheForTests();
  });

  it('sends If-None-Match, reuses cached profile on 0-byte 304, and refreshes when ETag changes', async () => {
    const { fetchAndApplyProfile } = await import('./syncAccount');
    const seenIfNoneMatch: Array<string | null> = [];
    const applied: Profile[] = [];

    const payloadV1 = makeProfileJson({ name: 'Ada Lovelace', timestamp: 1_700_000_001_000 });
    const payloadV2 = makeProfileJson({ name: 'Grace Hopper', firstName: 'Grace', lastName: 'Hopper', timestamp: 1_700_000_005_000 });

    serverFetchMock
      .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        seenIfNoneMatch.push(readHeader(init?.headers, 'If-None-Match'));
        return new Response(JSON.stringify(payloadV1), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: '"profile-etag-v1"' },
        });
      })
      .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        seenIfNoneMatch.push(readHeader(init?.headers, 'If-None-Match'));
        return new Response(null, {
          status: 304,
          headers: { etag: '"profile-etag-v1"' },
        });
      })
      .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        seenIfNoneMatch.push(readHeader(init?.headers, 'If-None-Match'));
        return new Response(JSON.stringify(payloadV2), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: '"profile-etag-v2"' },
        });
      })
      .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        seenIfNoneMatch.push(readHeader(init?.headers, 'If-None-Match'));
        return new Response(null, {
          status: 304,
          headers: { etag: '"profile-etag-v2"' },
        });
      });

    await fetchAndApplyProfile({ credentials: credsA, applyProfile: (p) => applied.push(p) });
    await fetchAndApplyProfile({ credentials: credsA, applyProfile: (p) => applied.push(p) });
    await fetchAndApplyProfile({ credentials: credsA, applyProfile: (p) => applied.push(p) });
    await fetchAndApplyProfile({ credentials: credsA, applyProfile: (p) => applied.push(p) });

    expect(seenIfNoneMatch).toEqual([
      null,
      '"profile-etag-v1"',
      '"profile-etag-v1"',
      '"profile-etag-v2"',
    ]);
    expect(applied.map((p) => p.name)).toEqual([
      'Ada Lovelace',
      'Ada Lovelace',
      'Grace Hopper',
      'Grace Hopper',
    ]);
    // 304 preserves the cached profile object identity and timestamp so Zustand retainDeep stays a no-op.
    expect(applied[1]).toBe(applied[0]);
    expect(applied[3]).toBe(applied[2]);
  });

  it('keeps the previous profile and validator after an invalid response, then accepts an ID-only response', async () => {
    const { fetchAndApplyProfile } = await import('./syncAccount');
    const seen: Array<string | null> = [];
    const published: Profile[] = [];
    const refresh = () => fetchAndApplyProfile({ credentials: credsA, applyProfile: profile => published.push(profile) });
    const goodProfile = makeProfileJson();

    for (const [body, etag] of [
      [goodProfile, '"good"'],
      [{}, '"invalid"'],
      [{ id: goodProfile.id }, '"recovered"'],
    ] as const) {
      serverFetchMock.mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        seen.push(readHeader(init?.headers, 'If-None-Match'));
        return Response.json(body, { headers: { etag } });
      });
    }
    serverFetchMock.mockImplementationOnce(async (_path: string, init?: RequestInit) => {
      seen.push(readHeader(init?.headers, 'If-None-Match'));
      return new Response(null, { status: 304 });
    });

    await refresh();
    const invalid = await refresh().then(() => null, (error: unknown) => error);
    expect(published).toEqual([goodProfile]);

    await refresh();
    await refresh();
    expect(published).toEqual([goodProfile, { ...profileDefaults, id: goodProfile.id }, { ...profileDefaults, id: goodProfile.id }]);
    expect(published[2]).toBe(published[1]);
    expect(seen).toEqual([null, '"good"', '"good"', '"recovered"']);
    expect(invalid).toBeInstanceOf(Error);
  });

  it('invalidates cached validator on 401 and 403 responses', async () => {
    const { fetchAndApplyProfile } = await import('./syncAccount');

    for (const authFailureStatus of [401, 403] as const) {
      resetHttpConditionalCacheForTests();
      const seen: Array<string | null> = [];
      serverFetchMock
        .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
          seen.push(readHeader(init?.headers, 'If-None-Match'));
          return new Response(JSON.stringify(makeProfileJson()), {
            status: 200,
            headers: { 'content-type': 'application/json', etag: `"etag-${authFailureStatus}"` },
          });
        })
        .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
          seen.push(readHeader(init?.headers, 'If-None-Match'));
          return new Response(null, { status: authFailureStatus });
        })
        .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
          seen.push(readHeader(init?.headers, 'If-None-Match'));
          return new Response(JSON.stringify(makeProfileJson()), {
            status: 200,
            headers: { 'content-type': 'application/json', etag: `"etag-recovered-${authFailureStatus}"` },
          });
        });

      await fetchAndApplyProfile({ credentials: credsA, applyProfile: () => {} });
      await expect(fetchAndApplyProfile({ credentials: credsA, applyProfile: () => {} })).rejects.toThrow(
        `Failed to fetch profile (${authFailureStatus})`,
      );
      await fetchAndApplyProfile({ credentials: credsA, applyProfile: () => {} });

      expect(seen).toEqual([null, `"etag-${authFailureStatus}"`, null]);
    }
  });

  it('isolates cache across account switch, server switch, query variants, and invalidates on account departure', async () => {
    const { fetchAndApplyProfile } = await import('./syncAccount');
    const seen: Array<{ path: string; ifNoneMatch: string | null }> = [];

    serverFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const ifNoneMatch = readHeader(init?.headers, 'If-None-Match');
      seen.push({ path, ifNoneMatch });
      return new Response(JSON.stringify(makeProfileJson()), {
        status: 200,
        headers: { 'content-type': 'application/json', etag: `"etag-${seen.length}"` },
      });
    });

    // 1. Prime Account A on server-p6.
    await fetchAndApplyProfile({ credentials: credsA, applyProfile: () => {} });
    // 2. Account B on same server must NOT receive Account A's ETag.
    await fetchAndApplyProfile({ credentials: credsB, applyProfile: () => {} });
    // 3. Query variant on Account A must NOT collide with base path.
    await fetchAndApplyProfile({ credentials: credsA, includeDeploymentArrival: true, applyProfile: () => {} });
    // 4. Server switch (generation/serverId change) must isolate.
    activeServerState.snapshot = {
      serverId: 'server-other',
      serverUrl: 'https://other.example.test',
      runtimeOrigin: 'https://other.example.test',
      generation: 1,
    };
    await fetchAndApplyProfile({ credentials: credsA, applyProfile: () => {} });
    // Switch back to server-p6 -> cached validator for Account A is still active before departure.
    activeServerState.snapshot = {
      serverId: 'server-p6',
      serverUrl: 'https://home-p6.example.test',
      runtimeOrigin: 'https://home-p6.example.test',
      generation: 1,
    };
    await fetchAndApplyProfile({ credentials: credsA, applyProfile: () => {} });

    // 5. Account departure event invalidates Account A's cached validator on server-p6.
    departureState.departuresByServer.set('server-p6', 1);
    for (const listener of departureState.listeners) {
      listener(
        { kind: 'credentials_removed', serverId: 'server-p6', previousCredentials: credsA },
        { accountLeft: true },
      );
    }
    await fetchAndApplyProfile({ credentials: credsA, applyProfile: () => {} });

    expect(seen).toEqual([
      { path: '/v1/account/profile', ifNoneMatch: null },
      { path: '/v1/account/profile', ifNoneMatch: null },
      { path: '/v1/account/profile?includeDeploymentArrival=1', ifNoneMatch: null },
      { path: '/v1/account/profile', ifNoneMatch: null },
      { path: '/v1/account/profile', ifNoneMatch: '"etag-1"' },
      { path: '/v1/account/profile', ifNoneMatch: null },
    ]);
  });

  it('invalidates cached profile validator on profile write mutations and account socket updates', async () => {
    const { fetchAndApplyProfile, handleUpdateAccountSocketUpdate } = await import('./syncAccount');
    const { setAccountName } = await import('@/sync/api/account/apiAccountName');
    const { setAccountAvatar, removeAccountAvatar } = await import('@/sync/api/account/apiAccountAvatar');
    const { setAccountUsername, releaseAccountUsername } = await import('@/sync/api/account/apiUsername');
    const { setAccountIdentityShowOnProfile } = await import('@/sync/api/account/apiIdentity');

    const primeAndVerifyInvalidatedAfter = async (mutate: () => Promise<void>) => {
      resetHttpConditionalCacheForTests();
      const seen: Array<string | null> = [];
      serverFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
        if (path === '/v1/account/profile') {
          seen.push(readHeader(init?.headers, 'If-None-Match'));
          return new Response(JSON.stringify(makeProfileJson()), {
            status: 200,
            headers: { 'content-type': 'application/json', etag: `"etag-prime-${seen.length}"` },
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

      await fetchAndApplyProfile({ credentials: credsA, applyProfile: () => {} });
      // Confirm cache is primed before the mutation (sends If-None-Match).
      await fetchAndApplyProfile({ credentials: credsA, applyProfile: () => {} });
      expect(seen).toEqual([null, '"etag-prime-1"']);
      await mutate();
      await fetchAndApplyProfile({ credentials: credsA, applyProfile: () => {} });
      expect(seen).toEqual([null, '"etag-prime-1"', null]);
    };

    // Socket update with profile change
    await primeAndVerifyInvalidatedAfter(async () => {
      await handleUpdateAccountSocketUpdate({
        accountUpdate: { name: 'Socket Ada' },
        updateCreatedAt: 2000,
        currentProfile: makeProfileJson(),
        encryption: null,
        credentials: credsA,
        applyProfile: () => {},
        applySettings: () => {},
        log: { log: () => {} },
      });
    });

    // setAccountName mutation
    await primeAndVerifyInvalidatedAfter(async () => {
      await setAccountName(credsA, 'Ada Updated', {
        execute: async () => ({
          ok: true,
          result: { name: 'Ada Updated', firstName: 'Ada', lastName: 'Updated', timestamp: 2000 },
        }),
      });
    });

    // setAccountAvatar & removeAccountAvatar mutations
    await primeAndVerifyInvalidatedAfter(async () => {
      await setAccountAvatar(
        credsA,
        { mimeType: 'image/png', dataBase64: 'AAAA' },
        {
          execute: async () => ({
            ok: true,
            result: { avatar: null, timestamp: 2001 },
          }),
        },
      );
    });
    await primeAndVerifyInvalidatedAfter(async () => {
      await removeAccountAvatar(credsA, {
        execute: async () => ({
          ok: true,
          result: { avatar: null, timestamp: 2002 },
        }),
      });
    });

    // setAccountUsername & releaseAccountUsername mutations
    await primeAndVerifyInvalidatedAfter(async () => {
      await setAccountUsername(credsA, 'ada_new', {
        execute: async () => ({ ok: true, result: { username: 'ada_new' } }),
      });
    });
    await primeAndVerifyInvalidatedAfter(async () => {
      await releaseAccountUsername(credsA, {
        execute: async () => ({ ok: true, result: { username: null, released: true, reservedUntilMs: null } }),
      });
    });

    // setAccountIdentityShowOnProfile mutation
    await primeAndVerifyInvalidatedAfter(async () => {
      await setAccountIdentityShowOnProfile({
        credentials: credsA,
        providerId: 'github',
        showOnProfile: false,
      });
    });
  });

  it('preserves bbfdba14571 cancellation: retiring the last caller during body consumption aborts shared signal and lets fresh demand start immediately', async () => {
    const { fetchAndApplyProfile } = await import('./syncAccount');
    const enteredBody = createDeferred<void>();
    const releaseBody = createDeferred<void>();
    let firstSignal: AbortSignal | null | undefined;
    const applied: Profile[] = [];

    serverFetchMock
      .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        firstSignal = init?.signal;
        const response = new Response(JSON.stringify(makeProfileJson({ name: 'Stale Body' })), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: '"stale-etag"' },
        });
        const readBody = response.json.bind(response);
        vi.spyOn(response, 'json').mockImplementation(async () => {
          enteredBody.resolve();
          await releaseBody.promise;
          firstSignal?.throwIfAborted();
          return readBody();
        });
        return response;
      })
      .mockImplementationOnce(async () =>
        new Response(JSON.stringify(makeProfileJson({ name: 'Fresh Retry' })), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: '"fresh-etag"' },
        }),
      );

    const controller = new AbortController();
    const reason = new DOMException('Caller cancelled', 'AbortError');
    const first = fetchAndApplyProfile({
      credentials: credsA,
      signal: controller.signal,
      applyProfile: (p) => applied.push(p),
    });
    const stopped = expect(first).rejects.toBe(reason);

    await enteredBody.promise;
    controller.abort(reason);

    // Fresh demand immediately starts an independent 2nd request instead of joining the retired body read.
    const retry = fetchAndApplyProfile({
      credentials: credsA,
      applyProfile: (p) => applied.push(p),
    });

    try {
      expect(firstSignal?.aborted).toBe(true);
      expect(serverFetchMock).toHaveBeenCalledTimes(2);
      await retry;
      await stopped;
      expect(applied.map((p) => p.name)).toEqual(['Fresh Retry']);
    } finally {
      releaseBody.resolve();
      await Promise.allSettled([first, retry, stopped]);
    }
  });

  it('preserves bbfdba14571 coalescing & carrier custody: cancelling one borrower keeps shared refreshAccountProfileOnce alive for surviving borrower', async () => {
    const { refreshAccountProfileOnce } = await import('./syncAccount');
    const enteredBody = createDeferred<void>();
    const releaseBody = createDeferred<void>();
    let sharedSignal: AbortSignal | null | undefined;
    const applied1: Profile[] = [];
    const applied2: Profile[] = [];

    serverFetchMock.mockImplementation(async (_path: string, init?: RequestInit) => {
      sharedSignal = init?.signal;
      const response = new Response(JSON.stringify(makeProfileJson({ id: 'acct-a', name: 'Coalesced Ada' })), {
        status: 200,
        headers: { 'content-type': 'application/json', etag: '"coalesced-etag"' },
      });
      const readBody = response.json.bind(response);
      vi.spyOn(response, 'json').mockImplementation(async () => {
        enteredBody.resolve();
        await releaseBody.promise;
        return readBody();
      });
      return response;
    });

    const lifetime = {
      scope: { serverId: 'server-p6', accountId: 'acct-a' },
      isCurrent: () => true,
    } as any;
    const controller1 = new AbortController();
    const controller2 = new AbortController();

    const first = refreshAccountProfileOnce(lifetime, controller1.signal, (p) => applied1.push(p));
    await enteredBody.promise;
    const second = refreshAccountProfileOnce(lifetime, controller2.signal, (p) => applied2.push(p));

    try {
      controller1.abort(new DOMException('First cancelled', 'AbortError'));
      const firstOutcome = await Promise.race([
        first.then(() => 'resolved', (err: unknown) => err),
        new Promise((resolve) => setTimeout(() => resolve('timed_out'), 250)),
      ]);
      expect(firstOutcome).toBeInstanceOf(Error);
      expect((firstOutcome as Error).message).toBe('First cancelled');
      expect(sharedSignal?.aborted).toBe(false);
      // Carrier custody for the shared read must remain held while borrower 2 is still waiting.
      expect(releaseCarrierMock).toHaveBeenCalledTimes(0);
    } finally {
      releaseBody.resolve();
      await Promise.allSettled([first, second]);
    }

    await second;
    expect(serverFetchMock).toHaveBeenCalledTimes(1);
    expect(applied1).toHaveLength(0);
    expect(applied2.map((p) => p.name)).toEqual(['Coalesced Ada']);
    // Both borrower 2's non-transferred carrier and the transferred shared carrier are released once settled.
    expect(releaseCarrierMock).toHaveBeenCalledTimes(2);
  });

  it('PERF-E2E-REMEASURE-1210: invalidation drops the shared in-flight read so a fresh read fires and the late old response neither refills the cache nor overwrites profile state', async () => {
    const { fetchAndApplyProfile, handleUpdateAccountSocketUpdate } = await import('./syncAccount');
    const startedFirst = createDeferred<void>();
    const releaseFirst = createDeferred<void>();
    const seenIfNoneMatch: Array<string | null> = [];
    const applied1: Profile[] = [];
    const applied2: Profile[] = [];
    const applied3: Profile[] = [];

    storageState.profile = makeProfileJson({
      name: 'Old Name',
      firstName: 'Old',
      lastName: 'Name',
      timestamp: 1_700_000_001_000,
    });

    serverFetchMock
      .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        seenIfNoneMatch.push(readHeader(init?.headers, 'If-None-Match'));
        startedFirst.resolve();
        await releaseFirst.promise;
        return new Response(
          JSON.stringify(makeProfileJson({ name: 'Old Name', firstName: 'Old', lastName: 'Name', timestamp: 1_700_000_001_000 })),
          {
            status: 200,
            headers: { 'content-type': 'application/json', etag: '"etag-old-name"' },
          },
        );
      })
      .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        seenIfNoneMatch.push(readHeader(init?.headers, 'If-None-Match'));
        return new Response(
          JSON.stringify(makeProfileJson({ name: 'New Name', firstName: 'New', lastName: 'Name', timestamp: 1_700_000_002_000 })),
          {
            status: 200,
            headers: { 'content-type': 'application/json', etag: '"etag-new-name"' },
          },
        );
      })
      .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        const inm = readHeader(init?.headers, 'If-None-Match');
        seenIfNoneMatch.push(inm);
        if (inm === '"etag-new-name"') {
          return new Response(null, { status: 304, headers: { etag: '"etag-new-name"' } });
        }
        return new Response(
          JSON.stringify(makeProfileJson({ name: 'Unexpected Refetch', timestamp: 1_700_000_003_000 })),
          {
            status: 200,
            headers: { 'content-type': 'application/json', etag: '"etag-unexpected"' },
          },
        );
      });

    // 1. Start Profile read #1 and hold its HTTP response ("Old Name").
    const read1 = fetchAndApplyProfile({
      credentials: credsA,
      applyProfile: (p) => {
        applied1.push(p);
        storageState.applyProfile(p);
      },
    });
    let read2: Promise<void> | undefined;
    try {
      await startedFirst.promise;

      // 2. Apply a newer name ("New Name") through the real Account socket-update handler.
      await handleUpdateAccountSocketUpdate({
        accountUpdate: { name: 'New Name' },
        updateCreatedAt: 1_700_000_002_000,
        currentProfile: storageState.profile,
        encryption: null,
        credentials: credsA,
        applyProfile: (p) => storageState.applyProfile(p),
        applySettings: () => {},
        log: { log: () => {} },
      });
      expect(storageState.profile.name).toBe('New Name');

      // 3. Start Profile read #2 -> MUST fire a 2nd HTTP request (not share read #1) and apply "New Name".
      read2 = fetchAndApplyProfile({
        credentials: credsA,
        applyProfile: (p) => {
          applied2.push(p);
          storageState.applyProfile(p);
        },
      });
      await Promise.resolve();
      expect(serverFetchMock).toHaveBeenCalledTimes(2);
      await read2;
      expect(applied2.map((p) => p.name)).toEqual(['New Name']);
      expect(storageState.profile.name).toBe('New Name');
    } finally {
      // 4. Release held read #1 ("Old Name") -> settles cleanly and MUST NOT refill cache or roll back profile state.
      releaseFirst.resolve();
      await Promise.allSettled([read1, ...(read2 ? [read2] : [])]);
    }
    await read1;

    expect(storageState.profile.name).toBe('New Name');
    expect(applied1).toHaveLength(0);

    // 5. Subsequent Profile read #3 MUST reuse '"etag-new-name"' and return "New Name" (never '"etag-old-name"' or "Old Name").
    await fetchAndApplyProfile({
      credentials: credsA,
      applyProfile: (p) => {
        applied3.push(p);
        storageState.applyProfile(p);
      },
    });

    expect(seenIfNoneMatch).toEqual([null, null, '"etag-new-name"']);
    expect(applied3.map((p) => p.name)).toEqual(['New Name']);
    expect(storageState.profile.name).toBe('New Name');
  });

  it('prevents a late invalidated response (200 or 304) from refilling an empty cache or overwriting profile state when no second read ran yet', async () => {
    const { fetchAndApplyProfile, handleUpdateAccountSocketUpdate } = await import('./syncAccount');
    const startedRead = createDeferred<void>();
    const releaseRead = createDeferred<void>();
    const seenIfNoneMatch: Array<string | null> = [];
    const appliedAfter: Profile[] = [];

    serverFetchMock
      .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        seenIfNoneMatch.push(readHeader(init?.headers, 'If-None-Match'));
        return new Response(
          JSON.stringify(makeProfileJson({ name: 'Initial Name', timestamp: 1_700_000_000_000 })),
          {
            status: 200,
            headers: { 'content-type': 'application/json', etag: '"etag-initial"' },
          },
        );
      })
      .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        seenIfNoneMatch.push(readHeader(init?.headers, 'If-None-Match'));
        startedRead.resolve();
        await releaseRead.promise;
        return new Response(
          JSON.stringify(makeProfileJson({ name: 'Stale Old Name', timestamp: 1_700_000_001_000 })),
          {
            status: 200,
            headers: { 'content-type': 'application/json', etag: '"etag-stale-old"' },
          },
        );
      })
      .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
        seenIfNoneMatch.push(readHeader(init?.headers, 'If-None-Match'));
        return new Response(
          JSON.stringify(makeProfileJson({ name: 'Fresh After Invalidation', timestamp: 1_700_000_003_000 })),
          {
            status: 200,
            headers: { 'content-type': 'application/json', etag: '"etag-fresh-after"' },
          },
        );
      });

    // Prime cache with Initial Name.
    await fetchAndApplyProfile({
      credentials: credsA,
      applyProfile: (p) => storageState.applyProfile(p),
    });
    expect(storageState.profile.name).toBe('Initial Name');

    // Start conditional read #1 and hold its response.
    const heldRead = fetchAndApplyProfile({
      credentials: credsA,
      applyProfile: (p) => storageState.applyProfile(p),
    });
    await startedRead.promise;

    // Socket update invalidates while read #1 is still in flight.
    await handleUpdateAccountSocketUpdate({
      accountUpdate: { name: 'Socket Updated Name' },
      updateCreatedAt: 1_700_000_002_000,
      currentProfile: storageState.profile,
      encryption: null,
      credentials: credsA,
      applyProfile: (p) => storageState.applyProfile(p),
      applySettings: () => {},
      log: { log: () => {} },
    });
    expect(storageState.profile.name).toBe('Socket Updated Name');

    // Held read #1 finishes late -> must NOT refill the invalidated cache or overwrite profile state.
    releaseRead.resolve();
    await heldRead;
    expect(storageState.profile.name).toBe('Socket Updated Name');

    // Next read MUST be unconditional (no stale ETag sent) and observe fresh server state.
    await fetchAndApplyProfile({
      credentials: credsA,
      applyProfile: (p) => {
        appliedAfter.push(p);
        storageState.applyProfile(p);
      },
    });

    expect(seenIfNoneMatch).toEqual([null, '"etag-initial"', null]);
    expect(appliedAfter.map((p) => p.name)).toEqual(['Fresh After Invalidation']);
    expect(storageState.profile.name).toBe('Fresh After Invalidation');

    // Also verify a late 304 after invalidation does not re-apply the pre-invalidation cached profile.
    const started304 = createDeferred<void>();
    const release304 = createDeferred<void>();
    serverFetchMock.mockImplementationOnce(async (_path: string, init?: RequestInit) => {
      expect(readHeader(init?.headers, 'If-None-Match')).toBe('"etag-fresh-after"');
      started304.resolve();
      await release304.promise;
      return new Response(null, {
        status: 304,
        headers: { etag: '"etag-fresh-after"' },
      });
    });

    const held304Read = fetchAndApplyProfile({
      credentials: credsA,
      applyProfile: (p) => storageState.applyProfile(p),
    });
    await started304.promise;

    await handleUpdateAccountSocketUpdate({
      accountUpdate: { name: 'Socket After 304 Invalidation' },
      updateCreatedAt: 1_700_000_004_000,
      currentProfile: storageState.profile,
      encryption: null,
      credentials: credsA,
      applyProfile: (p) => storageState.applyProfile(p),
      applySettings: () => {},
      log: { log: () => {} },
    });
    expect(storageState.profile.name).toBe('Socket After 304 Invalidation');

    release304.resolve();
    await held304Read;
    expect(storageState.profile.name).toBe('Socket After 304 Invalidation');
  });
});
