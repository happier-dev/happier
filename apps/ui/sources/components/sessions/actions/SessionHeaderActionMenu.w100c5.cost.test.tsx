import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSessionAccessFixture,
  createSessionFixture,
  flushHookEffects,
  renderScreen,
  standardCleanup,
  withPopoverWebGlobals,
} from '@/dev/testkit';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { createSocketIoBoundaryStub } from '@/dev/testkit/mocks/socketIo';
import { storage } from '@/sync/domains/state/storage';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import { settingsParse } from '@/sync/domains/settings/settings';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import {
  SESSION_ACTION_MARK_READ_ID,
  SESSION_ACTION_STOP_ID,
} from './sessionActionIds';
import * as sessionActionContext from './sessionActionContext';
import { SessionHeaderActionMenu } from './SessionHeaderActionMenu';

const ioSpy = vi.hoisted(() => vi.fn());

// Native UI adapters and Socket.IO/Tauri events are external boundaries.
// SessionHeaderActionMenu, real Zustand storage + scoped subscriptions, and sessionActionContext remain real.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
  segments: ['(app)', 'session', '[id]'],
  pathname: '/session/S1',
  params: { id: 'S1' },
}).module);
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('socket.io-client', () => ({ io: (...args: unknown[]) => ioSpy(...args) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

function spySessionListRowSubscriptions(expectedServerId: string): {
  startCounting: () => void;
  reset: () => void;
  getUnscopedRowOnlyWakes: () => number;
  getScopedHomeRowSubscriptions: () => number;
  getScopedHomeRowWakes: () => number;
} {
  let counting = false;
  let unscopedRowOnlyWakes = 0;
  let scopedHomeRowSubscriptions = 0;
  let scopedHomeRowWakes = 0;
  const orig = storageSubscriptions.subscribeStoragePaths;
  vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
    const isUnscopedActionMenuSub = paths.some(
      (p) => p.length === 2 && p[1] === 'sessionListRowsByServerId',
    ) && paths.every(
      (p) => p[1] === 'sessionListRowsByServerId' || p[1] === 'sessionMessages',
    );
    const isScopedHomeRow = paths.some(
      (p) => p.length === 3 && p[1] === 'sessionListRowsByServerId' && p[2] === expectedServerId,
    );
    if (isScopedHomeRow) scopedHomeRowSubscriptions += 1;
    return orig(paths, (event) => {
      if (counting && isUnscopedActionMenuSub) unscopedRowOnlyWakes += 1;
      if (counting && isScopedHomeRow) scopedHomeRowWakes += 1;
      listener(event);
    });
  });
  return {
    startCounting: () => { counting = true; },
    reset: () => {
      unscopedRowOnlyWakes = 0;
      scopedHomeRowWakes = 0;
    },
    getUnscopedRowOnlyWakes: () => unscopedRowOnlyWakes,
    getScopedHomeRowSubscriptions: () => scopedHomeRowSubscriptions,
    getScopedHomeRowWakes: () => scopedHomeRowWakes,
  };
}

function seedTwoServerStore(countPerServer = 50) {
  const homeASessions: Record<string, ReturnType<typeof createSessionFixture>> = {};
  const homeARows: Record<string, ReturnType<typeof buildSessionListRenderableFromSession>> = {};
  const homeBRows: Record<string, ReturnType<typeof buildSessionListRenderableFromSession>> = {};

  for (let i = 1; i <= countPerServer; i += 1) {
    const idA = `S${i}`;
    const sessA = createSessionFixture({
      id: idA,
      serverId: 'home-a',
      active: true,
      seq: 1,
      lastViewedSessionSeq: 1,
      updatedAt: 1_000 + i,
      activeAt: 1_000 + i,
      access: createSessionAccessFixture('owner'),
      metadata: {
        path: `/workspace/${idA}`,
        host: 'home-a.local',
        name: `Session ${idA}`,
      },
    });
    homeASessions[idA] = sessA;
    homeARows[idA] = buildSessionListRenderableFromSession(sessA);

    const idB = `B${i}`;
    const sessB = createSessionFixture({
      id: idB,
      serverId: 'home-b',
      active: true,
      seq: 1,
      lastViewedSessionSeq: 1,
      updatedAt: 2_000 + i,
      activeAt: 2_000 + i,
      access: createSessionAccessFixture('owner'),
      metadata: {
        path: `/workspace/${idB}`,
        host: 'home-b.local',
        name: `Session ${idB}`,
      },
    });
    homeBRows[idB] = buildSessionListRenderableFromSession(sessB);
  }

  storage.setState({
    isDataReady: true,
    settings: settingsParse({}),
    sessions: { S1: homeASessions.S1! },
    machines: {},
    machineListByServerId: {},
    sessionListRowsByServerId: {
      'home-a': homeARows,
      'home-b': homeBRows,
    },
    sessionListIndexByServerId: {},
    ordinarySessionListMembershipByServerId: {},
    concurrentSessionListCacheByServerId: {},
  });

  return {
    s1: homeASessions.S1!,
    homeASessions,
  };
}

function applyUnrelatedHomeBTicks(count: number) {
  for (let i = 1; i <= count; i += 1) {
    const id = `B${i}`;
    storage.setState((prev) => {
      const prevHomeB = prev.sessionListRowsByServerId['home-b'] ?? {};
      const existing = prevHomeB[id]!;
      return {
        sessionListRowsByServerId: {
          ...prev.sessionListRowsByServerId,
          'home-b': {
            ...prevHomeB,
            [id]: {
              ...existing,
              seq: existing.seq + 1,
              updatedAt: existing.updatedAt + 10,
              activeAt: existing.activeAt + 10,
            },
          },
        },
      };
    });
  }
}

function applyUnrelatedHomeATicks(count: number) {
  for (let i = 2; i < 2 + count; i += 1) {
    const id = `S${i}`;
    storage.setState((prev) => {
      const prevHomeA = prev.sessionListRowsByServerId['home-a'] ?? {};
      const existing = prevHomeA[id]!;
      return {
        sessionListRowsByServerId: {
          ...prev.sessionListRowsByServerId,
          'home-a': {
            ...prevHomeA,
            [id]: {
              ...existing,
              seq: existing.seq + 1,
              updatedAt: existing.updatedAt + 10,
              activeAt: existing.activeAt + 10,
            },
          },
        },
      };
    });
  }
}

describe('W100C-5 SessionHeaderActionMenu scoped storage & action-target memoization', () => {
  let previousState: ReturnType<typeof storage.getState>;
  let restorePopoverGlobals: () => void = () => {};

  beforeEach(() => {
    restorePopoverGlobals = withPopoverWebGlobals();
    const secureStorage = createDesktopSecureStorageBoundary();
    vi.stubGlobal('__TAURI_INTERNALS__', {
      invoke: async (command: string, args?: Record<string, unknown>) => {
        if (command === 'desktop_host_get_availability') {
          return { activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' } };
        }
        return await secureStorage.invoke(command, args);
      },
    });
    const boundary = createSocketIoBoundaryStub();
    ioSpy.mockReturnValue(boundary.socket);
    previousState = storage.getState();
  });

  afterEach(() => {
    standardCleanup();
    restorePopoverGlobals();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    storage.setState(previousState, true);
    ioSpy.mockReset();
  });

  it('closed menu (rows mounted) runs 0 createSessionActionTarget / 0 JSON.stringify / 0 renders across 20 unrelated ticks and 1 update when S1 mutates', async () => {
    const { s1 } = seedTwoServerStore(50);
    const subSpy = spySessionListRowSubscriptions('home-a');
    const targetSpy = vi.spyOn(sessionActionContext, 'createSessionActionTarget');
    const decisionsSpy = vi.spyOn(sessionActionContext, 'describeSessionActionTargetDecisions');

    let commits = 0;
    const screen = await renderScreen(
      <React.Profiler id="w100c5-closed" onRender={() => { commits += 1; }}>
        <SessionHeaderActionMenu sessionId="S1" session={s1} />
      </React.Profiler>,
    );
    await flushHookEffects({ cycles: 4, turns: 2 });

    // Open once and close so SessionHeaderActionMenuRows remains mounted in its closed state
    // (same live closed-header state as every open Session / split pane / retained tab).
    await act(async () => {
      screen.findByType(DropdownMenu).props.onOpenChange(true);
    });
    await flushHookEffects();
    expect(
      screen.findByType(DropdownMenu).props.items.some((item: { id: string }) => item.id === SESSION_ACTION_STOP_ID),
    ).toBe(true);

    await act(async () => {
      screen.findByType(DropdownMenu).props.onOpenChange(false);
    });
    await flushHookEffects();

    // Reset measurement counters after settled closed state.
    commits = 0;
    targetSpy.mockClear();
    decisionsSpy.mockClear();
    subSpy.reset();
    subSpy.startCounting();

    // 10 unrelated updates on home-b
    await act(async () => {
      applyUnrelatedHomeBTicks(10);
    });
    const crossServerUnscopedRowWakes = subSpy.getUnscopedRowOnlyWakes();
    const scopedHomeARowSubscriptions = subSpy.getScopedHomeRowSubscriptions();
    const crossServerScopedRowWakes = subSpy.getScopedHomeRowWakes();
    const crossServerTargetCalls = targetSpy.mock.calls.length;
    const crossServerDecisionsCalls = decisionsSpy.mock.calls.length;
    const crossServerCommits = commits;

    // 10 unrelated updates on S2..S11 on home-a
    targetSpy.mockClear();
    decisionsSpy.mockClear();
    commits = 0;
    await act(async () => {
      applyUnrelatedHomeATicks(10);
    });
    const sameServerTargetCalls = targetSpy.mock.calls.length;
    const sameServerDecisionsCalls = decisionsSpy.mock.calls.length;
    const sameServerCommits = commits;

    const totalUnrelatedTargetCalls = crossServerTargetCalls + sameServerTargetCalls;
    const totalUnrelatedDecisionsCalls = crossServerDecisionsCalls + sameServerDecisionsCalls;
    const totalUnrelatedCommits = crossServerCommits + sameServerCommits;

    // Mutate S1 itself on home-a (revoke stopSession capability).
    targetSpy.mockClear();
    decisionsSpy.mockClear();
    commits = 0;
    await act(async () => {
      storage.setState((prev) => {
        const prevHomeA = prev.sessionListRowsByServerId['home-a'] ?? {};
        const prevS1 = prevHomeA.S1!;
        return {
          sessionListRowsByServerId: {
            ...prev.sessionListRowsByServerId,
            'home-a': {
              ...prevHomeA,
              S1: {
                ...prevS1,
                updatedAt: prevS1.updatedAt + 100,
                access: {
                  ...prevS1.access!,
                  capabilities: { ...prevS1.access!.capabilities, stopSession: false },
                },
              },
            },
          },
        };
      });
    });
    const s1TargetCalls = targetSpy.mock.calls.length;
    const s1DecisionsCalls = decisionsSpy.mock.calls.length;
    const s1Commits = commits;

    console.info('W100C5_CLOSED_METRICS', JSON.stringify({
      crossServerUnscopedRowWakes,
      scopedHomeARowSubscriptions,
      crossServerScopedRowWakes,
      crossServerTargetCalls,
      crossServerDecisionsCalls,
      crossServerCommits,
      sameServerTargetCalls,
      sameServerDecisionsCalls,
      sameServerCommits,
      totalUnrelatedTargetCalls,
      totalUnrelatedDecisionsCalls,
      totalUnrelatedCommits,
      s1TargetCalls,
      s1DecisionsCalls,
      s1Commits,
    }));

    expect(crossServerUnscopedRowWakes).toBe(0);
    expect(scopedHomeARowSubscriptions).toBeGreaterThanOrEqual(1);
    expect(crossServerScopedRowWakes).toBe(0);
    expect(totalUnrelatedTargetCalls).toBe(0);
    expect(totalUnrelatedDecisionsCalls).toBe(0);
    expect(totalUnrelatedCommits).toBe(0);

    expect(s1TargetCalls).toBe(1);
    expect(s1DecisionsCalls).toBe(1);
    expect(s1Commits).toBe(1);

    // Reopen and verify the updated S1 menu state is reflected identically.
    await act(async () => {
      screen.findByType(DropdownMenu).props.onOpenChange(true);
    });
    await flushHookEffects();
    expect(
      screen.findByType(DropdownMenu).props.items.some((item: { id: string }) => item.id === SESSION_ACTION_STOP_ID),
    ).toBe(false);

    await screen.unmount();
  });

  it('open menu wakes 0 times on cross-server ticks, runs 0 target builds on all 20 unrelated ticks, and reflects S1 row mutations in 1 update', async () => {
    const { s1 } = seedTwoServerStore(50);
    const subSpy = spySessionListRowSubscriptions('home-a');
    const targetSpy = vi.spyOn(sessionActionContext, 'createSessionActionTarget');
    const decisionsSpy = vi.spyOn(sessionActionContext, 'describeSessionActionTargetDecisions');

    let commits = 0;
    const screen = await renderScreen(
      <React.Profiler id="w100c5-open" onRender={() => { commits += 1; }}>
        <SessionHeaderActionMenu sessionId="S1" session={s1} />
      </React.Profiler>,
    );
    await flushHookEffects({ cycles: 4, turns: 2 });

    await act(async () => {
      screen.findByType(DropdownMenu).props.onOpenChange(true);
    });
    await flushHookEffects();
    expect(
      screen.findByType(DropdownMenu).props.items.some((item: { id: string }) => item.id === SESSION_ACTION_STOP_ID),
    ).toBe(true);

    commits = 0;
    targetSpy.mockClear();
    decisionsSpy.mockClear();
    subSpy.reset();
    subSpy.startCounting();

    // 10 unrelated updates on home-b
    await act(async () => {
      applyUnrelatedHomeBTicks(10);
    });
    const crossServerUnscopedRowWakes = subSpy.getUnscopedRowOnlyWakes();
    const scopedHomeARowSubscriptions = subSpy.getScopedHomeRowSubscriptions();
    const crossServerScopedRowWakes = subSpy.getScopedHomeRowWakes();
    const crossServerTargetCalls = targetSpy.mock.calls.length;
    const crossServerDecisionsCalls = decisionsSpy.mock.calls.length;
    const crossServerCommits = commits;

    // 10 unrelated updates on S2..S11 on home-a
    targetSpy.mockClear();
    decisionsSpy.mockClear();
    commits = 0;
    await act(async () => {
      applyUnrelatedHomeATicks(10);
    });
    const sameServerTargetCalls = targetSpy.mock.calls.length;
    const sameServerDecisionsCalls = decisionsSpy.mock.calls.length;
    const sameServerCommits = commits;

    // Mutate S1 itself on home-a (revoke stopSession + advance seq past lastViewedSessionSeq so Mark read appears).
    targetSpy.mockClear();
    decisionsSpy.mockClear();
    commits = 0;
    await act(async () => {
      storage.setState((prev) => {
        const prevHomeA = prev.sessionListRowsByServerId['home-a'] ?? {};
        const prevS1 = prevHomeA.S1!;
        return {
          sessionListRowsByServerId: {
            ...prev.sessionListRowsByServerId,
            'home-a': {
              ...prevHomeA,
              S1: {
                ...prevS1,
                seq: 5,
                lastViewedSessionSeq: 1,
                hasUnreadMessages: true,
                viewer: undefined,
                updatedAt: prevS1.updatedAt + 100,
                access: {
                  ...prevS1.access!,
                  capabilities: { ...prevS1.access!.capabilities, stopSession: false },
                },
              },
            },
          },
        };
      });
    });
    const s1TargetCalls = targetSpy.mock.calls.length;
    const s1DecisionsCalls = decisionsSpy.mock.calls.length;
    const s1Commits = commits;

    console.info('W100C5_OPEN_METRICS', JSON.stringify({
      crossServerUnscopedRowWakes,
      scopedHomeARowSubscriptions,
      crossServerScopedRowWakes,
      crossServerTargetCalls,
      crossServerDecisionsCalls,
      crossServerCommits,
      sameServerTargetCalls,
      sameServerDecisionsCalls,
      sameServerCommits,
      s1TargetCalls,
      s1DecisionsCalls,
      s1Commits,
    }));

    expect(crossServerUnscopedRowWakes).toBe(0);
    expect(scopedHomeARowSubscriptions).toBeGreaterThanOrEqual(1);
    expect(crossServerScopedRowWakes).toBe(0);
    expect(crossServerTargetCalls + sameServerTargetCalls).toBe(0);
    expect(crossServerDecisionsCalls + sameServerDecisionsCalls).toBe(0);
    expect(crossServerCommits + sameServerCommits).toBe(0);

    expect(s1TargetCalls).toBe(1);
    expect(s1DecisionsCalls).toBe(0);
    expect(s1Commits).toBeGreaterThanOrEqual(1);

    const openItemIds = screen.findByType(DropdownMenu).props.items.map((item: { id: string }) => item.id);
    expect(openItemIds).not.toContain(SESSION_ACTION_STOP_ID);
    expect(openItemIds).toContain(SESSION_ACTION_MARK_READ_ID);

    await screen.unmount();
  });

  it('closed menu stays uncommitted on non-action S1 streaming ticks and keeps 0 target calls on subsequent unrelated home-a ticks', async () => {
    const { s1 } = seedTwoServerStore(50);
    const targetSpy = vi.spyOn(sessionActionContext, 'createSessionActionTarget');
    const decisionsSpy = vi.spyOn(sessionActionContext, 'describeSessionActionTargetDecisions');

    let commits = 0;
    const screen = await renderScreen(
      <React.Profiler id="w100c5-streaming" onRender={() => { commits += 1; }}>
        <SessionHeaderActionMenu sessionId="S1" session={s1} />
      </React.Profiler>,
    );
    await flushHookEffects({ cycles: 4, turns: 2 });

    await act(async () => {
      screen.findByType(DropdownMenu).props.onOpenChange(true);
    });
    await flushHookEffects();
    await act(async () => {
      screen.findByType(DropdownMenu).props.onOpenChange(false);
    });
    await flushHookEffects();

    commits = 0;
    targetSpy.mockClear();
    decisionsSpy.mockClear();

    // Non-action streaming rewrite of S1 itself.
    await act(async () => {
      storage.setState((prev) => {
        const prevHomeA = prev.sessionListRowsByServerId['home-a'] ?? {};
        const prevS1 = prevHomeA.S1!;
        return {
          sessionListRowsByServerId: {
            ...prev.sessionListRowsByServerId,
            'home-a': {
              ...prevHomeA,
              S1: {
                ...prevS1,
                thinking: true,
                thinkingAt: 5_000,
                activeAt: 5_000,
                updatedAt: 5_000,
              },
            },
          },
        };
      });
    });
    expect(commits).toBe(0);
    expect(targetSpy).toHaveBeenCalledTimes(1);
    expect(decisionsSpy).toHaveBeenCalledTimes(1);

    // Subsequent unrelated S2..S6 ticks on home-a must hit the updated S1 snapshot cache (0 calls).
    targetSpy.mockClear();
    decisionsSpy.mockClear();
    await act(async () => {
      applyUnrelatedHomeATicks(5);
    });
    expect(commits).toBe(0);
    expect(targetSpy).toHaveBeenCalledTimes(0);
    expect(decisionsSpy).toHaveBeenCalledTimes(0);

    await screen.unmount();
  });
});
