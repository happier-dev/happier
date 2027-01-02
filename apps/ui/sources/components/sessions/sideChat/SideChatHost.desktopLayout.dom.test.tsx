/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { storage } from '@/sync/domains/state/storageStore';
import { DEFAULT_RIGHT_PREFERRED_PX } from '@/components/ui/panels/paneBreakpoints';
import { t } from '@/text';
import { useSessionComposerSeat } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { SIDE_CHAT_ACTION_IDS } from '@happier-dev/protocol/actions/sideChatActionIds';

const desktopHostScope = vi.hoisted(() => ({ serverId: 'home', accountId: 'acct-1' }));

vi.mock('react-native', async () => {
  const rnw =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  return {
    ...rnw,
    useWindowDimensions: () => ({
      width: 1440,
      height: 940,
      scale: 1,
      fontScale: 1,
    }),
  };
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () => {
  const { View, ScrollView, Text } = await import('react-native');
  return (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('@/utils/web/reactDomCjs', async () => {
  const dom = await import('react-dom');
  return { requireReactDOM: () => dom };
});
// Match Metro's web extension resolution while keeping Vitest's lightweight router.
vi.mock('./SideChatFloatingFrame', async () => import('./SideChatFloatingFrame.web'));
vi.mock('./SideChatDraft', () => ({
  SideChatDraft: ({ onCreated, recordPin }: {
    onCreated: (target: { sessionId: string; serverId: string }) => void;
    recordPin?: { kind: string; id: string };
  }) => <div data-testid="mock-side-chat-draft" data-record={recordPin?.id} data-record-kind={recordPin?.kind}>
    <textarea aria-label="Draft text" />
    <button onClick={() => onCreated({ serverId: 'home', sessionId: 'created' })}>First send</button>
  </div>,
}));
vi.mock('@/components/sessions/panes/SessionInPane', () => ({
  SessionInPane: ({ sessionId }: { sessionId: string }) => <div data-testid={`transcript-${sessionId}`} />,
}));
vi.mock('@/sync/store/hooks', async importOriginal => {
  const lifetime = {
    scope: desktopHostScope,
    isCurrent: () => true,
  };
  return {
    ...await importOriginal<typeof import('@/sync/store/hooks')>(),
    useActiveServerAccountScopeLifetime: () => lifetime,
    useSessionDisplayNameSource: () => null,
    useSessionSelector: () => undefined,
  };
});
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
  useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('./useSideChatSwitcherShortcut', () => ({
  useSideChatSwitcherShortcut: () => {},
}));

import { SideChatHost } from './SideChatHost';
import { SideChatContext, useSideChatForRecord, useSideChatRecordSession } from './SideChatProvider';
import { SideChatTitleStripLauncherSlot } from './sideChatLauncherReserve';
import { serverAccountScopedStorageKey } from '@/sync/domains/scope/serverAccountScope';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { readSideChatDeviceState } from './sideChatDeviceState';
import { KeyboardShortcutProvider, useKeyboardCommand } from '@/keyboard/KeyboardShortcutProvider';

const scope = desktopHostScope;
const deviceKey = serverAccountScopedStorageKey('side-chat-presentation-v1', scope);

function namedButton(container: ParentNode, name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>('[role="button"], button')]
    .find(button => button.getAttribute('aria-label') === name || button.textContent === name);
  expect(found, name).toBeDefined();
  return found!;
}

function floatingFrame(container: ParentNode) {
  return namedButton(container, t('sideChat.resize')).parentElement!;
}

/**
 * Every Side Chat bar, each checked to be its own in-flow item of the one stack anchored at the foot of the window,
 * so the stack's layout gives every bar its own place.
 */
function collapsedBarSeats(container: ParentNode): HTMLElement[] {
  const stack = container.querySelector<HTMLElement>('[data-testid="side-chat-bar-stack"]');
  expect(stack, 'bottom bar stack').not.toBeNull();
  const stackStyle = getComputedStyle(stack!);
  expect(stackStyle.position).toBe('absolute');
  expect(stackStyle.bottom).toMatch(/px$/);
  expect(stackStyle.top === '' || stackStyle.top === 'auto').toBe(true);
  const bars = [...container.querySelectorAll<HTMLElement>('[data-testid="side-chat-collapsed-bar"]')];
  for (const bar of bars) {
    expect(stack!.contains(bar)).toBe(true);
    expect(isPositionedOutOfFlow(bar, stack!)).toBe(false);
  }
  return bars;
}

function collapsedBarSeat(container: ParentNode): HTMLElement {
  const [seat] = collapsedBarSeats(container);
  expect(seat, 'collapsed Side Chat bar').toBeDefined();
  return seat!;
}

/**
 * The width an element pins for itself in a flex row, or null when its parent or content decides it. A set
 * flex-basis wins over width (CSS precedence); a zero basis that cannot grow pins the element at 0.
 */
function pinnedWidthPx(node: HTMLElement): number | null {
  const style = getComputedStyle(node);
  const basis = style.flexBasis;
  if (basis && basis !== 'auto' && basis !== 'content') {
    const grows = (Number.parseFloat(style.flexGrow) || 0) > 0;
    if (basis.endsWith('%')) return grows || Number.parseFloat(basis) !== 0 ? null : 0;
    return Number.parseFloat(basis);
  }
  return style.width.endsWith('px') ? Number.parseFloat(style.width) : null;
}

/** Every width the draft's column chain pins, from the draft up to the page row. */
function pinnedWidthsUpTo(node: HTMLElement, row: HTMLElement): number[] {
  const widths: number[] = [];
  for (let current: HTMLElement | null = node; current && current !== row; current = current.parentElement) {
    const width = pinnedWidthPx(current);
    if (width !== null) widths.push(width);
  }
  return widths;
}

function isPositionedOutOfFlow(node: HTMLElement, until: HTMLElement): boolean {
  for (
    let current: HTMLElement | null = node;
    current && current !== until;
    current = current.parentElement
  ) {
    if (getComputedStyle(current).position === 'absolute') return true;
  }
  return false;
}

async function renderDesktopHost(children: React.ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <div style={{ display: 'flex', flexDirection: 'column', height: 940 }}>
        <SideChatHost enabled>{children}</SideChatHost>
      </div>,
    );
  });
  return {
    container,
    dispose: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

describe('SideChatHost on a desktop window', () => {
  it('hands the unsaved Document pin to the new Session', async () => {
    let context: React.ContextType<typeof SideChatContext> = null;
    const open: Record<string, boolean> = {};
    function CaptureContext() {
      context = React.useContext(SideChatContext);
      open.notes = useSideChatForRecord(context, { kind: 'artifact', id: 'release-notes' }).open;
      open.other = useSideChatForRecord(context, { kind: 'artifact', id: 'other' }).open;
      return null;
    }
    getPersistenceStorage().set(deviceKey, JSON.stringify({ recents: [], rects: {}, placement: 'floating' }));
    const host = await renderDesktopHost(<CaptureContext />);
    const draftPin = { kind: 'artifact', id: 'release-notes' };
    const composer = () => host.container.querySelector('[data-testid="mock-side-chat-draft"]');
    // A plugin page keeps its frame for as long as these controls stay the same.
    const controls = context;
    try {
      await act(async () => {
        expect(context!.openDraft(scope, { params: {}, recordRef: draftPin })).toBe(true);
        await vi.dynamicImportSettled();
      });
      expect(composer()?.getAttribute('data-record-kind')).toBe('artifact');
      expect(open).toEqual({ notes: true, other: false });
      expect(context).toBe(controls);
      await act(async () => namedButton(composer()!, 'First send').click());
      expect(context!.presentation!.read()).toEqual([expect.objectContaining({
        address: { serverId: scope.serverId, sessionId: 'created' },
        recordRef: { kind: 'artifact', id: 'release-notes' },
      })]);
      expect(open).toEqual({ notes: true, other: false });
      await act(async () => { context!.presentation!.close('created'); });
      expect(open).toEqual({ notes: false, other: false });
      expect(context).toBe(controls);
    } finally { await host.dispose(); }
  });

  it('raises a floating Session above a newer draft when the mounted Action focuses it', async () => {
    const { invokeSideChatAction } = await import('./sideChatActionOwner');
    let context: React.ContextType<typeof SideChatContext> = null;
    function CaptureContext() { context = React.useContext(SideChatContext); return null; }
    getPersistenceStorage().set(deviceKey, JSON.stringify({ recents: [], rects: {}, placement: 'floating' }));
    const host = await renderDesktopHost(<CaptureContext />);
    const target = { serverId: scope.serverId, sessionId: 'focus-under-draft' };
    const caller = { surface: 'agent', authority: 'account_automation', serverId: scope.serverId, runtimeAccountId: scope.accountId } as const;
    try {
      await act(async () => { context!.presentation!.open(target); });
      const chatFrame = floatingFrame(host.container);
      await act(async () => {
        expect(context!.openDraft(scope, { params: { draftId: 'newer-floating-draft' } })).toBe(true);
        await vi.dynamicImportSettled();
      });
      const draftFrame = [...host.container.querySelectorAll<HTMLButtonElement>('button[aria-label]')]
        .find(button => button.getAttribute('aria-label') === t('sideChat.resize') && button.parentElement !== chatFrame)
        ?.parentElement;
      expect(draftFrame?.querySelector('textarea')).toBeInstanceOf(HTMLTextAreaElement);
      expect(Number(chatFrame.style.zIndex)).toBeLessThan(Number(draftFrame!.style.zIndex));

      await act(async () => {
        expect(await invokeSideChatAction(SIDE_CHAT_ACTION_IDS.focus, { target }, caller)).toEqual({ status: 'applied' });
      });
      expect(Number(chatFrame.style.zIndex)).toBeGreaterThan(Number(draftFrame!.style.zIndex));
    } finally {
      await host.dispose();
      getPersistenceStorage().delete(deviceKey);
    }
  });

  it('gives a chat reopened after a restart back to the record it was saved with, and to no other', async () => {
    await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
    const { sync } = await import('@/sync/sync');
    const applied = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const appliedBefore = applied.getAppliedActiveServerSnapshot();
    const availableBefore = applied.isAppliedActiveServerRuntimeAvailable();
    const storageBefore = storage.getState();
    const { serverId } = scope;
    applied.publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://side-chat-reopen.test', generation: 1 });
    applied.publishAppliedActiveServerRuntimeAvailability(true);
    storage.setState({ profileScope: scope });
    const target = { serverId, sessionId: 'reopened-for-workflow' };
    const saved = { kind: 'workflow', id: 'workflow-a' };
    // The Home answers the reopen with the Session as saved: this window's earlier route and the record's pin.
    const ensure = vi.spyOn(sync, 'ensureSessionVisibleForMessageRoute').mockImplementation(async () => {
      storage.setState(state => ({ sessions: { ...state.sessions, [target.sessionId]: createSessionFixture({
        id: target.sessionId, serverId, metadata: {
          host: 'runner', path: '/workspace', sideChatUiRouteV1: { rendererId: null, recordPin: saved },
        },
      }) } }));
      return { kind: 'available' } as Awaited<ReturnType<typeof sync.ensureSessionVisibleForMessageRoute>>;
    });
    const patch = vi.spyOn(sync, 'patchSessionMetadataWithRetry').mockImplementation(async (sessionId, update) => {
      if (typeof update === 'function') await update(storage.getState().sessions[sessionId]!.metadata!);
    });
    let context: React.ContextType<typeof SideChatContext> = null;
    const found: Record<string, string | undefined> = {};
    function ReadRecords() {
      context = React.useContext(SideChatContext);
      found.a = useSideChatRecordSession(context, saved)?.sessionId;
      found.b = useSideChatRecordSession(context, { kind: 'workflow', id: 'workflow-b' })?.sessionId;
      return null;
    }
    const host = await renderDesktopHost(<ReadRecords />);
    try {
      // Recents know only the Session, never which record it was opened for.
      await act(async () => { expect(await context!.open(target)).toEqual({ status: 'applied' }); });
      expect(found).toEqual({ a: target.sessionId, b: undefined });
    } finally {
      await host.dispose();
      ensure.mockRestore();
      patch.mockRestore();
      storage.setState(storageBefore);
      applied.publishAppliedActiveServerSnapshot(appliedBefore);
      applied.publishAppliedActiveServerRuntimeAvailability(availableBefore);
      getPersistenceStorage().delete(deviceKey);
    }
  });

  it('restores a minimized Session over a docked draft and brings the same draft back on close', async () => {
    let context: React.ContextType<typeof SideChatContext> = null;
    function CaptureContext() { context = React.useContext(SideChatContext); return null; }
    getPersistenceStorage().set(deviceKey, JSON.stringify({ recents: [], rects: {}, placement: 'docked' }));
    const host = await renderDesktopHost(<CaptureContext />);
    const target = { serverId: scope.serverId, sessionId: 'restore-under-draft' };
    try {
      await act(async () => { context!.presentation!.open(target); });
      await act(async () => { namedButton(host.container, t('sideChat.minimize')).click(); });
      await act(async () => {
        expect(context!.openDraft(scope, { params: { draftId: 'retained-docked-draft' } })).toBe(true);
        await vi.dynamicImportSettled();
      });
      const draft = host.container.querySelector<HTMLElement>('[data-testid="side-chat-draft-docked"]');
      const input = draft?.querySelector('textarea');
      expect(input).toBeInstanceOf(HTMLTextAreaElement);
      input!.value = 'Keep this unfinished draft';
      expect(getComputedStyle(draft!.parentElement!).display).not.toBe('none');

      await act(async () => { namedButton(host.container, t('sideChat.restore')).click(); });
      const transcript = host.container.querySelector(`[data-testid="transcript-${target.sessionId}"]`);
      const dock = transcript?.closest('[data-testid="side-chat-docked"]');
      expect(dock).toBeInstanceOf(HTMLElement);
      expect(getComputedStyle(dock!.parentElement!).display).not.toBe('none');
      expect(getComputedStyle(draft!.parentElement!).display).toBe('none');

      await act(async () => { namedButton(dock!, t('common.close')).click(); });
      expect(host.container.querySelector('textarea')).toBe(input);
      expect(input!.value).toBe('Keep this unfinished draft');
      expect(getComputedStyle(draft!.parentElement!).display).not.toBe('none');
    } finally {
      await host.dispose();
      getPersistenceStorage().delete(deviceKey);
    }
  });

  it('keeps Ready visible before Restore and Close in a minimized chat with a long title', async () => {
    const address = { serverId: scope.serverId, sessionId: 'side-chat-ready-bar' };
    const storageBefore = storage.getState();
    const deviceBefore = getPersistenceStorage().getString(deviceKey);
    const now = Date.now();
    const title = 'Review the cross-device notes and finalize the launch checklist for next week';
    getPersistenceStorage().set(deviceKey, JSON.stringify({ recents: [], rects: {}, placement: 'docked' }));
    storage.setState({
      profileScope: scope,
      sessionListRowsByServerId: { [scope.serverId]: {
        [address.sessionId]: createSessionListRenderableSessionFixture({
          id: address.sessionId,
          active: true,
          activeAt: now,
          presence: 'online',
          latestTurnStatus: 'cancelled',
          latestTurnStatusObservedAt: now,
          metadata: { name: title, host: 'runner', path: '/workspace/launch' },
        }),
      } },
    });
    let context: React.ContextType<typeof SideChatContext> = null;
    function CaptureContext() { context = React.useContext(SideChatContext); return null; }
    const host = await renderDesktopHost(<CaptureContext />);
    try {
      await act(async () => { context!.presentation!.open(address); });
      await act(async () => { context!.presentation!.collapse(address.sessionId); });
      const header = host.container.querySelector<HTMLElement>('[data-testid="side-chat-window-header"]')!;
      namedButton(header, t('sideChat.restore')).dataset.testid = 'measure-side-chat-restore';
      namedButton(header, t('common.close')).dataset.testid = 'measure-side-chat-close';
      const ready = t('status.ready');
      const layout = await measureWebLayout(host.container, { viewport: { width: 1440, height: 940 }, texts: [title, ready] });
      const [status] = layout.textRects(ready);
      const [name] = layout.textRects(title);
      const restore = layout.rect('measure-side-chat-restore');
      const close = layout.rect('measure-side-chat-close');
      expect(status, 'the Ready status').toBeDefined();
      expect(name, 'the Session title').toBeDefined();
      expect(status!.width).toBeGreaterThan(0);
      expect(status!.clipped, 'the Ready label fits in its assigned width').toBe(false);
      expect(name!.right).toBeLessThanOrEqual(status!.left);
      expect(status!.right).toBeLessThanOrEqual(restore.left);
      expect(restore.right).toBeLessThanOrEqual(close.left);
      expect(restore.top).toBeGreaterThanOrEqual(0);
      expect(close.top).toBeGreaterThanOrEqual(0);
      expect(restore.bottom).toBeLessThanOrEqual(940);
      expect(close.bottom).toBeLessThanOrEqual(940);
      expect(restore.receivesPointer).toBe(true);
      expect(close.receivesPointer).toBe(true);
    } finally {
      await host.dispose();
      storage.setState(storageBefore);
      if (deviceBefore === undefined) getPersistenceStorage().delete(deviceKey);
      else getPersistenceStorage().set(deviceKey, deviceBefore);
    }
  });

  it('retires a deleted Session from the open projection, recents and saved rectangles', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const { sync } = await import('@/sync/syncEngine');
    const previousScope = storage.getState().sessionLocalStateScope;
    const peerScope = { ...scope, serverId: 'side-chat-peer-home' };
    const peerKey = serverAccountScopedStorageKey('side-chat-presentation-v1', peerScope);
    const target = { serverId: scope.serverId, sessionId: 'side-chat-deleted' };
    const retained = { serverId: scope.serverId, sessionId: 'side-chat-retained' };
    const rect = { x: 100, y: 120, width: 410, height: 480 };
    getPersistenceStorage().set(deviceKey, JSON.stringify({ recents: [retained, target],
      rects: { [retained.sessionId]: rect, [target.sessionId]: rect }, placement: 'floating' }));
    const peer = { ...target, serverId: peerScope.serverId };
    getPersistenceStorage().set(peerKey, JSON.stringify({ recents: [peer], rects: { [peer.sessionId]: rect } }));
    expect(readSideChatDeviceState(scope)).toMatchObject({ recents: [retained, target], placement: 'floating' });
    expect(readSideChatDeviceState(peerScope)).toMatchObject({ recents: [peer] });
    storage.getState().activateSessionLocalStateScope(scope);
    let context: React.ContextType<typeof SideChatContext> = null;
    function CaptureContext() { context = React.useContext(SideChatContext); return null; }
    const host = await renderDesktopHost(<CaptureContext />);
    try {
      await act(async () => { context!.presentation!.open(target); });
      expect(context!.presentation!.read().map(chat => chat.address)).toEqual([target]);
      await act(async () => sync.retireLocalSession(target.sessionId, target.serverId));
      expect.soft(context!.presentation!.read().map(chat => chat.address)).toEqual([]);
      expect.soft(readSideChatDeviceState(scope)).toMatchObject({ recents: [retained], rects: { [retained.sessionId]: rect } });
      expect.soft(context!.presentation!.readDevice().recents).toEqual([retained]);
      expect.soft(readSideChatDeviceState(scope).rects[target.sessionId]).toBeUndefined();
      expect(readSideChatDeviceState(peerScope)).toMatchObject({ recents: [peer], rects: { [peer.sessionId]: rect } });
    } finally {
      await host.dispose();
      if (previousScope) storage.getState().activateSessionLocalStateScope(previousScope);
      else storage.getState().clearSessionLocalStateScope();
      getPersistenceStorage().delete(deviceKey);
      getPersistenceStorage().delete(peerKey);
    }
  });

  it('stands the launcher in the title strip slot, in flow, rather than floating over the trailing controls', async () => {
    const host = await renderDesktopHost(
      <div data-testid="title-strip-trailing">
        <SideChatTitleStripLauncherSlot />
        <button data-testid="voice-top-bar-rest">Voice</button>
      </div>,
    );
    try {
      const slot = host.container.querySelector<HTMLElement>(
        '[data-testid="side-chat-launcher-slot"]',
      );
      const launcher = host.container.querySelector<HTMLElement>(
        '[data-testid="side-chat-launcher"]',
      );
      expect(slot).not.toBeNull();
      expect(launcher).not.toBeNull();
      expect(slot!.contains(launcher)).toBe(true);
      expect(isPositionedOutOfFlow(launcher!, slot!)).toBe(false);
      // Left of Voice in document (and row) order.
      const voice = host.container.querySelector(
        '[data-testid="voice-top-bar-rest"]',
      )!;
      expect(
        launcher!.compareDocumentPosition(voice) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    } finally {
      await host.dispose();
    }
  });

  it('opens floating without a device preference, preserves a covered draft, and promotes its actual frame', async () => {
    let context: React.ContextType<typeof SideChatContext> = null;
    function CaptureContext() {
      context = React.useContext(SideChatContext);
      return null;
    }
    getPersistenceStorage().set(deviceKey, JSON.stringify({
      recents: [{ serverId: 'home', sessionId: 'previous' }], rects: {}, dockWidth: 414,
    }));
    const sessionsBefore = storage.getState().sessions;
    const host = await renderDesktopHost(<CaptureContext />);
    try {
      expect(context!.presentation!.readDevice().recents).toEqual([{ serverId: 'home', sessionId: 'previous' }]);
      await act(async () => {
        expect(
          context!.openDraft(
            scope,
            { params: { draftId: 'draft-1' }, recordRef: { kind: 'workflow-definition', id: 'editor-1' } },
          ),
        ).toBe(true);
      });
      await vi.waitFor(() =>
        expect(
          host.container.querySelector('[data-testid="mock-side-chat-draft"]'),
        ).not.toBeNull(),
      );
      const draft = host.container.querySelector<HTMLElement>(
        '[data-testid="mock-side-chat-draft"]',
      )!;
      const frame = floatingFrame(host.container);
      expect(frame.style.transform).toMatch(/^translate3d\(1032px, 112px, 0(?:px)?\)$/);
      expect(frame.style.width).toBe('384px');
      expect(frame.style.height).toBe('740px');
      const input = draft.querySelector('textarea')!;
      input.value = 'Unsaved wording';
      expect(draft.dataset.record).toBe('editor-1');
      const resize = namedButton(frame, t('sideChat.resize'));
      const initialWidth = frame.style.width;
      const initialHeight = frame.style.height;
      await act(async () => {
        resize.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }));
      });
      await act(async () => {
        resize.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }));
      });
      expect(frame.style.width).not.toBe(initialWidth);
      expect(frame.style.height).not.toBe(initialHeight);
      const geometry = [frame.style.transform, frame.style.width, frame.style.height];

      const previous = { serverId: 'home', sessionId: 'previous' };
      await act(async () => { context!.presentation!.open(previous); });
      const otherResize = [...host.container.querySelectorAll<HTMLButtonElement>('button[aria-label]')]
        .find(button => button !== resize && button.getAttribute('aria-label') === t('sideChat.resize'))!;
      const otherFrame = otherResize.parentElement!;
      expect(Number(frame.style.zIndex)).toBeLessThan(Number(otherFrame.style.zIndex));
      await act(async () => { input.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
      expect(Number(frame.style.zIndex)).toBeGreaterThan(Number(otherFrame.style.zIndex));
      await act(async () => { otherResize.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
      expect(Number(otherFrame.style.zIndex)).toBeGreaterThan(Number(frame.style.zIndex));
      await act(async () => { expect(await context!.open(previous)).toEqual({ status: 'applied' }); });
      await act(async () => { await vi.dynamicImportSettled(); });
      const transcript = host.container.querySelector('[data-testid="transcript-previous"]')!;
      expect(transcript).not.toBeNull();
      await act(async () => { namedButton(transcript.closest('[data-testid="side-chat-window"]')!, t('common.close')).click(); });
      expect(host.container.querySelector('textarea')).toBe(input);
      expect(input.value).toBe('Unsaved wording');
      expect(draft.dataset.record).toBe('editor-1');

      await act(async () => {
        // The draft double issues the callback. The real create also publishes the saved Session record.
        storage.setState(state => ({ sessions: { ...state.sessions, created: createSessionFixture({
          id: 'created', serverId: scope.serverId, metadata: {
            host: 'runner', path: '/workspace', sideChatUiRouteV1: {
              rendererId: null, recordPin: { kind: 'workflow-definition', id: 'editor-1' },
            },
          },
        }) } }));
        namedButton(draft, 'First send').click();
      });
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(host.container.querySelector('[data-testid="transcript-created"]')).not.toBeNull();
      const after = floatingFrame(host.container);
      expect(after).toBe(frame);
      expect([after.style.transform, after.style.width, after.style.height]).toEqual(geometry);
      await act(async () => { namedButton(after, t('sideChat.minimize')).click(); });
      // Minimized, the window folds to its bar at the foot of the window, like the docked New Session composer,
      // not where the card stood.
      const collapsed = collapsedBarSeat(host.container);
      expect(collapsed.closest('[style*="translate3d"]')).toBeNull();
      expect(host.container.querySelector('[data-testid="transcript-created"]')).toBeNull();
      await act(async () => { namedButton(collapsed, t('sideChat.restore')).click(); });
      await act(async () => { await vi.dynamicImportSettled(); });
      const restored = floatingFrame(host.container);
      expect([restored.style.transform, restored.style.width, restored.style.height]).toEqual(geometry);
      expect(context!.presentation!.read()[0]).toMatchObject({ recordRef: { id: 'editor-1' } });
      const savedDevice = readSideChatDeviceState(scope);
      expect(savedDevice.placement).toBeUndefined();
      expect(savedDevice.rects.created).toMatchObject({ width: Number.parseFloat(geometry[1]!), height: Number.parseFloat(geometry[2]!) });
    } finally {
      await host.dispose();
      storage.setState({ sessions: sessionsBefore });
    }
  });

  it('floats a new draft by default and respects an explicit Dock on remount', async () => {
    getPersistenceStorage().delete(deviceKey);
    let context: React.ContextType<typeof SideChatContext> = null;
    function CaptureContext() { context = React.useContext(SideChatContext); return null; }
    const openDraft = () => context!.openDraft(scope, {
      params: {},
    });
    const host = await renderDesktopHost(<CaptureContext />);
    try {
      await act(async () => { expect(openDraft()).toBe(true); });
      await act(async () => { await vi.dynamicImportSettled(); });
      const input = host.container.querySelector('textarea')!;
      expect(host.container.querySelector('[data-testid="side-chat-window"]')?.contains(input)).toBe(true);
      input.value = 'Still composing';
      await act(async () => { namedButton(host.container, t('sideChat.dock')).click(); });
      const page = host.container.querySelector<HTMLElement>('[data-testid="side-chat-page"]')!;
      expect(pinnedWidthsUpTo(input, page.parentElement!)).toContain(DEFAULT_RIGHT_PREFERRED_PX);
      expect(host.container.querySelector('[data-testid="side-chat-draft-docked"]')?.contains(input)).toBe(true);
      await act(async () => { namedButton(host.container, t('sideChat.float')).click(); });
      expect(floatingFrame(host.container).contains(input)).toBe(true);
      expect(input.value).toBe('Still composing');
      await act(async () => { namedButton(host.container, t('sideChat.dock')).click(); });
    } finally { await host.dispose(); }
    const reopened = await renderDesktopHost(<CaptureContext />);
    try {
      await act(async () => { expect(openDraft()).toBe(true); });
      const dock = reopened.container.querySelector('[data-testid="side-chat-draft-docked"]')!;
      expect(dock).not.toBeNull();
      await act(async () => { namedButton(dock, 'First send').click(); });
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(reopened.container.querySelector('[data-testid="side-chat-docked"]')).toBe(dock);
      expect(dock.querySelector('[data-testid="transcript-created"]')).not.toBeNull();
    } finally { await reopened.dispose(); }
  });

  it('gives a minimized chat and a floating chat whose Session is open on the page their own bars in the stack', async () => {
    getPersistenceStorage().set(deviceKey, JSON.stringify({ recents: [], rects: {}, placement: 'floating' }));
    let context: React.ContextType<typeof SideChatContext> = null;
    function CaptureContext() { context = React.useContext(SideChatContext); return null; }
    // The page's own route composer for that Session: the real seat election hands the page the writable seat.
    function SessionRouteOnPage(props: { sessionId: string | null }) {
      const address = React.useMemo(() => props.sessionId ? { serverId: 'home', sessionId: props.sessionId } : null, [props.sessionId]);
      useSessionComposerSeat(address, { placement: 'route', presented: true, focused: true });
      return null;
    }
    let showPage: (sessionId: string | null) => void = () => {};
    function Page() {
      const [sessionId, setSessionId] = React.useState<string | null>(null);
      showPage = setSessionId;
      return <SessionRouteOnPage sessionId={sessionId} />;
    }
    const host = await renderDesktopHost(<><CaptureContext /><Page /></>);
    try {
      await act(async () => { context!.presentation!.open({ serverId: 'home', sessionId: 'minimized' }); });
      await act(async () => { context!.presentation!.collapse('minimized'); });
      await act(async () => { context!.presentation!.open({ serverId: 'home', sessionId: 'on-page' }); });
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(collapsedBarSeats(host.container)).toHaveLength(1);
      expect(host.container.querySelector('[data-testid="transcript-on-page"]')).not.toBeNull();

      await act(async () => { showPage('on-page'); });
      const bars = collapsedBarSeats(host.container);
      expect(bars).toHaveLength(2);
      expect(host.container.querySelector('[data-testid="transcript-on-page"]')).toBeNull();
      // Each bar keeps a reachable restore of its own.
      expect(bars.filter(bar => bar.querySelector(`[aria-label="${t('sideChat.restore')}"]`) !== null)).toHaveLength(1);
      await act(async () => { namedButton(bars.find(bar => bar.querySelector(`[aria-label="${t('sideChat.restore')}"]`))!, t('sideChat.restore')).click(); });
      expect(context!.presentation!.read().find(chat => chat.address.sessionId === 'minimized')?.collapsed).toBe(false);

      await act(async () => { showPage(null); });
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(host.container.querySelector('[data-testid="transcript-on-page"]')).not.toBeNull();
    } finally {
      await host.dispose();
    }
  });

  it('folds a draft and its sibling windows into one bottom stack and restores each where it was', async () => {
    getPersistenceStorage().set(deviceKey, JSON.stringify({ recents: [], rects: {}, placement: 'floating' }));
    let context: React.ContextType<typeof SideChatContext> = null;
    function CaptureContext() { context = React.useContext(SideChatContext); return null; }
    const host = await renderDesktopHost(<CaptureContext />);
    try {
      await act(async () => { expect(context!.openDraft(scope, { params: { draftId: 'folded' } })).toBe(true); });
      await act(async () => { await vi.dynamicImportSettled(); });
      const input = host.container.querySelector('textarea')!;
      input.value = 'Kept while folded';
      const frame = floatingFrame(host.container);
      const geometry = [frame.style.transform, frame.style.width, frame.style.height];

      // A New Chat draft folds like a started Session: its bar takes the foot of the window and the draft stays.
      await act(async () => { namedButton(frame, t('sideChat.minimize')).click(); });
      const draftBar = collapsedBarSeat(host.container);
      expect(host.container.querySelector('textarea')).toBe(input);
      expect(input.value).toBe('Kept while folded');
      const hidden = (node: HTMLElement | null): boolean =>
        node !== null && (getComputedStyle(node).display === 'none' || hidden(node.parentElement));
      expect(hidden(input)).toBe(true);

      // A docked Session folded beside it stacks above the draft's bar rather than over it.
      await act(async () => { context!.presentation!.open({ serverId: 'home', sessionId: 'docked-one' }); });
      await act(async () => { context!.presentation!.place('docked-one', 'docked', { remember: false }); });
      await act(async () => { context!.presentation!.collapse('docked-one'); });
      expect(collapsedBarSeats(host.container)).toHaveLength(2);

      await act(async () => { namedButton(draftBar, t('sideChat.restore')).click(); });
      const restored = floatingFrame(host.container);
      expect(restored.contains(input)).toBe(true);
      expect(input.value).toBe('Kept while folded');
      expect([restored.style.transform, restored.style.width, restored.style.height]).toEqual(geometry);
    } finally {
      await host.dispose();
    }
  });
});

