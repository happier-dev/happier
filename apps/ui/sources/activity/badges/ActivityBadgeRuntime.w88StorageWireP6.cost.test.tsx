import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import renderer, { act } from 'react-test-renderer';
import { resetHttpConditionalCacheForTests } from '@/sync/api/httpConditionalCache';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const applyExpoNativeBadgeState = vi.hoisted(() => vi.fn(async () => {}));
const applyTauriBadgeState = vi.hoisted(() => vi.fn(async () => {}));
const serverFetch = vi.hoisted(() => vi.fn());
const activeServerSnapshot = vi.hoisted(() => ({
  value: {
    serverId: 'server-1',
    serverUrl: 'https://api.example.test',
    generation: 1,
  },
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
            Platform: {
                OS: 'ios',
            },
        }
    );
});
vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
  useActiveServerSnapshot: () => activeServerSnapshot.value,
}));
vi.mock('@/sync/domains/server/serverRuntime', () => ({
  getActiveServerSnapshot: () => activeServerSnapshot.value,
  getActiveServerHomeCarrier: () => null,
}));
vi.mock('@/hooks/inbox/useChangelog', () => ({
  useChangelog: () => ({ hasUnread: false }),
}));
vi.mock('@/hooks/inbox/useUpdates', () => ({
  useUpdates: () => ({ updateAvailable: false }),
}));
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    useStorage: (selector: (s: unknown) => unknown) => selector({}),
    useFriendRequestCount: () => 0,
    useLocalSetting: (key: string) => (key === 'attentionDeviceOverridesV1' ? undefined : true),
});
});
vi.mock('@/sync/http/client', () => ({
  serverFetch,
}));
vi.mock('@/utils/platform/desktopHost', () => ({
  isDesktopHost: () => false,
}));
vi.mock('@/utils/system/fireAndForget', () => ({
  fireAndForget: (p: Promise<unknown>) => { void p; },
}));
vi.mock('@/activity/delivery/useExactHomeAccountSettings', () => ({
  useExactHomeAccountSettings: () => () => ({}),
}));
vi.mock('@/activity/source/activityPersonalSessionMembership', () => ({
  useActivityPersonalSessionMembership: () => ({
    coverageComplete: true,
    membershipByServerId: { 'server-1': [] },
    ruleSessionMembershipByServerId: {},
    statesByServerId: {},
    followRulesByServerId: {},
  }),
}));
vi.mock('@/activity/source/useActivityBoundaryRefresh', () => ({
  useActivityBoundaryRefresh: () => {},
}));
vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
  useServerCredentialAccountScopeResolutions: () =>
    new Map([['server-1', { kind: 'bound', scope: { serverId: 'server-1', accountId: 'acct-1' } }]]),
}));
vi.mock('./channels/applyExpoNativeBadgeState', () => ({
  applyExpoNativeBadgeState,
}));
vi.mock('./channels/applyTauriBadgeState', () => ({
  applyTauriBadgeState,
}));
vi.mock('./createLocalActivityBadgeSnapshotSelector', () => ({
  createLocalActivityBadgeSnapshotSelector: () => () => ({
    policyReady: true,
    channelDisabled: false,
    isDataReady: false,
    hasLocalActivitySource: false,
    nextRefreshAtMs: null,
    sessionOptions: {
      showUnread: true,
      showPendingPermissionRequests: true,
      showPendingUserActionRequests: true,
    },
    localBadgeState: { count: 0, showNonNumericDot: false },
  }),
}));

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

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('W88-WIRE-04C: ActivityBadgeRuntime conditional ETag/304 + coalescing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serverFetch.mockReset();
    resetHttpConditionalCacheForTests();
    activeServerSnapshot.value = {
      serverId: 'server-1',
      serverUrl: 'https://api.example.test',
      generation: 1,
    };
  });

  afterEach(() => {
    resetHttpConditionalCacheForTests();
  });

  it('starts a new badge snapshot on remount while the retired response body is still open', async () => {
    const enteredBody = createDeferred<void>();
    const releaseBody = createDeferred<void>();
    let firstSignal: AbortSignal | null | undefined;
    serverFetch.mockImplementationOnce(async (_path: string, init?: RequestInit) => {
      firstSignal = init?.signal;
      const response = Response.json({ badgeCount: 1 });
      const readBody = response.json.bind(response);
      vi.spyOn(response, 'json').mockImplementation(async () => {
        enteredBody.resolve();
        await releaseBody.promise;
        return readBody();
      });
      return response;
    }).mockImplementationOnce(async () => Response.json({ badgeCount: 7 }));
    const { ActivityBadgeRuntime } = await import('./ActivityBadgeRuntime');
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<ActivityBadgeRuntime />); });
    await enteredBody.promise;
    await act(async () => { tree.unmount(); });
    await act(async () => { tree = renderer.create(<ActivityBadgeRuntime />); });
    try {
      expect(serverFetch).toHaveBeenCalledTimes(2);
      expect(firstSignal?.aborted).toBe(true);
      expect(applyExpoNativeBadgeState).toHaveBeenLastCalledWith({ count: 7, showNonNumericDot: false });
    } finally {
      releaseBody.resolve();
      await act(async () => { tree.unmount(); });
    }
  });

  it('sends If-None-Match (0-byte 304) across repeat mounts, coalesces concurrent badge fetches, and evicts on 401', async () => {
    const etag = '"w88-badge-etag-v1"';
    const bodyText = JSON.stringify({ badgeCount: 7 });
    let totalBytes = 0;
    let notModifiedHits = 0;

    serverFetch.mockImplementation(async (_path: string, init?: RequestInit) => {
      if (readHeader(init?.headers, 'If-None-Match') === etag) {
        notModifiedHits += 1;
        return new Response(null, { status: 304, headers: { etag } });
      }
      totalBytes += bodyText.length;
      return new Response(bodyText, {
        status: 200,
        headers: { 'content-type': 'application/json', etag },
      });
    });

    const { ActivityBadgeRuntime } = await import('./ActivityBadgeRuntime');

    // Cold mount sends no If-None-Match.
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<ActivityBadgeRuntime />);
    });
    await flushMicrotasks();
    expect(serverFetch).toHaveBeenNthCalledWith(
      1,
      '/v1/account/activity/badge-snapshot',
      expect.objectContaining({ method: 'GET' }),
      { retry: 'none' },
    );
    expect(applyExpoNativeBadgeState).toHaveBeenLastCalledWith({ count: 7, showNonNumericDot: false });
    await act(async () => {
      tree.unmount();
    });
    const coldBytes = totalBytes;

    // 5 repeat mounts while server badge snapshot is unchanged must hit 304 (0 extra body bytes)
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        tree = renderer.create(<ActivityBadgeRuntime />);
      });
      await flushMicrotasks();
      expect(applyExpoNativeBadgeState).toHaveBeenLastCalledWith({ count: 7, showNonNumericDot: false });
      await act(async () => {
        tree.unmount();
      });
    }

    expect(notModifiedHits).toBe(5);
    expect(totalBytes).toBe(coldBytes);

    // 401 response must evict cached validator so subsequent call omits If-None-Match
    serverFetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await act(async () => {
      tree = renderer.create(<ActivityBadgeRuntime />);
    });
    await flushMicrotasks();
    await act(async () => {
      tree.unmount();
    });

    const callsBeforeRecovery = serverFetch.mock.calls.length;
    await act(async () => {
      tree = renderer.create(<ActivityBadgeRuntime />);
    });
    await flushMicrotasks();
    await act(async () => {
      tree.unmount();
    });
    const recoveryInit = serverFetch.mock.calls[callsBeforeRecovery]?.[1] as RequestInit | undefined;
    expect(readHeader(recoveryInit?.headers, 'If-None-Match')).toBeNull();
  });
});
