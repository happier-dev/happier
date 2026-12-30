// @vitest-environment jsdom

import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ScmWorkingSnapshotSchema } from '@happier-dev/protocol/scm';
import { ScmHostingProviderRefSchema } from '@happier-dev/protocol/scm/pullRequests';
import { buildSessionListIndexNodeId } from '@/sync/domains/sessionList/sessionListIndex';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionOwnerViewerFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installClampedWebScrollGeometry } from '@/dev/testkit/legend/webScrollGeometry';

import type { SessionListVirtualizedNode } from './sessionListVirtualizedContent';
import { focusNamedPaneRegion } from '@/components/appShell/panes/paneRegionFocus';
import { KeyboardAwareScreen } from '@/components/ui/keyboardAvoidance/KeyboardAwareScreen';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();

// The browser list runtime is the boundary under test, so react-native resolves to react-native-web.
vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

// Keep graph loading outside the observable browser layout/focus test budgets.
await import('./sessionListVirtualizedContent');
const { useSessionListViewState } = await import('./useSessionListViewState');
const { SessionListRowFactsProvider } = await import('./sessionListRowFacts');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');
const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');

const VIEWPORT_HEIGHT = 400;
const ROW_COUNT = 240;
const PLACEHOLDER_ROW_HEIGHT = 34;
const HYDRATED_ROW_HEIGHT = 48;
const HEADER_HEIGHT = 1200;
// The list's bottom padding is the only content that may sit under the viewport without a row.
const MAX_UNCOVERED_GAP = 8;

/**
 * Minimal browser box model for jsdom. Heights come from `data-row-height` and explicit `height`
 * styles (spacers, content boxes); in-flow children stack; absolutely positioned children sit at their
 * `top`. A ResizeObserver reports a size change only, exactly as a browser does: it never reports a
 * cell that merely moved because content above it grew.
 */
function pixels(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && value.endsWith('px') ? parsed : null;
}

const scrollerByElement = new WeakMap<HTMLElement, boolean>();

function isScroller(element: HTMLElement): boolean {
  // React Native Web resolves its ScrollView styles to classes; Legend writes them inline.
  const known = scrollerByElement.get(element);
  if (known !== undefined) return known;
  const { overflowY } = window.getComputedStyle(element);
  const scroller = overflowY === 'auto' || overflowY === 'scroll';
  scrollerByElement.set(element, scroller);
  return scroller;
}

function isAbsolute(element: HTMLElement): boolean {
  return element.style.position === 'absolute';
}

function heightOf(element: HTMLElement): number {
  if (element.dataset.rowHeight) return Number(element.dataset.rowHeight);
  if (element.id === 'host') return VIEWPORT_HEIGHT;
  if (isScroller(element)) return VIEWPORT_HEIGHT;
  const explicit = pixels(element.style.height);
  if (explicit != null) return explicit;
  let sum = 0;
  for (const child of Array.from(element.children) as HTMLElement[]) {
    if (!isAbsolute(child)) sum += heightOf(child);
  }
  return Math.max(sum, pixels(window.getComputedStyle(element).minHeight) ?? 0);
}

function topOf(element: HTMLElement): number {
  const parent = element.parentElement;
  if (!parent) return 0;
  const parentTop = topOf(parent);
  if (isAbsolute(element)) {
    const top = pixels(element.style.top);
    const translate = /translateY\((-?[\d.]+)px\)/.exec(
      element.style.transform,
    )?.[1];
    return parentTop + (top ?? (translate ? Number(translate) : 0));
  }
  let before = 0;
  for (const sibling of Array.from(parent.children) as HTMLElement[]) {
    if (sibling === element) break;
    if (!isAbsolute(sibling)) before += heightOf(sibling);
  }
  return parentTop + before;
}

type ObserverRecord = {
  callback: ResizeObserverCallback;
  sizes: Map<Element, string>;
};
const observers = new Set<ObserverRecord>();

function sizeKey(element: HTMLElement): string {
  return `${heightOf(element)}`;
}

function flushResizeObservers(): void {
  for (const observer of observers) {
    const changed: ResizeObserverEntry[] = [];
    for (const [element, previous] of observer.sizes) {
      if (!element.isConnected) continue;
      const key = sizeKey(element as HTMLElement);
      if (key === previous) continue;
      observer.sizes.set(element, key);
      const height = heightOf(element as HTMLElement);
      changed.push({
        borderBoxSize: [],
        contentBoxSize: [],
        contentRect: {
          width: 360,
          height,
          top: 0,
          left: 0,
          bottom: height,
          right: 360,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        },
        devicePixelContentBoxSize: [],
        target: element,
      } as ResizeObserverEntry);
    }
    if (changed.length > 0) observer.callback(changed, {} as ResizeObserver);
  }
}

function rectOf(element: HTMLElement): DOMRectReadOnly {
  const height = heightOf(element);
  const top = topOf(element);
  return {
    x: 0,
    y: top,
    top,
    left: 0,
    bottom: top + height,
    right: 360,
    width: 360,
    height,
    toJSON: () => ({}),
  };
}

type Phase = 'placeholders' | 'hydrated';

function buildNodes(count = ROW_COUNT): SessionListVirtualizedNode[] {
  return Array.from({ length: count }, (_, index) => ({
    id: buildSessionListIndexNodeId({
      type: 'session',
      sessionId: `s${index}`,
      serverId: 'home',
    }),
    kind: 'session' as const,
    rowViewModel: null,
  }));
}

function rowHeightFor(phase: Phase, index: number): number {
  // Hydration turns some encrypted placeholders into titled rows with a subtitle line.
  return phase === 'hydrated' && index % 3 !== 0
    ? HYDRATED_ROW_HEIGHT
    : PLACEHOLDER_ROW_HEIGHT;
}