it('moves the front window between Float and Dock from the keyboard command, as its header control does', async () => {
  let context: React.ContextType<typeof SideChatContext> = null;
  let run: ((id: 'sideChat.window.togglePlacement') => boolean) | null = null;
  function Capture() {
    context = React.useContext(SideChatContext);
    run = useKeyboardCommand();
    return null;
  }
  getPersistenceStorage().set(deviceKey, JSON.stringify({ recents: [], rects: {} }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<KeyboardShortcutProvider handlers={{}}>
      <SideChatHost enabled><Capture /></SideChatHost>
    </KeyboardShortcutProvider>));
    await act(async () => { context!.openDraft(scope, { params: { draftId: 'keyboard-draft' } }); });
    await vi.waitFor(() => expect(namedButton(container, t('sideChat.dock'))).toBeDefined());
    await act(async () => { expect(run!('sideChat.window.togglePlacement')).toBe(true); });
    expect(namedButton(container, t('sideChat.float'))).toBeDefined();
    await act(async () => { run!('sideChat.window.togglePlacement'); });
    expect(namedButton(container, t('sideChat.dock'))).toBeDefined();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('docks the front visible Side Chat when the newest Session body is on the page', async () => {
  let context: React.ContextType<typeof SideChatContext> = null;
  let run: ReturnType<typeof useKeyboardCommand> | null = null;
  const onPage = { serverId: 'home', sessionId: 'on-page' };
  function Page() {
    context = React.useContext(SideChatContext);
    run = useKeyboardCommand();
    useSessionComposerSeat(onPage, { placement: 'route', presented: true, focused: true });
    return null;
  }
  getPersistenceStorage().set(deviceKey, JSON.stringify({ recents: [], rects: {}, placement: 'floating' }));
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<KeyboardShortcutProvider handlers={{}}>
      <SideChatHost enabled><Page /></SideChatHost>
    </KeyboardShortcutProvider>));
    await act(async () => { context!.presentation!.open({ serverId: 'home', sessionId: 'visible' }); });
    await act(async () => { context!.presentation!.open(onPage); });
    await vi.waitFor(() => expect(container.querySelector('[data-testid="transcript-visible"]')).not.toBeNull());
    expect(container.querySelector('[data-testid="transcript-on-page"]')).toBeNull();
    await act(async () => { expect(run!('sideChat.window.togglePlacement')).toBe(true); });
    expect(context!.presentation!.read().find(chat => chat.address.sessionId === 'visible')?.placement).toBe('docked');
    expect(context!.presentation!.read().find(chat => chat.address.sessionId === onPage.sessionId)?.placement).toBe('floating');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('admits actual Host Switcher selections before expanding an existing frame', async () => {
  const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
  const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
  const { Modal } = await import('@/modal');
  const homes = createHomeGovernanceHarness();
  installHomeGovernanceBoundaries(homes);
  const originalServerId = scope.serverId;
  const home = await homes.addHome({ name: 'Switcher Action policy', serverUrl: 'https://switcher-policy.test', accountId: scope.accountId });
  scope.serverId = home;
  let context: React.ContextType<typeof SideChatContext> = null;
  function CaptureContext() { context = React.useContext(SideChatContext); return <SideChatTitleStripLauncherSlot />; }
  const alert = vi.spyOn(Modal, 'alert').mockImplementation(async () => {});
  const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 100, y: 120, width: 200, height: 40, top: 120, left: 100, right: 300, bottom: 160, toJSON: () => ({}),
  });
  let host: Awaited<ReturnType<typeof renderDesktopHost>> | undefined;
  const selected = { serverId: home, sessionId: 'existing-frame' };
  const row = () => document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-active-existing-frame"]');
  try {
    host = await renderDesktopHost(<CaptureContext />);
    await act(async () => {
      context!.presentation!.open(selected);
      context!.presentation!.collapse(selected.sessionId);
    });
    await act(async () => document.querySelector<HTMLElement>('[data-testid="side-chat-launcher"]')!.click());
    await vi.waitFor(() => expect(row()).not.toBeNull());
    await act(async () => row()!.click());
    await vi.waitFor(() => expect(context!.presentation!.read()[0]?.collapsed).toBe(false));
    await act(async () => context!.presentation!.collapse(selected.sessionId));
    homes.answer(home, '/v2/account/settings', { body: { content: { t: 'plain', v: {
      actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: { [SIDE_CHAT_ACTION_IDS.open]: { enabled: false } } }),
    } }, version: 2 } });
    await act(async () => document.querySelector<HTMLElement>('[data-testid="side-chat-launcher"]')!.click());
    await vi.waitFor(() => expect(row()).not.toBeNull());
    await act(async () => row()!.click());
    await vi.waitFor(() => expect(alert).toHaveBeenCalledOnce());
    expect(context!.presentation!.read()[0]?.collapsed).toBe(true);
    const { captureActionAccountTransport } = await import('@/sync/ops/actions/actionAccountContext');
    const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
    const { createPluginOpenSideChatHostApiHandler } = await import('@/components/plugins/surfaces/pluginOpenNewSessionHostApi');
    const account = await captureActionAccountTransport({ serverId: home, accountId: scope.accountId });
    const lifetime = account.accountLifetime;
    const surface = { pluginId: 'happier.design', contributionId: 'design-app', surfaceId: 'design-side-chat',
      placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] } satisfies import('@happier-dev/protocol/plugins/ui').PluginUiSurfaceContextV1;
    const pluginApi = createPluginSurfaceHostApi({ surfaceContext: surface, accountLifetime: lifetime,
      isCurrent: lifetime.isCurrent, handlers: { openSideChat: createPluginOpenSideChatHostApiHandler({
        pluginId: surface.pluginId, contributionLocalId: surface.contributionId, accountLifetime: lifetime,
        isCurrent: lifetime.isCurrent, readRecordRef: () => undefined, sideChat: context!,
      }) } });
    try {
      await act(async () => {
        expect(await pluginApi.handleRequest({ version: 1, requestId: 'plugin-existing-side-chat', surface,
          method: 'openSideChat', payload: { kind: 'existing', ...selected } })).toBeNull();
      });
      expect(context!.presentation!.read()[0]?.collapsed).toBe(false);
      expect(alert).toHaveBeenCalledOnce();
    } finally { pluginApi.dispose?.(); account.dispose(); }
  } finally {
    await host?.dispose();
    measure.mockRestore();
    alert.mockRestore();
    scope.serverId = originalServerId;
    await homes.reset();
  }
});
