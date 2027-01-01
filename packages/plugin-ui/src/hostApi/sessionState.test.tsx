import { act } from 'react';
import renderer from 'react-test-renderer';
import type { PluginUiHostApi, SessionStateV1 } from '@happier-dev/plugin-sdk/ui';
import { describe, expect, it, vi } from 'vitest';

import { PluginHostApiProvider } from './context.js';
import { createHostApiStub } from '../surfaceFixture.testSupport.js';
import { useSessionState, useSessionStates, type SessionStateReadV1, type SessionStatesReadV1 } from './sessionState.public.js';
import { PluginHostApiProviderInternal } from './context.js';
import { selectChannelsConversationSessionState as select, selectChannelsSessionTitle } from '../../../plugins/channels/src/ui/conversationSessionState.js';

const WORKING: SessionStateV1 = {
  sessionId: 'first', lifecycle: 'active', runtime: 'working', operational: 'working',
  pendingPermissions: [], workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
};

describe('useSessionStates', () => {
  it('keeps a title-only reader stable through activity changes and follows a real title change', async () => {
    let snapshot = { ...WORKING, title: 'Linked title' };
    let invalidate: Parameters<PluginUiHostApi['watchSession']>[1] | undefined;
    const base = createHostApiStub();
    const demands: unknown[] = [];
    const hostApi = createHostApiStub(undefined, {
      version: () => ({ ...base.version(), methods: ['readSession', 'watchSession'] }),
      readSession: async (_id, options) => { demands.push(options?.includeActivity); return snapshot; },
      watchSession: async (_id, listener, options) => {
        demands.push(options?.includeActivity);
        invalidate = listener;
        return { dispose() {} };
      },
    });
    let current: SessionStateReadV1<string | undefined> | undefined;
    let renders = 0;
    function Probe() {
      renders += 1;
      current = useSessionState('first', { select: selectChannelsSessionTitle, includeActivity: false });
      return null;
    }
    let tree!: renderer.ReactTestRenderer;
    try {
      await act(async () => { tree = renderer.create(<PluginHostApiProvider hostApi={hostApi}><Probe /></PluginHostApiProvider>); });
      expect(current?.state).toBe('Linked title');
      expect(demands).toEqual([false, false]);
      const before = renders;
      for (let index = 0; index < 5; index += 1) {
        snapshot = { ...snapshot, hasUnreadMessages: true, runtime: 'idle' };
        await act(async () => { invalidate!({ version: 1, subscriptionId: 'first', kind: 'invalidated', digest: `activity-${index}` }); });
      }
      expect(renders - before).toBe(0);
      snapshot = { ...snapshot, title: 'Renamed link' };
      await act(async () => { invalidate!({ version: 1, subscriptionId: 'first', kind: 'invalidated', digest: 'title' }); });
      expect(current?.state).toBe('Renamed link');
      expect(renders - before).toBe(1);
    } finally { act(() => tree?.unmount()); }
  });

  it('publishes only selected facts while preserving unchanged Sessions and following real work transitions', async () => {
    const watchers = new Map<string, Parameters<PluginUiHostApi['watchSession']>[1]>();
    const ids = ['first', 'second', ...Array.from({ length: 1998 }, (_, index) => `session-${index}`)];
    const snapshots = new Map<string, SessionStateV1>(ids.map(sessionId => [sessionId, { ...WORKING, sessionId }]));
    const base = createHostApiStub();
    const hostApi = createHostApiStub(undefined, {
      version: () => ({ ...base.version(), methods: ['readSession', 'watchSession'] }),
      readSession: async (id) => snapshots.get(id) ?? null,
      watchSession: async (id, listener) => {
        watchers.set(id, listener);
        return { dispose: () => { watchers.delete(id); } };
      },
    });
    let current: SessionStatesReadV1<ReturnType<typeof select>> | undefined;
    let renders = 0;
    function Probe() {
      renders += 1;
      current = useSessionStates(ids, { select });
      return null;
    }
    let tree!: renderer.ReactTestRenderer;
    try {
      await act(async () => { tree = renderer.create(<PluginHostApiProvider hostApi={hostApi}><Probe /></PluginHostApiProvider>); });
      const settled = current!.sessions;
      const rendersBefore = renders;
      snapshots.set('first', { ...WORKING, title: 'Renamed workspace Session' });
      await act(async () => { watchers.get('first')!({ version: 1, subscriptionId: 'first', kind: 'invalidated', digest: 'title' }); });
      expect({ extraRenders: renders - rendersBefore, sameSnapshot: current!.sessions === settled }).toEqual({
        extraRenders: 0, sameSnapshot: true,
      });
      snapshots.set('first', { ...WORKING, workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' } });
      await act(async () => { watchers.get('first')!({ version: 1, subscriptionId: 'first', kind: 'invalidated', digest: 'work' }); });
      expect(current!.sessions.get('first')?.state?.workStatus.bucket).toBe('idle');
      expect(current!.sessions.get('second')).toBe(settled.get('second'));
      const beforeActivity = current!.sessions;
      snapshots.set('first', { ...snapshots.get('first')!, hasUnreadMessages: true,
        latestActivity: { kind: 'ready', text: 'Shared reply', createdAt: 7000 } });
      await act(async () => { watchers.get('first')!({ version: 1, subscriptionId: 'first', kind: 'invalidated', digest: 'activity' }); });
      expect(current!.sessions.get('first')?.state).toMatchObject({ hasUnreadMessages: true,
        latestActivity: { kind: 'ready', text: 'Shared reply', createdAt: 7000 } });
      expect(current!.sessions.get('second')).toBe(beforeActivity.get('second'));
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('keeps the newest Channels reply when invalidations arrive during the initial read', async () => {
    const base = createHostApiStub();
    let notify: Parameters<PluginUiHostApi['watchSession']>[1] | undefined;
    let finishInitial: ((state: SessionStateV1) => void) | undefined;
    let snapshot = WORKING;
    const hostApi = createHostApiStub(undefined, {
      version: () => ({ ...base.version(), methods: ['readSession', 'watchSession'] }),
      readSession: vi.fn<PluginUiHostApi['readSession']>(async () => snapshot)
        .mockImplementationOnce(() => new Promise(resolve => { finishInitial = resolve; })),
      watchSession: async (_id, listener) => {
        notify = listener;
        return { dispose() {} };
      },
    });
    let current: SessionStateReadV1<ReturnType<typeof select>> | undefined;
    function Probe() { current = useSessionState('first', { select }); return null; }
    let tree!: renderer.ReactTestRenderer;
    try {
      await act(async () => { tree = renderer.create(<PluginHostApiProvider hostApi={hostApi}><Probe /></PluginHostApiProvider>); });
      expect(finishInitial).toBeDefined();
      for (const [createdAt, text] of [[1, 'First reply'], [2, 'Newest reply']] as const) {
        snapshot = { ...WORKING, latestActivity: { kind: 'ready', text, createdAt } };
        await act(async () => { notify!({ version: 1, subscriptionId: 'watch', kind: 'invalidated', digest: text }); });
      }
      await act(async () => { finishInitial!(WORKING); });
      expect(current?.state?.latestActivity).toEqual({ kind: 'ready', text: 'Newest reply', createdAt: 2 });
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('withdraws inactive watches, retains the snapshot, ignores late reads and callbacks, and rereads on reactivation', async () => {
    const watchers = new Map<string, Parameters<PluginUiHostApi['watchSession']>[1]>();
    const base = createHostApiStub();
    let finishRead: ((state: SessionStateV1 | null) => void) | undefined;
    let snapshot = WORKING;
    const readSession = vi.fn<PluginUiHostApi['readSession']>(async () => snapshot);
    const hostApi = createHostApiStub(undefined, {
      version: () => ({ ...base.version(), methods: ['readSession', 'watchSession'] }),
      readSession,
      watchSession: async (id, listener) => {
        watchers.set(id, listener);
        return { dispose: () => { watchers.delete(id); } };
      },
    });
    let current: SessionStatesReadV1 | undefined;
    function Probe() { current = useSessionStates(['first']); return null; }
    const view = (active: boolean) => (
      <PluginHostApiProviderInternal hostApi={hostApi} surfaceActivity={{ active }}><Probe /></PluginHostApiProviderInternal>
    );
    let tree!: renderer.ReactTestRenderer;
    try {
      await act(async () => { tree = renderer.create(view(false)); });
      expect(watchers.size).toBe(0);
      expect(readSession).not.toHaveBeenCalled();
      await act(async () => { tree.update(view(true)); });
      expect(current?.sessions.get('first')).toMatchObject({ status: 'ready', state: WORKING });
      const retiredWatch = watchers.get('first')!;
      readSession.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
      await act(async () => { retiredWatch({ version: 1, subscriptionId: 'watch', kind: 'invalidated', digest: 'pending' }); });
      const pendingSignal = readSession.mock.calls.at(-1)?.[1]?.signal;
      await act(async () => { tree.update(view(false)); });
      expect(watchers.size).toBe(0);
      expect(pendingSignal?.aborted).toBe(true);
      const readsBeforeLateCallback = readSession.mock.calls.length;
      snapshot = { ...WORKING, workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' } };
      await act(async () => {
        retiredWatch({ version: 1, subscriptionId: 'watch', kind: 'invalidated', digest: 'late' });
        finishRead?.(snapshot);
        current?.refresh();
      });
      expect(readSession).toHaveBeenCalledTimes(readsBeforeLateCallback);
      expect(current?.sessions.get('first')).toMatchObject({ status: 'ready', state: WORKING });
      await act(async () => { tree.update(view(true)); });
      expect(watchers.size).toBe(1);
      expect(current?.sessions.get('first')).toMatchObject({ status: 'ready', state: snapshot });
    } finally {
      act(() => tree?.unmount());
    }
    expect(watchers.size).toBe(0);
  });

  it.each(['established', 'refused'] as const)('retires a late %s watch without reading again', async (settlement) => {
    const base = createHostApiStub();
    const dispose = vi.fn();
    let establishWatch!: (subscription: { dispose(): void }) => void;
    let refuseWatch!: (error: Error) => void;
    const readSession = vi.fn<PluginUiHostApi['readSession']>(async () => WORKING);
    const hostApi = createHostApiStub(undefined, {
      version: () => ({ ...base.version(), methods: ['readSession', 'watchSession'] }),
      readSession,
      watchSession: () => new Promise((resolve, reject) => { establishWatch = resolve; refuseWatch = reject; }),
    });
    function Probe() { useSessionStates(['first']); return null; }
    const view = (active: boolean) => (
      <PluginHostApiProviderInternal hostApi={hostApi} surfaceActivity={{ active }}><Probe /></PluginHostApiProviderInternal>
    );
    let tree!: renderer.ReactTestRenderer;
    try {
      await act(async () => { tree = renderer.create(view(true)); });
      const initialSignal = readSession.mock.calls[0]?.[1]?.signal;
      await act(async () => { tree.update(view(false)); });
      expect(initialSignal?.aborted).toBe(true);
      await act(async () => {
        if (settlement === 'established') establishWatch({ dispose });
        else refuseWatch(new Error('host watch unavailable'));
      });
      if (settlement === 'established') expect(dispose).toHaveBeenCalledOnce();
      expect(readSession).toHaveBeenCalledOnce();
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('shows the initial snapshot before the watch answers and picks up a change made during setup', async () => {
    const base = createHostApiStub();
    let establishWatch!: (subscription: { dispose(): void }) => void;
    let snapshot = WORKING;
    const hostApi = createHostApiStub(undefined, {
      version: () => ({ ...base.version(), methods: ['readSession', 'watchSession'] }),
      readSession: async () => snapshot,
      watchSession: () => new Promise(resolve => { establishWatch = resolve; }),
    });
    let current: SessionStateReadV1 | undefined;
    function Probe() { current = useSessionState('first'); return null; }
    let tree!: renderer.ReactTestRenderer;
    try {
      await act(async () => { tree = renderer.create(<PluginHostApiProvider hostApi={hostApi}><Probe /></PluginHostApiProvider>); });
      expect(current?.state).toEqual(WORKING);
      snapshot = { ...WORKING, title: 'Changed before the watch could notify' };
      await act(async () => { establishWatch({ dispose() {} }); });
      expect(current?.state?.title).toBe(snapshot.title);
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('keeps the same snapshot, and renders nothing, when a re-read finds the Session unchanged', async () => {
    // A watch invalidates on any Session change, including ones no consumer reads. A re-read that returns an
    // equal state must not hand every consumer (a whole page of rows) a new map to recompute from.
    const watchers = new Map<string, Parameters<PluginUiHostApi['watchSession']>[1]>();
    const base = createHostApiStub();
    const readSession = vi.fn<PluginUiHostApi['readSession']>(async () => ({ ...WORKING, workStatus: { ...WORKING.workStatus } }));
    const hostApi = createHostApiStub(undefined, {
      version: () => ({ ...base.version(), methods: ['readSession', 'watchSession'] }),
      readSession,
      watchSession: async (id, listener) => {
        watchers.set(id, listener);
        return { dispose: () => { watchers.delete(id); } };
      },
    });
    let current: SessionStatesReadV1 | undefined;
    let renders = 0;
    function Probe() { renders += 1; current = useSessionStates(['first']); return null; }
    let tree!: renderer.ReactTestRenderer;
    try {
      await act(async () => { tree = renderer.create(<PluginHostApiProvider hostApi={hostApi}><Probe /></PluginHostApiProvider>); });
      await vi.waitFor(() => expect(current?.sessions.get('first')).toMatchObject({ status: 'ready', state: WORKING }));
      const settled = current!.sessions;
      const rendersBefore = renders;
      await act(async () => { watchers.get('first')?.({ version: 1, subscriptionId: 'watch', kind: 'invalidated', digest: 'same' }); });
      expect(readSession).toHaveBeenCalledTimes(2);
      expect(current!.sessions).toBe(settled);
      expect(renders).toBe(rendersBefore);
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('shares watches for repeated ids, follows host invalidations, and retires replaced Sessions', async () => {
    // Session transport is the genuine host boundary; the mounted read/watch owner stays real.
    const watchers = new Map<string, Parameters<PluginUiHostApi['watchSession']>[1]>();
    const snapshots = new Map<string, SessionStateV1 | null>([['first', WORKING]]);
    let sessionReads = 0;
    const base = createHostApiStub();
    const hostApi = createHostApiStub(undefined, {
      version: () => ({ ...base.version(), methods: ['readSession', 'watchSession'] }),
      readSession: async (id) => { sessionReads += 1; return snapshots.get(id) ?? null; },
      watchSession: async (id, listener) => {
        if (watchers.has(id)) throw new Error('duplicate host watch');
        watchers.set(id, listener);
        return { dispose: () => { watchers.delete(id); } };
      },
    });
    let current: SessionStatesReadV1 | undefined;
    function Probe({ ids }: Readonly<{ ids: readonly string[] }>) {
      current = useSessionStates(ids);
      return null;
    }
    let tree!: renderer.ReactTestRenderer;
    const view = (ids: readonly string[]) => (
      <PluginHostApiProvider hostApi={hostApi}><Probe ids={ids} /></PluginHostApiProvider>
    );
    try {
      await act(async () => { tree = renderer.create(view(['first', 'first'])); });
      await vi.waitFor(() => expect(current?.sessions.get('first')).toMatchObject({ status: 'ready', state: WORKING }));
      const watch = watchers.get('first');
      expect(watchers.size).toBe(1);
      await act(async () => { tree.update(view(['first'])); });
      expect(watchers.get('first')).toBe(watch);

      snapshots.set('first', { ...WORKING, workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' } });
      await act(async () => { watch?.({ version: 1, subscriptionId: 'first-watch', kind: 'invalidated', digest: 'idle' }); });
      await vi.waitFor(() => expect(current?.sessions.get('first')?.state?.workStatus.bucket).toBe('idle'));

      const beforeExpansion = sessionReads;
      await act(async () => { tree.update(view(['first', 'second'])); });
      await vi.waitFor(() => expect(current?.sessions.get('second')?.status).toBe('missing'));
      expect(sessionReads - beforeExpansion).toBe(1);
      expect(watchers.get('first')).toBe(watch);

      const beforeContraction = sessionReads;
      await act(async () => { tree.update(view(['second'])); });
      await vi.waitFor(() => expect(current?.sessions.get('second')?.status).toBe('missing'));
      expect(sessionReads - beforeContraction).toBe(0);
      expect(current?.sessions.has('first')).toBe(false);
      expect(watchers.has('first')).toBe(false);
      // A retired host callback cannot leak the prior row's activity into the new window.
      await act(async () => { watch?.({ version: 1, subscriptionId: 'first-watch', kind: 'invalidated', digest: 'late' }); });
      expect(current?.sessions.has('first')).toBe(false);

      snapshots.set('second', { ...WORKING, sessionId: 'second' });
      await act(async () => { current?.refresh(); });
      await vi.waitFor(() => expect(current?.sessions.get('second')).toMatchObject({ status: 'ready', state: { sessionId: 'second' } }));
      snapshots.set('second', null);
      const readsBeforeTerminalEvent = sessionReads;
      await act(async () => { watchers.get('second')?.({ version: 1, subscriptionId: 'second-watch', kind: 'error', code: 'unavailable' }); });
      await vi.waitFor(() => expect(current?.sessions.get('second')).toEqual({ status: 'missing', state: null }));
      await act(async () => { tree.update(view(['second'])); });
      expect(sessionReads).toBe(readsBeforeTerminalEvent + 1);
    } finally {
      act(() => tree?.unmount());
    }
    expect(watchers.size).toBe(0);
  });
});