describe('session list web window while row and header heights change', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    // RNW retains its one useElementLayout ResizeObserver across mounted lists.
    // Keep that real observer registered; unmount retires its individual targets.
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    class TestResizeObserver implements ResizeObserver {
      private readonly record: ObserverRecord = {
        callback: () => {},
        sizes: new Map(),
      };
      constructor(callback: ResizeObserverCallback) {
        this.record.callback = callback;
        observers.add(this.record);
      }
      disconnect(): void {
        this.record.sizes.clear();
        observers.delete(this.record);
      }
      observe(target: Element): void {
        this.record.sizes.set(target, '');
      }
      unobserve(target: Element): void {
        this.record.sizes.delete(target);
      }
    }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.stubGlobal(
      'requestAnimationFrame',
      (callback: FrameRequestCallback) =>
        setTimeout(() => callback(Date.now()), 0) as unknown as number,
    );
    vi.stubGlobal('cancelAnimationFrame', (handle: number) =>
      clearTimeout(handle),
    );
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        return rectOf(this);
      },
    );
    const geometry = {
      offsetHeight: (element: HTMLElement) => heightOf(element),
      offsetWidth: () => 360,
      offsetTop: (element: HTMLElement) => topOf(element),
      offsetLeft: () => 0,
      offsetParent: () => null,
      clientHeight: (element: HTMLElement) => heightOf(element),
      clientWidth: () => 360,
      clientTop: () => 0,
      clientLeft: () => 0,
      scrollHeight: (element: HTMLElement) =>
        Math.max(
          heightOf(element),
          (Array.from(element.children) as HTMLElement[]).reduce(
            (sum, child) => sum + (isAbsolute(child) ? 0 : heightOf(child)),
            0,
          ),
        ),
    };
    for (const [name, read] of Object.entries(geometry)) {
      Object.defineProperty(HTMLElement.prototype, name, {
        configurable: true,
        get() {
          return read(this);
        },
      });
    }
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      writable: true,
      value() {},
    });
    installClampedWebScrollGeometry();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    for (const name of [
      'offsetHeight',
      'offsetWidth',
      'offsetTop',
      'offsetLeft',
      'offsetParent',
      'clientHeight',
      'clientWidth',
      'clientTop',
      'clientLeft',
      'scrollHeight',
      'scrollTo',
      'scrollBy',
    ]) {
      Reflect.deleteProperty(HTMLElement.prototype, name);
    }
  });

  async function settle(): Promise<void> {
    for (let pass = 0; pass < 10; pass += 1) {
      await act(async () => {
        flushResizeObservers();
        await vi.runOnlyPendingTimersAsync();
      });
    }
  }

  async function renderList(
    params: Readonly<{ phase: Phase; leadingHeight: number; count?: number }>,
  ) {
    const { SessionListVirtualizedContent, SESSION_LIST_SUPPORTING_SECTIONS_NODE } =
      await import('./sessionListVirtualizedContent');
    const nodes = buildNodes(params.count);
    const indexById = new Map(nodes.map((node, index) => [node.id, index]));
    await act(async () => {
      root.render(
        <div id="host">
          <SessionListVirtualizedContent
            nodes={[SESSION_LIST_SUPPORTING_SECTIONS_NODE, ...nodes]}
            rowHeight={PLACEHOLDER_ROW_HEIGHT}
            safeAreaBottom={0}
            renderItem={({ item }) => (
              <div
                data-session-row=""
                data-row-height={rowHeightFor(
                  params.phase,
                  indexById.get(item.id) ?? 0,
                )}
              />
            )}
            rowExtraData={params.phase}
            onStopScrollEventPropagationOnWeb={() => {}}
            showDrafts={false}
            showReminders={false}
            leading={<div data-row-height={params.leadingHeight} />}
          />
        </div>,
      );
    });
    await settle();
  }

  async function scrollTo(offset: number): Promise<void> {
    const scroller = Array.from(
      container.querySelectorAll<HTMLElement>('div'),
    ).find(isScroller);
    expect(scroller).toBeDefined();
    Object.defineProperty(scroller!, 'scrollTop', {
      configurable: true,
      writable: true,
      value: offset,
    });
    await act(async () => {
      scroller!.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await settle();
  }

  it('focuses the session keyboard zone and continues existing row navigation only while interactive', async () => {
    vi.useRealTimers();
    const { storage } = await import('@/sync/domains/state/storage');
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
    const previous = storage.getState();
    await home.reset();
    await loadSyncSingletonForTests();
    const serverId = await home.addHome({ name: 'Keyboard list', serverUrl: 'https://keyboard-list.test', accountId: 'u1' });
    const sessions = ['keyboard-first', 'keyboard-second'].map((id, index) => createSessionFixture({
      id, serverId, owner: 'u1', seq: 1, projectKey: 'keyboard', updatedAt: Date.now() - index * 1000,
      metadata: { host: 'dev', name: id, path: '/repo/keyboard', machineId: 'machine-keyboard', flavor: 'claude' },
    }));
    const settings = { sessionListLayoutV1: 'projects', sessionListAttentionPlacementV1: 'inPlace', hideInactiveSessions: false } as const;
    const http = createHomeHubArtifactHttpBoundary('u1');
    const account = await restoreServerAccountForTest({ serverUrl: 'https://keyboard-list.test', accountId: 'u1', request: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: settings }, version: 1 });
      if (path === '/v2/sessions') return Response.json({ sessions: sessions.map(session => ({
        ...createPlainSessionByIdResponseFixture(session).session, viewer: createSessionOwnerViewerFixture(session),
      })), nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
      if (['/v2/sessions/active', '/v2/sessions/attention'].includes(path)) return Response.json({ sessions: [], nextCursor: null, hasNext: false });
      if (sessions.some(session => path === `/v2/sessions/${session.id}/messages`)) {
        return Response.json({ messages: [], hasMore: false });
      }
      return createEmptyAccountBootstrapHttpResponse(path, init) ?? http.request(input, init);
    } });
    function CurrentList(props: Readonly<{ interactive: boolean; pathname: string }>) {
      const state = useSessionListViewState('all', { pathname: props.pathname, surfaceOwnership: { interactive: props.interactive } });
      return <KeyboardAwareScreen {...(state.keyboardZoneProps as Record<string, unknown>)}>
        <input aria-label="Session search" />
        <span>{state.nodes.length}</span>
      </KeyboardAwareScreen>;
    }
    const render = (interactive: boolean, pathname = '/') => <InjectedAuthProvider credentials={account.credentials}>
      <InboxSummaryProvider><AppPaneProvider><CommandPaletteProvider><CurrentList interactive={interactive} pathname={pathname} /></CommandPaletteProvider></AppPaneProvider></InboxSummaryProvider>
    </InjectedAuthProvider>;
    try {
      await storage.getState().activateSettingsScope({ serverId, accountId: 'u1' });
      storage.getState().applySettingsLocal(settings);
      storage.getState().applySessions(sessions);
      storage.getState().applyServerScopedSessionListRows(serverId,
        sessions.map(session => storage.getState().sessionListRowsByServerId[serverId]![session.id]!), { source: 'ordinary', mode: 'replace' });
      vi.useFakeTimers();
      await act(async () => root.render(render(true)));
      await settle();
      const zone = container.querySelector<HTMLElement>('[data-testid="sessions-list-keyboard-zone"]')!;
      expect(zone).not.toBeNull();
      await act(async () => { expect(focusNamedPaneRegion('sessionList')).toBe(true); });
      expect(document.activeElement).toBe(zone);
      const { router } = await import('expo-router');
      vi.mocked(router.navigate).mockClear();
      await act(async () => { zone.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })); });
      await settle();
      expect(router.navigate).not.toHaveBeenCalled();
      await act(async () => { zone.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', bubbles: true })); });
      await settle();
      const firstRoute = vi.mocked(router.navigate).mock.calls.at(-1)?.[0];
      expect(firstRoute).toEqual(expect.stringMatching(/\/session\/keyboard-(first|second)\?/));
      const openedSessionPath = new URL(String(firstRoute), 'https://keyboard-list.test').pathname;
      await act(async () => root.render(render(true, openedSessionPath)));
      await settle();
      await act(async () => { zone.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })); });
      await settle();
      expect(router.navigate).toHaveBeenCalledTimes(1);
      await act(async () => { zone.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', bubbles: true })); });
      await settle();
      const secondRoute = vi.mocked(router.navigate).mock.calls.at(-1)?.[0];
      expect(secondRoute).toEqual(expect.stringMatching(/\/session\/keyboard-(first|second)\?/));
      expect(secondRoute).not.toBe(firstRoute);
      await act(async () => root.render(render(false)));
      expect(focusNamedPaneRegion('sessionList')).toBe(false);
    } finally {
      await act(async () => root.render(null));
      const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
      await disconnectActiveServerConnection();
      await account.dispose();
      storage.setState(previous, true);
      await home.reset();
    }
  });

  it('updates mounted row context, identity and status words from current Account choices without a reload', async () => {
    // IndexedDB preparation owns real browser tasks; virtual-list layout below uses the shared fake clock.
    vi.useRealTimers();
    const { storage } = await import('@/sync/domains/state/storage');
    const { SessionListVirtualizedContent } = await import('./sessionListVirtualizedContent');
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
    const previous = storage.getState();
    await home.reset();
    await loadSyncSingletonForTests();
    const serverId = await home.addHome({ name: 'Web row choices', serverUrl: 'https://web-row-choices.test', accountId: 'u1' });
    const now = Date.now();
    const session = createSessionFixture({ id: 'web-choices', serverId, owner: 'u1', seq: 1,
      projectKey: 'row-choices', active: true, activeAt: now, presence: 'online', thinking: true, thinkingAt: now,
      latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now, updatedAt: now,
      metadata: { host: 'dev', name: 'Live choices', path: '/repo/choices', machineId: 'machine-choices', branch: 'live-branch', flavor: 'claude' } });
    const settings = { sessionListLayoutV1: 'projects', sessionListAttentionPlacementV1: 'inPlace',
      collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'detailed' } } }, sessionListIdentityDisplay: 'avatar',
      sessionListStatusWords: false, hideInactiveSessions: false } as const;
    const http = createHomeHubArtifactHttpBoundary('u1');
    const account = await restoreServerAccountForTest({ serverUrl: 'https://web-row-choices.test', accountId: 'u1', request: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: settings }, version: 1 });
      if (path === '/v2/sessions') return Response.json({ sessions: [{ ...createPlainSessionByIdResponseFixture(session).session,
        viewer: createSessionOwnerViewerFixture(session) }], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
      if (['/v2/sessions/active', '/v2/sessions/attention'].includes(path)) return Response.json({ sessions: [], nextCursor: null, hasNext: false });
      return createEmptyAccountBootstrapHttpResponse(path, init) ?? http.request(input, init);
    } });
    const occurrence = buildSessionListIndexNodeId({ type: 'session', serverId, sessionId: session.id });
    // RNW maps testID to data-testid; the canonical native-SVG boundary preserves its authored testID.
    const query = (kind: string, suffix = '') => Array.from(container.querySelectorAll<HTMLElement>('[data-testid], [testid]'))
      .find(element => (element.dataset.testid ?? element.getAttribute('testid')) === `${kind}-${occurrence}${suffix}`) ?? null;
    function CurrentList() {
      const state = useSessionListViewState('all', { pathname: '/' });
      return <div id="host"><SessionListRowFactsProvider value={state.rowFacts}><SessionListVirtualizedContent nodes={state.nodes} rowHeight={48} safeAreaBottom={0}
        renderItem={state.renderVirtualizedItem} rowExtraData={state.virtualizedRowExtraData}
        onStopScrollEventPropagationOnWeb={() => {}} showDrafts={false} showReminders={false} /></SessionListRowFactsProvider></div>;
    }
    try {
      await storage.getState().activateSettingsScope({ serverId, accountId: 'u1' });
      storage.getState().applySettingsLocal(settings);
      storage.getState().applySessions([session]);
      storage.getState().applyServerScopedSessionListRows(serverId,
        [storage.getState().sessionListRowsByServerId[serverId]![session.id]!], { source: 'ordinary', mode: 'replace' });
      vi.useFakeTimers();
      await act(async () => root.render(<InjectedAuthProvider credentials={account.credentials}>
        <InboxSummaryProvider><AppPaneProvider><CommandPaletteProvider><CurrentList /></CommandPaletteProvider></AppPaneProvider></InboxSummaryProvider>
      </InjectedAuthProvider>));
      await settle();
      const row = query('session-list-item');
      expect(row).not.toBeNull();
      row!.focus();
      expect(document.activeElement).toBe(row);
      expect(query('session-list-row-context-checkout')?.textContent).toContain('live-branch');
      expect(query('session-list-agent-logo')).toBeNull();
      expect(query('session-list-status-word')).toBeNull();
      await act(async () => { storage.getState().applySettingsLocal({ collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'compact' } } } }); });
      await settle();
      expect(query('session-list-row-context-checkout')).toBeNull();
      await act(async () => { storage.getState().applySettingsLocal({ collectionDisplayPreferencesV1: settings.collectionDisplayPreferencesV1,
        sessionListIdentityDisplay: 'projectWithAgent', sessionListStatusWords: true }); });
      await settle();
      expect(query('session-list-row-context-checkout')?.textContent).toContain('live-branch');
      // The Project has no favicon, so the existing identity owner renders the Agent mark.
      expect(query('session-list-agent-logo')).not.toBeNull();
      expect(query('session-list-status-word')).not.toBeNull();
      expect(query('session-list-item')).toBe(row);
      expect(document.activeElement).toBe(row);
    } finally {
      await act(async () => root.render(null));
      const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
      await disconnectActiveServerConnection();
      await account.dispose();
      storage.setState(previous, true);
      await home.reset();
    }
  });

  it('keeps unchanged Session rows stable after pin, tag, or standing changes in a 1,000-Session list', async () => {
    vi.useRealTimers();
    const { storage } = await import('@/sync/domains/state/storage');
    const { SessionListVirtualizedContent } = await import('./sessionListVirtualizedContent');
    const rowModels = await import('./sessionListRowViewModels');
    const appearance = await import('@/hooks/session/useSessionAppearance');
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
    const previous = storage.getState();
    await home.reset();
    await loadSyncSingletonForTests();
    const serverUrl = 'https://web-row-updates.test';
    const serverId = await home.addHome({ name: 'Session row updates', serverUrl, accountId: 'u1' });
    const now = Date.now();
    const sessions = Array.from({ length: 1_000 }, (_, index) => {
      const id = `web-updates-${index}`;
      return createSessionFixture({ id, serverId, owner: 'u1', seq: 1,
        active: true, activeAt: now - index, updatedAt: now - index, presence: 'online',
        metadata: { name: id, host: 'dev', path: '/repo/updates' } });
    });
    const [target, peer] = [sessions[0]!, sessions[1]!];
    const settings = { sessionListLayoutV1: 'recent_activity', sessionListAttentionPlacementV1: 'inPlace',
      sessionTagsEnabled: true, hideInactiveSessions: false } as const;
    const http = createHomeHubArtifactHttpBoundary('u1');
    // Any bootstrap refresh must see the same inventory as the local Session index.
    const listing = sessions.map(session => ({
      ...createCompactSessionListRowFixture(createPlainSessionByIdResponseFixture(session).session),
      viewer: createSessionOwnerViewerFixture(session),
    }));
    const account = await restoreServerAccountForTest({ serverUrl, accountId: 'u1', request: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: settings }, version: 1 });
      if (path === '/v2/sessions') return Response.json({ sessions: listing, nextCursor: null, hasNext: false,
        attentionNextCursor: null, attentionHasNext: false });
      if (['/v2/sessions/active', '/v2/sessions/attention'].includes(path)) return Response.json({ sessions: [], nextCursor: null, hasNext: false });
      return createEmptyAccountBootstrapHttpResponse(path, init) ?? http.request(input, init);
    } });
    const assignedToPeer = { sessionId: peer.id, tagIds: ['tag'] };
    const snapshot = {
      schemaVersion: 1 as const, version: 1, pins: [], folders: [], folderAssignments: [], orderEntries: [], labels: [],
      tags: [{ tagId: 'tag', tagKey: 'tag', sortKey: null, archivedAt: null,
        display: { t: 'plain' as const, v: { label: 'Existing label' } }, createdAt: now, updatedAt: now }],
      tagAssignments: [assignedToPeer],
    };
    let indexedSessions = 0;
    const stopScrollPropagation = () => {};
    function CurrentList() {
      const state = useSessionListViewState('all', { pathname: '/' });
      React.useLayoutEffect(() => {
        indexedSessions = state.nodes.filter(node => node.kind === 'session').length;
      }, [state.nodes]);
      return <div id="host"><SessionListRowFactsProvider value={state.rowFacts}><SessionListVirtualizedContent
        nodes={state.nodes} rowHeight={48} safeAreaBottom={0} renderItem={state.renderVirtualizedItem}
        rowExtraData={state.virtualizedRowExtraData} onStopScrollEventPropagationOnWeb={stopScrollPropagation}
        showDrafts={false} showReminders={false} /></SessionListRowFactsProvider></div>;
    }
    const projectRow = vi.spyOn(rowModels, 'buildSessionListRowViewModel');
    // The boundary calls this real hook once on each render, including renders that reuse the model.
    const renderRow = vi.spyOn(appearance, 'useEffectiveSessionAppearanceColor');
    const readCounts = () => ({
      targetRenders: renderRow.mock.calls.filter(([home, id]) => home === serverId && id === target.id).length,
      siblingRenders: renderRow.mock.calls.filter(([home, id]) => home === serverId && id !== target.id).length,
      rowProjections: projectRow.mock.calls.length,
    });
    try {
      await storage.getState().activateSettingsScope({ serverId, accountId: 'u1' });
      storage.getState().applySettingsLocal(settings);
      storage.getState().applySessions(sessions);
      const rows = storage.getState().sessionListRowsByServerId[serverId]!;
      storage.getState().applyServerScopedSessionListRows(serverId, sessions.map(session => rows[session.id]!),
        { source: 'ordinary', mode: 'replace' });
      storage.getState().applySessionOrganizationSnapshot(serverId, snapshot);
      vi.useFakeTimers();
      await act(async () => root.render(<InjectedAuthProvider credentials={account.credentials}>
        <InboxSummaryProvider><AppPaneProvider><CommandPaletteProvider><CurrentList /></CommandPaletteProvider></AppPaneProvider></InboxSummaryProvider>
      </InjectedAuthProvider>));
      await settle();
      expect(indexedSessions).toBe(sessions.length);
      const mountedRows = container.querySelectorAll('[data-testid^="session-list-item-"]').length;
      expect(mountedRows).toBeGreaterThan(2);
      expect(mountedRows).toBeLessThan(indexedSessions);
      const baseId = buildSessionListIndexNodeId({ type: 'session', serverId, sessionId: target.id });
      const findTarget = () => Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="session-list-item-"]'))
        .find(element => element.dataset.testid === `session-list-item-${baseId}`) ?? null;
      const mountedTarget = findTarget();
      expect(mountedTarget).not.toBeNull();

      const tagged = { ...snapshot, version: 2, tagAssignments: [assignedToPeer, { sessionId: target.id, tagIds: ['tag'] }] };
      projectRow.mockClear();
      renderRow.mockClear();
      await act(async () => { storage.getState().applySessionOrganizationSnapshot(serverId, tagged); });
      const tagAssignment = readCounts();
      const tagRows = projectRow.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []);

      projectRow.mockClear();
      renderRow.mockClear();
      await act(async () => { storage.getState().applySessionOrganizationSnapshot(serverId,
        { ...tagged, version: 3, attentionStandings: [{ sessionId: target.id, standing: true, updatedAt: now }] }); });
      const standing = readCounts();
      const standingRows = projectRow.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []);
      console.info('Session organization update cost', { indexedSessions, mountedRows, tagAssignment, standing });
      expect(tagRows.find(row => row.session?.id === target.id)?.tags).toEqual(['Existing label']);
      expect(standingRows.find(row => row.session?.id === target.id)?.isAttentionStanding).toBe(true);
      expect(findTarget()).toBe(mountedTarget);

      const onlyTarget = { targetRenders: 1, siblingRenders: 0, rowProjections: 1 };
      expect({ tagAssignment, standing }).toEqual({ tagAssignment: onlyTarget, standing: onlyTarget });

      // Pinning the first Session creates a Pinned section and changes its former neighbor's
      // boundary. Count only the other sibling rows that keep the same mounted DOM identity.
      const mountedByTestId = new Map(Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="session-list-item-"]'))
        .map(row => [row.dataset.testid, row] as const));
      const mountedBeforePin = new Map(sessions.slice(2).flatMap(({ id }) => {
        const nodeId = buildSessionListIndexNodeId({ type: 'session', serverId, sessionId: id });
        const element = mountedByTestId.get(`session-list-item-${nodeId}`);
        return element ? [[id, element] as const] : [];
      }));
      projectRow.mockClear();
      renderRow.mockClear();
      await act(async () => { storage.getState().applySessionOrganizationSnapshot(serverId, {
        ...tagged,
        version: 4,
        attentionStandings: [{ sessionId: target.id, standing: true, updatedAt: now }],
        pins: [{ sessionId: target.id, pinnedAt: now, sortKey: null, listPinned: true, railPinned: false }],
      }); });
      const mountedAfterPin = new Set(container.querySelectorAll('[data-testid^="session-list-item-"]'));
      const stableSiblingIds = new Set(Array.from(mountedBeforePin).flatMap(([id, element]) =>
        mountedAfterPin.has(element) ? [id] : []));
      const pinRows = projectRow.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []);
      const stableSiblingRenders = renderRow.mock.calls.filter(([home, id]) => home === serverId && stableSiblingIds.has(id)).length;
      const stableSiblingProjections = pinRows.filter(row => row.session && stableSiblingIds.has(row.session.id)).length;
      console.info('Session pin update cost', {
        indexedSessions, mountedRows, stableSiblings: stableSiblingIds.size, ...readCounts(), stableSiblingRenders, stableSiblingProjections,
      });
      expect(stableSiblingIds.size).toBeGreaterThan(2);
      expect(pinRows.find(row => row.session?.id === target.id)?.pinned).toBe(true);
      expect({ stableSiblingRenders, stableSiblingProjections }).toEqual({ stableSiblingRenders: 0, stableSiblingProjections: 0 });
    } finally {
      await act(async () => root.render(null));
      const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
      await disconnectActiveServerConnection();
      await account.dispose();
      storage.setState(previous, true);
      await home.reset();
    }
  });

  it.each(['compact', 'detailed'] as const)('mounts pre-turn manual standing only in the base list at phone width (%s)', async (density) => {
    vi.useRealTimers();
    const { storage } = await import('@/sync/domains/state/storage');
    const { SessionListVirtualizedContent } = await import('./sessionListVirtualizedContent');
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
    const previous = storage.getState();
    await home.reset();
    await loadSyncSingletonForTests();
    const serverUrl = 'https://web-manual-standing.test';
    const serverId = await home.addHome({ name: 'Manual standing', serverUrl, accountId: 'u1' });
    const now = Date.now();
    const session = createSessionFixture({
      id: 'fresh-standing', serverId, owner: 'u1', active: true, activeAt: now, presence: 'online',
      runtimeActivityState: 'unknown', latestTurnStatus: null,
      metadata: { name: 'Fresh standing', path: '/repo/standing', host: 'dev' },
      viewer: createSessionViewerFixture({
        relevance: { relevant: true, reasons: ['owned_by_me'] },
        attention: { needsAttention: true, reasons: ['manual'], primary: 'manual', presentation: 'full' },
      }),
    });
    const settings = { sessionListLayoutV1: 'recent_activity', sessionListAttentionPlacementV1: 'both',
      collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: density } } }, hideInactiveSessions: false } as const;
    const http = createHomeHubArtifactHttpBoundary('u1');
    const account = await restoreServerAccountForTest({ serverUrl, accountId: 'u1', request: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: settings }, version: 1 });
      if (path === '/v2/sessions') return Response.json({ sessions: [{ ...createPlainSessionByIdResponseFixture(session).session,
        viewer: session.viewer }], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
      if (['/v2/sessions/active', '/v2/sessions/attention'].includes(path)) return Response.json({ sessions: [], nextCursor: null, hasNext: false });
      return createEmptyAccountBootstrapHttpResponse(path, init) ?? http.request(input, init);
    } });
    const baseId = buildSessionListIndexNodeId({ type: 'session', serverId, sessionId: session.id });
    const needsYouId = buildSessionListIndexNodeId({ type: 'session', serverId, sessionId: session.id, occurrenceRole: 'needsYou' });
    const mountedOccurrences: string[][] = [];
    function CurrentList() {
      const state = useSessionListViewState('all', { pathname: '/' });
      React.useLayoutEffect(() => {
        const ids = state.nodes.map(node => node.id).filter(id => id === baseId || id === needsYouId);
        if (ids.length > 0) mountedOccurrences.push(ids);
      }, [state.nodes]);
      return <div id="host" style={{ width: 390 }}><SessionListRowFactsProvider value={state.rowFacts}><SessionListVirtualizedContent nodes={state.nodes} rowHeight={48} safeAreaBottom={0}
        renderItem={state.renderVirtualizedItem} rowExtraData={state.virtualizedRowExtraData}
        onStopScrollEventPropagationOnWeb={() => {}} showDrafts={false} showReminders={false} /></SessionListRowFactsProvider></div>;
    }
    try {
      vi.stubGlobal('innerWidth', 390);
      await storage.getState().activateSettingsScope({ serverId, accountId: 'u1' });
      storage.getState().applySettingsLocal(settings);
      storage.getState().applySessions([session]);
      storage.getState().applyServerScopedSessionListRows(serverId,
        [storage.getState().sessionListRowsByServerId[serverId]![session.id]!], { source: 'ordinary', mode: 'replace' });
      storage.getState().applySessionOrganizationSnapshot(serverId, {
        schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [],
        orderEntries: [], labels: [], attentionStandings: [{ sessionId: session.id, standing: true, updatedAt: now }],
      });
      vi.useFakeTimers();
      await act(async () => root.render(<InjectedAuthProvider credentials={account.credentials}>
        <InboxSummaryProvider><AppPaneProvider><CommandPaletteProvider><CurrentList /></CommandPaletteProvider></AppPaneProvider></InboxSummaryProvider>
      </InjectedAuthProvider>));
      await settle();
      expect(mountedOccurrences[0]).toEqual([baseId]);
      expect(mountedOccurrences.flat()).not.toContain(needsYouId);
      expect(Array.from(container.querySelectorAll<HTMLElement>('[data-testid]'))
        .some(element => element.dataset.testid === `session-list-item-${baseId}`)).toBe(true);
    } finally {
      await act(async () => root.render(null));
      const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
      await disconnectActiveServerConnection();
      await account.dispose();
      storage.setState(previous, true);
      await home.reset();
    }
  });

  it('draws Detailed checkout and SCM facts together, and keeps Machine hidden by default', async () => {
    vi.useRealTimers();
    const { storage } = await import('@/sync/domains/state/storage');
    const { SessionListVirtualizedContent } = await import('./sessionListVirtualizedContent');
    const { EMPTY_SCM_CAPABILITIES } = await import('@/scm/core/snapshotMappers');
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
    const previous = storage.getState();
    await home.reset();
    await loadSyncSingletonForTests();
    const serverId = await home.addHome({ name: 'Web row SCM', serverUrl: 'https://web-row-scm.test', accountId: 'u1' });
    const now = Date.now();
    const sessionAt = (id: string, path: string, branch: string) => createSessionFixture({ id, serverId, owner: 'u1', seq: 1,
      projectKey: `scm-${id}`, active: true, activeAt: now, presence: 'online', updatedAt: now,
      metadata: { host: 'dev', name: id, path, machineId: 'machine-scm', branch, flavor: 'claude' } });
    const held = sessionAt('scm-held', '/repo/held', 'fix/settings-remount');
    const cold = sessionAt('scm-cold', '/repo/cold', 'feat/dark-toggle');
    // Lines 3 with Pull request and Changes on (lab ideas-1118-shell scene 7).
    const settings = { sessionListLayoutV1: 'projects', sessionListAttentionPlacementV1: 'inPlace',
      sessionListIdentityDisplay: 'avatar',
      sessionListStatusWords: false, hideInactiveSessions: false,
      collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'detailed' } } } } as const;
    const http = createHomeHubArtifactHttpBoundary('u1');
    const account = await restoreServerAccountForTest({ serverUrl: 'https://web-row-scm.test', accountId: 'u1', request: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: settings }, version: 1 });
      if (path === '/v2/sessions') return Response.json({ sessions: [held, cold].map(session => ({ ...createPlainSessionByIdResponseFixture(session).session,
        viewer: createSessionOwnerViewerFixture(session) })), nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
      if (['/v2/sessions/active', '/v2/sessions/attention'].includes(path)) return Response.json({ sessions: [], nextCursor: null, hasNext: false });
      return createEmptyAccountBootstrapHttpResponse(path, init) ?? http.request(input, init);
    } });
    const provider = ScmHostingProviderRefSchema.parse({ id: 'scm.github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' });
    const snapshot = ScmWorkingSnapshotSchema.parse({
      repo: { isRepo: true, rootPath: '/repo/held', backendId: 'git', mode: '.git' },
      branch: { head: 'fix/settings-remount', upstream: null, ahead: 0, behind: 0, detached: false },
      capabilities: EMPTY_SCM_CAPABILITIES, stashCount: 0, hasConflicts: false, fetchedAt: now, projectKey: 'scm-held',
      entries: [
        { path: 'src/settings/modal.tsx', kind: 'modified', includeStatus: '.', pendingStatus: 'M', hasPendingDelta: true, stats: { pendingAdded: 80, pendingRemoved: 15, isComplete: true } },
        { path: 'src/settings/draft.ts', kind: 'modified', includeStatus: '.', pendingStatus: 'M', hasPendingDelta: true, stats: { pendingAdded: 30, pendingRemoved: 6, isComplete: true } },
        { path: 'src/settings/route.ts', kind: 'modified', includeStatus: '.', pendingStatus: 'M', hasPendingDelta: true, stats: { pendingAdded: 8, pendingRemoved: 0, isComplete: true } },
      ],
      totals: { includedFiles: 0, pendingFiles: 3, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 118, pendingRemoved: 21 },
      pullRequestStatus: { provider, headBranch: 'fix/settings-remount', baseBranch: 'main', authState: 'authenticated', checkedAt: now,
        openPullRequest: { provider, number: 2490, title: 'Fix settings modal remount', url: 'https://github.com/acme/app/pull/2490',
          baseBranch: 'main', headBranch: 'fix/settings-remount', state: 'open', isDraft: true, checks: { state: 'pending' } } },
    });
    const query = (kind: string, id: string) => Array.from(container.querySelectorAll<HTMLElement>('[data-testid], [testid]'))
      .find(element => (element.dataset.testid ?? element.getAttribute('testid'))
        === `${kind}-${buildSessionListIndexNodeId({ type: 'session', serverId, sessionId: id })}`) ?? null;
    function CurrentList() {
      const state = useSessionListViewState('all', { pathname: '/' });
      return <div id="host"><SessionListRowFactsProvider value={state.rowFacts}><SessionListVirtualizedContent nodes={state.nodes} rowHeight={48} safeAreaBottom={0}
        renderItem={state.renderVirtualizedItem} rowExtraData={state.virtualizedRowExtraData}
        onStopScrollEventPropagationOnWeb={() => {}} showDrafts={false} showReminders={false} /></SessionListRowFactsProvider></div>;
    }
    try {
      await storage.getState().activateSettingsScope({ serverId, accountId: 'u1' });
      storage.getState().applySettingsLocal(settings);
      storage.getState().applySessions([held, cold]);
      const rows = storage.getState().sessionListRowsByServerId[serverId]!;
      storage.getState().applyServerScopedSessionListRows(serverId, [rows[held.id]!, rows[cold.id]!], { source: 'ordinary', mode: 'replace' });
      // The checkout's SCM owner resolves through the Session's Machine (its workspace scope).
      const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
      storage.getState().applyMachines([createMachineFixture({ id: 'machine-scm', storageMode: 'plain', activeAt: now })], true, { sourceServerId: serverId });
      storage.getState().updateSessionProjectScmSnapshot(held.id, snapshot, serverId);
      expect(storage.getState().getSessionProjectScmSnapshot(held.id, serverId)?.pullRequestStatus?.openPullRequest?.number).toBe(2490);
      vi.useFakeTimers();
      await act(async () => root.render(<InjectedAuthProvider credentials={account.credentials}>
        <InboxSummaryProvider><AppPaneProvider><CommandPaletteProvider><CurrentList /></CommandPaletteProvider></AppPaneProvider></InboxSummaryProvider>
      </InjectedAuthProvider>));
      await settle();
      const heldRow = query('session-list-item', held.id);
      const checkout = query('session-list-row-context-checkout', held.id);
      const pullRequest = query('session-list-row-pull-request', held.id);
      const changes = query('session-list-row-changes', held.id);
      expect(checkout?.textContent).toContain('fix/settings-remount');
      expect(pullRequest?.textContent).toContain('2490');
      expect(pullRequest!.querySelector('[data-testid$=":checks-running"], [testid$=":checks-running"]')).not.toBeNull();
      expect(changes?.textContent).toMatch(/118[\s\S]*21/);
      // Detailed places the branch, pull request and changes together in the bottom lane.
      expect(checkout!.parentElement).toBe(pullRequest!.parentElement);
      expect(checkout!.compareDocumentPosition(pullRequest!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(query('session-list-row-context-machine', held.id)).toBeNull();
      expect(heldRow?.getAttribute('aria-label')).toContain('2490');
      // A cold checkout says nothing for these details: no placeholder, no spinner.
      expect(query('session-list-row-context-checkout', cold.id)?.textContent).toContain('feat/dark-toggle');
      expect(query('session-list-row-pull-request', cold.id)).toBeNull();
      expect(query('session-list-row-changes', cold.id)).toBeNull();
    } finally {
      await act(async () => root.render(null));
      const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
      await disconnectActiveServerConnection();
      await account.dispose();
      storage.setState(previous, true);
      await home.reset();
    }
  });

  /** The longest stretch of the viewport, [offset, offset + viewport), that no mounted row covers. */
  function longestUncoveredGap(offset: number): number {
    const spans = Array.from(
      container.querySelectorAll<HTMLElement>('[data-session-row]'),
    )
      .map((row) => [topOf(row), topOf(row) + heightOf(row)] as const)
      .sort((left, right) => left[0] - right[0]);
    let cursor = offset;
    let longest = 0;
    for (const [top, bottom] of spans) {
      if (bottom <= cursor) continue;
      longest = Math.max(longest, top - cursor);
      cursor = Math.max(cursor, bottom);
      if (cursor >= offset + VIEWPORT_HEIGHT) return longest;
    }
    return Math.max(longest, offset + VIEWPORT_HEIGHT - cursor);
  }

  it('measures an empty supporting slot without reserving a Session height', async () => {
    await renderList({ phase: 'placeholders', leadingHeight: 0, count: 2 });
    // An admitted presentation slot whose children draw nothing has no estimated-row gap.
    expect(topOf(container.querySelector<HTMLElement>('[data-session-row]')!)).toBe(0);
    await renderList({ phase: 'placeholders', leadingHeight: 96, count: 2 });
    expect(container.querySelector('[data-row-height="96"]')).not.toBeNull();
    expect(topOf(container.querySelector<HTMLElement>('[data-session-row]')!)).toBe(96);
    await renderList({ phase: 'placeholders', leadingHeight: 0, count: 2 });
    expect(topOf(container.querySelector<HTMLElement>('[data-session-row]')!)).toBe(0);
  });

  it('draws a saved draft in the only cell before the first Session arrives', async () => {
    vi.useRealTimers();
    const { storage } = await import('@/sync/domains/state/storage');
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    const { writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const { SessionListVirtualizedContent, SESSION_LIST_SUPPORTING_SECTIONS_NODE } =
      await import('./sessionListVirtualizedContent');
    const { profileScope, isSessionDraftsReady } = storage.getState();
    const scope = { serverId: 'draft-only-home', accountId: 'draft-only-account' };
    const draftId = '8d62a621-0218-4ed1-9ae8-6f113bbe4f37';
    await prepareSessionDraftPersistenceStorage();
    storage.setState({ profileScope: scope, isSessionDraftsReady: false });
    vi.useFakeTimers();
    const renderSessionItem = vi.fn(() => <div data-session-row="" data-row-height={PLACEHOLDER_ROW_HEIGHT} />);
    const renderDraftList = async (phase: 'sources-pending' | 'empty-sessions' | 'with-session') => {
      await act(async () => root.render(
        <div id="host">
          <SessionListVirtualizedContent
            nodes={[SESSION_LIST_SUPPORTING_SECTIONS_NODE, ...(phase === 'with-session' ? buildNodes(1) : [])]}
            rowHeight={PLACEHOLDER_ROW_HEIGHT}
            safeAreaBottom={0}
            renderItem={renderSessionItem}
            rowExtraData={null}
            onStopScrollEventPropagationOnWeb={() => {}}
            showDrafts
            showReminders={false}
            emptyBody={phase === 'empty-sessions' ? <div data-row-height="80" data-first-session-guidance="">First Session guidance</div> : undefined}
          />
        </div>,
      ));
      await settle();
    };
    try {
      await renderDraftList('sources-pending');
      await renderDraftList('empty-sessions');
      expect(container.querySelector('[data-testid="session-list-skeleton"]')).not.toBeNull();
      expect(container.textContent).not.toContain('First Session guidance');

      await act(async () => storage.setState({ isSessionDraftsReady: true }));
      await settle();
      const guidance = container.querySelector<HTMLElement>('[data-first-session-guidance]');
      expect(guidance).not.toBeNull();
      for (let ancestor = guidance; ancestor; ancestor = ancestor.parentElement) {
        expect(window.getComputedStyle(ancestor).opacity).not.toBe('0');
      }

      await act(async () => root.render(null));
      await act(async () => {
        writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: { text: 'Saved before the first Session' } });
      });
      await renderDraftList('empty-sessions');
      expect(container.textContent).toContain('Saved before the first Session');
      expect(container.textContent).not.toContain('First Session guidance');
      const draftRow = container.querySelector(`[data-testid="session-draft-row:new-session:${draftId}"]`);
      expect(draftRow).not.toBeNull();
      await scrollTo(0);

      await renderDraftList('with-session');
      expect(container.querySelector('[data-session-row]')).not.toBeNull();
      expect(renderSessionItem).toHaveBeenCalledTimes(1);
      expect(container.querySelector(`[data-testid="session-draft-row:new-session:${draftId}"]`)).toBe(draftRow);
      expect(Array.from(container.querySelectorAll('div')).find(isScroller)?.scrollTop).toBe(0);
    } finally {
      storage.setState({ profileScope, isSessionDraftsReady });
    }
  });

  it('anchors header growth only after scrolling away from the top', async () => {
    await renderList({ phase: 'placeholders', leadingHeight: 0 });
    const scroller = Array.from(container.querySelectorAll('div')).find(isScroller)!;

    await renderList({ phase: 'placeholders', leadingHeight: 96 });
    expect(scroller.scrollTop).toBe(0);

    await scrollTo(300);
    await renderList({ phase: 'placeholders', leadingHeight: 0 });
    expect(scroller.scrollTop).toBe(204);

    await scrollTo(0);
    await renderList({ phase: 'placeholders', leadingHeight: 96 });
    expect(scroller.scrollTop).toBe(0);
  });

  it('keeps a row under every part of the viewport after the header grows and rows hydrate', async () => {
    await renderList({ phase: 'placeholders', leadingHeight: 0 });
    // The reader scrolls through the list, so every window is measured at its placeholder layout.
    for (
      let offset = 0;
      offset <= ROW_COUNT * PLACEHOLDER_ROW_HEIGHT - VIEWPORT_HEIGHT;
      offset += 300
    ) {
      await scrollTo(offset);
    }
    await scrollTo(0);

    // Header content grows above the rows and the placeholders become titled rows.
    await renderList({
      phase: 'hydrated',
      leadingHeight: HEADER_HEIGHT,
    });

    const contentHeight =
      HEADER_HEIGHT +
      Array.from({ length: ROW_COUNT }, (_, index) =>
        rowHeightFor('hydrated', index),
      ).reduce((a, b) => a + b, 0);
    const gaps: Array<readonly [number, number]> = [];
    for (
      let offset = HEADER_HEIGHT;
      offset <= contentHeight - VIEWPORT_HEIGHT;
      offset += 250
    ) {
      await scrollTo(offset);
      gaps.push([offset, longestUncoveredGap(offset)]);
    }

    expect(gaps.filter(([, gap]) => gap > MAX_UNCOVERED_GAP)).toEqual([]);
  });

});
