import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { readUsageQueryBodyReadState, useNoPlanConnected, useUsageBodyHeightMemory, useUsageBodyRememberedHeight } from './usageBodyHeightMemory';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsageQuotaPageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

const layout = (height: number) =>
  ({ nativeEvent: { layout: { x: 0, y: 0, width: 600, height } } }) as never;

afterEach(() => standardCleanup());

describe('the Usage body height memory (sweep 1110 N3)', () => {
  it('holds the remembered height on the very first render and remembers a body that shows facts before every read settles', async () => {
    // First visit: nothing remembered. The body draws its facts while a read stays outstanding (it never settles).
    const first = await renderHook(() =>
      useUsageBodyHeightMemory('home:usage-area.widget.overview:0', {
        facts: true,
        settled: false,
      }),
    );
    expect(first.getCurrent()!.style).toBeUndefined();
    await act(async () => {
      first.getCurrent()!.onLayout(layout(322));
    });
    await first.unmount();

    // Before the body's code has loaded (the web host's fallback), the same room is already known (#6: 223 → 2048).
    const fallback = await renderHook(() => useUsageBodyRememberedHeight('home:usage-area.widget.overview:0'));
    expect(fallback.getCurrent()).toBe(322);
    await fallback.unmount();

    // Next visit, before any read answers: the first render already holds exactly that room, so a taller reading
    // placeholder cannot push the page and the facts land inside it.
    const reading = await renderHook(() =>
      useUsageBodyHeightMemory('home:usage-area.widget.overview:0', {
        facts: false,
        settled: false,
      }),
    );
    expect(reading.getCurrent()!.style).toEqual({
      height: 322,
      overflow: 'hidden',
    });
    await reading.unmount();

    // Facts drawn, reads still outstanding: the room is a floor; once every read settles the body takes its own height.
    const drawn = await renderHook(
      ({ settled }: { settled: boolean }) =>
        useUsageBodyHeightMemory('home:usage-area.widget.overview:0', {
          facts: true,
          settled,
        }),
      { initialProps: { settled: false } },
    );
    expect(drawn.getCurrent()!.style).toEqual({ minHeight: 322 });
    await drawn.rerender({ settled: true });
    expect(drawn.getCurrent()!.style).toBeUndefined();
  });

  it('remembers a body whose facts land at the height its reading shape already had', async () => {
    // No layout event follows when nothing changes size: Daily use at 390 was never remembered and opened 280 px too tall.
    const body = await renderHook(({ facts }: { facts: boolean }) => useUsageBodyHeightMemory('home:daily', { facts, settled: facts }),
      { initialProps: { facts: false } });
    await act(async () => { body.getCurrent()!.onLayout(layout(184)); });
    const remembered = () => renderHook(() => useUsageBodyRememberedHeight('home:daily'));
    expect((await remembered()).getCurrent()).toBeNull();
    await body.rerender({ facts: true });
    expect((await remembered()).getCurrent()).toBe(184);
  });

  it('does not hold the room Limits drew before a plan was connected', async () => {
    // Overview jumped 117 px: "No plans connected" is taller than the meters, and its room was held for them.
    const profile = storage.getState().profile;
    const connect = (profileIds: readonly string[]) => storage.setState({ profile: { ...profileDefaults,
      connectedServicesV2: profileIds.length === 0 ? [] : [{ serviceId: 'claude-subscription',
        profiles: profileIds.map((profileId) => ({ profileId, status: 'connected' })) }] } as never });
    const limits = () => renderHook(() => useUsageBodyHeightMemory('home:limits', { facts: true, settled: false }));
    try {
      connect([]);
      const none = await limits();
      await act(async () => { none.getCurrent()!.onLayout(layout(420)); });
      await none.unmount();
      connect(['a', 'b']);
      const plans = await limits();
      expect(plans.getCurrent()!.style).toBeUndefined();
      await act(async () => { plans.getCurrent()!.onLayout(layout(300)); });
      await plans.unmount();
      expect((await limits()).getCurrent()!.style).toEqual({ minHeight: 300 });
    } finally { storage.setState({ profile }); }
  });

  it("says no plan is connected only once the Account's Profile has arrived", async () => {
    // A device that never stored the Profile holds a blank one after sign-in: the cards that need a plan would leave and return.
    const profile = storage.getState().profile;
    try {
      storage.setState({ profile: profileDefaults });
      const said = await renderHook(() => useNoPlanConnected('account-a'));
      expect(said.getCurrent()).toBe(false);
      await act(async () => { storage.setState({ profile: { ...profileDefaults, id: 'account-a' } }); });
      expect(said.getCurrent()).toBe(true);
    } finally { storage.setState({ profile }); }
  });

  it('forgets the room of a Home this device forgot', async () => {
    const { forgetStoredAccounts } = await import('@/sync/domains/state/forgetStoredAccounts');
    const drawn = (home: string) => renderHook(() => useUsageBodyHeightMemory(`${home}:costs`, { facts: true, settled: true }));
    for (const home of ['srv_gone', 'srv_kept']) {
      const body = await drawn(home);
      await act(async () => { body.getCurrent()!.onLayout(layout(200)); });
      await body.unmount();
    }
    await forgetStoredAccounts({ homeIds: ['srv_gone'] });
    expect((await renderHook(() => useUsageBodyRememberedHeight('srv_gone:costs'))).getCurrent()).toBeNull();
    expect((await renderHook(() => useUsageBodyRememberedHeight('srv_kept:costs'))).getCurrent()).toBe(200);
  });

  it('settles an allowance-only body once its allowance reads answer, whatever the sources it never asked for say', () => {
    // Projections, Resets and Capacity never ask for work or session evidence; those sources stay "not loaded". Read as
    // outstanding, the body never settled: the floor held its tallest cold-load height forever and remembered it again
    // (Projections 455 under a 197 px list: a blank gap under "Show all").
    const query = normalizeUsageQuery({ includeAccounting: false, includeQuota: true, includeSessionEvidence: false, includeWorkEvidence: false });
    const read = (status: 'pending' | 'available') => resolveUsageQuotaPageAggregation({ queries: [query],
      quota: { status: 'available', value: [] }, sources: [{ source: 'quota:account-a', status }] }).results[0]!;
    const model = (slice: ReturnType<typeof read>) => ({ slice, error: null, pending: false, requestedQuery: null });
    expect(readUsageQueryBodyReadState(query, model(read('pending')))).toEqual({ facts: true, settled: false });
    expect(readUsageQueryBodyReadState(query, model(read('available')))).toEqual({ facts: true, settled: true });
  });

  it.each([184, 268])('holds the last drawn Cost facts body on another read of the same occurrence (%i px)', async (height) => {
    const occurrence = `home:usage-area.widget.costs:${height}`;
    const body = await renderHook(
      (state: { facts: boolean; settled: boolean }) => useUsageBodyHeightMemory(occurrence, state),
      { initialProps: { facts: false, settled: false } },
    );
    expect(body.getCurrent()!.style).toBeUndefined();

    await body.rerender({ facts: true, settled: true });
    expect(body.getCurrent()!.style).toBeUndefined();
    await act(async () => {
      body.getCurrent()!.onLayout(layout(height));
    });

    await body.rerender({ facts: false, settled: false });
    expect(body.getCurrent()!.style).toEqual({ height, overflow: 'hidden' });
    await body.unmount();

    const fallback = await renderHook(() => useUsageBodyRememberedHeight(occurrence));
    expect(fallback.getCurrent()).toBe(height);
  });

  it("never remembers a reading placeholder as the body's height", async () => {
    const reading = await renderHook(() =>
      useUsageBodyHeightMemory('home:usage-area.widget.coach:0', {
        facts: false,
        settled: false,
      }),
    );
    await act(async () => {
      reading.getCurrent()!.onLayout(layout(380));
    });
    await reading.unmount();
    const next = await renderHook(() =>
      useUsageBodyHeightMemory('home:usage-area.widget.coach:0', {
        facts: false,
        settled: false,
      }),
    );
    expect(next.getCurrent()!.style).toBeUndefined();
  });
});
